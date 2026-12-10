import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildNpmLaunch, classifyScriptKind, createRunner, discoverProjectScripts, isValidScriptName, killProcessTree,
  MAX_LINE_CHARS, resolveRunnerTarget, RunnerError, stripAnsi, type RunnerEvent, type RunnerOptions, type RunnerTarget,
} from './runner';
import type { T3Shell } from './t3/api';

interface FakeChild extends EventEmitter {
  pid: number | undefined;
  stdout: EventEmitter & { destroy: () => void };
  stderr: EventEmitter & { destroy: () => void };
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  kill: ReturnType<typeof vi.fn>;
}

let nextPid = 4000;
function fakeChild(pid: number | undefined = nextPid++): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = pid;
  child.stdout = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  child.stderr = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  child.exitCode = null;
  child.signalCode = null;
  child.kill = vi.fn(() => true);
  return child;
}
const out = (child: FakeChild, text: string | Buffer) => child.stdout.emit('data', typeof text === 'string' ? Buffer.from(text) : text);
const err = (child: FakeChild, text: string | Buffer) => child.stderr.emit('data', typeof text === 'string' ? Buffer.from(text) : text);
const close = (child: FakeChild, code: number | null = 0) => child.emit('close', code, null);

let base: string;
beforeEach(() => { base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-'))); });
afterEach(() => rmSync(base, { recursive: true, force: true }));

function project(scripts: Record<string, unknown>, files: string[] = []): string {
  const dir = mkdtempSync(path.join(base, 'proj-'));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'ficticio', scripts }));
  for (const file of files) writeFileSync(path.join(dir, file), '');
  return dir;
}

const targetOf = (cwd: string, extra: Partial<RunnerTarget> = {}): RunnerTarget => ({
  projectId: 'p1', projectTitle: 'Projeto de teste', cwd, branch: 'ramo-x', threadId: null, t3Scripts: [], ...extra,
});

/** Executor com processos falsos; plataforma POSIX fixa para o teste não depender de onde roda. */
function setup(scripts: Record<string, unknown> = { dev: 'vite', test: 'vitest run' }, options: RunnerOptions = {}) {
  const children: FakeChild[] = [];
  const spawnProcess = vi.fn((_command: string, _args: string[], _options: unknown) => {
    const child = fakeChild();
    children.push(child);
    return child as unknown as ChildProcess;
  });
  const killTree = vi.fn((child: ChildProcess) => { close(child as unknown as FakeChild, null); });
  const runner = createRunner({ spawnProcess, killTree, platform: 'linux', ...options });
  const cwd = realpathSync(project(scripts));
  return { runner, spawnProcess, killTree, children, cwd, target: targetOf(cwd) };
}

describe('nomes e classificação', () => {
  it('aceita só nomes seguros', () => {
    for (const name of ['dev', 'test:unit', 'build.prod', 'a_b-c', 'x1']) expect(isValidScriptName(name), name).toBe(true);
    for (const name of ['', '-x', '--help', 'test && calc', 'a b', 'a;b', '$(x)', '__proto__', 'a|b', 'a`b', 7, null, undefined, 'x'.repeat(101)]) {
      expect(isValidScriptName(name), String(name)).toBe(false);
    }
  });

  it('classifica o tipo pelo começo do nome', () => {
    expect(['dev', 'start', 'serve', 'dev:server', 'test', 'test:watch', 'build', 'typecheck', 'tsc', 'lint', 'lint:fix', 'assets', 'shot']
      .map(classifyScriptKind)).toEqual(['dev', 'dev', 'dev', 'dev', 'test', 'test', 'build', 'typecheck', 'typecheck', 'lint', 'lint', 'other', 'other']);
  });

  it('remove ANSI e caracteres de controle', () => {
    expect(stripAnsi('\u001B[32mverde\u001B[0m \u001B]8;;http://x\u0007link\u001B]8;;\u0007 ok\u0000\u0007')).toBe('verde link ok');
  });
});

