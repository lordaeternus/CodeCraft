export interface T3Shell {
  schemaVersion: number;            // deve ser 2
  threads: T3Thread[];
  projects: T3Project[];
  olderSettled?: { counts: { projectId: string; count: number }[] }; // conversas antigas por projeto (só raízes)
}
export interface T3Project {
  id: string;
  title: string;
  workspaceRoot: string;
  archivedAt: string | null;
  defaultModelSelection?: { instanceId?: string; model?: string; options?: { id: string; value: unknown }[] } | null;
  pinnedAt?: string | null;
  scripts?: { id?: string; name?: string; command?: string; icon?: string }[];
}
export interface T3Thread {
  id: string;
  projectId: string;
  title: string;
  providerInstanceId: string;                 // ex.: "claudeAgent", "pi", "antigravity"
  modelSelection: { instanceId?: string; model: string; options?: { id: string; value: unknown }[] } | null;
  lineage: { parentThreadId: string | null; relationshipToParent: string | null; rootThreadId?: string | null };
  status: string;                             // ver lista abaixo
  pendingRuntimeRequest: { id: string; kind: string; createdAt?: string; blocking?: boolean } | null;  // não nulo = esperando o usuário
  hasActionableProposedPlan: boolean;         // true = esperando o usuário aprovar um plano
  lastErrorClass: string | null;
  latestRunStartedAt: string | null;
  latestRunCompletedAt: string | null;
  settledAt: string | null;                   // não nulo = o usuário já "arquivou" na caixa de entrada
  createdAt: string;
  updatedAt: string;
  archivedAt?: string | null;
  interactionMode?: string;
  runtimeMode?: string;
  branch?: string | null;
  worktreePath?: string | null;
  pullRequests?: { url?: string; number?: number; title?: string; state?: string; repository?: string }[];
  linkedPullRequest?: { url?: string; number?: number; title?: string; state?: string } | null;
  lastError?: string | null;
  lastErrorCode?: string | null;
  usageLimitResetAt?: string | null;
  activityRunStartedAt?: string | null;
  pinnedAt?: string | null;
  snoozedUntil?: string | null;
  lastVisitedAt?: string | null;
  goal?: string | null;
  blockedOnThreadWait?: boolean;
  pendingBackgroundTasks?: unknown[];
}

export interface T3TokenUsage {
  usedTokens?: number;
  maxTokens?: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  promptCacheTtlMs?: number;
  promptCacheExpiresAt?: string;
}

export interface T3Projection {
  thread?: Partial<T3Thread>;   // o T3 Code pode omitir campos aqui; validar antes de usar como T3Thread
  plans?: { id?: string; kind?: string; status?: string; steps?: unknown[]; title?: string; content?: string; text?: string }[];
  runs?: { id?: string; ordinal?: number; status?: string; queuePosition?: number | null; startedAt?: string | null; completedAt?: string | null }[];
  turnItems: T3TurnItem[];
  subagents: T3Subagent[];
  providerTurns: { ordinal: number; tokenUsage?: T3TokenUsage | null; turnTokenUsage?: T3TokenUsage | null }[];
  messages: { role: string; text: string; createdAt: string }[];
}
export interface T3TurnItem {
  id: string;
  type: string;        // inclui proposed_plan, todo_list e demais tipos da projeção
  status: string;      // idle | pending | running | waiting | completed | failed | cancelled | interrupted
  ordinal: number;     // ordem crescente = ordem no tempo
  text?: string;       // em "user_message", "assistant_message" e "reasoning": o texto
  streaming?: boolean; // em "assistant_message": true enquanto o texto ainda está sendo escrito
  toolName?: string;   // só em type "dynamic_tool" (ex.: "Read", "Grep", "PowerShell", "Bash", "AskUserQuestion")
  input?: unknown;     // texto (command_execution) ou objeto (dynamic_tool, ex.: { command, file_path, pattern })
  fileName?: string;   // só em type "file_change"
  exitCode?: number;   // só em type "command_execution"
  outputOmitted?: boolean; // só em type "command_execution": a saída foi omitida no /bounded
  attachments?: unknown[]; // em "user_message": anexos enviados junto
  // só em type "user_input_request":
  requestId?: string;
  questions?: T3Question[];
  questionAnswer?: { answers: Record<string, unknown> }; // presente depois de respondida
}
export interface T3Question {
  id: string;          // chave usada na resposta (no Claude é o próprio texto da pergunta)
  header?: string;     // rótulo curto (ex.: "Cor")
  question: string;    // o texto da pergunta
  options: { label: string; description?: string; value?: string }[];
  multiSelect?: boolean;
}
export interface T3Subagent {
  id: string;
  origin: 'provider_native' | 'app_owned';
  childThreadId: string | null;
  title: string;
  model: string | null;
  status: string;      // idle | pending | running | waiting | completed | failed | cancelled | interrupted
  progress: string | null;   // ex.: "Running Ler arquivos de autenticação"
  startedAt: string | null;
  completedAt?: string | null;
  prompt?: string | null;
  result?: unknown;
}

