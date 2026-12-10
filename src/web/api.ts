import { randomId } from '../shared/id';
import type { ArenaMatch, CampaignRun, ChatAttachmentRef, DeliveryMergeRequest, GithubProjectSnapshot, RepoDocFileView, RepoDocsView, RepoHealthView, RunnerLogEvent, RunnerProcessView, RunnerScriptsView, RunnerVerifyResult, SentinelsSnapshot, SquadRecipe, WorldState } from '../shared/types';
import { attachmentView } from './attachmentView';
import {
  connectDemoRunnerStream, demoArenaCancel, demoArenaPick, demoArenas, demoArenaStart, demoCommands, demoConfig, demoDelivery, demoEnergy, demoGithubPrUrl, demoGithubProject, demoModels, demoObsidian, demoRepoDocFile, demoRepoDocs, demoRepoHealth, demoRepoTodoToggle,
  demoRunnerList, demoRunnerLogs, demoRunnerScripts, demoRunnerStart, demoRunnerStop, demoRunnerVerify, demoSentinels, demoSquads, demoThread, demoThreadHistory,
} from './demo';
import { sameRepoHealth } from './repoHealthView';
import { store, toast } from './store';

export const isDemo = () => new URLSearchParams(location.search).get('demo') === '1';

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const RECONNECT_FIRST_MS = 1000;
const RECONNECT_MAX_MS = 10_000;
/** Espera da próxima tentativa de reconexão: 1s → 2s → 4s → 8s → no máximo 10s. */
export const nextReconnectDelay = (delay: number): number => Math.min(delay * 2, RECONNECT_MAX_MS);

/** Abre o fluxo de eventos e o reabre sozinho se o navegador desistir dele. Devolve a função que o encerra. */
export function connectEvents(onWorld: (world: WorldState) => void): () => void {
  let events: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = RECONNECT_FIRST_MS;
  let stopped = false;
  const open = () => {
    timer = undefined;
    const source = new EventSource('/api/events');
    events = source;
    source.onopen = () => { delay = RECONNECT_FIRST_MS; };
    source.addEventListener('world', (event: MessageEvent<string>) => {
      let world: WorldState;
      try { world = JSON.parse(event.data) as WorldState; }
      catch { return; } // Mensagem truncada ou inválida: espera a próxima em vez de derrubar o HUD.
      onWorld(world);
    });
    source.onerror = () => {
      store.set({ connected: false });
      // Enquanto estiver CONNECTING o navegador reconecta sozinho; em CLOSED ele desistiu e é preciso reabrir.
      if (stopped || source.readyState !== EventSource.CLOSED || timer !== undefined) return;
      source.close();
      timer = setTimeout(open, delay);
      delay = nextReconnectDelay(delay);
    };
  };
  const stop = () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    events?.close();
    window.removeEventListener('pagehide', stop);
  };
  window.addEventListener('pagehide', stop);
  open();
  return stop;
}

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  if (isDemo()) {
    const url = new URL(path, location.origin);
    if (url.pathname === '/api/thread') return demoThread(url.searchParams.get('id') ?? '') as T;
    if (url.pathname === '/api/thread/history') return demoThreadHistory(url.searchParams.get('id') ?? '') as T;
    if (url.pathname === '/api/delivery') return demoDelivery(url.searchParams.get('id') ?? '') as T;
    if (url.pathname === '/api/models') return demoModels as T;
    if (url.pathname === '/api/commands') return demoCommands as T;
    if (url.pathname === '/api/sentinels') return demoSentinels as T;
    if (url.pathname === '/api/squads') return demoSquads() as T;
    if (url.pathname === '/api/arenas') return { ok: true, arenas: demoArenas() } as T;
    if (url.pathname === '/api/energy') return demoEnergy as T;
    if (url.pathname === '/api/config') return demoConfig as T;
    if (url.pathname === '/api/obsidian/project') return demoObsidian(url.searchParams.get('projectId') ?? '') as T;
    if (url.pathname === '/api/docs/project') return demoRepoDocs(url.searchParams.get('projectId') ?? '') as T;
    if (url.pathname === '/api/docs/file') {
      const doc = demoRepoDocFile(url.searchParams.get('projectId') ?? '', url.searchParams.get('file') ?? '');
      if (doc) return doc as T;
      throw new HttpError(404, 'Documento não encontrado.');
    }
    if (url.pathname === '/api/repo-health') return demoRepoHealth() as T;
    if (url.pathname === '/api/github/project') return demoGithubProject(url.searchParams.get('projectId') ?? '') as T;
    if (url.pathname === '/api/workflows') return { ok: true, items: [], available: true } as T;
    if (url.pathname === '/api/runner/scripts') return demoRunnerScripts(url.searchParams.get('projectId') ?? '') as T;
    if (url.pathname === '/api/runner/list') return demoRunnerList() as T;
    if (url.pathname === '/api/runner/logs') {
      const logs = demoRunnerLogs(url.searchParams.get('runId') ?? '');
      if (logs) return logs as T;
      throw new HttpError(404, 'Processo não encontrado.');
    }
    throw new HttpError(404, 'Esta consulta não está disponível na demonstração.');
  }
  const response = await fetch(path, { mode: 'same-origin', signal });
  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null;
    throw new HttpError(response.status, typeof result?.error === 'string'
      ? result.error : `O CodeCraft retornou um erro (HTTP ${response.status}).`);
  }
  return response.json() as Promise<T>;
}