describe('discoverProjectScripts', () => {
  it('lista os scripts do package.json com tipo, origem e prévia do comando', async () => {
    const cwd = project({ dev: 'vite', test: 'vitest run', typecheck: 'tsc --noEmit', build: 'x'.repeat(500), assets: 'node a.mjs' });
    const found = await discoverProjectScripts(cwd);
    expect(found.cwd).toBe(realpathSync(cwd));
    expect(found.packageManager).toBe('npm');
    expect(found.warning).toBeUndefined();
    expect(found.scripts.map(({ id, name, kind, source }) => [id, name, kind, source])).toEqual([
      ['npm:dev', 'dev', 'dev', 'package.json'], ['npm:test', 'test', 'test', 'package.json'],
      ['npm:typecheck', 'typecheck', 'typecheck', 'package.json'], ['npm:build', 'build', 'build', 'package.json'],
      ['npm:assets', 'assets', 'other', 'package.json'],
    ]);
    expect(found.scripts[0].commandPreview).toBe('vite');
    expect(found.scripts[3].commandPreview).toHaveLength(200);
    expect(found.scripts[3].commandPreview.endsWith('…')).toBe(true);
  });

  it.each([
    [['pnpm-lock.yaml'], 'pnpm'], [['yarn.lock'], 'yarn'], [['bun.lock'], 'bun'], [['bun.lockb'], 'bun'],
    [['yarn.lock', 'pnpm-lock.yaml'], 'pnpm'], [['package-lock.json'], 'npm'], [[], 'npm'],
  ] as const)('detecta o gerenciador com %j → %s', async (files, expected) => {
    expect((await discoverProjectScripts(project({ dev: 'x' }, [...files]))).packageManager).toBe(expected);
  });

  it('lista os scripts do T3 Code só como informação (source t3), sem duplicar ids', async () => {
    const found = await discoverProjectScripts(project({ test: 'vitest' }), [
      { id: 'setup', name: 'Preparar', command: 'npm ci' }, { id: 'setup', name: 'Repetido', command: 'x' },
      { name: 'sem id', command: 'y' }, { id: 'sem-nome', command: 'z' },
    ]);
    expect(found.scripts.map(({ id, source }) => [id, source])).toEqual([['npm:test', 'package.json'], ['t3:setup', 't3']]);
    expect(found.scripts[1]).toMatchObject({ name: 'Preparar', commandPreview: 'npm ci', kind: 'other' });
  });

  it('ignora nomes inválidos, valores que não são texto e limita a 40', async () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`s${index}`, 'node -v']));
    const found = await discoverProjectScripts(project({ ...many, 'a b': 'x', '-x': 'y', 'ok': 7, 'x && y': 'z' }));
    expect(found.scripts).toHaveLength(40);
    expect(found.scripts.every(script => /^s\d+$/.test(script.name))).toBe(true);
    const mixed = await discoverProjectScripts(project({ 'a b': 'x', '-x': 'y', ok: 7, good: 'node -v' }));
    expect(mixed.scripts.map(script => script.name)).toEqual(['good']);
  });

  it('o limite de 40 vale para a soma com os scripts do T3 Code', async () => {
    const many = Object.fromEntries(Array.from({ length: 39 }, (_, index) => [`s${index}`, 'node -v']));
    const found = await discoverProjectScripts(project(many), [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
    expect(found.scripts).toHaveLength(40);
    expect(found.scripts.at(-1)?.id).toBe('t3:a');
  });

  it('JSON inválido, sem package.json, grande demais ou sem "scripts" nunca lança: lista vazia com aviso', async () => {
    const broken = mkdtempSync(path.join(base, 'p-'));
    writeFileSync(path.join(broken, 'package.json'), '{ isso não é json');
    expect(await discoverProjectScripts(broken)).toMatchObject({ scripts: [], warning: 'O package.json não é um JSON válido.' });
    const empty = mkdtempSync(path.join(base, 'p-'));
    expect(await discoverProjectScripts(empty)).toMatchObject({ scripts: [], warning: 'Esta pasta não tem package.json.' });
    const huge = mkdtempSync(path.join(base, 'p-'));
    writeFileSync(path.join(huge, 'package.json'), JSON.stringify({ scripts: { dev: 'x' }, lixo: 'y'.repeat(1024 * 1024) }));
    expect(await discoverProjectScripts(huge)).toMatchObject({ scripts: [], warning: 'O package.json passou de 1 MiB e foi ignorado.' });
    const none = mkdtempSync(path.join(base, 'p-'));
    writeFileSync(path.join(none, 'package.json'), JSON.stringify({ name: 'x', scripts: ['dev'] }));
    expect(await discoverProjectScripts(none)).toMatchObject({ scripts: [] });
    expect(await discoverProjectScripts(path.join(base, 'sumiu'))).toMatchObject({ scripts: [], warning: 'A pasta não existe mais.' });
  });

  it('ignora um package.json que é atalho para fora da pasta', async () => {
    const outside = path.join(base, 'fora.json');
    writeFileSync(outside, JSON.stringify({ scripts: { perigo: 'node -v' } }));
    const dir = mkdtempSync(path.join(base, 'p-'));
    try { symlinkSync(outside, path.join(dir, 'package.json'), 'file'); } catch { return; /* sem permissão para atalhos neste sistema */ }
    expect(await discoverProjectScripts(dir)).toMatchObject({
      scripts: [], warning: 'O package.json aponta para fora da pasta e foi ignorado.',
    });
  });
});

describe('buildNpmLaunch', () => {
  it('no Windows usa node + npm-cli.js, sem shell; sem o arquivo, recusa', () => {
    const execPath = 'C:\\Program Files\\nodejs\\node.exe';
    const launch = buildNpmLaunch('test', { platform: 'win32', execPath, fileExists: () => true });
    expect(launch).toEqual({
      command: execPath, detached: false,
      args: ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js', 'run', 'test'],
    });
    expect(buildNpmLaunch('test', { platform: 'win32', execPath, fileExists: () => false })).toBeNull();
  });

  it('no POSIX roda o npm em grupo próprio de processos', () => {
    expect(buildNpmLaunch('dev', { platform: 'linux', execPath: '/usr/bin/node', fileExists: () => false }))
      .toEqual({ command: 'npm', args: ['run', 'dev'], detached: true });
  });
});

