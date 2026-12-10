import { useRef, useSyncExternalStore } from 'react';
import type { RunnerLogEvent, RunnerProcessView } from '../shared/types';
import { connectRunnerStream, fetchRunnerList, fetchRunnerLogs, startRunnerScript, stopRunnerProcess } from './api';
import { deliverChatDraft } from './chatDraft';
import {
  applyRunnerLogs, applyRunnerProcess, buildErrorBlock, chooseErrorTarget, defaultRunId, emptyRunnerState, mergeResync, openChatThreads, replaceRunnerLog,
  runningProjectIds, sameIdList, type RunnerState,
} from './runnerView';
import { store, toast } from './store';

/**
 * Estado ao vivo da Forja (processos e linhas de log). Fica separado do `store` do app de propósito:
 * um servidor de desenvolvimento pode escrever dezenas de linhas por segundo e isso não pode redesenhar o HUD inteiro.
 * Só o que o resto do app precisa (aberto, altura, selecionado, projetos com script rodando) vive no `store`.
 */
let state: RunnerState = emptyRunnerState;
const listeners = new Set<() => void>();

export const runnerState = {
  get: (): RunnerState => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

/** Assina só uma fatia do estado da Forja. Devolve a mesma referência enquanto a fatia for igual. */
export function useRunnerSelector<T>(selector: (state: RunnerState) => T, equals: (a: T, b: T) => boolean = Object.is): T {
  const last = useRef<{ state: RunnerState; selector: unknown; value: T } | null>(null);
  return useSyncExternalStore(runnerState.subscribe, () => {
    const current = state;
    const cached = last.current;
    if (cached && cached.state === current && cached.selector === selector) return cached.value;
    const value = selector(current);
    const stable = cached && equals(cached.value, value) ? cached.value : value;
    last.current = { state: current, selector, value: stable };
    return stable;
  });
}

const hasRunning = (current: RunnerState): boolean => Object.values(current.processes).some(({ status }) => status === 'running');

/** Processo mostrado no drawer: o escolhido pelo usuário, se ainda existir; senão o mais recente. */
export function effectiveRunId(current: RunnerState = state, selected: string | null = store.get().runnerSelectedRunId): string | null {
  return selected && current.processes[selected] ? selected : defaultRunId(Object.values(current.processes));
}

// ---- Conexão com o fluxo (SSE) ----

let stopStream: (() => void) | null = null;
/** Abrindo a conexão agora: quem conecta (ex.: o demo) pode entregar processos na hora, e isso não pode abrir outra conexão. */
let connecting = false;
/** Quem precisa acompanhar processos que ainda nem existem (ex.: a verificação real do boletim) segura a conexão enquanto espera. */
let holds = 0;
/** Linhas recebidas pelo fluxo enquanto o histórico do processo é recarregado; depois entram sem repetir. */
const resync = new Map<string, string[]>();
let queue: RunnerLogEvent[] = [];
let flushHandle: number | undefined;
let flushTimer: ReturnType<typeof setTimeout> | undefined;
const MAX_QUEUE = 4000;

function setState(next: RunnerState): void {
  if (next === state) return;
  state = next;
  const running = runningProjectIds(Object.values(state.processes));
  if (!sameIdList(running, store.get().runnerRunningProjects)) store.set({ runnerRunningProjects: running }, false);
  for (const listener of listeners) listener();
  syncStream();
}

function flushLogs(): void {
  if (flushHandle !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(flushHandle);
  if (flushTimer !== undefined) clearTimeout(flushTimer);
  flushHandle = undefined;
  flushTimer = undefined;
  const batch = queue;
  queue = [];
  const direct: RunnerLogEvent[] = [];
  for (const event of batch) {
    const buffer = resync.get(event.runId);
    if (buffer) buffer.push(event.line);
    else direct.push(event);
  }
  if (direct.length > 0) setState(applyRunnerLogs(state, direct));
}

/** Agrupa as linhas do fluxo: uma atualização por quadro (ou a cada 250 ms com a aba escondida, onde o navegador pausa os quadros). */
function enqueueLog(event: RunnerLogEvent): void {
  queue.push(event);
  if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE / 2);
  if (flushHandle !== undefined || flushTimer !== undefined) return;
  if (typeof requestAnimationFrame === 'function') flushHandle = requestAnimationFrame(flushLogs);
  flushTimer = setTimeout(flushLogs, 250);
}

function markStale(): void {
  const logs = { ...state.logs };
  let changed = false;
  for (const [runId, log] of Object.entries(logs)) {
    if (log.loaded && state.processes[runId]?.status === 'running') { logs[runId] = { ...log, loaded: false }; changed = true; }
  }
  if (changed) setState({ ...state, logs });
}

function onStreamOpen(): void {
  // O servidor pode ter pulado linhas (cliente lento) ou fechado a conexão: o log do que está na tela é recarregado.
  markStale();
  const runId = effectiveRunId();
  if (runId && store.get().runnerOpen) void loadRunnerLogs(runId);
}

/** A conexão só existe enquanto o drawer está aberto ou há processo rodando: sem nenhum dos dois, nada fica aberto à toa. */
export function syncStream(): void {
  if (connecting) return;
  const wanted = store.get().runnerOpen || hasRunning(state) || holds > 0;
  if (wanted && !stopStream) {
    connecting = true;
    try {
      stopStream = connectRunnerStream({
        onProcess: process => setState(applyRunnerProcess(state, process)),
        onLog: enqueueLog,
        onOpen: onStreamOpen,
      });
    } finally {
      connecting = false;
    }
    // O que chegou durante a abertura pode ter mudado a necessidade da conexão.
    syncStream();
  } else if (!wanted && stopStream) {
    stopStream();
    stopStream = null;
    flushLogs();
  }
}

/** Mantém o fluxo aberto até a função devolvida ser chamada (pode ser chamada mais de uma vez). */
export function holdRunnerStream(): () => void {
  let released = false;
  holds++;
  syncStream();
  return () => {
    if (released) return;
    released = true;
    holds--;
    syncStream();
  };
}

// ---- Histórico ----

/** Carrega o histórico completo de um processo (até 1000 linhas) e o junta com o que o fluxo entregou nesse meio-tempo. */
export async function loadRunnerLogs(runId: string): Promise<void> {
  if (resync.has(runId)) return;
  resync.set(runId, []);
  try {
    const { process, lines } = await fetchRunnerLogs(runId);
    // Linhas ainda na fila do quadro entram no buffer AGORA; se ficassem para depois, seriam aplicadas de novo no fim do log.
    flushLogs();
    const received = resync.get(runId) ?? [];
    resync.delete(runId);
    setState(replaceRunnerLog(applyRunnerProcess(state, process), runId, mergeResync(lines, received)));
  } catch {
    // Sem o histórico, ficam as linhas que o fluxo já trouxe; a próxima seleção tenta de novo.
    flushLogs();
    const received = resync.get(runId) ?? [];
    resync.delete(runId);
    if (received.length > 0) setState(applyRunnerLogs(state, received.map(line => ({ runId, line }))));
  }
}

/** Garante o histórico do processo mostrado (uma vez por processo, e de novo depois de uma reconexão). */
export function ensureRunnerLogs(runId: string | null): void {
  if (runId && state.processes[runId] && state.logs[runId]?.loaded !== true) void loadRunnerLogs(runId);
}

// ---- Ações ----

/** Roda um script e abre o drawer nele. Devolve `false` (com aviso na tela) se o servidor recusou. */
export async function runScript(input: { projectId: string; scriptName: string; threadId?: string | null }): Promise<boolean> {
  const result = await startRunnerScript(input);
  if (!result.ok) {
    toast(result.error, 'erro');
    return false;
  }
  setState(applyRunnerProcess(state, result.data));
  store.set({ runnerOpen: true, runnerSelectedRunId: result.data.runId });
  return true;
}

export async function stopScript(runId: string): Promise<void> {
  const result = await stopRunnerProcess(runId);
  if (!result.ok) toast(result.error, 'erro');
}

/**
 * "🩺 Enviar erro para a IA": monta o bloco com o fim do log e o coloca no rascunho da conversa (a do processo ou uma aberta do mesmo projeto),
 * sem enviar. Sem conversa, abre a Nova missão no projeto com o título e o bloco prontos.
 */
export function sendErrorToAi(runId: string): void {
  const process = state.processes[runId];
  if (!process) return;
  const block = buildErrorBlock(process, state.logs[runId]?.lines ?? []);
  const { world, selection, splitThreadId } = store.get();
  const target = chooseErrorTarget(process, openChatThreads({ selectionId: selection?.kind === 'hero' ? selection.id : null, splitThreadId, world }));
  if (target.kind === 'mission') {
    store.set({ selection: { kind: 'mission', projectId: target.projectId, draftTitle: target.draftTitle, draftText: block } });
    return;
  }
  const delivery = deliverChatDraft(target.threadId, block);
  if (!delivery.ok) {
    toast('O rascunho dessa conversa já está cheio. Envie ou apague o texto e tente de novo.', 'erro');
    return;
  }
  if (!delivery.opened) store.set({ selection: { kind: 'hero', id: target.threadId } });
  toast('Trecho do log colocado no rascunho da conversa. Revise e envie quando quiser.');
}

export function toggleRunner(): void {
  store.set({ runnerOpen: !store.get().runnerOpen });
}

export function openRunner(runId?: string): void {
  store.set(runId ? { runnerOpen: true, runnerSelectedRunId: runId } : { runnerOpen: true });
}

/** Processos conhecidos agora (lista inicial do servidor); os mais novos vêm primeiro na resposta, por isso entram na ordem inversa. */
export function ingestProcesses(processes: readonly RunnerProcessView[]): void {
  let next = state;
  for (const process of [...processes].reverse()) next = applyRunnerProcess(next, process);
  setState(next);
}

let started = false;
/** Liga a Forja ao app: carrega a lista de processos uma vez e acompanha o drawer para abrir/fechar a conexão. */
export function initRunner(): void {
  if (started) return;
  started = true;
  let open = store.get().runnerOpen;
  store.subscribe(() => {
    const now = store.get().runnerOpen;
    if (now === open) return;
    open = now;
    syncStream();
  });
  void fetchRunnerList().then(({ processes }) => ingestProcesses(processes)).catch(() => {});
  syncStream();
}

/** Só para testes: volta ao estado inicial e derruba a conexão. */
export function resetRunnerForTests(): void {
  stopStream?.();
  stopStream = null;
  state = emptyRunnerState;
  holds = 0;
  queue = [];
  resync.clear();
  started = false;
  if (flushHandle !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(flushHandle);
  if (flushTimer !== undefined) clearTimeout(flushTimer);
  flushHandle = undefined;
  flushTimer = undefined;
}
