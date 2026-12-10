export const FACTION_COLORS = ['Blue', 'Red', 'Purple', 'Yellow', 'Black'] as const;
export type FactionColor = typeof FACTION_COLORS[number];

export function isFactionColor(value: unknown): value is FactionColor {
  return FACTION_COLORS.some(color => color === value);
}
export type Role = 'lider' | 'implementador' | 'revisor' | 'batedor';
export type HeroState = 'trabalhando' | 'esperando_voce' | 'concluido' | 'falhou' | 'interrompido' | 'ocioso';
export type Activity = 'pensando' | 'editando' | 'comando' | 'testando' | 'lendo' | 'pesquisando' | 'delegando' | 'nenhuma';
export type T3Status = 'iniciando' | 'ok' | 'offline' | 'sem_permissao' | 'incompativel';

export type DeliveryCategory = 'visual' | 'servidor' | 'dados' | 'seguranca' | 'testes' | 'documentacao' | 'outros';
export type TrustLevel = 'verde' | 'amarelo' | 'vermelho';

export interface DeliveryFileView {
  path: string;
  added: number;
  removed: number;
  category: DeliveryCategory;
  sensitive: boolean;
  isImage: boolean;
  /** Arquivo novo ainda não rastreado pelo Git (aparece só no `git status`, sem diff). */
  untracked?: boolean;
}

export interface DeliveryCheckView {
  label: string;
  command: string;
  status: 'passou' | 'falhou' | 'rodando';
  /** Falha antiga da mesma categoria que uma execução mais recente já superou. */
  superseded?: boolean;
}

export interface DeliveryImagePairView {
  label: string;
  beforeFile: string | null;
  afterFile: string;
}

export interface DeliveryReportView {
  threadId: string;
  projectId: string;
  projectTitle: string;
  title: string;
  state: HeroState;
  isWorktree: boolean;
  branch: string | null;
  targetBranch: string | null;
  canMerge: boolean;
  canDiscard: boolean;
  mergeBlockedReason: string | null;
  trust: TrustLevel;
  trustHeadline: string;
  trustReasons: string[];
  aiSummary: string;
  totalAdded: number;
  totalRemoved: number;
  files: DeliveryFileView[];
  categoryCounts: Record<DeliveryCategory, number>;
  checks: DeliveryCheckView[];
  images: DeliveryImagePairView[];
  commits: { hash: string; subject: string; date: string }[];
  diffText: string;
  diffTruncated: boolean;
  uncommittedCount: number;
  /** Pasta do ramo isolado; permite abrir a entrega no VS Code. Ausente quando a missão não tem worktree. */
  worktreePath?: string | null;
}

export type DeliveryStrategy = 'merge' | 'squash';

/** Corpo de `POST /api/delivery/merge`. */
export interface DeliveryMergeRequest {
  threadId: string;
  strategy?: DeliveryStrategy;
  cleanupWorktree?: boolean;
  /** Omitido quando em branco: o servidor usa `CodeCraft: aplicar <ramo>`. Máximo de 500 caracteres. */
  commitMessage?: string;
  dismiss?: boolean;
}

export interface PullRequestSummary {
  url: string;
  number: number | null;
  title: string;
  state: string;
}

export interface TodoItemView {
  text: string;
  done: boolean;
  active: boolean;
}

export interface SubagentView {
  id: string;
  title: string;
  model: string;
  status: string;
  progress: string;
  canOpen: boolean;
}

/** Telemetria de contexto de uma conversa (tokens usados e cache). `max` 0 = limite desconhecido. */
export interface ContextTelemetry {
  used: number;
  max: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  cacheHitPercent?: number;
  promptCacheExpiresAt?: string;
}

export interface HeroView {
  id: string;               // id da conversa (ou do ajudante nativo)
  projectId: string;
  parentId: string | null;  // null = conversa raiz (a que o usuário abriu)
  title: string;
  role: Role;
  provider: string;
  model: string;
  reasoningLevel: string;
  state: HeroState;
  activity: Activity;
  label: string;            // texto curto do balão (ex.: "Editando")
  detail: string;           // texto do painel (ex.: "login.tsx")
  mana: ContextTelemetry | null; // uso de contexto
  canMessage: boolean;      // false para ajudante nativo (não é uma conversa do T3 Code)
  startedAt: string | null;
  updatedAt: string;
  branch: string | null;
  isWorktree: boolean;
  pullRequests: PullRequestSummary[];
  hasProposedPlan: boolean;
  lastError: string | null;
  usageLimitResetAt: string | null;
  pinned: boolean;
  unread: boolean;
  interactionMode: string;
}