describe('startScript', () => {
  it('monta o comando sem shell, com os argumentos exatos, e devolve a visão do processo', async () => {
    const { runner, spawnProcess, cwd, target } = setup();
    const view = await runner.startScript({ ...target, threadId: 't1' }, 'dev');
    expect(spawnProcess).toHaveBeenCalledExactlyOnceWith('npm', ['run', 'dev'], {
      cwd, shell: false, windowsHide: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(view).toMatchObject({
      projectId: 'p1', projectTitle: 'Projeto de teste', cwd, branch: 'ramo-x', threadId: 't1', scriptId: 'npm:dev',
      scriptName: 'dev', status: 'running', exitCode: null, endedAt: null, previewUrls: [], lineCount: 0,
    });
    expect(view.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(runner.list()).toEqual([view]);
  });

  it('no Windows o comando é o Node com o npm-cli.js (nunca cmd, nunca shell)', async () => {
    const { runner, spawnProcess, cwd, target } = setup({ test: 'vitest' }, {
      platform: 'win32', execPath: 'C:\\n\\node.exe', fileExists: () => true,
    });
    await runner.startScript(target, 'test');
    expect(spawnProcess).toHaveBeenCalledExactlyOnceWith('C:\\n\\node.exe', ['C:\\n\\node_modules\\npm\\bin\\npm-cli.js', 'run', 'test'], {
      cwd, shell: false, windowsHide: true, detached: false, stdio: ['ignore', 'pipe', 'pipe'],
    });
  });

  it('sem o npm-cli.js no Windows recusa com erro claro e não cria processo', async () => {
    const { runner, spawnProcess, target } = setup({ test: 'vitest' }, { platform: 'win32', execPath: 'C:\\n\\node.exe', fileExists: () => false });
    await expect(runner.startScript(target, 'test')).rejects.toMatchObject({ status: 503, message: expect.stringContaining('npm') });
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(runner.list()).toEqual([]);
  });

  it('recusa script não declarado, herdado do protótipo ou com injeção, sem criar processo', async () => {
    const { runner, spawnProcess, target } = setup({ test: 'vitest run' });
    const bad: unknown[] = ['naoexiste', '__proto__', 'toString', 'constructor', 'hasOwnProperty', 'test && calc', 'test; calc',
      '-x', '--prefix=/tmp', '', 'a b', 'Test', 7, null, undefined, { name: 'test' }, ['test']];
    for (const name of bad) {
      await expect(runner.startScript(target, name), String(name)).rejects.toSatisfy(
        (cause: unknown) => cause instanceof RunnerError && cause.status === 400,
      );
    }
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(runner.list()).toEqual([]);
  });

  it('script herdado do protótipo é recusado mesmo que o package.json tenha "__proto__" como texto', async () => {
    const cwd = mkdtempSync(path.join(base, 'p-'));
    writeFileSync(path.join(cwd, 'package.json'), '{"scripts":{"__proto__":"calc","ok":"node -v"}}');
    const spawnProcess = vi.fn(() => fakeChild() as unknown as ChildProcess);
    const runner = createRunner({ spawnProcess, platform: 'linux' });
    await expect(runner.startScript(targetOf(cwd), '__proto__')).rejects.toMatchObject({ status: 400 });
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('script do T3 Code (t3:) aparece na lista mas não executa', async () => {
    const { runner, spawnProcess, cwd } = setup();
    const target = targetOf(cwd, { t3Scripts: [{ id: 'setup', name: 'Preparar', command: 'npm ci' }] });
    expect((await discoverProjectScripts(cwd, target.t3Scripts)).scripts.some(script => script.id === 't3:setup')).toBe(true);
    for (const name of ['t3:setup', 'Preparar']) {
      await expect(runner.startScript(target, name)).rejects.toMatchObject({ status: 400 });
    }
    await expect(runner.startScript(target, 't3:setup')).rejects.toMatchObject({ message: expect.stringContaining('T3 Code') });
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('lê o package.json de novo a cada início: um script removido deixa de rodar', async () => {
    const { runner, target, cwd } = setup({ dev: 'vite' });
    await runner.startScript(target, 'dev');
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: {} }));
    await expect(runner.startScript(target, 'dev')).rejects.toMatchObject({ status: 400 });
  });

  it('falha síncrona do spawn vira erro 500 sem deixar processo na lista; erro assíncrono vira "failed"', async () => {
    const { target, cwd } = setup();
    const throwing = createRunner({ spawnProcess: () => { throw new Error('boom'); }, platform: 'linux' });
    await expect(throwing.startScript(target, 'dev')).rejects.toMatchObject({ status: 500 });
    expect(throwing.list()).toEqual([]);
    const missing = fakeChild();
    missing.pid = undefined;
    const runner = createRunner({ spawnProcess: () => missing as unknown as ChildProcess, platform: 'linux' });
    const view = await runner.startScript(targetOf(cwd), 'dev');
    missing.emit('error', new Error('spawn npm ENOENT'));
    const logs = runner.logs(view.runId)!;
    expect(logs.process).toMatchObject({ status: 'failed', exitCode: null });
    expect(logs.process.endedAt).not.toBeNull();
    expect(logs.lines).toEqual(['Não consegui iniciar o script: spawn npm ENOENT']);
  });

  it('um erro depois de o processo nascer não o encerra', async () => {
    const { runner, target, children } = setup();
    const view = await runner.startScript(target, 'dev');
    children[0].emit('error', new Error('falha ao enviar'));
    expect(runner.logs(view.runId)!.process.status).toBe('running');
  });

  it('recusa o 7º processo rodando (409) e libera vaga quando um termina', async () => {
    const { runner, spawnProcess, children, target } = setup({ dev: 'vite' });
    for (let index = 0; index < 6; index++) await runner.startScript(target, 'dev');
    await expect(runner.startScript(target, 'dev')).rejects.toSatisfy(
      (cause: unknown) => cause instanceof RunnerError && cause.status === 409 && /6 scripts/.test(cause.message),
    );
    expect(spawnProcess).toHaveBeenCalledTimes(6);
    close(children[2], 0);
    await runner.startScript(target, 'dev');
    expect(spawnProcess).toHaveBeenCalledTimes(7);
  });

  it('respeita um limite personalizado', async () => {
    const { runner, target } = setup({ dev: 'vite' }, { maxProcesses: 1 });
    await runner.startScript(target, 'dev');
    await expect(runner.startScript(target, 'dev')).rejects.toMatchObject({ status: 409 });
  });
});

describe('logs', () => {
  it('junta pedaços de linha entre blocos, em stdout e stderr separadamente', async () => {
    const { runner, target, children } = setup();
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], 'primeira li');
    err(children[0], 'erro: ');
    out(children[0], 'nha\nsegunda\r\nter');
    err(children[0], 'x\n');
    out(children[0], 'ceira');
    expect(runner.logs(runId)!.lines).toEqual(['primeira linha', 'segunda', 'erro: x']);
    close(children[0], 0);
    const { lines, process } = runner.logs(runId)!;
    expect(lines).toEqual(['primeira linha', 'segunda', 'erro: x', 'terceira']);
    expect(process.lineCount).toBe(4);
  });

  it('decodifica UTF-8 partido entre blocos sem criar caracteres quebrados', async () => {
    const { runner, target, children } = setup();
    const { runId } = await runner.startScript(target, 'dev');
    const bytes = Buffer.from('ação ✓ 🚀\n');
    for (let index = 0; index < bytes.length; index++) out(children[0], bytes.subarray(index, index + 1));
    expect(runner.logs(runId)!.lines).toEqual(['ação ✓ 🚀']);
  });

  it('remove ANSI, trata "\\r" de barras de progresso e guarda linhas vazias', async () => {
    const { runner, target, children } = setup();
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], '\u001B[32m✔\u001B[39m pronto\n10%\r50%\r100%\n\n\u001B[1Kfim\n');
    expect(runner.logs(runId)!.lines).toEqual(['✔ pronto', '100%', '', 'fim']);
  });

  it('um código ANSI partido entre blocos também sai limpo', async () => {
    const { runner, target, children } = setup();
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], 'a\u001B[3');
    out(children[0], '1mb\u001B[0m\n');
    expect(runner.logs(runId)!.lines).toEqual(['ab']);
  });

  it('guarda só as últimas 1.000 linhas, mas lineCount conta tudo o que chegou', async () => {
    const { runner, target, children } = setup();
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], Array.from({ length: 1500 }, (_, index) => `linha ${index + 1}`).join('\n') + '\n');
    const { lines, process } = runner.logs(runId)!;
    expect(lines).toHaveLength(1000);
    expect(lines[0]).toBe('linha 501');
    expect(lines.at(-1)).toBe('linha 1500');
    expect(process.lineCount).toBe(1500);
  });

  it('respeita um limite de linhas personalizado', async () => {
    const { runner, target, children } = setup({ dev: 'x' }, { maxLines: 3 });
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], '1\n2\n3\n4\n5\n');
    expect(runner.logs(runId)!.lines).toEqual(['3', '4', '5']);
  });

  it('corta cada linha em 4 KB, mesmo sem quebra de linha, e segue normal na próxima', async () => {
    const { runner, target, children } = setup();
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], 'x'.repeat(10_000) + '\n');
    out(children[0], 'y'.repeat(9_000));
    out(children[0], 'y'.repeat(9_000));
    out(children[0], 'resto da linha gigante\nnormal\n');
    const { lines, process } = runner.logs(runId)!;
    expect(lines).toHaveLength(3);
    expect(lines[0]).toHaveLength(MAX_LINE_CHARS);
    expect(lines[0].endsWith('…')).toBe(true);
    expect(lines[1]).toHaveLength(MAX_LINE_CHARS);
    expect(lines[1].startsWith('yyyy')).toBe(true);
    expect(lines[2]).toBe('normal');
    expect(process.lineCount).toBe(3);
  });

  it('detecta URLs locais, sem repetir e com no máximo 4', async () => {
    const { runner, target, children } = setup();
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], '  Local: http://localhost:5173/\n  de novo http://localhost:5173/ e http://127.0.0.1:3000/x.\n');
    expect(runner.logs(runId)!.process.previewUrls).toEqual(['http://localhost:5173/', 'http://127.0.0.1:3000/x']);
    out(children[0], 'http://localhost:5173/\nhttp://localhost:5173\n');
    err(children[0], 'http://[::1]:8080/a\nhttps://localhost:9000\nhttp://localhost:9001\nhttp://localhost:9002\n');
    const urls = runner.logs(runId)!.process.previewUrls;
    expect(urls).toHaveLength(4);
    expect(urls).toEqual(['http://localhost:5173/', 'http://127.0.0.1:3000/x', 'http://localhost:5173', 'http://[::1]:8080/a']);
    out(children[0], 'http://example.com:80/ e http://localhost/semporta e http://localhost:1/\n');
    expect(runner.logs(runId)!.process.previewUrls).toHaveLength(4);
  });

  it('não aceita URLs de outros hosts nem sem porta', async () => {
    const { runner, target, children } = setup();
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], 'http://example.com:3000/ http://localhost/ http://localhost:1/\n');
    expect(runner.logs(runId)!.process.previewUrls).toEqual([]);
  });

  it('logs de um processo desconhecido devolve null e as cópias não alteram o estado', async () => {
    const { runner, target, children } = setup();
    expect(runner.logs('nao-existe')).toBeNull();
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], 'a\n');
    const copy = runner.logs(runId)!;
    copy.lines.push('lixo');
    copy.process.previewUrls.push('http://localhost:1234');
    expect(runner.logs(runId)!.lines).toEqual(['a']);
    expect(runner.logs(runId)!.process.previewUrls).toEqual([]);
  });
});