export type T3Failure = 'offline' | 'unauthorized' | 'incompatible' | 'not_found' | 'other';
export type T3Response<T> = { ok: true; data: T } | { ok: false; failure: T3Failure; message: string };
export type Fetcher = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;
export type T3Detail = T3Projection & { hasMoreHistory: boolean };

export function isShell(x: unknown): x is T3Shell {
  return x !== null && typeof x === 'object' && 'schemaVersion' in x && x.schemaVersion === 2
    && 'threads' in x && Array.isArray(x.threads) && 'projects' in x && Array.isArray(x.projects);
}

export function isProjection(x: unknown): x is { projection: T3Projection } {
  if (x === null || typeof x !== 'object' || !('projection' in x)) return false;
  const p = x.projection;
  return p !== null && typeof p === 'object'
    && 'turnItems' in p && Array.isArray(p.turnItems) && 'subagents' in p && Array.isArray(p.subagents)
    && 'providerTurns' in p && Array.isArray(p.providerTurns) && 'messages' in p && Array.isArray(p.messages);
}

const messages: Record<T3Failure, string> = {
  offline: 'O T3 Code está fechado.',
  unauthorized: 'O CodeCraft não conseguiu permissão de leitura no T3 Code.',
  incompatible: 'O T3 Code respondeu em um formato incompatível.',
  not_found: 'Conversa não encontrada.',
  other: 'Não consegui ler os dados do T3 Code.',
};

function fail(failure: T3Failure): T3Response<never> {
  return { ok: false, failure, message: messages[failure] };
}

async function fetchJson<T>(url: string, token: string, fetcher: Fetcher, decode: (data: unknown) => T | null): Promise<T3Response<T>> {
  let text: string;
  try {
    const response = await fetcher(url, {
      headers: { Authorization: `Bearer ${token}`, 'x-t3-orchestration-protocol': '2' },
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 401) return fail('unauthorized');
    if (response.status === 404) return fail('not_found');
    if (response.status === 400 || response.status === 426) return fail('incompatible');
    if (response.status !== 200) return fail('other');
    text = await response.text();
  } catch { return fail('offline'); }

  let json: unknown;
  try { json = JSON.parse(text); } catch { return fail('incompatible'); }
  const data = decode(json);
  return data === null ? fail('incompatible') : { ok: true, data };
}

export async function fetchShell(origin: string, token: string, fetcher: Fetcher = fetch): Promise<T3Response<T3Shell>> {
  return fetchJson(`${origin}/api/orchestration/shell?omitIdleSubagents=1&omitOlderSettled=1`, token, fetcher,
    (data) => isShell(data) ? data : null);
}

export async function fetchThreadDetail(origin: string, token: string, threadId: string, fetcher: Fetcher = fetch): Promise<T3Response<T3Detail>> {
  return fetchJson(`${origin}/api/orchestration/threads/${encodeURIComponent(threadId)}/bounded`, token, fetcher,
    (data) => isProjection(data) ? { ...data.projection, hasMoreHistory: 'hasMoreHistory' in data && data.hasMoreHistory === true } : null);
}