let squadsRequest = 0;
export async function refreshSquads(signal?: AbortSignal) {
  const request = ++squadsRequest;
  const data = await getJson<{ ok: boolean; recipes: SquadRecipe[]; campaigns: CampaignRun[] }>('/api/squads', signal);
  // Resposta mais antiga que outra já pedida é descartada: ela sobrescreveria dados mais novos.
  if (!signal?.aborted && request === squadsRequest) {
    const { world } = store.get();
    store.set({ world: { ...world, campaigns: data.campaigns } });
  }
  return data;
}

let sentinelRequest = 0;
export async function refreshSentinels(signal?: AbortSignal) {
  const request = ++sentinelRequest;
  const sentinels = await getJson<SentinelsSnapshot>('/api/sentinels', signal);
  if (!signal?.aborted && request === sentinelRequest) store.set({ sentinels });
  return sentinels;
}

let repoHealthRequest = 0;
export async function refreshRepoHealth(signal?: AbortSignal) {
  const request = ++repoHealthRequest;
  const { items } = await getJson<{ ok: boolean; items: Record<string, RepoHealthView> }>('/api/repo-health', signal);
  // Só vale a resposta mais recente, e só há novo desenho do mapa se algo além do horário da checagem mudou.
  if (!signal?.aborted && request === repoHealthRequest && !sameRepoHealth(store.get().repoHealth, items)) store.set({ repoHealth: items });
  return items;
}

let arenasRequest = 0;
/** Recarrega os duelos da Arena e os coloca no mundo (o servidor também os envia pelo fluxo de eventos). */
export async function refreshArenas(signal?: AbortSignal): Promise<ArenaMatch[]> {
  const request = ++arenasRequest;
  const { arenas } = await getJson<{ ok: boolean; arenas: ArenaMatch[] }>('/api/arenas', signal);
  // Resposta mais antiga que outra já pedida é descartada: ela sobrescreveria dados mais novos.
  if (!signal?.aborted && request === arenasRequest) {
    const { world } = store.get();
    store.set({ world: { ...world, arenas } });
  }
  return arenas;
}

let boot: Promise<string> | undefined;
function getToken(): Promise<string> {
  boot ??= getJson<{ token?: unknown }>('/api/boot').then(({ token }) => {
    if (typeof token !== 'string' || !token) throw new Error('Token do CodeCraft inválido.');
    return token;
  }).catch((error: unknown) => {
    boot = undefined;
    throw error;
  });
  return boot;
}

export async function uploadAttachment(threadId: string, file: File, signal?: AbortSignal):
  Promise<{ ok: true; attachment: ChatAttachmentRef } | { ok: false; error: string; status?: number }> {
  const { kind, mimeType, error } = attachmentView(file);
  if (error) return { ok: false, error };
  const fallback = 'Não foi possível enviar o anexo.';
  try {
    if (isDemo()) return { ok: true, attachment: {
      type: kind === 'image' ? 'image' : 'file', id: randomId(), name: file.name, mimeType, sizeBytes: file.size,
    } };
    const name = encodeURIComponent(file.name);
    const request = async (token: Promise<string>) => fetch(`/api/attachments?threadId=${encodeURIComponent(threadId)}`, {
      method: 'POST', mode: 'same-origin', redirect: 'error', signal, body: file,
      headers: { 'x-guarnicao-token': await token, 'x-guarnicao-name': name, 'x-guarnicao-mime': mimeType },
    });
    const token = getToken();
    let response = await request(token);
    if (response.status === 403 && !signal?.aborted) {
      if (boot === token) boot = undefined;
      response = await request(getToken());
    }
    // O corpo pode não ser JSON (ex.: 429 de um proxy): o status nunca pode se perder por isso.
    const result = await response.json().catch(() => null) as { ok?: unknown; attachment?: ChatAttachmentRef; error?: unknown } | null;
    if (response.ok && result?.ok === true && result.attachment) return { ok: true, attachment: result.attachment };
    return { ok: false, error: typeof result?.error === 'string' ? result.error : fallback, status: response.status };
  } catch {
    return { ok: false, error: fallback };
  }
}