describe('ciclo de vida', () => {
  it('código 0 vira "exited", código diferente vira "failed", e o fim fica registrado', async () => {
    let tick = 0;
    const { runner, target, children } = setup({ dev: 'x' }, { now: () => new Date(Date.UTC(2026, 11, 6, 12, 0, tick++)) });
    const ok = await runner.startScript(target, 'dev');
    const bad = await runner.startScript(target, 'dev');
    close(children[0], 0);
    close(children[1], 2);
    expect(runner.logs(ok.runId)!.process).toMatchObject({ status: 'exited', exitCode: 0, startedAt: '2026-12-06T12:00:00.000Z', endedAt: '2026-12-06T12:00:02.000Z' });
    expect(runner.logs(bad.runId)!.process).toMatchObject({ status: 'failed', exitCode: 2 });
  });

  it('termina por "exit" mesmo se o "close" demorar (netos segurando os canais)', async () => {
    vi.useFakeTimers();
    try {
      const { runner, target, children } = setup();
      const { runId } = await runner.startScript(target, 'dev');
      out(children[0], 'sobrou');
      children[0].emit('exit', 0, null);
      expect(runner.logs(runId)!.process.status).toBe('running');
      vi.advanceTimersByTime(1000);
      expect(runner.logs(runId)!.process).toMatchObject({ status: 'exited', exitCode: 0 });
      expect(runner.logs(runId)!.lines).toEqual(['sobrou']);
      expect(children[0].stdout.destroy).toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('stopProcess mata a árvore e marca "stopped"; parar de novo não faz nada', async () => {
    const { runner, target, killTree, children } = setup();
    const { runId } = await runner.startScript(target, 'dev');
    const stopped = await runner.stopProcess(runId);
    expect(killTree).toHaveBeenCalledExactlyOnceWith(children[0]);
    expect(stopped).toMatchObject({ runId, status: 'stopped', exitCode: null });
    expect(stopped.endedAt).not.toBeNull();
    await runner.stopProcess(runId);
    expect(killTree).toHaveBeenCalledTimes(1);
    await expect(runner.stopProcess('nao-existe')).rejects.toMatchObject({ status: 404 });
  });

  it('se o processo não sumir a tempo, encerra o registro mesmo assim', async () => {
    const { runner, target } = setup({ dev: 'x' }, { killTree: () => {}, stopTimeoutMs: 20 });
    const { runId } = await runner.startScript(target, 'dev');
    expect(await runner.stopProcess(runId)).toMatchObject({ status: 'stopped', exitCode: null });
  });

  it('se o encerramento do processo falhar, ainda assim marca "stopped" depois do tempo limite', async () => {
    const { runner, target } = setup({ dev: 'x' }, { killTree: () => { throw new Error('sem permissão'); }, stopTimeoutMs: 20 });
    const { runId } = await runner.startScript(target, 'dev');
    expect((await runner.stopProcess(runId)).status).toBe('stopped');
  });

  it('stopAll para todos os que rodam e deixa os que já terminaram como estavam', async () => {
    const { runner, target, killTree, children } = setup({ dev: 'x' });
    const first = await runner.startScript(target, 'dev');
    await runner.startScript(target, 'dev');
    await runner.startScript(target, 'dev');
    close(children[0], 0);
    await runner.stopAll();
    expect(killTree).toHaveBeenCalledTimes(2);
    expect(runner.list().map(item => item.status).sort()).toEqual(['exited', 'stopped', 'stopped']);
    expect(runner.logs(first.runId)!.process.status).toBe('exited');
    await expect(runner.stopAll()).resolves.toBeUndefined();
  });

  it('mantém só os processos encerrados mais recentes na lista, do mais novo para o mais antigo', async () => {
    const { runner, target, children } = setup({ dev: 'x' }, { maxFinished: 2 });
    const ids: string[] = [];
    for (let index = 0; index < 4; index++) ids.push((await runner.startScript(target, 'dev')).runId);
    const running = await runner.startScript(target, 'dev');
    for (let index = 0; index < 4; index++) close(children[index], 0);
    expect(runner.list().map(item => item.runId)).toEqual([running.runId, ids[3], ids[2]]);
    expect(runner.logs(ids[0])).toBeNull();
  });
});

describe('corridas e dados tardios', () => {
  it('um processo longo que termina depois de vários curtos é o mais recente e não some da lista', async () => {
    let tick = 0;
    const { runner, target, children } = setup({ dev: 'x' }, { maxFinished: 2, now: () => new Date(1_700_000_000_000 + tick++ * 1000) });
    const longo = await runner.startScript(target, 'dev');
    const curtos: string[] = [];
    for (let index = 0; index < 3; index++) {
      curtos.push((await runner.startScript(target, 'dev')).runId);
      close(children[index + 1], 0);
    }
    close(children[0], 0);
    expect(runner.logs(longo.runId)).not.toBeNull();
    expect(runner.list().map(item => item.runId)).toContain(longo.runId);
    expect(runner.logs(curtos[0])).toBeNull();
  });

  it('stopAll durante a leitura do package.json impede o processo de nascer', async () => {
    const { runner, target, spawnProcess } = setup({ dev: 'x' });
    const starting = runner.startScript(target, 'dev');
    await runner.stopAll();
    await expect(starting).rejects.toMatchObject({ status: 409 });
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(runner.list()).toEqual([]);
  });

  it('dados e erros que chegam depois do encerramento não mexem no registro nem geram eventos', async () => {
    const { runner, target, children } = setup({ dev: 'x' });
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], 'antes\n');
    close(children[0], 0);
    const events: RunnerEvent[] = [];
    runner.subscribe(event => events.push(event));
    out(children[0], 'depois\n');
    children[0].emit('error', new Error('tardio'));
    const { process, lines } = runner.logs(runId)!;
    expect(lines).toEqual(['antes']);
    expect(process.lineCount).toBe(1);
    expect(events).toEqual([]);
  });
});

describe('subscribe', () => {
  it('avisa início, linhas, URLs novas e fim; cancelar a inscrição para os avisos', async () => {
    const { runner, target, children } = setup();
    const events: RunnerEvent[] = [];
    const unsubscribe = runner.subscribe(event => events.push(event));
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], 'ola\nLocal http://localhost:5173/\n');
    close(children[0], 0);
    expect(events.map(event => event.type === 'log' ? `log:${event.line}` : `runner:${event.process.status}:${event.process.previewUrls.length}`)).toEqual([
      'runner:running:0', 'log:ola', 'log:Local http://localhost:5173/', 'runner:running:1', 'runner:exited:1',
    ]);
    expect(events.every(event => (event.type === 'log' ? event.runId : event.process.runId) === runId)).toBe(true);
    unsubscribe();
    const count = events.length;
    await runner.startScript(target, 'dev');
    expect(events).toHaveLength(count);
  });

  it('um ouvinte que lança não atrapalha os outros nem o processo', async () => {
    const { runner, target, children } = setup();
    const received: string[] = [];
    runner.subscribe(() => { throw new Error('defeito'); });
    runner.subscribe(event => received.push(event.type));
    const { runId } = await runner.startScript(target, 'dev');
    out(children[0], 'x\n');
    expect(received).toEqual(['runner', 'log']);
    expect(runner.logs(runId)!.lines).toEqual(['x']);
  });
});

