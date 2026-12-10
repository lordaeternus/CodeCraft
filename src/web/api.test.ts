import { afterEach, describe, expect, it, vi } from 'vitest';

async function setup(...responses: Response[]) {
  vi.resetModules();
  vi.stubGlobal('location', { search: '' });
  const fetch = vi.fn();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetch);
  const { post } = await import('./api');
  return { post, fetch };
}
const boot = (token: string) => Response.json({ token });
const forbidden = () => Response.json({ error: 'Sem permissão.' }, { status: 403 });

afterEach(() => vi.unstubAllGlobals());

describe('post', () => {
  it('renova o boot em 403 e repete a mesma ação com o novo token', async () => {
    const { post, fetch } = await setup(boot('old'), forbidden(), boot('new'), new Response(), new Response());
    const body = { threadId: 'demo', text: 'Olá' };
    expect(await post('/api/message', body)).toEqual({ ok: true });
    expect(await post('/api/message', body)).toEqual({ ok: true });
    expect(fetch.mock.calls.map(([path, options]) => [path, options.headers?.['x-guarnicao-token'], options.body])).toEqual([
      ['/api/boot', undefined, undefined], ['/api/message', 'old', JSON.stringify(body)],
      ['/api/boot', undefined, undefined], ['/api/message', 'new', JSON.stringify(body)],
      ['/api/message', 'new', JSON.stringify(body)],
    ]);
  });

  it('não repete um segundo 403 nem renova em outro erro HTTP', async () => {
    const { post, fetch } = await setup(boot('old'), forbidden(), boot('new'), forbidden(),
      Response.json({ error: 'Falhou.' }, { status: 500 }));
    expect(await post('/api/stop', {})).toEqual({ ok: false, error: 'Sem permissão.' });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(await post('/api/stop', {})).toEqual({ ok: false, error: 'Falhou.' });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('não acessa a rede em demonstração', async () => {
    const { post, fetch } = await setup();
    vi.stubGlobal('location', { search: '?demo=1' });
    expect(await post('/api/message', {})).toEqual({ ok: true });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('uploadAttachment e post com corpo que não é JSON', () => {
  const file = () => new File(['conteúdo'], 'nota.txt', { type: 'text/plain' });

  it('preserva o status 429 quando o corpo não é JSON', async () => {
    vi.resetModules();
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(boot('t'))
      .mockResolvedValueOnce(new Response('<html>Muitas requisições</html>', { status: 429 })));
    const { uploadAttachment } = await import('./api');
    expect(await uploadAttachment('thread', file())).toEqual({
      ok: false, error: 'Não foi possível enviar o anexo.', status: 429,
    });
  });

  it('usa a mensagem do servidor quando o corpo é JSON e devolve o anexo no sucesso', async () => {
    vi.resetModules();
    vi.stubGlobal('location', { search: '' });
    const attachment = { type: 'file', id: 'a1', name: 'nota.txt', mimeType: 'text/plain', sizeBytes: 8 };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(boot('t'))
      .mockResolvedValueOnce(Response.json({ error: 'Cheio.' }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ ok: true, attachment })));
    const { uploadAttachment } = await import('./api');
    expect(await uploadAttachment('thread', file())).toEqual({ ok: false, error: 'Cheio.', status: 429 });
    expect(await uploadAttachment('thread', file())).toEqual({ ok: true, attachment });
  });

  it('200 sem JSON no envio de anexo vira erro, sem exceção; em /api/missions vira threadId nulo', async () => {
    vi.resetModules();
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(boot('t'))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 })));
    const { post, uploadAttachment } = await import('./api');
    expect(await uploadAttachment('thread', file())).toMatchObject({ ok: false, status: 200 });
    expect(await post('/api/missions', {})).toEqual({ ok: true, threadId: null });
  });

  it('post devolve o erro padrão num 429 com corpo que não é JSON', async () => {
    const { post } = await setup(boot('t'), new Response('Too Many Requests', { status: 429 }));
    expect(await post('/api/message', {})).toEqual({ ok: false, error: 'Não foi possível concluir a ação no CodeCraft.' });
  });
});