/** `warning`: aviso não fatal de uma ação concluída (ex.: limpeza da pasta falhou). `conflicts`: arquivos em conflito de um merge recusado (HTTP 409). `url`: link do Pull Request criado. */
export type PostResult = { ok: true; threadId?: string | null; warning?: string; url?: string } | { ok: false; error: string; conflicts?: string[] };

/** Envia um POST com o token do CodeCraft; em 403 renova o token uma vez e repete. */
async function sendPost(path: string, payload: string, signal?: AbortSignal): Promise<Response> {
  const request = async (token: Promise<string>) => fetch(path, {
    method: 'POST',
    mode: 'same-origin',
    redirect: 'error',
    signal,
    headers: { 'Content-Type': 'application/json', 'x-guarnicao-token': await token },
    body: payload,
  });
  const token = getToken();
  let response = await request(token);
  if (response.status === 403 && !signal?.aborted) {
    if (boot === token) boot = undefined;
    response = await request(getToken());
  }
  return response;
}

export async function post(path: string, body: unknown): Promise<PostResult> {
  if (isDemo()) {
    toast('Demonstração: nada foi enviado.');
    return { ok: true };
  }
  const fallback = 'Não foi possível concluir a ação no CodeCraft.';
  try {
    const response = await sendPost(path, JSON.stringify(body));
    const result = await response.json().catch(() => null) as { threadId?: unknown; error?: unknown; warning?: unknown; conflicts?: unknown; url?: unknown } | null;
    if (response.ok) {
      if (path !== '/api/missions') {
        return { ok: true, ...(typeof result?.warning === 'string' && result.warning && { warning: result.warning }),
          ...(path === '/api/github/pr/create' && typeof result?.url === 'string' && { url: result.url }) };
      }
      return { ok: true, threadId: typeof result?.threadId === 'string' ? result.threadId : null };
    }
    const conflicts = Array.isArray(result?.conflicts) ? result.conflicts.filter((item): item is string => typeof item === 'string') : [];
    return { ok: false, error: typeof result?.error === 'string' ? result.error : fallback, ...(conflicts.length > 0 && { conflicts }) };
  } catch {
    return { ok: false, error: fallback };
  }
}

/** POST cujo corpo de resposta importa (a Forja precisa do processo devolvido). Nunca lança: erro vira `{ ok: false }`. */
export type JsonPostResult<T> = { ok: true; data: T } | { ok: false; error: string; status: number };

export async function postJson<T extends object>(path: string, body: unknown, signal?: AbortSignal): Promise<JsonPostResult<T>> {
  const fallback = 'Não foi possível concluir a ação no CodeCraft.';
  try {
    const response = await sendPost(path, JSON.stringify(body), signal);
    const result = await response.json().catch(() => null) as (T & { error?: unknown }) | null;
    if (response.ok && result) return { ok: true, data: result };
    return { ok: false, status: response.status, error: typeof result?.error === 'string' ? result.error : fallback };
  } catch {
    return { ok: false, status: 0, error: fallback };
  }
}

/** Pull requests e issues abertos do projeto (`GET /api/github/project`); `refresh` ignora o cache de 30 s do servidor. */
export const fetchGithubProject = (projectId: string, refresh = false, signal?: AbortSignal): Promise<GithubProjectSnapshot> =>
  getJson<GithubProjectSnapshot>(`/api/github/project?projectId=${encodeURIComponent(projectId)}${refresh ? '&refresh=1' : ''}`, signal);

// ---- Docs e tarefas do repositório ----

/** Documentos Markdown do repositório e as tarefas `- [ ]` deles (`GET /api/docs/project`). */
export const fetchRepoDocs = (projectId: string, signal?: AbortSignal): Promise<RepoDocsView> =>
  getJson<RepoDocsView>(`/api/docs/project?projectId=${encodeURIComponent(projectId)}`, signal);

/** Markdown de um documento permitido do repositório (`GET /api/docs/file`). */
export const fetchRepoDocFile = (projectId: string, file: string, signal?: AbortSignal): Promise<RepoDocFileView> =>
  getJson<RepoDocFileView>(`/api/docs/file?projectId=${encodeURIComponent(projectId)}&file=${encodeURIComponent(file)}`, signal);