describe('killProcessTree', () => {
  const child = (pid?: number) => ({ pid, kill: vi.fn(() => true), exitCode: null, signalCode: null });

  it('no Windows chama taskkill /PID <pid> /T /F sem shell e escondendo a janela', async () => {
    const execFile = vi.fn((_file: string, _args: readonly string[], _options: { windowsHide: boolean }, callback: (error: Error | null) => void) => { callback(null); });
    const target = child(4321);
    await killProcessTree(target, { platform: 'win32', execFile });
    expect(execFile).toHaveBeenCalledExactlyOnceWith('taskkill', ['/PID', '4321', '/T', '/F'], { windowsHide: true }, expect.any(Function));
    expect(target.kill).not.toHaveBeenCalled();
  });

  it('se o taskkill falhar, tenta matar o processo direto', async () => {
    const target = child(4321);
    await killProcessTree(target, { platform: 'win32', execFile: (_f, _a, _o, callback) => { callback(new Error('128')); } });
    expect(target.kill).toHaveBeenCalledTimes(1);
  });

  it('no POSIX manda SIGTERM ao grupo (-pid) e, se falhar, ao próprio processo', async () => {
    const killGroup = vi.fn();
    await killProcessTree(child(777), { platform: 'linux', killGroup });
    expect(killGroup).toHaveBeenCalledWith(777, 'SIGTERM');
    const target = child(778);
    await killProcessTree(target, { platform: 'linux', killGroup: () => { throw new Error('ESRCH'); } });
    expect(target.kill).toHaveBeenCalledTimes(1);
  });

  it('sem pid só tenta o kill direto', async () => {
    const target = child(undefined);
    await killProcessTree(target, { platform: 'win32', execFile: vi.fn() });
    expect(target.kill).toHaveBeenCalledTimes(1);
  });
});