export interface ThreadRow {
  id: string;
  title: string;
  state: HeroState;
  activityLabel: string;
  model: string;
  reasoningLevel: string;
  updatedAt: string;
  branch: string | null;
  isWorktree: boolean;
  pullRequests: PullRequestSummary[];
  pinned: boolean;
  unread: boolean;
  subagentCount: number;
}

export interface ProjectScriptView {
  name: string;
  command: string;
}

export interface ProjectView {
  id: string;
  title: string;
  path: string;
  slot: number | null;      // posição no mapa (0..12) ou null (sem vaga / escondido)
  color: FactionColor;
  level: number;            // 1..8
  missions: number;         // total de conversas raiz do projeto
  running: number;
  needsYou: number;
  failed: number;
  overflowHeroes: number;
  totalUnsettledThreads: number;
  defaultModelLabel: string;
  scripts: ProjectScriptView[];
  threads: ThreadRow[];     // até 24 conversas raiz não dispensadas mais recentes
}

/** Raio-X Git de um projeto: branch, alterações locais e posição frente ao upstream. */
export interface RepoHealthView {
  projectId: string;
  isGit: boolean;
  branch: string | null;
  detached: boolean;
  dirtyCount: number;
  ahead: number;
  behind: number;
  githubRepo: string | null; // ex.: "owner/repo" extraído do remote origin
  checkedAt: string;
}

/** Estado agregado dos checks de CI de um pull request. */
export type CiState = 'verde' | 'amarelo' | 'vermelho' | 'nenhum';

export interface GithubPrView {
  number: number;
  title: string;
  state: string;
  branch: string;
  url: string;
  isDraft: boolean;
  reviewDecision: string;
  ci: CiState;
  ciSummary: string;
  updatedAt: string;
}

export interface GithubIssueView {
  number: number;
  title: string;
  url: string;
  labels: string[];
  bodyPreview: string;
  updatedAt: string;
}

/** Pull requests e issues abertos de um projeto; `available: false` quando o `gh` é opcional e não está pronto. */
export interface GithubProjectSnapshot {
  available: boolean;
  reason?: string;
  repo: string | null;
  prs: GithubPrView[];
  issues: GithubIssueView[];
  fetchedAt: string;
}

export type GateMode = 'manual' | 'auto';
export type WorktreeMode = 'none' | 'create' | 'reuse_prev';
export type CampaignStatus = 'rodando' | 'esperando_voce' | 'aguardando_aprovacao' | 'aguardando_entrega'
  | 'concluida' | 'pausada_erro' | 'cancelada';

export interface SquadStageRecipe {
  id: string;
  name: string;
  role: Role;
  provider: string;
  model: string;
  reasoning: string;
  promptTemplate: string;
  gateBeforeNext: GateMode;
  worktreeMode: WorktreeMode;
  reviewLoop?: { targetStageIndex: number; maxRounds: number } | null;
}

export interface SquadRecipe {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  stages: SquadStageRecipe[];
}

