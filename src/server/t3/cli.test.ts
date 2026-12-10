import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanCliError, createDynamicRunT3, createRunT3, MAX_CLI_OUTPUT, parseT3Cmd } from './cli';

// Nenhum processo real: o spawn é um dublê que devolve um filho falso.
const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn: spawnMock }));

it('extracts both quoted paths from the launcher without executing it', () => {
  const text = String.raw`@echo off
set "ELECTRON_RUN_AS_NODE=1"
if exist "C:\X\T3 Code (Beta).exe" goto run
exit /b 127
:run
"C:\X\T3 Code (Beta).exe" "C:\X\resources\server.asar\apps\server\dist\bin.mjs" %*
set "t3_exit=%ERRORLEVEL%"`;
  expect(parseT3Cmd(text.replaceAll('\n', '\r\n'))).toEqual({
    exe: String.raw`C:\X\T3 Code (Beta).exe`,
    script: String.raw`C:\X\resources\server.asar\apps\server\dist\bin.mjs`,
  });
  expect(parseT3Cmd('@echo off\nexit /b 127')).toBeNull();
});

it('reuses the launcher at the same mtime and reloads it when changed or recreated', () => {
  const home = path.resolve('mock-t3-home');
  const cmdPath = path.join(home, 'bin', 't3.cmd');
  let mtimeMs: number | null = 100;
  const originalStat = fs.statSync;
  const originalRead = fs.readFileSync;
  const stat = vi.spyOn(fs, 'statSync');
  const read = vi.spyOn(fs, 'readFileSync');
  stat.mockImplementation((file, options) => {
    if (file !== cmdPath) return originalStat(file, options);
    if (mtimeMs === null) throw Object.assign(new Error('mocked missing launcher'), { code: 'ENOENT' });
    return { mtimeMs } as fs.Stats;
  });
  read.mockImplementation((file, options) => file === cmdPath
    ? String.raw`"C:\mock-${mtimeMs}\T3.exe" "C:\mock-${mtimeMs}\bin.mjs" %*`
    : originalRead(file, options));
  try {
    const getRun = createDynamicRunT3(home);
    const first = getRun();
    expect(first).toBeTypeOf('function');
    expect(getRun()).toBe(first);
    mtimeMs = 200;
    const second = getRun();
    expect(second).toBeTypeOf('function');
    expect(second).not.toBe(first);
    expect(getRun()).toBe(second);
    mtimeMs = null;
    expect(getRun()).toBeNull();
    mtimeMs = 200;
    expect(getRun()).toBeTypeOf('function');
    expect(getRun()).not.toBe(second);
    expect(read.mock.calls.filter(([file]) => file === cmdPath)).toHaveLength(3);
  } finally {
    stat.mockRestore();
    read.mockRestore();
  }
});

it('returns only the first useful CLI error, capped at 220 characters', () => {
  const message = 'Erro na ação: ' + 'x'.repeat(220);
  const noise = ['', '[Electron] warning', '(node:12) Warning: something', 'DeprecationWarning: old API',
    'Debugger listening on ws://localhost', 'For help, see: https://nodejs.org/en/docs/inspector', '    at fn (file.js:1:1)'];
  expect(cleanCliError([...noise, `  ${message}  `, 'ignored'].join('\r\n'))).toBe(message.slice(0, 220));
  expect(cleanCliError(noise.join('\n'))).toBe('O T3 Code recusou a ação.');
  expect(cleanCliError('', 'Falha ao enviar.')).toBe('Falha ao enviar.');
});

function fakeChild() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), pid: 4242, kill: vi.fn(),
  });
}
const killer = { on: vi.fn(), unref: vi.fn() };
const paths = { exe: 't3.exe', script: 'bin.mjs', cmdPath: 't3.cmd', home: 'home' };

function launch(timeout?: number) {
  const child = fakeChild();
  spawnMock.mockReset().mockImplementation((command: string) => command === 'taskkill' ? killer : child);
  const result = createRunT3(paths, timeout)(['thread', 'list']);
  return { child, result };
}

async function finish(child: ReturnType<typeof fakeChild>, code: number | null) {
  child.stdout.end();
  child.stderr.end();
  await Promise.all([once(child.stdout, 'end'), once(child.stderr, 'end')]);
  child.emit('close', code);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('decodifica UTF-8 de vários bytes mesmo quando o caractere chega partido entre blocos', async () => {
  const { child, result } = launch();
  for (const byte of Buffer.from('café — ⚔️ ação')) child.stdout.write(Buffer.from([byte]));
  for (const byte of Buffer.from('erro — é')) child.stderr.write(Buffer.from([byte]));
  await finish(child, 0);
  expect(await result).toEqual({ code: 0, stdout: 'café — ⚔️ ação', stderr: 'erro — é' });
});

it('roda o CLI sem shell e com a janela escondida', async () => {
  const { child, result } = launch();
  await finish(child, 0);
  await result;
  const [command, args, options] = spawnMock.mock.calls[0];
  expect(command).toBe('t3.exe');
  expect(args).toEqual(['bin.mjs', 'thread', 'list']);
  expect(options).toMatchObject({ windowsHide: true });
  expect(options.shell).toBeUndefined();
});

it('no timeout devolve code 1 mesmo que o processo saia com 0, e mata a árvore no Windows sem shell', async () => {
  vi.useFakeTimers();
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    const { child, result } = launch(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(child.kill).toHaveBeenCalledOnce();
    expect(spawnMock).toHaveBeenCalledWith('taskkill', ['/PID', '4242', '/T', '/F'], expect.objectContaining({ windowsHide: true }));
    expect(spawnMock.mock.calls.every(([, , options]) => options?.shell === undefined)).toBe(true);
    child.emit('close', 0);
    expect(await result).toEqual({ code: 1, stdout: '', stderr: 'O T3 Code não respondeu a tempo.' });
  } finally { Object.defineProperty(process, 'platform', platform); }
});

it('se os canais herdados nunca fecham, abandona-os após a graça e resolve com code 1', async () => {
  vi.useFakeTimers();
  const { child, result } = launch(1000);
  child.stdout.write('parcial');
  await vi.advanceTimersByTimeAsync(1000);
  let settled = false;
  void result.then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(499);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toEqual({ code: 1, stdout: 'parcial', stderr: 'O T3 Code não respondeu a tempo.' });
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it('limita stdout e stderr a 2 MiB e marca o truncamento', async () => {
  const { child, result } = launch();
  const mib = 'a'.repeat(1024 * 1024);
  for (let i = 0; i < 3; i++) child.stdout.write(mib);
  child.stderr.write('b'.repeat(MAX_CLI_OUTPUT + 10));
  await finish(child, 0);
  const output = await result;
  expect(MAX_CLI_OUTPUT).toBe(2 * 1024 * 1024);
  expect(Buffer.byteLength(output.stdout)).toBe(MAX_CLI_OUTPUT);
  expect(Buffer.byteLength(output.stderr)).toBe(MAX_CLI_OUTPUT);
  expect(output.truncated).toBe(true);
});

it('não marca truncamento quando a saída cabe no limite', async () => {
  const { child, result } = launch();
  child.stdout.write('ok');
  await finish(child, 3);
  expect(await result).toEqual({ code: 3, stdout: 'ok', stderr: '' });
});

it('uma falha ao iniciar o processo resolve com code 1 e a mensagem do erro', async () => {
  const { child, result } = launch();
  child.emit('error', new Error('ENOENT'));
  expect(await result).toMatchObject({ code: 1, stderr: expect.stringContaining('ENOENT') });
});