describe('verify', () => {
  const all = { lint: 'eslint .', build: 'vite build', dev: 'vite', test: 'vitest run', typecheck: 'tsc --noEmit' };

  it('roda em sequência typecheck → test → build → lint, só começando o próximo quando o anterior termina', async () => {
    const { runner, spawnProcess, children, target } = setup(all);
    const verification = runner.verify(target);
    const names = () => spawnProcess.mock.calls.map(call => call[1][1]);
    await vi.waitFor(() => expect(names()).toEqual(['typecheck']));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(names()).toEqual(['typecheck']);
    close(children[0], 0);
    await vi.waitFor(() => expect(names()).toEqual(['typecheck', 'test']));
    close(children[1], 0);
    await vi.waitFor(() => expect(names()).toEqual(['typecheck', 'test', 'build']));
    close(children[2], 0);
    await vi.waitFor(() => expect(names()).toEqual(['typecheck', 'test', 'build', 'lint']));
    close(children[3], 0);
    const result = await verification;
    expect(result.ok).toBe(true);
    expect(result.runIds).toHaveLength(4);
    expect(result.runIds).toEqual(runner.list().reverse().map(item => item.runId));
    expect(result.results.map(({ scriptName, status, exitCode }) => [scriptName, status, exitCode])).toEqual([
      ['typecheck', 'exited', 0], ['test', 'exited', 0], ['build', 'exited', 0], ['lint', 'exited', 0],
    ]);
  });

  it('só roda os que existem e continua depois de uma falha para o relatório sair completo', async () => {
    const { runner, spawnProcess, children, target } = setup({ test: 'vitest run', dev: 'vite', lint: 'eslint .' });
    const verification = runner.verify(target);
    await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledTimes(1));
    close(children[0], 1);
    await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledTimes(2));
    close(children[1], 0);
    const result = await verification;
    expect(spawnProcess.mock.calls.map(call => call[1][1])).toEqual(['test', 'lint']);
    expect(result.ok).toBe(false);
    expect(result.results.map(({ scriptName, status, exitCode }) => [scriptName, status, exitCode])).toEqual([
      ['test', 'failed', 1], ['lint', 'exited', 0],
    ]);
  });

  it('recusa quando nenhum script de verificação existe', async () => {
    const { runner, spawnProcess, target } = setup({ dev: 'vite', assets: 'node a.mjs' });
    await expect(runner.verify(target)).rejects.toMatchObject({ status: 400 });
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('um script que passa do tempo máximo é encerrado e a verificação falha, mas as demais etapas rodam', async () => {
    const { runner, children, target, spawnProcess } = setup({ test: 'vitest run', lint: 'eslint .' }, { verifyTimeoutMs: 40 });
    // A segunda etapa termina sozinha logo ao nascer; só a primeira trava.
    spawnProcess.mockImplementationOnce(() => { const child = fakeChild(); children.push(child); return child as unknown as ChildProcess; });
    spawnProcess.mockImplementation(() => {
      const child = fakeChild();
      children.push(child);
      setImmediate(() => close(child, 0));
      return child as unknown as ChildProcess;
    });
    const result = await runner.verify(target);
    expect(result.ok).toBe(false);
    expect(result.results.map(item => item.status)).toEqual(['stopped', 'exited']);
    expect(runner.logs(result.runIds[0])!.lines.at(-1)).toContain('Tempo máximo');
  });

  it('não deixa duas verificações da mesma pasta ao mesmo tempo', async () => {
    const { runner, children, target } = setup({ test: 'vitest run' });
    const first = runner.verify(target);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    await expect(runner.verify(target)).rejects.toMatchObject({ status: 409 });
    close(children[0], 0);
    expect((await first).ok).toBe(true);
    const again = runner.verify(target);
    await vi.waitFor(() => expect(children).toHaveLength(2));
    close(children[1], 0);
    expect((await again).ok).toBe(true);
  });

  it('respeita o limite de processos: sem vaga, o erro 409 sobe', async () => {
    const { runner, target } = setup({ dev: 'x', test: 'vitest' }, { maxProcesses: 1 });
    await runner.startScript(target, 'dev');
    await expect(runner.verify(target)).rejects.toMatchObject({ status: 409 });
  });

  it('se uma etapa não puder mais iniciar no meio do caminho, vira falha no relatório e as seguintes continuam', async () => {
    const { runner, target, children, cwd } = setup({ typecheck: 'tsc', test: 'vitest', build: 'vite build' });
    const verification = runner.verify(target);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    // O package.json muda durante a verificação: "test" deixa de existir antes de a vez dele chegar.
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { typecheck: 'tsc', build: 'vite build' } }));
    close(children[0], 0);
    await vi.waitFor(() => expect(children).toHaveLength(2));
    close(children[1], 0);
    const result = await verification;
    expect(result.ok).toBe(false);
    expect(result.runIds).toHaveLength(2);
    expect(result.results.map(({ scriptName, runId, status }) => [scriptName, runId === null, status])).toEqual([
      ['typecheck', false, 'exited'], ['test', true, 'failed'], ['build', false, 'exited'],
    ]);
  });

  it('stopAll no meio da verificação interrompe as próximas etapas', async () => {
    const { runner, children, target } = setup(all);
    const verification = runner.verify(target);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    await runner.stopAll();
    const result = await verification;
    expect(children).toHaveLength(1);
    expect(result.ok).toBe(false);
    expect(result.results.map(item => item.status)).toEqual(['stopped']);
  });
});