export interface CampaignStageRun {
  stageIndex: number;
  name: string;
  role: Role;
  threadId: string | null;
  status: 'pendente' | 'rodando' | 'esperando_voce' | 'concluida' | 'falhou';
  outputSummary: string;
  changedFiles?: string[];
  verdict?: 'aprovado' | 'ajustes' | 'incerto' | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface CampaignRun {
  id: string;
  projectId: string;
  projectTitle: string;
  recipeId: string;
  recipeName: string;
  title: string;
  goal: string;
  worktreeBase: string;
  branch: string | null;
  worktreePath: string | null;
  status: CampaignStatus;
  currentStageIndex: number;
  reviewRound: number;
  maxReviewRounds: number;
  lastError: string | null;
  pendingMessage?: { stageIndex: number; text: string } | null;
  /** Etapa concluída no T3 Code cuja resposta ainda não foi lida; a nova tentativa reaproveita a conversa e o worktree. */
  pendingFinalize?: { stageIndex: number; threadId: string; completedAt: string } | null;
  stages: SquadStageRecipe[];
  runs: CampaignStageRun[];
  createdAt: string;
  updatedAt: string;
}

// ----- Modo Arena: o mesmo desafio para 2 ou 3 modelos, cada um em um ramo isolado -----
export interface ArenaCompetitor {
  slot: 'A' | 'B' | 'C';
  label: string;           // ex.: "Claude Opus (high)"
  provider: string;
  model: string;
  reasoning?: string;
  threadId: string | null;
  branch: string | null;
  worktreePath: string | null;
  status: 'pendente' | 'rodando' | 'esperando_voce' | 'concluido' | 'falhou' | 'descartado' | 'vencedor';
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  summary: string;
  changedFiles: number;
  addedLines: number;
  removedLines: number;
  trust: 'verde' | 'amarelo' | 'vermelho' | null;
  tokensUsed: number | null;
  lastError: string | null;
}

export interface ArenaMatch {
  id: string;
  projectId: string;
  projectTitle: string;
  title: string;
  goal: string;
  baseRef: string;
  status: 'rodando' | 'pronta_comparacao' | 'encerrada' | 'cancelada';
  winnerSlot: 'A' | 'B' | 'C' | null;
  competitors: ArenaCompetitor[];
  createdAt: string;
  updatedAt: string;
}

export type SentinelPresetKind = 'saude_codigo' | 'pendencias_obsidian' | 'seguranca_rapida' | 'personalizada';
export type BriefingSeverity = 'ok' | 'atencao' | 'critico';

export interface SentinelConfig {
  id: string;
  name: string;
  projectId: string;
  kind: SentinelPresetKind;
  enabled: boolean;
  schedule: { type: 'diario'; timeOfDay: string; weekdays: number[] }
    | { type: 'intervalo'; everyHours: number };
  provider: string;
  model: string;
  reasoning: string;
  prompt: string;
  readOnlyGuard: boolean;
  /** A patrulha roda num worktree temporário (ramo `sentinela/...`), descartado quando ela termina. */
  isolatedWorktree?: boolean;
  /** Ramo temporário da patrulha em andamento (gravado no disparo): o descarte segue o que foi aberto, não a configuração atual. */
  lastRunBranch?: string | null;
  lastRunAt: string | null;
  lastThreadId: string | null;
  lastStatus: 'nunca' | 'rodando' | BriefingSeverity | 'falhou';
}

export interface BriefingItem {
  id: string;
  createdAt: string;
  source: 'sentinela' | 'esquadrao' | 'missao';
  projectId: string;
  projectTitle: string;
  title: string;
  severity: BriefingSeverity;
  summary: string;
  threadId: string | null;
}

export interface SentinelsSnapshot {
  globalEnabled: boolean;
  sentinels: (SentinelConfig & { missed: boolean; nextRunLabel: string })[];
  briefing: BriefingItem[];
  unreadAlerts: number;
}

export interface WorldState {
  campaigns?: CampaignRun[];
  /** Duelos A/B do Modo Arena (mesmo caminho das campanhas: opcional, ausente em mundos vazios). */
  arenas?: ArenaMatch[];
  t3: { status: T3Status; message: string; environmentId: string | null };
  generatedAt: string;
  projects: ProjectView[];
  heroes: HeroView[];
  allHeroes: HeroView[];
  stats: { goldToday: number; running: number; needsYou: number; failed: number; hiddenNeedsYou: number };
}

// ----- Conversa aberta no painel -----
export type ChatKind = 'voce' | 'ia' | 'ferramenta' | 'pergunta' | 'aviso' | 'erro' | 'pensamento' | 'plano';
export interface ChatAttachmentRef {
  type: 'image' | 'file';
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
}

export interface ChatItem {
  id: string;
  kind: ChatKind;
  text: string;
  running: boolean;
  failed?: boolean;
  toolActivity?: Activity;
}
export interface QuestionOption { label: string; value: string; description: string }
export interface QuestionView { id: string; header: string; question: string; options: QuestionOption[]; multi: boolean }
export type Answers = Record<string, string | string[]>;

export interface ChangedFileView { path: string; changes: number }

export interface ThreadView {
  id: string;
  projectId: string | null;
  projectTitle: string;
  title: string;
  link: string | null;          // t3code://… (atalho opcional)
  state: HeroState;
  model: string;
  provider: string;             // provedor da conversa (instanceId); '' quando desconhecido
  reasoningLevel: string;
  branch: string | null;
  isWorktree: boolean;
  pullRequests: PullRequestSummary[];
  startedAt: string | null;
  queuedCount: number;
  canMessage: boolean;
  stopTargetId: string | null;  // id da conversa raiz a parar; null = nada rodando
  canDismiss: boolean;          // conversa raiz terminada e ainda não dispensada
  needsApproval: boolean;       // pedido de permissão pendente (só dá para aprovar no T3 Code)
  hasProposedPlan: boolean;
  lastError: string | null;
  usageLimitResetAt: string | null;
  mana: ContextTelemetry | null;
  contextTelemetry: ContextTelemetry | null;
  items: ChatItem[];
  questions: QuestionView[];    // perguntas esperando resposta ([] = nenhuma)
  todos: TodoItemView[];
  subagents: SubagentView[];
  changedFiles: ChangedFileView[];
  hasOlder: boolean;            // existe conversa mais antiga que não foi carregada
}

export interface ModelOption {
  label: string;
  provider: string;
  model: string;
  reasoning?: { id: string; options: { id: string; label: string }[]; default: string | null };
}

export interface WorkflowRow {
  id: string;
  title: string;
  status: string;
  detail: string;
}

export interface FolderRow {
  name: string;
  path: string;
  projectId: string | null; // null = ainda não é projeto do T3 Code
  visible: boolean;
  slot: number | null;
}

export interface ObsidianTodoView {
  lineIndex: number;
  text: string;
  done: boolean;
}

export interface ObsidianDiaryEntryView {
  heading: string;
  bullets: string[];
}

/** Documento Markdown do próprio repositório (README, AGENTS, docs/*.md…); `file` é relativo à raiz, com `/`. */
export interface RepoDocEntryView {
  file: string;
  title: string;
  sizeBytes: number;
  todosOpen: number;
  todosDone: number;
}

/** Tarefa `- [ ]` / `- [x]` encontrada num doc do repositório; `lineNumber` começa em 1. */
export interface RepoTodoView {
  file: string;
  lineNumber: number;
  text: string;
  done: boolean;
}

/** `GET /api/docs/project` e resposta de `POST /api/docs/todo/toggle`. */
export interface RepoDocsView {
  available: boolean;
  docs: RepoDocEntryView[];
  todos: RepoTodoView[];
  reason?: string;
}

/** `GET /api/docs/file`. */
export interface RepoDocFileView {
  file: string;
  markdown: string;
  sizeBytes: number;
}

export interface ObsidianProjectView {
  /** O cofre está configurado (caminho preenchido e a pasta existe). */
  configured: boolean;
  /** Existe uma nota de memória deste projeto no cofre. */
  found: boolean;
  available: boolean;
  vaultPath: string;
  noteName: string;
  updatedAt: string;
  summary: string;
  stateBullets: string[];
  todos: ObsidianTodoView[];
  diary: ObsidianDiaryEntryView[];
  hasDiary: boolean;
  reason?: string;
}

export interface ConfigView {
  rootFolder: string;
  obsidianVaultPath: string;
  slots: Record<string, number>;
  colors: Record<string, FactionColor>;
  folders: FolderRow[];           // subpastas da pasta raiz
  otherProjects: FolderRow[];     // projetos do T3 Code fora da pasta raiz
}

export interface SlashCommandView {
  name: string;          // sem a barra
  description: string;
  hint: string;          // dica do argumento (ex.: "<instruções opcionais>")
  kind: 'comando' | 'skill';
}

export interface EnergyWindowView {
  id: string;
  kind: 'session' | 'weekly' | 'other';
  label: string;
  usedPercent: number;
  resetsAt: string | null;
}

export interface ProviderEnergyView {
  provider: string;
  displayName: string;
  status: 'pronto' | 'atencao' | 'limite_atingido' | 'indisponivel';
  planLabel: string;
  checkedAt: string | null;
  windows: EnergyWindowView[];
  resetCredits: number;
  activeThreads: number;
  limitResetAt: string | null;
  hasMeter: boolean;
  highestPercent: number | null;
  note: string;
}

export interface EnergySnapshot {
  providers: ProviderEnergyView[];
  recommendedAlternative: { provider: string; displayName: string; reason: string } | null;
}

/** Script que a Forja lista para um projeto: do package.json (executável) ou do T3 Code (só consulta). */
export interface ProjectScriptSpec {
  id: string;           // "npm:<name>" ou "t3:<id>"
  name: string;         // ex.: "dev", "test", "typecheck", "build"
  commandPreview: string;
  kind: 'dev' | 'test' | 'build' | 'typecheck' | 'lint' | 'other';
  source: 'package.json' | 't3';
}

export type RunnerPackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/** Resposta de GET /api/runner/scripts. O gerenciador é só informativo: a execução sempre passa pelo npm. */
export interface RunnerScriptsView {
  ok: true;
  scripts: ProjectScriptSpec[];
  packageManager: RunnerPackageManager;
  cwd: string;
  warning?: string;
}

export interface RunnerProcessView {
  runId: string;
  projectId: string;
  projectTitle: string;
  cwd: string;
  branch: string | null;
  threadId: string | null;
  scriptId: string;
  scriptName: string;
  status: 'running' | 'exited' | 'stopped' | 'failed';
  exitCode: number | null;
  startedAt: string;
  endedAt: string | null;
  previewUrls: string[];
  lineCount: number;
}

/** Dados do evento SSE `log` de GET /api/runner/stream. */
export interface RunnerLogEvent {
  runId: string;
  line: string;
}

export interface RunnerVerifyResult {
  /** true só quando todos os scripts da verificação terminaram com código 0. */
  ok: boolean;
  runIds: string[];
  results: { scriptName: string; runId: string | null; status: RunnerProcessView['status']; exitCode: number | null }[];
}
