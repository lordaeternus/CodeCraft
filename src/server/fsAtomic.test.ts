import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { atomicWriteFileSync } from './fsAtomic';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-'));
  file = path.join(dir, 'pasta', 'dados.json');
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const errorWith = (code: string) => Object.assign(new Error(code), { code });

describe('atomicWriteFileSync', () => {
  it('cria a pasta pai e grava o conteúdo sem deixar temporário', () => {
    atomicWriteFileSync(file, '{"a":1}');
    expect(fs.readFileSync(file, 'utf8')).toBe('{"a":1}');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['dados.json']);
  });

  it('substitui o arquivo existente', () => {
    atomicWriteFileSync(file, 'antigo');
    atomicWriteFileSync(file, 'novo');
    expect(fs.readFileSync(file, 'utf8')).toBe('novo');
  });

  it.each(['EPERM', 'EACCES', 'EBUSY'])('tenta de novo o rename quando falha com %s', code => {
    atomicWriteFileSync(file, 'antigo');
    const real = fs.renameSync.bind(fs);
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw errorWith(code); })
      .mockImplementationOnce(() => { throw errorWith(code); }).mockImplementation(real);
    atomicWriteFileSync(file, 'novo');
    expect(rename).toHaveBeenCalledTimes(3);
    expect(fs.readFileSync(file, 'utf8')).toBe('novo');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['dados.json']);
  });

  it('depois de 4 retentativas copia sobre o destino e limpa o temporário', () => {
    atomicWriteFileSync(file, 'antigo');
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw errorWith('EPERM'); });
    const copy = vi.spyOn(fs, 'copyFileSync');
    atomicWriteFileSync(file, 'novo');
    expect(rename).toHaveBeenCalledTimes(5);
    expect(copy).toHaveBeenCalledOnce();
    expect(fs.readFileSync(file, 'utf8')).toBe('novo');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['dados.json']);
  });

  it('se rename e cópia falharem, lança o erro original, mantém o arquivo e limpa o temporário', () => {
    atomicWriteFileSync(file, 'antigo');
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw errorWith('EBUSY'); });
    vi.spyOn(fs, 'copyFileSync').mockImplementation(() => { throw errorWith('EBUSY'); });
    expect(() => atomicWriteFileSync(file, 'novo')).toThrow('EBUSY');
    expect(fs.readFileSync(file, 'utf8')).toBe('antigo');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['dados.json']);
  });

  it('não tenta de novo para outros erros e limpa o temporário', () => {
    atomicWriteFileSync(file, 'antigo');
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw errorWith('ENOSPC'); });
    expect(() => atomicWriteFileSync(file, 'novo')).toThrow('ENOSPC');
    expect(rename).toHaveBeenCalledOnce();
    expect(fs.readFileSync(file, 'utf8')).toBe('antigo');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['dados.json']);
  });

  it('usa o padrão <arquivo>.<pid>.<hora>.tmp para o temporário', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1234567890);
    const rename = vi.spyOn(fs, 'renameSync');
    atomicWriteFileSync(file, 'x');
    expect(rename).toHaveBeenCalledWith(`${file}.${process.pid}.1234567890.tmp`, file);
  });
});