describe('resolveRunnerTarget', () => {
  const baseProject = { id: 'p1', title: 'Projeto', archivedAt: null, workspaceRoot: '', scripts: [{ id: 's', name: 'S', command: 'x' }] };
  let root: string;
  let worktree: string;
  let foreign: string;
  let shell: Pick<T3Shell, 'projects' | 'threads'>;

  beforeEach(() => {
    root = path.join(base, 'projeto');
    worktree = path.join(base, 'wt', 'meu-ramo');
    foreign = path.join(base, 'wt', 'alheio');
    for (const dir of [root, worktree, foreign]) mkdirSync(dir, { recursive: true });
    const thread = (id: string, projectId: string, worktreePath: string | null, branch: string | null = null) =>
      ({ id, projectId, worktreePath, branch } as unknown as T3Shell['threads'][number]);
    shell = {
      projects: [{ ...baseProject, workspaceRoot: root }, { ...baseProject, id: 'p2', workspaceRoot: path.join(base, 'outro') }],
      threads: [thread('t1', 'p1', worktree, 'feat/x'), thread('t2', 'p2', foreign), thread('t3', 'p1', null)],
    };
  });

  it('usa a raiz do projeto, ou o worktree da conversa do mesmo projeto, e leva ramo e scripts do T3', async () => {
    expect(await resolveRunnerTarget(shell, 'p1')).toEqual({
      ok: true, target: { projectId: 'p1', projectTitle: 'Projeto', cwd: realpathSync(root), branch: null, threadId: null, t3Scripts: baseProject.scripts },
    });
    expect(await resolveRunnerTarget(shell, 'p1', 't1')).toMatchObject({
      ok: true, target: { cwd: realpathSync(worktree), branch: 'feat/x', threadId: 't1' },
    });
    expect(await resolveRunnerTarget(shell, 'p1', null)).toMatchObject({ ok: true, target: { threadId: null } });
  });

  it('projeto inexistente, arquivado ou inválido → 404', async () => {
    shell.projects[1].archivedAt = '2026-12-01T00:00:00Z';
    for (const id of ['nao-existe', 'p2', '', 42, undefined, null]) {
      expect(await resolveRunnerTarget(shell, id), String(id)).toMatchObject({ ok: false, status: 404 });
    }
    expect(await resolveRunnerTarget(null, 'p1')).toMatchObject({ ok: false, status: 404 });
  });

  it('conversa de outro projeto, desconhecida, inválida ou sem worktree → 400', async () => {
    for (const threadId of ['t2', 'nao-existe', 7, '', {}]) {
      expect(await resolveRunnerTarget(shell, 'p1', threadId), String(threadId)).toMatchObject({ ok: false, status: 400 });
    }
    expect(await resolveRunnerTarget(shell, 'p1', 't3')).toMatchObject({ ok: false, status: 400, error: expect.stringContaining('ramo isolado') });
  });

  it('pasta que sumiu: 404 para a raiz do projeto e 400 para o worktree', async () => {
    rmSync(worktree, { recursive: true, force: true });
    expect(await resolveRunnerTarget(shell, 'p1', 't1')).toMatchObject({ ok: false, status: 400 });
    rmSync(root, { recursive: true, force: true });
    expect(await resolveRunnerTarget(shell, 'p1')).toMatchObject({ ok: false, status: 404 });
  });

  it('um worktree que é arquivo, e não pasta, é recusado', async () => {
    const file = path.join(base, 'arquivo.txt');
    writeFileSync(file, 'x');
    (shell.threads[0] as { worktreePath: string }).worktreePath = file;
    expect(await resolveRunnerTarget(shell, 'p1', 't1')).toMatchObject({ ok: false, status: 400 });
  });
});