export interface RepoTodoToggleInput { projectId: string; file: string; line: number; text: string; done: boolean }

/** Marca/desmarca uma tarefa no arquivo (`POST /api/docs/todo/toggle`); devolve a lista atualizada. Na demonstração só muda o estado da aba. */
export async function toggleRepoTodo(input: RepoTodoToggleInput): Promise<JsonPostResult<RepoDocsView>> {
  if (isDemo()) return demoRepoTodoToggle(input);
  return postJson<RepoDocsView>('/api/docs/todo/toggle', input);
}

export interface GithubPrCreateInput { threadId: string; title: string; body?: string; draft?: boolean }
export type GithubPrCreateResult = { ok: true; url: string } | { ok: false; error: string };

/** Envia o ramo e abre o Pull Request (`POST /api/github/pr/create`). Na demonstração devolve um link fictício, sem rede. */
export async function createGithubPr(input: GithubPrCreateInput): Promise<GithubPrCreateResult> {
  if (isDemo()) return { ok: true, url: demoGithubPrUrl };
  const result = await post('/api/github/pr/create', input);
  if (!result.ok) return { ok: false, error: result.error };
  return result.url ? { ok: true, url: result.url } : { ok: false, error: 'O GitHub não devolveu o link do Pull Request.' };
}

/** Aceita a entrega no projeto principal (`POST /api/delivery/merge`). */
export const postDeliveryMerge = (body: DeliveryMergeRequest): Promise<PostResult> => post('/api/delivery/merge', body);

// ---- Modo Arena ----

export type ArenaCleanupReport = { slot: 'A' | 'B' | 'C'; ok: boolean; message: string };
export interface ArenaStartReply { ok: true; arena: ArenaMatch }
export interface ArenaPickReply { ok: true; arena: ArenaMatch; message: string; warning?: string; cleanup: ArenaCleanupReport[] }
export interface ArenaCancelReply { ok: true; arena: ArenaMatch; warnings: string[]; cleanup: ArenaCleanupReport[] }
/** `conflicts`: arquivos em conflito de um merge recusado (HTTP 409). `arena`: duelo que ficou registrado mesmo sem nenhum competidor aberto (HTTP 502). */
export type ArenaResult<T> = { ok: true; data: T } | { ok: false; error: string; status: number; conflicts: string[]; arena?: ArenaMatch };

async function postArena<T extends { ok: true }>(path: string, body: unknown): Promise<ArenaResult<T>> {
  const fallback = 'Não foi possível concluir a ação no CodeCraft.';
  try {
    const response = await sendPost(path, JSON.stringify(body));
    const result = await response.json().catch(() => null) as (Partial<T> & { error?: unknown; conflicts?: unknown; arena?: ArenaMatch }) | null;
    if (response.ok && result) return { ok: true, data: result as T };
    const conflicts = Array.isArray(result?.conflicts) ? result.conflicts.filter((item): item is string => typeof item === 'string') : [];
    return { ok: false, status: response.status, error: typeof result?.error === 'string' ? result.error : fallback, conflicts,
      ...(result?.arena && { arena: result.arena }) };
  } catch {
    return { ok: false, status: 0, error: fallback, conflicts: [] };
  }
}

type ArenaStartBody = { projectId: string; title: string; goal: string; baseRef: string; competitors: { provider: string; model: string; reasoning?: string }[] };
type ArenaPickBody = { arenaId: string; slot: 'A' | 'B' | 'C'; action: 'merge' | 'squash' | 'pr_only' | 'keep_branch'; cleanupLosers: boolean };

export const startArenaDuel = (body: ArenaStartBody): Promise<ArenaResult<ArenaStartReply>> =>
  isDemo() ? Promise.resolve(demoArenaStart(body)) : postArena<ArenaStartReply>('/api/arenas/start', body);

export const pickArenaWinner = (body: ArenaPickBody): Promise<ArenaResult<ArenaPickReply>> =>
  isDemo() ? Promise.resolve(demoArenaPick(body)) : postArena<ArenaPickReply>('/api/arenas/pick-winner', body);

export const cancelArenaDuel = (arenaId: string, cleanupWorktrees: boolean): Promise<ArenaResult<ArenaCancelReply>> =>
  isDemo() ? Promise.resolve(demoArenaCancel(arenaId, cleanupWorktrees)) : postArena<ArenaCancelReply>('/api/arenas/cancel', { arenaId, cleanupWorktrees });

// ---- Forja (executor de scripts) ----

