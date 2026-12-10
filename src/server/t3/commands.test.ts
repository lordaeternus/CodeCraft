import { expect, it, vi } from 'vitest';
import { dispatchCommand, requestRpc, wsUrl, type CommandDeps, type SocketLike, type T3Command } from './commands';

const origin = 'http://127.0.0.1:3773';
const success = '{"_tag":"Exit","requestId":"1","exit":{"_tag":"Success","value":{"sequence":373666}}}';
const businessError = '{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"OrchestrationV2DispatchCommandError","commandType":"thread.stop","message":"No orchestration projection exists for thread nao-existe-123."}}]}}';
const defect = String.raw`{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Die","defect":"Missing key\n  at [\"commandId\"]"}]}}`;
const pong = '{"_tag":"Pong"}';
const command = { type: 'thread.stop', threadId: 'fake-thread', reason: 'Parado pelo CodeCraft' } satisfies T3Command;

function setup(status = 200, body = '{"ticket":"a+b"}') {
  const socket = {
    send: vi.fn(), close: vi.fn(), onopen: null, onmessage: null, onerror: null, onclose: null,
  } as SocketLike & { send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
  const deps = {
    fetcher: vi.fn<CommandDeps['fetcher']>().mockResolvedValue({ status, text: async () => body }),
    openSocket: vi.fn(() => socket),
    newId: () => 'fake-id',
    timeoutMs: 1000,
  };
  return { socket, deps };
}

it('encodes the ticket in the WebSocket URL', () => {
  expect(wsUrl(origin, 'a+b')).toBe('ws://127.0.0.1:3773/ws?wsTicket=a%2Bb&orchestrationProtocol=2');
});

/** Envia um quadro pelo socket dublê do requestRpc e devolve o resultado; sem quadro válido, a conexão cai. */
async function exitOf(frame: unknown) {
  const { deps, socket } = setup();
  const result = requestRpc(origin, 'fake-token', 'server.getConfig', {}, deps);
  await Promise.resolve();
  await Promise.resolve();
  socket.onopen?.(null);
  socket.onmessage?.({ data: frame });
  socket.onclose?.(null);
  return result;
}
const dropped = { ok: false, failure: 'offline', message: 'A conexão com o T3 Code caiu.' };

it('parses all three exit frames from the contract', async () => {
  expect(await exitOf(success)).toEqual({ ok: true, value: { sequence: 373666 } });
  expect(await exitOf(businessError)).toEqual({ ok: false, failure: 'rejected', message: 'No orchestration projection exists for thread nao-existe-123.' });
  expect(await exitOf(defect)).toEqual({ ok: false, failure: 'rejected', message: ['Missing key', '  at ["commandId"]'].join(String.fromCharCode(10)) });
});

it.each([pong, 'not JSON', { _tag: 'Exit' }, null, success.replace('"1"', '"2"')])('ignores unrelated or unreadable frame %#', async (frame) => {
  expect(await exitOf(frame)).toEqual(dropped);
});

it('falls back on a generic reason and truncates long rejection messages', async () => {
  expect(await exitOf('{"_tag":"Exit","requestId":"1","exit":{"cause":[{"error":{"message":3}}]}}'))
    .toEqual({ ok: false, failure: 'rejected', message: 'O T3 Code recusou o comando.' });
  expect(await exitOf(businessError.replace('No orchestration projection exists for thread nao-existe-123.', 'x'.repeat(301))))
    .toEqual({ ok: false, failure: 'rejected', message: 'x'.repeat(300) });
});

it.each<T3Command>([command,
  { type: 'runtime-request.respond', threadId: 'fake-thread', requestId: 'request', answers: { 'Qual cor?': 'Azul', Opções: ['A', 'B'] } },
  { type: 'thread.settle', threadId: 'fake-thread' },
])('dispatches %o once, ignores unknown frames and closes on success', async (input) => {
  const { deps, socket } = setup();
  const result = dispatchCommand(origin, 'fake-token', input, deps);
  await Promise.resolve();
  await Promise.resolve();
  expect(deps.fetcher).toHaveBeenCalledExactlyOnceWith(`${origin}/api/auth/websocket-ticket/rpc`, {
    method: 'POST', headers: { Authorization: 'Bearer fake-token', 'x-t3-orchestration-protocol': '2' }, signal: expect.any(AbortSignal),
  });
  expect(deps.openSocket).toHaveBeenCalledExactlyOnceWith(wsUrl(origin, 'a+b'));
  socket.onopen?.(null);
  socket.onopen?.(null);
  expect(socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({
    _tag: 'Request', id: '1', tag: 'orchestration.dispatchCommand', payload: { ...input, commandId: 'guarnicao:fake-id' }, headers: [],
  }));
  socket.onmessage?.({ data: pong });
  expect(socket.close).not.toHaveBeenCalled();
  socket.onmessage?.({ data: success });
  socket.onclose?.(null);
  expect(await result).toEqual({ ok: true });
  expect(socket.close).toHaveBeenCalledTimes(1);
});

it.each([[401, '', 'unauthorized'], [500, '', 'rejected'], [200, 'not JSON', 'rejected'], [200, '{"ticket":5}', 'rejected']])('rejects a bad ticket response (%i, %s) without opening a socket', async (status, body, failure) => {
  const { deps } = setup(status, body);
  expect(await dispatchCommand(origin, 'fake-token', command, deps)).toMatchObject({ ok: false, failure });
  expect(deps.openSocket).not.toHaveBeenCalled();
});

it('maps network errors to offline', async () => {
  const { deps } = setup();
  deps.fetcher.mockRejectedValue(new Error('fake network error'));
  expect(await dispatchCommand(origin, 'fake-token', command, deps)).toEqual({ ok: false, failure: 'offline', message: 'O T3 Code está fechado.' });
  expect(deps.openSocket).not.toHaveBeenCalled();
});

it.each(['onclose', 'onerror'] as const)('maps early %s to offline', async (event) => {
  const { deps, socket } = setup();
  const result = dispatchCommand(origin, 'fake-token', command, deps);
  await Promise.resolve();
  await Promise.resolve();
  expect(socket[event]).not.toBeNull();
  socket[event]?.(null);
  expect(await result).toEqual({ ok: false, failure: 'offline', message: 'A conexão com o T3 Code caiu.' });
});

it('times out and closes the socket if no exit arrives', async () => {
  const { deps, socket } = setup();
  expect(await dispatchCommand(origin, 'fake-token', command, { ...deps, timeoutMs: 20 }))
    .toEqual({ ok: false, failure: 'timeout', message: 'O T3 Code não respondeu a tempo.' });
  expect(socket.close).toHaveBeenCalledTimes(1);
});