describe('processos reais (npm de verdade, em pasta temporária)', () => {
  it('roda um script inofensivo, captura a saída e a URL local, e termina com "exited"', async () => {
    const cwd = realpathSync(project({ ola: `node -e "console.log('ação http://localhost:5173/ ok'); console.error('aviso')"` }));
    const runner = createRunner();
    const { runId } = await runner.startScript(targetOf(cwd), 'ola');
    await vi.waitFor(() => expect(runner.logs(runId)!.process.status).not.toBe('running'), { timeout: 30_000, interval: 100 });
    const { process, lines } = runner.logs(runId)!;
    expect(process).toMatchObject({ status: 'exited', exitCode: 0, previewUrls: ['http://localhost:5173/'] });
    expect(lines).toContain('ação http://localhost:5173/ ok');
    expect(lines).toContain('aviso');
  }, 40_000);

  it('para um processo longo de verdade com stopProcess e deixa o registro "stopped"', async () => {
    const cwd = realpathSync(project({ longo: `node -e "console.log('no ar'); setInterval(() => {}, 1000)"` }));
    const runner = createRunner();
    try {
      const { runId } = await runner.startScript(targetOf(cwd), 'longo');
      await vi.waitFor(() => expect(runner.logs(runId)!.lines).toContain('no ar'), { timeout: 30_000, interval: 100 });
      const stopped = await runner.stopProcess(runId);
      expect(stopped.status).toBe('stopped');
      expect(stopped.endedAt).not.toBeNull();
    } finally {
      // Mesmo se uma expectativa falhar, nenhum processo real sobrevive ao teste.
      await runner.stopAll();
    }
  }, 40_000);
});
