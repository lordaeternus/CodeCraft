import { afterEach, describe, expect, it, vi } from 'vitest';

const boot = () => Response.json({ token: 'tok' });

async function setup(search: string, ...responses: Response[]) {
  vi.resetModules();
  vi.stubGlobal('location', { search, origin: 'http://127.0.0.1:4317' });
  const fetch = vi.fn();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetch);
  const api = await import('./api');
  return { api, fetch };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('cliente da Forja', () => {
  const process = { runId: 'r1', projectId: 'p1', scriptName: 'dev', status: 'running' };

  it('start manda só projeto, script e (se houver) a missão, com o token, e devolve o processo', async () => {
    const { api, fetch } = await setup('', boot(), Response.json({ ok: true, process }));
    expect(await api.startRunnerScript({ projectId: 'p1', scriptName: 'dev', threadId: 't1' })).toEqual({ ok: true, data: process });
    const [path, options] = fetch.mock.calls[1];
    expect(path).toBe('/api/runner/start');
    expect(options.method).toBe('POST');
    expect(options.headers['x-guarnicao-token']).toBe('tok');
    expect(JSON.parse(options.body)).toEqual({ projectId: 'p1', scriptName: 'dev', threadId: 't1' });
  });

  it('sem missão, o corpo não leva threadId', async () => {
    const { api, fetch } = await setup('', boot(), Response.json({ ok: true, process }));
    await api.startRunnerScript({ projectId: 'p1', scriptName: 'dev', threadId: null });
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ projectId: 'p1', scriptName: 'dev' });
  });

  it('erros do servidor (limite de 6, sem npm) chegam com mensagem e status', async () => {
    const { api } = await setup('', boot(), Response.json({ error: 'Já há 6 scripts rodando.' }, { status: 409 }), Response.json({ error: 'npm não encontrado.' }, { status: 503 }),
      new Response('<html>erro</html>', { status: 502 }));
    expect(await api.startRunnerScript({ projectId: 'p', scriptName: 'a' })).toEqual({ ok: false, status: 409, error: 'Já há 6 scripts rodando.' });
    expect(await api.startRunnerScript({ projectId: 'p', scriptName: 'a' })).toEqual({ ok: false, status: 503, error: 'npm não encontrado.' });
    expect(await api.startRunnerScript({ projectId: 'p', scriptName: 'a' })).toEqual({ ok: false, status: 502, error: 'Não foi possível concluir a ação no CodeCraft.' });
  });

  it('falha de rede vira erro, nunca exceção', async () => {
    const { api, fetch } = await setup('', boot());
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await api.stopRunnerProcess('r1')).toMatchObject({ ok: false, status: 0 });
  });

  it('stop manda o runId', async () => {
    const { api, fetch } = await setup('', boot(), Response.json({ ok: true }));
    expect(await api.stopRunnerProcess('r1')).toEqual({ ok: true, data: null });
    expect(fetch.mock.calls[1][0]).toBe('/api/runner/stop');
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ runId: 'r1' });
  });

  it('verify devolve o resultado e tolera resposta incompleta; 409 vira erro', async () => {
    const result = { ok: false, runIds: ['a'], results: [{ scriptName: 'test', runId: 'a', status: 'failed', exitCode: 1 }] };
    const { api, fetch } = await setup('', boot(), Response.json(result), Response.json({}), Response.json({ error: 'Já há uma verificação rodando nesta pasta.' }, { status: 409 }));
    expect(await api.verifyRunner('t1')).toEqual({ ok: true, data: result });
    expect(fetch.mock.calls[1][0]).toBe('/api/runner/verify');
    expect(await api.verifyRunner('t1')).toEqual({ ok: true, data: { ok: false, runIds: [], results: [] } });
    expect(await api.verifyRunner('t1')).toEqual({ ok: false, status: 409, error: 'Já há uma verificação rodando nesta pasta.' });
  });

  it('as consultas usam os caminhos e parâmetros certos', async () => {
    const { api, fetch } = await setup('', Response.json({ ok: true, scripts: [] }), Response.json({ ok: true, processes: [] }), Response.json({ ok: true, process, lines: [] }));
    await api.fetchRunnerScripts('p 1', 't/2');
    await api.fetchRunnerList();
    await api.fetchRunnerLogs('r&1');
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/api/runner/scripts?projectId=p%201&threadId=t%2F2', '/api/runner/list', '/api/runner/logs?runId=r%261']);
  });

  it('na demonstração nada vai à rede', async () => {
    const { api, fetch } = await setup('?demo=1');
    expect(await api.fetchRunnerScripts('demo-p0')).toMatchObject({ ok: true, packageManager: 'npm' });
    expect((await api.fetchRunnerList()).processes.length).toBeGreaterThan(0);
    await expect(api.fetchRunnerLogs('nao-existe')).rejects.toMatchObject({ status: 404 });
    expect(await api.startRunnerScript({ projectId: 'demo-p0', scriptName: 'build' })).toMatchObject({ ok: true });
    expect(await api.stopRunnerProcess('demo-run-dev')).toEqual({ ok: true, data: null });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('fluxo SSE da Forja', () => {
  class FakeSource {
    static CLOSED = 2;
    static instances: FakeSource[] = [];
    readyState = 1;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    listeners = new Map<string, (event: { data: string }) => void>();
    constructor(readonly url: string) { FakeSource.instances.push(this); }
    addEventListener(name: string, listener: (event: { data: string }) => void) { this.listeners.set(name, listener); }
    close() { this.closed = true; }
    emit(name: string, data: string) { this.listeners.get(name)?.({ data }); }
  }

  async function connect() {
    FakeSource.instances = [];
    const { api } = await setup('');
    const pagehide: Array<() => void> = [];
    vi.stubGlobal('EventSource', FakeSource);
    vi.stubGlobal('window', { addEventListener: (_: string, listener: () => void) => pagehide.push(listener), removeEventListener: vi.fn() });
    const handlers = { onProcess: vi.fn(), onLog: vi.fn(), onOpen: vi.fn() };
    const stop = api.connectRunnerStream(handlers);
    return { handlers, stop, pagehide, source: () => FakeSource.instances.at(-1)! };
  }

  it('abre /api/runner/stream e entrega processos, linhas e a abertura', async () => {
    const { handlers, source } = await connect();
    expect(source().url).toBe('/api/runner/stream');
    source().onopen?.();
    expect(handlers.onOpen).toHaveBeenCalledTimes(1);
    source().emit('runner', JSON.stringify({ runId: 'r1', status: 'running', scriptName: 'dev' }));
    source().emit('log', JSON.stringify({ runId: 'r1', line: 'pronto' }));
    expect(handlers.onProcess).toHaveBeenCalledWith({ runId: 'r1', status: 'running', scriptName: 'dev' });
    expect(handlers.onLog).toHaveBeenCalledWith({ runId: 'r1', line: 'pronto' });
  });

  it('mensagens truncadas ou fora do formato são ignoradas', async () => {
    const { handlers, source } = await connect();
    for (const bad of ['{"runId":', 'null', '{"runId":1}', '[]']) { source().emit('runner', bad); source().emit('log', bad); }
    source().emit('log', JSON.stringify({ runId: 'r1' }));
    expect(handlers.onProcess).not.toHaveBeenCalled();
    expect(handlers.onLog).not.toHaveBeenCalled();
  });

  it('reabre com espera crescente quando o navegador desiste (ex.: 429) e zera a espera ao reconectar', async () => {
    vi.useFakeTimers();
    const { source } = await connect();
    const failClosed = () => { const current = source(); current.readyState = FakeSource.CLOSED; current.onerror?.(); };
    failClosed();
    expect(FakeSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSource.instances).toHaveLength(2);
    failClosed();
    await vi.advanceTimersByTimeAsync(1999);
    expect(FakeSource.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSource.instances).toHaveLength(3);
    source().onopen?.();
    failClosed();
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSource.instances).toHaveLength(4);
  });

  it('em CONNECTING deixa o navegador tentar sozinho', async () => {
    vi.useFakeTimers();
    const { source } = await connect();
    source().readyState = 0;
    source().onerror?.();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeSource.instances).toHaveLength(1);
  });

  it('parar (ou fechar a página) encerra a conexão e cancela a reabertura pendente', async () => {
    vi.useFakeTimers();
    const { source, stop, pagehide } = await connect();
    const first = source();
    first.readyState = FakeSource.CLOSED;
    first.onerror?.();
    stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeSource.instances).toHaveLength(1);
    expect(first.closed).toBe(true);
    expect(pagehide).toHaveLength(1);
    pagehide[0]();
  });
});
