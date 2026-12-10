import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunnerLogEvent, RunnerProcessView } from '../shared/types';
import { localPreviewHref } from './runnerView';

// O demo guarda estado no módulo: cada teste começa com um módulo novo.
async function load() {
  vi.resetModules();
  return import('./demo');
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Forja na demonstração', () => {
  it('lista scripts de exemplo; o do T3 Code aparece só para consulta e projetos sem package.json avisam', async () => {
    const demo = await load();
    const first = demo.demoRunnerScripts('demo-p0');
    expect(first.scripts.map(script => script.name)).toEqual(['dev', 'test', 'build', 'typecheck', 'lint', 'Compilar']);
    expect(first.scripts.filter(script => script.source === 't3')).toHaveLength(1);
    expect(demo.demoRunnerScripts('demo-p1').scripts.every(script => script.source === 'package.json')).toBe(true);
    expect(demo.demoRunnerScripts('demo-p5')).toMatchObject({ scripts: [], warning: expect.stringContaining('package.json') });
    expect(demo.demoRunnerScripts('qualquer')).toMatchObject({ scripts: [] });
  });

  it('traz um dev rodando com preview local válido, um test que falhou com pilha e um build ok', async () => {
    const demo = await load();
    const { processes } = demo.demoRunnerList();
    const byName = (name: string) => processes.find(process => process.scriptName === name) as RunnerProcessView;
    expect(byName('dev')).toMatchObject({ status: 'running', previewUrls: ['http://localhost:5173/'] });
    expect(localPreviewHref(byName('dev').previewUrls[0])).not.toBeNull();
    expect(byName('test')).toMatchObject({ status: 'failed', exitCode: 1 });
    expect(byName('build')).toMatchObject({ status: 'exited', exitCode: 0 });
    // Mais novo primeiro.
    expect(processes.map(process => process.scriptName)).toEqual(['dev', 'test', 'build']);
    const testLog = demo.demoRunnerLogs(byName('test').runId)!;
    expect(testLog.lines.some(line => line.includes('AssertionError'))).toBe(true);
    expect(testLog.lines.some(line => /^\s+❯ .*:\d+:\d+/.test(line))).toBe(true);
    expect(demo.demoRunnerLogs('nao-existe')).toBeNull();
  });

  it('iniciar um script cria o processo; test falha e build termina bem depois de alguns segundos', async () => {
    const demo = await load();
    const events: RunnerProcessView[] = [];
    const stop = demo.connectDemoRunnerStream({ onProcess: process => events.push(process), onLog: () => {}, onOpen: () => {} });
    const started = demo.demoRunnerStart('demo-p0', 'test', null);
    expect(started).toMatchObject({ ok: true, data: { status: 'running', scriptName: 'test', projectId: 'demo-p0' } });
    const runId = started.ok ? started.data.runId : '';
    await vi.advanceTimersByTimeAsync(2600);
    expect(events.filter(event => event.runId === runId).at(-1)).toMatchObject({ status: 'failed', exitCode: 1 });
    expect(demo.demoRunnerLogs(runId)!.lines.some(line => line.includes('AssertionError'))).toBe(true);
    const build = demo.demoRunnerStart('demo-p1', 'build', 'thread-1');
    expect(build).toMatchObject({ ok: true, data: { threadId: 'thread-1' } });
    await vi.advanceTimersByTimeAsync(2600);
    expect(events.at(-1)).toMatchObject({ scriptName: 'build', status: 'exited', exitCode: 0 });
    stop();
  });

  it('recusa script que não existe, projeto sem scripts e o 7º processo ao mesmo tempo', async () => {
    const demo = await load();
    expect(demo.demoRunnerStart('demo-p0', 'rm-rf', null)).toMatchObject({ ok: false, status: 400 });
    expect(demo.demoRunnerStart('demo-p5', 'dev', null)).toMatchObject({ ok: false, status: 400 });
    // O dev de exemplo já roda: mais 5 chegam a 6.
    for (let index = 0; index < 5; index++) expect(demo.demoRunnerStart('demo-p0', 'dev', null).ok).toBe(true);
    expect(demo.demoRunnerStart('demo-p0', 'dev', null)).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('6') });
  });

  it('parar deixa o processo como parado, sem código de saída', async () => {
    const demo = await load();
    expect(demo.demoRunnerStop('demo-run-dev')).toEqual({ ok: true, data: null });
    demo.demoRunnerList();
    expect(demo.demoRunnerLogs('demo-run-dev')!.process).toMatchObject({ status: 'stopped', exitCode: null });
    expect(demo.demoRunnerStop('nao-existe')).toEqual({ ok: true, data: null });
  });

  it('o fluxo entrega o estado atual (do mais antigo ao mais novo) e uma linha nova de HMR a cada 1,5 s no dev rodando', async () => {
    const demo = await load();
    const seen: string[] = [];
    const logs: RunnerLogEvent[] = [];
    const onOpen = vi.fn();
    const stop = demo.connectDemoRunnerStream({ onProcess: process => seen.push(process.scriptName), onLog: event => logs.push(event), onOpen });
    expect(seen).toEqual(['build', 'test', 'dev']);
    expect(onOpen).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3100);
    expect(logs).toHaveLength(2);
    expect(logs.every(event => event.runId === 'demo-run-dev' && event.line.startsWith('[vite] hmr update'))).toBe(true);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(logs).toHaveLength(2);
  });

  it('a verificação roda typecheck, test e build da missão em sequência e todos passam', async () => {
    const demo = await load();
    const events: RunnerProcessView[] = [];
    const stop = demo.connectDemoRunnerStream({ onProcess: process => events.push(process), onLog: () => {}, onOpen: () => {} });
    const done = demo.demoRunnerVerify('demo-1-0');
    await vi.advanceTimersByTimeAsync(4000);
    const result = await done;
    expect(result).toMatchObject({ ok: true, data: { ok: true } });
    if (!result.ok) throw new Error('verificação falhou');
    expect(result.data.results.map(({ scriptName, status }) => [scriptName, status])).toEqual([['typecheck', 'exited'], ['test', 'exited'], ['build', 'exited']]);
    expect(result.data.runIds).toHaveLength(3);
    expect(events.filter(event => event.threadId === 'demo-1-0' && event.status === 'running').map(event => event.scriptName)).toEqual(['typecheck', 'test', 'build']);
    stop();
  });
});