export type RunnerResult<T> = { ok: true; data: T } | { ok: false; error: string; status: number };

export const fetchRunnerScripts = (projectId: string, threadId?: string | null, signal?: AbortSignal): Promise<RunnerScriptsView> =>
  getJson<RunnerScriptsView>(`/api/runner/scripts?projectId=${encodeURIComponent(projectId)}${threadId ? `&threadId=${encodeURIComponent(threadId)}` : ''}`, signal);

export const fetchRunnerList = (signal?: AbortSignal): Promise<{ ok: true; processes: RunnerProcessView[] }> =>
  getJson<{ ok: true; processes: RunnerProcessView[] }>('/api/runner/list', signal);

export const fetchRunnerLogs = (runId: string, signal?: AbortSignal): Promise<{ ok: true; process: RunnerProcessView; lines: string[] }> =>
  getJson<{ ok: true; process: RunnerProcessView; lines: string[] }>(`/api/runner/logs?runId=${encodeURIComponent(runId)}`, signal);

/** Roda um script declarado no package.json. O servidor decide a pasta; o cliente só diz projeto, script e (opcional) a missão. */
export async function startRunnerScript(input: { projectId: string; scriptName: string; threadId?: string | null }): Promise<RunnerResult<RunnerProcessView>> {
  if (isDemo()) return demoRunnerStart(input.projectId, input.scriptName, input.threadId ?? null);
  const body = { projectId: input.projectId, scriptName: input.scriptName, ...(input.threadId && { threadId: input.threadId }) };
  const result = await postJson<{ ok: true; process: RunnerProcessView }>('/api/runner/start', body);
  return result.ok ? { ok: true, data: result.data.process } : result;
}

export async function stopRunnerProcess(runId: string): Promise<RunnerResult<null>> {
  if (isDemo()) return demoRunnerStop(runId);
  const result = await postJson<{ ok: true }>('/api/runner/stop', { runId });
  return result.ok ? { ok: true, data: null } : result;
}

/** Roda typecheck/test/build/lint na pasta da missão. Responde só no fim (pode levar minutos); o andamento chega pelo fluxo da Forja. */
export async function verifyRunner(threadId: string, signal?: AbortSignal): Promise<RunnerResult<RunnerVerifyResult>> {
  if (isDemo()) return demoRunnerVerify(threadId);
  const result = await postJson<RunnerVerifyResult>('/api/runner/verify', { threadId }, signal);
  return result.ok ? { ok: true, data: { ok: result.data.ok === true, runIds: result.data.runIds ?? [], results: result.data.results ?? [] } } : result;
}

export interface RunnerStreamHandlers {
  onProcess: (process: RunnerProcessView) => void;
  onLog: (event: RunnerLogEvent) => void;
  /** Conexão (re)aberta: é a hora de recarregar o log do processo selecionado, pois linhas podem ter sido puladas. */
  onOpen: () => void;
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

/** Abre o fluxo da Forja (`/api/runner/stream`) e o reabre com espera crescente se cair. Devolve a função que o encerra. */
export function connectRunnerStream(handlers: RunnerStreamHandlers): () => void {
  if (isDemo()) return connectDemoRunnerStream(handlers);
  let events: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = RECONNECT_FIRST_MS;
  let stopped = false;
  const open = () => {
    timer = undefined;
    const source = new EventSource('/api/runner/stream');
    events = source;
    source.onopen = () => { delay = RECONNECT_FIRST_MS; handlers.onOpen(); };
    source.addEventListener('runner', (event: MessageEvent<string>) => {
      const data = parseJson(event.data) as Partial<RunnerProcessView> | null;
      if (data && typeof data.runId === 'string' && typeof data.status === 'string') handlers.onProcess(data as RunnerProcessView);
    });
    source.addEventListener('log', (event: MessageEvent<string>) => {
      const data = parseJson(event.data) as Partial<RunnerLogEvent> | null;
      if (data && typeof data.runId === 'string' && typeof data.line === 'string') handlers.onLog({ runId: data.runId, line: data.line });
    });
    source.onerror = () => {
      // Em CONNECTING o navegador tenta de novo sozinho (e `onopen` dispara outra vez); em CLOSED ele desistiu (ex.: 429) e é preciso reabrir.
      if (stopped || source.readyState !== EventSource.CLOSED || timer !== undefined) return;
      source.close();
      timer = setTimeout(open, delay);
      delay = nextReconnectDelay(delay);
    };
  };
  const stop = () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    events?.close();
    window.removeEventListener('pagehide', stop);
  };
  window.addEventListener('pagehide', stop);
  open();
  return stop;
}
