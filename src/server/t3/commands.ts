import type { Answers } from '../../shared/types';

export type T3Command =
  | { type: 'thread.stop'; threadId: string; reason?: string }
  | { type: 'runtime-request.respond'; threadId: string; requestId: string; answers: Answers }
  | { type: 'thread.settle'; threadId: string }
  | { type: 'thread.model-selection.set'; threadId: string; modelSelection: { instanceId: string; model: string; options: { id: string; value: unknown }[] } };

export type CommandFailure = 'offline' | 'unauthorized' | 'rejected' | 'timeout';
type RpcFailure = { ok: false; failure: CommandFailure; message: string };
export type CommandResult = { ok: true } | RpcFailure;
type RpcResult = { ok: true; value: unknown } | RpcFailure;

/** O mínimo de um WebSocket que este módulo usa (o WebSocket global do Node 24 serve). */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
}
export interface CommandDeps {
  fetcher: (url: string, init: { method: 'POST'; headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;
  openSocket: (url: string) => SocketLike;
  newId: () => string;
  timeoutMs: number;
}

export function wsUrl(origin: string, ticket: string): string {
  return `${origin.replace(/^http/, 'ws')}/ws?wsTicket=${encodeURIComponent(ticket)}&orchestrationProtocol=2`;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

/** Lê um quadro recebido. Devolve null se não for a resposta do pedido "1". */
function parseRpcExit(frame: unknown): RpcResult | null {
  if (typeof frame !== 'string') return null;
  let json: unknown;
  try { json = JSON.parse(frame); } catch { return null; }
  const response = record(json);
  if (response?._tag !== 'Exit' || response.requestId !== '1') return null;
  const exit = record(response.exit);
  if (exit?._tag === 'Success') return { ok: true, value: exit.value };
  const cause = exit?.cause;
  const first = Array.isArray(cause) ? record(cause[0]) : undefined;
  const message = [record(first?.error)?.message, first?.defect]
    .find((value): value is string => typeof value === 'string' && value.trim() !== '')
    ?? 'O T3 Code recusou o comando.';
  return { ok: false, failure: 'rejected', message: message.slice(0, 300) };
}

const ticketRejected: RpcFailure = { ok: false, failure: 'rejected', message: 'O T3 Code não aceitou a conexão de comandos.' };
const disconnected: RpcFailure = { ok: false, failure: 'offline', message: 'A conexão com o T3 Code caiu.' };

export async function requestRpc(
  origin: string, token: string, tag: string,
  payload: Record<string, unknown> | (() => Record<string, unknown>),
  deps?: Partial<Omit<CommandDeps, 'newId'>>,
): Promise<RpcResult> {
  const {
    fetcher = fetch,
    openSocket = (url: string) => new WebSocket(url) as SocketLike,
    timeoutMs = 10000,
  } = deps ?? {};

  let text: string;
  try {
    const response = await fetcher(`${origin}/api/auth/websocket-ticket/rpc`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'x-t3-orchestration-protocol': '2' },
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 401) return { ok: false, failure: 'unauthorized', message: 'O CodeCraft perdeu a permissão no T3 Code. Tente de novo.' };
    if (response.status !== 200) return ticketRejected;
    text = await response.text();
  } catch { return { ok: false, failure: 'offline', message: 'O T3 Code está fechado.' }; }

  let ticket: unknown;
  try { ticket = record(JSON.parse(text))?.ticket; } catch { return ticketRejected; }
  if (typeof ticket !== 'string') return ticketRejected;

  let socket: SocketLike;
  try { socket = openSocket(wsUrl(origin, ticket)); } catch { return disconnected; }

  return new Promise((resolve) => {
    let done = false;
    let sent = false;
    const finish = (result: RpcResult, close: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (close) {
        try { socket.close(); } catch { /* already disconnected */ }
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, failure: 'timeout', message: 'O T3 Code não respondeu a tempo.' }, true), timeoutMs);
    socket.onopen = () => {
      if (done || sent) return;
      sent = true;
      try {
        socket.send(JSON.stringify({ _tag: 'Request', id: '1', tag, payload: typeof payload === 'function' ? payload() : payload, headers: [] }));
      } catch { finish(disconnected, true); }
    };
    socket.onmessage = (ev) => {
      const result = parseRpcExit(ev.data);
      if (result !== null) finish(result, true);
    };
    socket.onclose = () => finish(disconnected, false);
    socket.onerror = () => finish(disconnected, true);
  });
}

export async function dispatchCommand(origin: string, token: string, command: T3Command, deps?: Partial<CommandDeps>): Promise<CommandResult> {
  const newId = deps?.newId ?? (() => crypto.randomUUID());
  const result = await requestRpc(origin, token, 'orchestration.dispatchCommand',
    () => ({ ...command, commandId: 'guarnicao:' + newId() }), deps);
  return result.ok ? { ok: true } : result;
}