describe('refreshSquads', () => {
  it('descarta a resposta antiga quando outra consulta mais nova já foi pedida', async () => {
    vi.resetModules();
    vi.stubGlobal('location', { search: '' });
    const resolvers: Array<(response: Response) => void> = [];
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { resolvers.push(resolve); })));
    const { refreshSquads } = await import('./api');
    const { store } = await import('./store');
    const reply = (campaigns: unknown[]) => Response.json({ ok: true, recipes: [], campaigns });
    const older = refreshSquads();
    const newer = refreshSquads();
    resolvers[1](reply([{ id: 'novo' }]));
    await newer;
    expect(store.get().world.campaigns).toEqual([{ id: 'novo' }]);
    resolvers[0](reply([{ id: 'antigo' }]));
    await older;
    expect(store.get().world.campaigns).toEqual([{ id: 'novo' }]);
  });
});

describe('connectEvents', () => {
  class FakeEventSource {
    static readonly CLOSED = 2;
    static instances: FakeEventSource[] = [];
    readyState = 1;
    onerror: (() => void) | null = null;
    onopen: (() => void) | null = null;
    closed = false;
    private readonly handlers = new Map<string, (event: { data: string }) => void>();
    constructor(readonly url: string) { FakeEventSource.instances.push(this); }
    addEventListener(name: string, handler: (event: { data: string }) => void) { this.handlers.set(name, handler); }
    close() { this.closed = true; this.readyState = FakeEventSource.CLOSED; }
    emit(name: string, data: string) { this.handlers.get(name)?.({ data }); }
  }

  async function connect() {
    vi.resetModules();
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    const listeners = new Map<string, () => void>();
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('window', {
      addEventListener: (name: string, listener: () => void) => { listeners.set(name, listener); },
      removeEventListener: (name: string) => { listeners.delete(name); },
    });
    const { connectEvents } = await import('./api');
    const { store } = await import('./store');
    const onWorld = vi.fn();
    const stop = connectEvents(onWorld);
    return { onWorld, stop, store, listeners };
  }
  afterEach(() => vi.useRealTimers());

  it('ignora mensagem com JSON inválido e entrega a válida', async () => {
    const { onWorld } = await connect();
    const [source] = FakeEventSource.instances;
    source.emit('world', '{truncado');
    expect(onWorld).not.toHaveBeenCalled();
    source.emit('world', JSON.stringify({ projects: [] }));
    expect(onWorld).toHaveBeenCalledWith({ projects: [] });
  });

  it('reabre com espera crescente (1s, 2s, 4s…) até 10 s quando o navegador desiste', async () => {
    const { store } = await connect();
    const fail = () => {
      const source = FakeEventSource.instances.at(-1)!;
      source.readyState = FakeEventSource.CLOSED;
      source.onerror?.();
    };
    fail();
    expect(store.get().connected).toBe(false);
    expect(FakeEventSource.instances).toHaveLength(1);
    vi.advanceTimersByTime(999);
    expect(FakeEventSource.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(2);
    fail();
    vi.advanceTimersByTime(1999);
    expect(FakeEventSource.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(3);
    for (const wait of [4000, 8000, 10_000, 10_000]) {
      fail();
      vi.advanceTimersByTime(wait - 1);
      const before = FakeEventSource.instances.length;
      vi.advanceTimersByTime(1);
      expect(FakeEventSource.instances).toHaveLength(before + 1);
    }
  });

  it('não reabre à mão enquanto o navegador ainda está reconectando sozinho', async () => {
    await connect();
    const [source] = FakeEventSource.instances;
    source.readyState = 0;
    source.onerror?.();
    vi.advanceTimersByTime(30_000);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('fecha no pagehide e não reconecta mais', async () => {
    const { listeners } = await connect();
    const [source] = FakeEventSource.instances;
    source.readyState = FakeEventSource.CLOSED;
    source.onerror?.();
    listeners.get('pagehide')!();
    expect(source.closed).toBe(true);
    vi.advanceTimersByTime(30_000);
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});
