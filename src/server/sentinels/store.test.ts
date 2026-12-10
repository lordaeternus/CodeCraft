import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BriefingItem } from '../../shared/types';
import { BRIEFING_LIMIT, fileSentinelStore, type SentinelState } from './store';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-'));
  file = path.join(dir, 'dados', 'sentinels.json');
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const empty: SentinelState = { globalEnabled: false, lastSeenBriefingAt: null, sentinels: [], briefing: [] };
const item = (index: number) => ({ id: String(index), createdAt: new Date(index * 1000).toISOString() }) as BriefingItem;

it('sem arquivo, devolve o estado padrão sem criar nada', () => {
  expect(fileSentinelStore(file).load()).toEqual(empty);
  expect(fs.existsSync(file)).toBe(false);
});

it.each(['{', '', 'null', '[]', '{"sentinels":1,"briefing":[]}', '{"sentinels":[]}'])('JSON corrompido ou inválido (%j) volta ao estado padrão em vez de lançar erro', content => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  expect(fileSentinelStore(file).load()).toEqual(empty);
});

it('salva de forma atômica, mantém só os 60 avisos mais recentes e relê o mesmo estado', () => {
  const store = fileSentinelStore(file);
  store.save({ ...empty, globalEnabled: true, briefing: Array.from({ length: BRIEFING_LIMIT + 5 }, (_, i) => item(i)) });
  expect(fs.readdirSync(path.dirname(file))).toEqual(['sentinels.json']);
  const loaded = store.load();
  expect(loaded.globalEnabled).toBe(true);
  expect(loaded.briefing).toHaveLength(BRIEFING_LIMIT);
  expect(loaded.briefing[0].id).toBe(String(BRIEFING_LIMIT + 4));
});

it('usa a escrita atômica: falha no rename preserva o arquivo anterior e limpa o temporário', () => {
  const store = fileSentinelStore(file);
  store.save(empty);
  const original = fs.readFileSync(file, 'utf8');
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('Falha simulada'); });
  expect(() => store.save({ ...empty, globalEnabled: true })).toThrow('Falha simulada');
  expect(fs.readFileSync(file, 'utf8')).toBe(original);
  expect(fs.readdirSync(path.dirname(file))).toEqual(['sentinels.json']);
});
