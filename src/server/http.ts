import { open, readFile, realpath, stat } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { isMapSlot } from '../shared/layout';
import { isFactionColor, type Answers, type ChatAttachmentRef, type ConfigView, type FactionColor, type SquadRecipe, type ThreadView } from '../shared/types';
import { ArenaError, type createArenaEngine } from './arena';
import { defaultObsidianVault, defaultRootFolder, type ConfigStore } from './config';
import { discardWorktree, inspectDelivery, mergeWorktree, resolveTargetBranch, runGit, runGitDiffLimited, type MergeStrategy, type RunGit, type RunGitDiff } from './delivery';
import { isInside, listFolders, samePath } from './folders';
import { createGithubCache, createGithubPr, runGh as defaultRunGh, validatePrFields, type GithubCache, type RunGh } from './github';
import { openFolder as defaultOpenFolder, type OpenFolder } from './openFolder';
import { appendObsidianDiary, readObsidianProject, toggleObsidianTodo } from './obsidian';
import type { Poller } from './poller';
import { readRepoDocFile, readRepoDocs, toggleRepoDocTodo } from './repoDocs';
import { createRepoHealthCache, type RepoHealthCache } from './repoHealth';
import { createRunner, discoverProjectScripts, resolveRunnerTarget, RunnerError, type Runner } from './runner';
import { checkRequest, safeCliText, safeGitRef } from './security';
import { SentinelError, type createSentinelScheduler, type SentinelInput } from './sentinels/scheduler';
import { SENTINEL_PRESETS } from '../shared/presets';
import { CampaignError, threadStartArgs, type createCampaignEngine, type StartCampaignInput } from './squads/engine';
import { isImageAttachment, MAX_ATTACHMENT_BYTES, MAX_IMAGE_ATTACHMENT_BYTES, validAttachmentId, validateAttachmentMeta, type UploadResult } from './t3/attachments';
import type { T3Detail, T3Response } from './t3/api';
import { cleanCliError, type RunT3 } from './t3/cli';
import type { CommandResult, T3Command } from './t3/commands';
import { parseProviderEnergy } from './t3/energy';
import type { CommandCatalog, ModelCatalog } from './t3/models';
import { readModelOptions } from './t3/runtime';
import { listWorkflows } from './t3/workflows';
import { buildChat, extractChangedFiles, extractSubagents, extractTodos, manaOf, parseThreadHistory, pendingQuestions, rootThreadId } from './world/chat';
import { ACTIVE_STATUSES, heroStateOf, threadMetadata } from './world/heroes';
import { buildProjects, type GuarnicaoConfig } from './world/projects';

export interface ServerDeps {
  poller: Poller;
  getRunT3: () => RunT3 | null;
  sendCommand: (command: T3Command) => Promise<CommandResult>;
  uploadAttachment?: (meta: Omit<ChatAttachmentRef, 'type' | 'id'>, bytes: Uint8Array<ArrayBuffer>) => Promise<UploadResult>;
  attachmentIdleMs?: number;
  sendWithAttachments?: (threadId: string, text: string, attachments: ChatAttachmentRef[]) => Promise<CommandResult>;
  fetchDetail: (threadId: string) => Promise<T3Response<T3Detail>>;
  fetchModels: () => Promise<ModelCatalog | null>;
  fetchCommands: () => Promise<CommandCatalog | null>;
  fetchRawConfig?: () => Promise<unknown | null>;
  campaignEngine?: ReturnType<typeof createCampaignEngine>;
  /** Modo Arena (duelos A/B de modelos); os testes injetam um dublê. */
  arenaEngine?: ReturnType<typeof createArenaEngine>;
  sentinels?: Pick<ReturnType<typeof createSentinelScheduler>, 'snapshot' | 'toggleGlobal' | 'save' | 'delete' | 'runNow' | 'runMissed' | 'markSeen' | 'start' | 'stop'>;
  runGit?: RunGit;
  /** Diff limitado do Boletim de Entrega (streaming); os testes injetam um dublê para não depender de Git real. */
  runGitDiff?: RunGitDiff;
  /** Raio-X Git por projeto (cache com TTL); por padrão usa o `runGit` do servidor. */
  repoHealth?: RepoHealthCache;
  /** GitHub CLI (`gh`); os testes injetam um dublê para nunca falar com o GitHub de verdade. */
  runGh?: RunGh;
  /** PRs e issues por projeto (cache de 30 s); por padrão usa o `runGh` do servidor. */
  github?: GithubCache;
  /** Executor de scripts da Forja; os testes injetam um com processos falsos. Quem o cria cuida do `stopAll()`. */
  runner?: Runner;
  /** Abre uma pasta já validada no gerenciador de arquivos do sistema; os testes injetam um dublê. */
  openFolder?: OpenFolder;
  home: string;
  configStore: ConfigStore;
  csrfToken: string;
  staticDir: string | null;
  /** true enquanto há campanha, sentinela ou outra tarefa que precisa do poller ligado sem nenhuma aba aberta. */
  hasBackgroundWork?: () => boolean;
}

const MAX_BODY = 256 * 1024;
const MAX_DELIVERY_IMAGE = 10 * 1024 * 1024;
const RUNNER_SSE_LOG_BACKLOG = 1024 * 1024;
const RUNNER_SSE_MAX_BACKLOG = 4 * 1024 * 1024;
const DELIVERY_IMAGE_TYPES = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'], ['.gif', 'image/gif'],
]);
/** Tipo da imagem de entrega a partir da extensão do arquivo REALMENTE servido (o alvo já resolvido), nunca do nome pedido. */
export const deliveryImageMime = (target: string): string | undefined => DELIVERY_IMAGE_TYPES.get(path.extname(target).toLowerCase());
const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'], ['.json', 'application/json; charset=utf-8'],
  ['.png', 'image/png'], ['.svg', 'image/svg+xml'], ['.ico', 'image/x-icon'],
  ['.webp', 'image/webp'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.woff2', 'font/woff2'],
]);

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function error(res: ServerResponse, status: number, message: string): void {
  json(res, status, { ok: false, error: message });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isSentinelSchedule(value: unknown): value is SentinelInput['schedule'] {
  if (!isObject(value)) return false;
  if (value.type === 'intervalo') return typeof value.everyHours === 'number' && Number.isInteger(value.everyHours)
    && value.everyHours >= 1 && value.everyHours <= 168;
  return value.type === 'diario' && typeof value.timeOfDay === 'string' && value.timeOfDay.length === 5
    && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.timeOfDay) && Array.isArray(value.weekdays)
    && value.weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6)
    && new Set(value.weekdays).size === value.weekdays.length;
}

function isModelField(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 120 && value === value.trim() && safeCliText(value);
}

function isGateMode(value: unknown): boolean {
  return value === 'manual' || value === 'auto';
}

function isSquadRecipe(value: unknown): value is SquadRecipe {
  if (!isObject(value) || !hasText(value.id) || !hasText(value.name) || value.name.length > 80
    || typeof value.description !== 'string' || typeof value.builtIn !== 'boolean'
    || !Array.isArray(value.stages) || value.stages.length < 1 || value.stages.length > 6) return false;
  return value.stages.every((stage: unknown, index) => {
    if (!isObject(stage)) return false;
    const { id, name, role, provider, model, reasoning, promptTemplate, gateBeforeNext, worktreeMode, reviewLoop } = stage;
    return hasText(id) && hasText(name)
      && (role === 'lider' || role === 'implementador' || role === 'revisor' || role === 'batedor')
      && isModelField(provider) && isModelField(model) && isModelField(reasoning)
      && typeof promptTemplate === 'string' && promptTemplate.length <= 20_000 && isGateMode(gateBeforeNext)
      && (worktreeMode === 'none' || worktreeMode === 'create' || worktreeMode === 'reuse_prev')
      && (reviewLoop == null || (isObject(reviewLoop)
        && typeof reviewLoop.targetStageIndex === 'number' && Number.isInteger(reviewLoop.targetStageIndex)
        && reviewLoop.targetStageIndex >= 0 && reviewLoop.targetStageIndex < index
        && typeof reviewLoop.maxRounds === 'number' && Number.isInteger(reviewLoop.maxRounds)
        && reviewLoop.maxRounds >= 0 && reviewLoop.maxRounds <= 5));
  });
}

function isStageOverrides(value: unknown): value is NonNullable<StartCampaignInput['stageOverrides']> {
  return Array.isArray(value) && value.every((stage: unknown) => isObject(stage)
    && typeof stage.stageIndex === 'number' && Number.isInteger(stage.stageIndex)
    && stage.stageIndex >= 0 && stage.stageIndex < 6
    && (stage.provider === undefined || isModelField(stage.provider))
    && (stage.model === undefined || isModelField(stage.model))
    && (stage.reasoning === undefined || isModelField(stage.reasoning))
    && (stage.gateBeforeNext === undefined || isGateMode(stage.gateBeforeNext)));
}

function configView(config: GuarnicaoConfig, shell: ReturnType<Poller['getShell']>): ConfigView {
  const projects = shell?.projects ?? [];
  const { rootFolder, folders, otherProjects } = listFolders(
    config.rootFolder || defaultRootFolder(projects), projects, config.hidden,
  );
  const placements = new Map(shell ? buildProjects(shell, [], config).map(({ id, slot }) => [id, slot]) : []);
  const withSlot = (row: typeof folders[number]) => ({
    ...row, slot: row.projectId === null ? null : placements.get(row.projectId) ?? null,
  });
  return {
    rootFolder, obsidianVaultPath: config.obsidianVaultPath ?? defaultObsidianVault(),
    folders: folders.map(withSlot), otherProjects: otherProjects.map(withSlot), slots: config.slots, colors: config.colors ?? {},
  };
}

function isSlots(value: unknown): value is Record<string, number> {
  return isObject(value) && Object.values(value).every(isMapSlot);
}

function isColors(value: unknown): value is Record<string, FactionColor> {
  return isObject(value) && Object.values(value).every(isFactionColor);
}

function isAnswers(value: unknown): value is Answers {
  if (!isObject(value)) return false;
  const entries = Object.entries(value);
  return entries.length >= 1 && entries.length <= 20 && entries.every(([key, answer]) =>
    key.length <= 500 && (typeof answer === 'string' ? answer.length <= 5000
      : Array.isArray(answer) && answer.length <= 20 && answer.every(item => typeof item === 'string' && item.length <= 500)));
}

async function readBody(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) {
      res.setHeader('Connection', 'close');
      error(res, 413, 'O corpo da solicitação passou de 256 KB.');
      return null;
    }
    chunks.push(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (isObject(value)) return value;
  } catch { /* Invalid JSON is handled below. */ }
  error(res, 400, 'O corpo da solicitação precisa ser um objeto JSON válido.');
  return null;
}

function parseAttachment(value: unknown): ChatAttachmentRef | null {
  if (!isObject(value)) return null;
  const { type, id, name, mimeType, sizeBytes } = value;
  if (!validAttachmentId(id) || typeof name !== 'string' || typeof mimeType !== 'string' || typeof sizeBytes !== 'number') return null;
  const validation = validateAttachmentMeta({ name, mimeType, sizeBytes });
  if (!validation.ok || type !== validation.type) return null;
  return { type: validation.type, id, name, mimeType, sizeBytes };
}

async function serveStatic(res: ServerResponse, staticDir: string, pathname: string): Promise<void> {
  const notFound = () => error(res, 404, 'Arquivo não encontrado.');
  const root = path.resolve(staticDir);
  if (pathname.includes('\0')) return notFound();
  const file = path.resolve(root, '.' + pathname);
  if (root !== file && !isInside(root, file)) return notFound();
  try {
    const dir = await realpath(root);
    let target = file;
    if (!(await stat(target).catch(() => null))?.isFile()) {
      if (pathname.startsWith('/assets/') || pathname === '/assets' || path.extname(pathname)) return notFound();
      target = path.join(root, 'index.html');
    }
    const resolved = await realpath(target);
    const extension = path.extname(target).toLowerCase();
    const mime = MIME.get(extension);
    if (!isInside(dir, resolved) || !mime) return notFound();
    const body = await readFile(resolved);
    // A página sempre confere a versão nova; os arquivos de assets/ têm o nome mudado a cada build.
    const headers: Record<string, string> = { 'Content-Type': mime };
    if (extension === '.html') headers['Cache-Control'] = 'no-cache';
    res.writeHead(200, headers);
    res.end(body);
  } catch {
    notFound();
  }
}

async function deliveryImage(res: ServerResponse, root: string, file: string): Promise<void> {
  const notFound = () => error(res, 404, 'Imagem não encontrada.');
  if (!deliveryImageMime(file) || path.posix.isAbsolute(file) || path.win32.isAbsolute(file) || /[:\0]/.test(file) || file.split(/[\\/]/).includes('..')) {
    return error(res, 400, 'Caminho da imagem inválido.');
  }
  try {
    const base = await realpath(root);
    const target = await realpath(path.resolve(base, file));
    // isInside ignora maiúsculas; a contenção também precisa valer em sistemas sensíveis à caixa.
    const relative = path.relative(base, target);
    const mime = deliveryImageMime(target);
    if (!isInside(base, target) || relative.split(path.sep)[0] === '..' || path.isAbsolute(relative) || !mime) return notFound();
    const info = await stat(target);
    if (!info.isFile()) return notFound();
    const tooLarge = () => error(res, 413, 'A imagem ultrapassa o limite de 10 MB.');
    if (info.size > MAX_DELIVERY_IMAGE) return tooLarge();
    const handle = await open(target, 'r');
    try {
      // read() pode devolver menos do que o pedido: lê em laço até o fim do arquivo ou até passar do limite (+1 byte).
      const chunks: Buffer[] = [];
      let total = 0;
      while (total <= MAX_DELIVERY_IMAGE) {
        const chunk = Buffer.alloc(Math.min(256 * 1024, MAX_DELIVERY_IMAGE + 1 - total));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, total);
        if (bytesRead === 0) break;
        chunks.push(chunk.subarray(0, bytesRead));
        total += bytesRead;
      }
      if (total > MAX_DELIVERY_IMAGE) return tooLarge();
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(Buffer.concat(chunks, total));
    } finally { await handle.close().catch(() => {}); }
  } catch { notFound(); }
}

export function createServer(deps: ServerDeps): http.Server {
  const { poller, configStore, campaignEngine, arenaEngine, sentinels, runGit: git = runGit, runGitDiff: gitDiff = runGitDiffLimited } = deps;
  const repoHealth = deps.repoHealth ?? createRepoHealthCache({ runGit: git });
  const gh = deps.runGh ?? defaultRunGh;
  const github = deps.github ?? createGithubCache({ runGh: gh });
  const openFolder = deps.openFolder ?? defaultOpenFolder;
  const runner = deps.runner ?? createRunner();
  let connections = 0;
  let activeUploads = 0;

  const backgroundWork = () => {
    try { return deps.hasBackgroundWork?.() ?? false; } catch { return false; }
  };
  const startBackground = () => {
    poller.start();
    sentinels?.start();
  };
  const stopBackground = () => {
    poller.stop();
    sentinels?.stop();
  };
  /** Chamado depois de ações HTTP que criam ou encerram trabalho em segundo plano (campanha, sentinela). */
  const syncBackground = () => {
    if (connections > 0 || backgroundWork()) startBackground();
    else stopBackground();
  };

  function events(res: ServerResponse): void {
    // Uma conexão já destruída nunca emite 'close' de novo: contá-la vazaria o contador para sempre.
    if (res.destroyed || res.writableEnded) return;
    const write = (text: string) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(text);
    };
    const writeWorld = (world: ReturnType<Poller['getWorld']>) => write(`event: world\ndata: ${JSON.stringify(world)}\n\n`);
    let unsubscribe = () => {};
    const heartbeat = setInterval(() => write(': ping\n\n'), 15000);
    res.once('close', () => {
      unsubscribe();
      clearInterval(heartbeat);
      // O trabalho em segundo plano (campanhas, sentinelas) continua sem nenhuma aba aberta.
      if (--connections === 0 && !backgroundWork()) stopBackground();
    });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    writeWorld(poller.getWorld());
    unsubscribe = poller.onChange(writeWorld);
    if (connections++ === 0) startBackground();
  }

  /** GET /api/runner/scripts: a pasta vem do shell do T3 Code (raiz do projeto ou worktree da conversa), nunca do cliente. */
  async function runnerScripts(res: ServerResponse, params: URLSearchParams): Promise<void> {
    const resolved = await resolveRunnerTarget(poller.getShell(), params.get('projectId'), params.get('threadId') ?? undefined);
    if (!resolved.ok) return error(res, resolved.status, resolved.error);
    const { scripts, packageManager, cwd, warning } = await discoverProjectScripts(resolved.target.cwd, resolved.target.t3Scripts);
    json(res, 200, { ok: true, scripts, packageManager, cwd, ...(warning && { warning }) });
  }

  /** SSE da Forja: `event: runner` (processo novo ou atualizado) e `event: log` ({ runId, line }). */
  function runnerStream(res: ServerResponse): void {
    if (res.destroyed || res.writableEnded) return;
    // Cliente lento (aba congelada, socket parado): o que não foi entregue fica na memória do servidor.
    // Acima de 1 MiB pendente as linhas de log são puladas (o estado dos processos continua chegando);
    // acima de 4 MiB a conexão é fechada e o navegador reconecta recebendo o estado atual.
    const write = (text: string, droppable = false) => {
      if (res.writableEnded || res.destroyed) return;
      if (res.writableLength > RUNNER_SSE_MAX_BACKLOG) { res.destroy(); return; }
      if (droppable && res.writableLength > RUNNER_SSE_LOG_BACKLOG) return;
      res.write(text);
    };
    const heartbeat = setInterval(() => write(': ping\n\n'), 15000);
    let unsubscribe = () => {};
    res.once('close', () => {
      unsubscribe();
      clearInterval(heartbeat);
    });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    write(': conectado\n\n');
    // Quem abre a tela depois recebe o estado atual de cada processo e, em seguida, só as novidades.
    for (const view of runner.list().reverse()) write(`event: runner\ndata: ${JSON.stringify(view)}\n\n`);
    unsubscribe = runner.subscribe((event) => {
      if (event.type === 'runner') write(`event: runner\ndata: ${JSON.stringify(event.process)}\n\n`);
      else write(`event: log\ndata: ${JSON.stringify({ runId: event.runId, line: event.line })}\n\n`, true);
    });
  }

  async function runnerAction(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    const body = await readBody(req, res);
    if (!body) return;
    const shell = poller.getShell();
    if (pathname === '/api/runner/stop') {
      if (!hasText(body.runId)) return error(res, 400, 'Informe o processo.');
      await runner.stopProcess(body.runId);
      return json(res, 200, { ok: true });
    }
    if (pathname === '/api/runner/verify') {
      // O projeto e a pasta vêm da conversa no servidor; o cliente só diz qual missão verificar.
      const thread = hasText(body.threadId) ? shell?.threads.find(item => item.id === body.threadId) : undefined;
      if (!thread) return error(res, 400, 'Conversa não encontrada.');
      const resolved = await resolveRunnerTarget(shell, thread.projectId, thread.id);
      if (!resolved.ok) return error(res, resolved.status, resolved.error);
      // Sempre 200 quando a verificação terminou; `ok` diz se tudo passou.
      return json(res, 200, await runner.verify(resolved.target));
    }
    const resolved = await resolveRunnerTarget(shell, body.projectId, body.threadId);
    if (!resolved.ok) return error(res, resolved.status, resolved.error);
    json(res, 200, { ok: true, process: await runner.startScript(resolved.target, body.scriptName) });
  }

  function refresh(forceShell: boolean): void {
    // A polling failure must not turn an already completed action into an error.
    void poller.refresh(forceShell).catch(() => {});
  }

  async function send(res: ServerResponse, command: T3Command): Promise<void> {
    const result = await deps.sendCommand(command);
    if (result.ok) {
      refresh(true);
      return json(res, 200, { ok: true });
    }
    const messages = {
      rejected: result.message,
      offline: 'O T3 Code está fechado.',
      timeout: 'O T3 Code não respondeu a tempo.',
      unauthorized: 'O CodeCraft perdeu a permissão no T3 Code. Tente de novo.',
    };
    error(res, 502, messages[result.failure]);
  }

  async function threadView(res: ServerResponse, id: string): Promise<void> {
    const shell = poller.getShell();
    const threads = shell?.threads ?? [];
    const world = poller.getWorld();
    const knownThread = threads.find(item => item.id === id);
    const hero = world.allHeroes.find(item => item.id === id && !item.canMessage);
    const environment = world.t3.environmentId;
    const link = (target: string | null) => environment && target
      ? `t3code://threads/${encodeURIComponent(environment)}/${encodeURIComponent(target)}` : null;
    const metadata = {
      projectId: null, projectTitle: '', model: '', provider: '', reasoningLevel: '', branch: null, isWorktree: false,
      pullRequests: [], startedAt: null, queuedCount: 0, hasProposedPlan: false, lastError: null,
      usageLimitResetAt: null, todos: [], subagents: [], changedFiles: [],
    };
    if (!knownThread && hero) {
      return json(res, 200, {
        ...metadata, id, title: hero.title, state: hero.state, canMessage: false, items: [], questions: [],
        needsApproval: false, mana: null, contextTelemetry: null, hasOlder: false, canDismiss: false,
        link: link(hero.parentId), stopTargetId: hero.parentId ? rootThreadId(hero.parentId, threads) : null,
      } satisfies ThreadView);
    }
    if (!id) return error(res, 404, 'Conversa não encontrada.');
    const result = await deps.fetchDetail(id);
    if (!result.ok) {
      if (!knownThread && result.failure === 'not_found') return error(res, 404, 'Conversa não encontrada.');
      return error(res, 502, 'Não consegui ler a conversa no T3 Code.');
    }
    const projection = result.data;
    const partial = projection.thread;
    const thread = knownThread ?? (partial?.id === id && typeof partial.projectId === 'string' && partial.projectId
      && typeof partial.title === 'string' ? {
        ...partial, id, projectId: partial.projectId, title: partial.title, status: partial.status ?? '',
        lineage: partial.lineage ?? { parentThreadId: null, relationshipToParent: null },
        providerInstanceId: partial.providerInstanceId ?? '', modelSelection: partial.modelSelection ?? null,
        pendingRuntimeRequest: partial.pendingRuntimeRequest ?? null, hasActionableProposedPlan: partial.hasActionableProposedPlan ?? false,
        lastErrorClass: partial.lastErrorClass ?? null, latestRunStartedAt: partial.latestRunStartedAt ?? null,
        latestRunCompletedAt: partial.latestRunCompletedAt ?? null, settledAt: partial.settledAt ?? null,
        createdAt: partial.createdAt ?? '', updatedAt: partial.updatedAt ?? '',
      } : null);
    if (!thread) return error(res, 404, 'Conversa não encontrada.');
    const root = rootThreadId(id, knownThread ? threads : [...threads, thread]);
    const active = ACTIVE_STATUSES.has(thread.status);
    const rootActive = threads.some(item => item.id === root && ACTIVE_STATUSES.has(item.status));
    const pending = thread.pendingRuntimeRequest;
    const project = shell?.projects.find(item => item.id === thread.projectId);
    const chat = buildChat(projection.turnItems);
    const telemetry = manaOf(projection);
    json(res, 200, {
      id, title: thread.title, state: heroStateOf(thread), canMessage: true, link: link(id),
      projectId: thread.projectId, projectTitle: project?.title ?? '',
      model: thread.modelSelection?.model ?? '', provider: thread.modelSelection?.instanceId || thread.providerInstanceId, ...threadMetadata(thread),
      startedAt: thread.activityRunStartedAt ?? thread.latestRunStartedAt,
      queuedCount: projection.runs?.filter(run => run.status === 'queued').length ?? 0,
      hasProposedPlan: thread.hasActionableProposedPlan === true,
      lastError: typeof thread.lastError === 'string' ? thread.lastError.trim().slice(0, 240) || null : null,
      usageLimitResetAt: thread.usageLimitResetAt ?? null,
      todos: extractTodos(projection.turnItems), subagents: extractSubagents(projection, threads),
      changedFiles: extractChangedFiles(projection.turnItems, thread.worktreePath || project?.workspaceRoot),
      items: chat.items, mana: telemetry, contextTelemetry: telemetry, hasOlder: projection.hasMoreHistory || chat.truncated,
      questions: pending?.kind === 'user_input' ? pendingQuestions(projection.turnItems, pending.id) : [],
      needsApproval: pending !== null && pending.kind !== 'user_input',
      stopTargetId: active || rootActive ? root : null,
      canDismiss: (knownThread ?? partial)?.lineage?.parentThreadId === null
        && (knownThread ?? partial)?.settledAt === null && !active,
    } satisfies ThreadView);
  }

  /** Histórico completo sob demanda: lê as últimas N mensagens pelo CLI do T3 Code (somente leitura). */
  async function threadHistory(res: ServerResponse, id: string, rawLimit: string | null): Promise<void> {
    if (!id || !safeCliText(id)) return error(res, 400, 'Conversa inválida.');
    let limit = 200;
    if (rawLimit !== null) {
      limit = /^\d{1,4}$/.test(rawLimit) ? Number(rawLimit) : 0;
      if (limit < 20 || limit > 500) return error(res, 400, 'Informe de 20 a 500 mensagens.');
    }
    if (!poller.getShell()?.threads.some(item => item.id === id)) {
      const detail = await deps.fetchDetail(id);
      if (!detail.ok) {
        return detail.failure === 'not_found' ? error(res, 404, 'Conversa não encontrada.')
          : error(res, 502, 'Não consegui ler a conversa no T3 Code.');
      }
    }
    const runT3 = deps.getRunT3();
    if (!runT3) return error(res, 503, 'O comando do T3 Code não foi encontrado. Abra o T3 Code uma vez e tente de novo.');
    const result = await runT3(['thread', 'show', id, '--messages', String(limit), '--json']);
    if (result.code !== 0) return error(res, 502, cleanCliError(result.stderr, 'Não consegui carregar o histórico da conversa.'));
    const items = parseThreadHistory(result.stdout);
    if (!items) return error(res, 502, 'O T3 Code devolveu o histórico em um formato inesperado.');
    json(res, 200, { ok: true, items, total: items.length });
  }

  async function squadAction(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    if (!campaignEngine) return error(res, 503, 'Os esquadrões não estão disponíveis.');
    const body = await readBody(req, res);
    if (!body) return;
    if (pathname === '/api/squads/recipes') {
      const { action, recipe, id } = body;
      if (action === 'save' && isSquadRecipe(recipe)) {
        return json(res, 200, { ok: true, recipe: campaignEngine.saveRecipe(recipe) });
      }
      if (action === 'delete' && hasText(id)) {
        campaignEngine.deleteRecipe(id);
        return json(res, 200, { ok: true });
      }
      return error(res, 400, 'Receita de esquadrão ou ação inválida.');
    }
    if (pathname === '/api/campaigns/start') {
      const { projectId, recipeId, goal, title, worktreeBase, stageOverrides } = body;
      if (!hasText(projectId) || !safeCliText(projectId)
        || !poller.getShell()?.projects.some(project => project.id === projectId && !project.archivedAt)) {
        return error(res, 400, 'Projeto não encontrado.');
      }
      if (!hasText(recipeId)) return error(res, 400, 'Informe a receita do esquadrão.');
      if (!hasText(goal) || goal.length > 20_000) return error(res, 400, 'O objetivo deve ter de um a 20.000 caracteres.');
      if (title !== undefined && (typeof title !== 'string' || !safeCliText(title) || !safeCliText(title.trimStart()))) {
        return error(res, 400, 'O título da campanha não pode começar com "-" nem ter quebras de linha.');
      }
      if (worktreeBase !== undefined && (typeof worktreeBase !== 'string' || worktreeBase.length > 120 || !safeGitRef(worktreeBase))) {
        return error(res, 400, 'A base do ramo isolado é inválida.');
      }
      if (stageOverrides !== undefined && !isStageOverrides(stageOverrides)) {
        return error(res, 400, 'As personalizações das etapas são inválidas.');
      }
      const campaign = await campaignEngine.startCampaign({ projectId, recipeId, goal, title, worktreeBase, stageOverrides });
      syncBackground();
      return json(res, 200, { ok: true, campaign });
    }
    const { campaignId, note } = body;
    if (!hasText(campaignId)) return error(res, 400, 'Informe a campanha.');
    const answer = async (work: Promise<unknown>) => {
      const campaign = await work;
      syncBackground();
      json(res, 200, { ok: true, campaign });
    };
    switch (pathname) {
      case '/api/campaigns/advance':
        if (note !== undefined && typeof note !== 'string') return error(res, 400, 'A observação precisa ser um texto.');
        return answer(campaignEngine.advanceCampaign(campaignId, note));
      case '/api/campaigns/revise':
        if (!hasText(note)) return error(res, 400, 'Escreva uma observação para pedir a revisão.');
        return answer(campaignEngine.reviseCampaign(campaignId, note));
      case '/api/campaigns/retry':
        return answer(campaignEngine.retryCampaign(campaignId));
      case '/api/campaigns/cancel':
        return answer(campaignEngine.cancelCampaign(campaignId));
    }
  }

  function isArenaCompetitors(value: unknown): value is { provider: string; model: string; reasoning?: string }[] {
    return Array.isArray(value) && value.length >= 2 && value.length <= 3 && value.every((item: unknown) => isObject(item)
      && isModelField(item.provider) && item.provider !== '' && isModelField(item.model) && item.model !== ''
      && (item.reasoning === undefined || isModelField(item.reasoning)));
  }

  async function arenaAction(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    if (!arenaEngine) return error(res, 503, 'O Modo Arena não está disponível.');
    const body = await readBody(req, res);
    if (!body) return;
    if (pathname === '/api/arenas/start') {
      const { projectId, title, goal, baseRef, competitors } = body;
      if (!hasText(projectId) || !safeCliText(projectId)
        || !poller.getShell()?.projects.some(project => project.id === projectId && !project.archivedAt)) {
        return error(res, 400, 'Projeto não encontrado.');
      }
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 120 || !safeCliText(title.trim())) {
        return error(res, 400, 'O título do duelo deve ter de 1 a 120 caracteres, sem quebras de linha nem começar com "-".');
      }
      if (!hasText(goal) || goal.length > 20_000) return error(res, 400, 'O objetivo deve ter de 1 a 20.000 caracteres.');
      if (typeof baseRef !== 'string' || baseRef.length > 120 || !safeGitRef(baseRef)) return error(res, 400, 'A base do ramo isolado é inválida.');
      if (!isArenaCompetitors(competitors)) return error(res, 400, 'Escolha 2 ou 3 competidores com provedor e modelo válidos.');
      const arena = await arenaEngine.startArena({
        projectId, title: title.trim(), goal, baseRef,
        competitors: competitors.map(({ provider, model, reasoning }) => ({ provider, model, ...(reasoning && { reasoning }) })),
      });
      syncBackground();
      if (arena.status === 'cancelada') {
        const reason = arena.competitors.find(competitor => competitor.lastError)?.lastError ?? 'O T3 Code não aceitou abrir os competidores.';
        return json(res, 502, { ok: false, error: `Nenhum competidor foi aberto. ${reason}`, arena });
      }
      return json(res, 200, { ok: true, arena });
    }
    const { arenaId } = body;
    if (!hasText(arenaId)) return error(res, 400, 'Informe o duelo.');
    if (pathname === '/api/arenas/pick-winner') {
      const { slot, action, cleanupLosers = false } = body;
      if (slot !== 'A' && slot !== 'B' && slot !== 'C') return error(res, 400, 'Escolha o competidor A, B ou C.');
      if (action !== 'merge' && action !== 'squash' && action !== 'pr_only' && action !== 'keep_branch') {
        return error(res, 400, 'Escolha "merge", "squash", "pr_only" ou "keep_branch".');
      }
      if (typeof cleanupLosers !== 'boolean') return error(res, 400, 'A opção de limpar os perdedores precisa ser verdadeira ou falsa.');
      const result = await arenaEngine.pickWinner({ arenaId, slot, action, cleanupLosers });
      syncBackground();
      return json(res, 200, { ok: true, ...result });
    }
    const { cleanupWorktrees = false } = body;
    if (typeof cleanupWorktrees !== 'boolean') return error(res, 400, 'A opção de limpar as pastas precisa ser verdadeira ou falsa.');
    const result = await arenaEngine.cancelArena(arenaId, cleanupWorktrees);
    syncBackground();
    json(res, 200, { ok: true, ...result });
  }

  async function sentinelAction(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    if (!sentinels) return error(res, 503, 'As sentinelas não estão disponíveis.');
    const body = await readBody(req, res);
    if (!body) return;
    const { id, enabled, missed } = body;
    switch (pathname) {
      case '/api/sentinels/toggle-global':
        if (typeof enabled !== 'boolean') return error(res, 400, 'Informe se as patrulhas automáticas devem ficar ligadas.');
        sentinels.toggleGlobal(enabled);
        break;
      case '/api/sentinels/save': {
        const { name, projectId, schedule, kind, prompt, provider = '', model = '', reasoning = '', readOnlyGuard = true, isolatedWorktree = false } = body;
        if (!hasText(projectId) || !safeCliText(projectId)
          || !poller.getShell()?.projects.some(project => project.id === projectId && !project.archivedAt)) return error(res, 400, 'Projeto não encontrado.');
        if (!hasText(name) || name.length > 80 || !safeCliText(`[Sentinela] ${name}`)) return error(res, 400, 'Informe um nome de 1 a 80 caracteres, sem quebras de linha.');
        if (!hasText(prompt) || prompt.length > 20_000) return error(res, 400, 'Informe instruções de 1 a 20.000 caracteres.');
        if (!isSentinelSchedule(schedule)) return error(res, 400, 'A frequência da sentinela é inválida.');
        if (!isModelField(provider) || !isModelField(model) || !isModelField(reasoning)
          || Boolean(provider) !== Boolean(model) || (reasoning && !model)) return error(res, 400, 'O provedor, modelo ou raciocínio é inválido.');
        const preset = SENTINEL_PRESETS.find(item => item.kind === kind);
        if ((kind !== 'personalizada' && !preset) || (id !== undefined && !hasText(id))
          || typeof readOnlyGuard !== 'boolean' || typeof isolatedWorktree !== 'boolean' || (enabled !== undefined && typeof enabled !== 'boolean')) {
          return error(res, 400, 'A configuração da sentinela é inválida.');
        }
        sentinels.save({ id, name: name.trim(), prompt: prompt.trim(), projectId, schedule, kind: preset?.kind ?? 'personalizada',
          provider, model, reasoning, enabled: enabled ?? true, readOnlyGuard, ...(isolatedWorktree ? { isolatedWorktree } : {}) });
        break;
      }
      case '/api/sentinels/delete':
        if (!hasText(id)) return error(res, 400, 'Informe a sentinela.');
        sentinels.delete(id);
        break;
      case '/api/sentinels/run':
        if (missed === true && id === undefined) await sentinels.runMissed();
        else if (hasText(id) && missed === undefined) await sentinels.runNow(id);
        else return error(res, 400, 'Informe uma sentinela ou solicite a execução das atrasadas.');
        break;
      case '/api/sentinels/mark-seen':
        sentinels.markSeen();
        break;
    }
    syncBackground();
    json(res, 200, { ok: true });
  }

  async function receiveAttachment(req: IncomingMessage, res: ServerResponse, threadId: string | null): Promise<void> {
    const reject = (status: number, message: string) => {
      res.setHeader('Connection', 'close');
      error(res, status, message);
    };
    const length = req.headers['content-length'];
    if (length === undefined) return reject(411, 'Informe o tamanho do anexo.');
    if (!/^\d+$/.test(length)) return reject(400, 'Tamanho do anexo inválido.');
    const sizeBytes = Number(length);
    const tooLarge = () => reject(413, 'O anexo passou de 50 MiB.');
    const mimeType = req.headers['x-guarnicao-mime'];
    if (typeof mimeType === 'string' && isImageAttachment(mimeType) && sizeBytes > MAX_IMAGE_ATTACHMENT_BYTES) {
      return reject(413, 'A imagem passou de 10 MiB.');
    }
    if (sizeBytes > MAX_ATTACHMENT_BYTES) return tooLarge();
    if (!poller.getShell()?.threads.some(thread => thread.id === threadId)) return reject(400, 'Conversa não encontrada.');
    const rawName = req.headers['x-guarnicao-name'];
    let name: string;
    try { name = typeof rawName === 'string' ? decodeURIComponent(rawName) : ''; }
    catch { return reject(400, 'Nome de anexo inválido.'); }
    if (typeof mimeType !== 'string') return reject(400, 'Tipo de arquivo inválido.');
    const meta = { name, mimeType, sizeBytes };
    const validation = validateAttachmentMeta(meta);
    if (!validation.ok) return reject(400, validation.error);
    if (!deps.uploadAttachment) return reject(503, 'O envio de anexos não está disponível.');
    if (activeUploads >= 2) return reject(429, 'Muitos anexos sendo enviados ao mesmo tempo. Aguarde um instante.');
    activeUploads++;
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        // Deixe o 408 sair antes de fechar o socket da requisição.
        res.once('finish', () => req.destroy());
        reject(408, 'O envio do anexo ficou parado. Tente de novo.');
      }, deps.attachmentIdleMs ?? 30_000);
      try {
        for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
          if (timedOut) return;
          timer.refresh();
          size += chunk.length;
          if (size > sizeBytes) return reject(400, 'O tamanho recebido não corresponde ao tamanho informado.');
          chunks.push(chunk);
        }
      } catch (cause) {
        if (timedOut) return;
        throw cause;
      } finally {
        clearTimeout(timer);
      }
      if (timedOut) return;
      if (size !== sizeBytes) return reject(400, 'O tamanho recebido não corresponde ao tamanho informado.');
      const bytes = Buffer.concat(chunks, size);
      chunks.length = 0;
      const result = await deps.uploadAttachment(meta, bytes);
      if (!result.ok) return error(res, 502, result.message || 'Não foi possível enviar o anexo.');
      json(res, 200, { ok: true, attachment: result.attachment });
    } finally {
      activeUploads--;
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { host, origin } = req.headers;
    const method = req.method ?? '';
    const token = req.headers['x-guarnicao-token'];
    const check = checkRequest({ method, host, origin, token: typeof token === 'string' ? token : undefined }, deps.csrfToken);
    if (!check.ok) return error(res, check.status, check.reason);
    const target = req.url ?? '/';
    if (!target.startsWith('/') || target.startsWith('//')) return error(res, 400, 'Endereço da solicitação inválido.');
    const url = new URL(target, 'http://localhost');
    let pathname: string;
    try { pathname = decodeURIComponent(target.split('?', 1)[0]); }
    catch { return error(res, 400, 'Endereço da solicitação inválido.'); }
    if (method === 'GET') {
      switch (pathname) {
        case '/api/boot': return json(res, 200, { token: deps.csrfToken });
        case '/api/events': return events(res);
        case '/api/sentinels': return sentinels ? json(res, 200, sentinels.snapshot()) : error(res, 503, 'As sentinelas não estão disponíveis.');
        case '/api/arenas': return json(res, 200, { ok: true, arenas: arenaEngine?.list() ?? [] });
        case '/api/squads': return json(res, 200, { ok: true, recipes: [], campaigns: [], ...campaignEngine?.list() });
        case '/api/models': {
          const catalog = await deps.fetchModels();
          const favorites = readModelOptions(deps.home).map(option => ({ ...option, ...catalog?.get(option.provider)?.get(option.model) }));
          const all = Array.from(catalog ?? []).flatMap(([provider, models]) =>
            Array.from(models, ([model, details]) => ({ provider, model, ...details })));
          return json(res, 200, { favorites, all, options: favorites });
        }
        case '/api/workflows': return json(res, 200, await listWorkflows(deps.getRunT3));
        case '/api/config': return json(res, 200, configView(configStore.load(), poller.getShell()));
        case '/api/obsidian/project': {
          const project = poller.getShell()?.projects.find(item => item.id === url.searchParams.get('projectId'));
          if (!project) return error(res, 404, 'Projeto não encontrado.');
          const vault = configStore.load().obsidianVaultPath ?? defaultObsidianVault();
          return json(res, 200, await readObsidianProject(vault, project.workspaceRoot, project.title));
        }
        case '/api/docs/project':
        case '/api/docs/file': {
          // A pasta vem do shell do T3 Code, nunca do cliente; o cliente só informa um nome relativo permitido.
          const project = poller.getShell()?.projects.find(item => item.id === url.searchParams.get('projectId') && item.archivedAt === null);
          if (!project?.workspaceRoot) return error(res, 404, 'Projeto não encontrado.');
          if (pathname === '/api/docs/project') return json(res, 200, readRepoDocs(project.workspaceRoot));
          const result = readRepoDocFile(project.workspaceRoot, url.searchParams.get('file'));
          return result.ok ? json(res, 200, result.doc) : error(res, result.status, result.error);
        }
        case '/api/energy': {
          const raw = await deps.fetchRawConfig?.();
          return json(res, 200, parseProviderEnergy(raw, poller.getShell()?.threads ?? []));
        }
        case '/api/commands': {
          const shell = poller.getShell();
          const thread = shell?.threads.find(item => item.id === url.searchParams.get('id'));
          if (!thread) return json(res, 200, { items: [] });
          const entry = (await deps.fetchCommands())?.get(thread.modelSelection?.instanceId || thread.providerInstanceId);
          const cwd = thread.worktreePath || shell?.projects.find(project => project.id === thread.projectId)?.workspaceRoot || '';
          const snapshot = cwd ? entry?.snapshots.find(item => samePath(item.cwd, cwd)) : undefined;
          return json(res, 200, { items: snapshot?.commands ?? entry?.commands ?? [] });
        }
        case '/api/delivery':
        case '/api/delivery/image': {
          const shell = poller.getShell();
          const thread = shell?.threads.find(item => item.id === url.searchParams.get('id'));
          if (!thread) return error(res, 404, 'Conversa não encontrada.');
          const project = shell?.projects.find(item => item.id === thread.projectId);
          if (!project?.workspaceRoot) return error(res, 404, 'Projeto não encontrado.');
          if (pathname === '/api/delivery/image') {
            return deliveryImage(res, thread.worktreePath || project.workspaceRoot, url.searchParams.get('file') ?? '');
          }
          const detail = await deps.fetchDetail(thread.id);
          if (!detail.ok) return error(res, 502, 'Não consegui ler a conversa no T3 Code.');
          return json(res, 200, await inspectDelivery({ thread, projection: detail.data,
            projectPath: project.workspaceRoot, projectTitle: project.title, runGit: git, runDiff: gitDiff }));
        }
        case '/api/repo-health': {
          const hidden = new Set(configStore.load().hidden);
          const targets = (poller.getShell()?.projects ?? [])
            .filter(project => project.archivedAt === null && !hidden.has(project.id) && project.workspaceRoot)
            .map(project => ({ id: project.id, path: project.workspaceRoot }));
          return json(res, 200, { ok: true, items: await repoHealth.getMany(targets) });
        }
        case '/api/github/project': {
          // A pasta vem do shell do T3 Code, nunca do cliente.
          const project = poller.getShell()?.projects.find(item => item.id === url.searchParams.get('projectId') && item.archivedAt === null);
          if (!project?.workspaceRoot) return error(res, 404, 'Projeto não encontrado.');
          return json(res, 200, await github.get({ id: project.id, path: project.workspaceRoot }, url.searchParams.get('refresh') === '1'));
        }
        case '/api/runner/scripts': return runnerScripts(res, url.searchParams);
        case '/api/runner/list': return json(res, 200, { ok: true, processes: runner.list() });
        case '/api/runner/logs': {
          const logs = runner.logs(url.searchParams.get('runId') ?? '');
          if (!logs) return error(res, 404, 'Esse processo não existe mais.');
          return json(res, 200, { ok: true, ...logs });
        }
        case '/api/runner/stream': return runnerStream(res);
        case '/api/thread': return threadView(res, url.searchParams.get('id') ?? '');
        case '/api/thread/history': return threadHistory(res, url.searchParams.get('id') ?? '', url.searchParams.get('messages'));
        default: if (deps.staticDir) return serveStatic(res, deps.staticDir, pathname);
      }
    }
    const notFound = () => error(res, 404, 'Caminho não encontrado.');
    if (method !== 'POST') return notFound();
    switch (pathname) {
      case '/api/attachments':
        return receiveAttachment(req, res, url.searchParams.get('threadId'));
      case '/api/runner/start':
      case '/api/runner/stop':
      case '/api/runner/verify':
        return runnerAction(req, res, pathname);
      case '/api/arenas/start':
      case '/api/arenas/pick-winner':
      case '/api/arenas/cancel':
        return arenaAction(req, res, pathname);
      case '/api/sentinels/toggle-global':
      case '/api/sentinels/save':
      case '/api/sentinels/delete':
      case '/api/sentinels/run':
      case '/api/sentinels/mark-seen':
        return sentinelAction(req, res, pathname);
      case '/api/squads/recipes':
      case '/api/campaigns/start':
      case '/api/campaigns/advance':
      case '/api/campaigns/revise':
      case '/api/campaigns/retry':
      case '/api/campaigns/cancel':
        return squadAction(req, res, pathname);
    }
    const body = await readBody(req, res);
    if (!body) return;
    const shell = poller.getShell();
    const threads = shell?.threads ?? [];
    const { threadId, projectId, provider, model, answers } = body;
    const thread = threads.find(item => item.id === threadId);
    const unknownThread = () => error(res, 400, 'Conversa não encontrada.');
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const badText = () => error(res, 400, 'O texto precisa ter entre 1 e 20.000 caracteres.');
    let args: string[];
    let stdinText: string | undefined;

    switch (pathname) {
      case '/api/config': {
        const { rootFolder, hidden } = body;
        if (typeof rootFolder !== 'string' || !rootFolder || !(await stat(rootFolder).catch(() => null))?.isDirectory()) {
          return error(res, 400, 'Essa pasta não existe.');
        }
        if (!Array.isArray(hidden) || !hidden.every(id => typeof id === 'string')) {
          return error(res, 400, 'Configuração inválida.');
        }
        const { slots, colors, obsidianVaultPath } = body;
        if (obsidianVaultPath !== undefined && (typeof obsidianVaultPath !== 'string'
          || (obsidianVaultPath !== '' && !(await stat(obsidianVaultPath).catch(() => null))?.isDirectory()))) {
          return error(res, 400, 'A pasta do cofre Obsidian não existe ou é inválida.');
        }
        if (slots !== undefined) {
          if (!isSlots(slots)) return error(res, 400, 'As vagas precisam estar entre 1 e 13.');
          const occupied = new Set<number>();
          const hiddenIds = new Set(hidden);
          for (const project of shell?.projects ?? []) {
            if (project.archivedAt !== null || hiddenIds.has(project.id) || !Object.hasOwn(slots, project.id)) continue;
            const slot = slots[project.id];
            if (occupied.has(slot)) return error(res, 400, 'Dois projetos visíveis não podem ocupar a mesma vaga.');
            occupied.add(slot);
          }
        }
        if (colors !== undefined && !isColors(colors)) return error(res, 400, 'Escolha uma cor de facção válida.');
        const next = {
          ...configStore.load(), rootFolder, hidden, ...(slots !== undefined && { slots }), ...(colors !== undefined && { colors }),
          ...(obsidianVaultPath !== undefined && { obsidianVaultPath }),
        };
        configStore.save(next);
        refresh(false);
        return json(res, 200, configView(next, shell));
      }
      case '/api/docs/todo/toggle': {
        const project = shell?.projects.find(item => item.id === projectId && item.archivedAt === null);
        if (!project?.workspaceRoot) return error(res, 404, 'Projeto não encontrado.');
        const { file, line, done } = body;
        if (typeof file !== 'string' || typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1
          || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 2000 || typeof done !== 'boolean') {
          return error(res, 400, 'Tarefa inválida.');
        }
        const result = toggleRepoDocTodo(project.workspaceRoot, { file, line, text: body.text, done });
        if (!result.ok) return error(res, result.status, result.error);
        return json(res, 200, readRepoDocs(project.workspaceRoot));
      }
      case '/api/obsidian/todo':
      case '/api/obsidian/diary': {
        const project = shell?.projects.find(item => item.id === projectId);
        if (!project) return error(res, 404, 'Projeto não encontrado.');
        const vault = configStore.load().obsidianVaultPath ?? defaultObsidianVault();
        const { workspaceRoot, title: projectTitle } = project;
        let result;
        if (pathname === '/api/obsidian/todo') {
          const { lineIndex, text, done } = body;
          if (typeof lineIndex !== 'number' || !Number.isSafeInteger(lineIndex) || lineIndex < 0
            || typeof text !== 'string' || !text || typeof done !== 'boolean') {
            return error(res, 400, 'Pendência inválida.');
          }
          result = toggleObsidianTodo(vault, workspaceRoot, projectTitle, { lineIndex, text, done });
        } else {
          const { title, summary } = body;
          if (typeof title !== 'string' || typeof summary !== 'string') {
            return error(res, 400, 'Informe o título e o resumo da entrada no Diário.');
          }
          result = appendObsidianDiary(vault, workspaceRoot, projectTitle, { title, summary });
        }
        if (!result.ok) return error(res, result.status, result.error);
        return json(res, 200, await readObsidianProject(vault, workspaceRoot, projectTitle));
      }
      case '/api/delivery/merge':
      case '/api/delivery/discard': {
        if (!thread) return unknownThread();
        const project = shell?.projects.find(item => item.id === thread.projectId);
        if (!project?.workspaceRoot) return error(res, 404, 'Projeto não encontrado.');
        const discard = pathname === '/api/delivery/discard';
        const target = { projectPath: project.workspaceRoot, worktreePath: thread.worktreePath, branch: thread.branch, runGit: git };
        let result;
        if (discard) result = await discardWorktree(target);
        else {
          // Tudo é validado antes de qualquer chamada ao Git; a mensagem de commit só chega ao Git pelo stdin.
          const { strategy = 'merge', cleanupWorktree = false, commitMessage } = body;
          if (strategy !== 'merge' && strategy !== 'squash') return error(res, 400, 'Escolha a estratégia "merge" ou "squash".');
          if (typeof cleanupWorktree !== 'boolean') return error(res, 400, 'A opção de limpar o ramo precisa ser verdadeira ou falsa.');
          const message = typeof commitMessage === 'string' ? commitMessage.trim() : commitMessage;
          if (message !== undefined && (typeof message !== 'string' || message.length < 1 || message.length > 500 || message.includes('\0'))) {
            return error(res, 400, 'A mensagem do commit precisa ter entre 1 e 500 caracteres.');
          }
          result = await mergeWorktree({ ...target, strategy: strategy as MergeStrategy, cleanupWorktree, commitMessage: message });
        }
        if (!result.ok) return json(res, 409, { ok: false, error: result.error, ...(result.conflicts?.length && { conflicts: result.conflicts }) });
        campaignEngine?.markDeliverySettled({ threadId: thread.id, branch: thread.branch }, discard ? 'discarded' : 'merged');
        let dismissalWarning: string | undefined;
        if ((discard || body.dismiss === true) && !ACTIVE_STATUSES.has(thread.status)
          && thread.lineage.parentThreadId === null && !thread.settledAt) {
          const settled = await deps.sendCommand({ type: 'thread.settle', threadId: thread.id }).catch(() => null);
          if (!settled?.ok) dismissalWarning = 'A ação no Git foi concluída, mas não consegui dispensar a missão.';
        }
        refresh(true);
        const warning = [result.warning, dismissalWarning].filter(Boolean).join(' ');
        return json(res, 200, { ...result, ...(warning && { warning }) });
      }
      case '/api/github/pr/create': {
        if (!thread) return unknownThread();
        const project = shell?.projects.find(item => item.id === thread.projectId);
        if (!project?.workspaceRoot) return error(res, 404, 'Projeto não encontrado.');
        // Tudo é validado antes de qualquer processo; projeto, ramo e pasta vêm da conversa no servidor, nunca do cliente.
        const fields = validatePrFields({ title: body.title, body: body.body, draft: body.draft });
        if (!fields.ok) return error(res, 400, fields.error);
        const targetBranch = await resolveTargetBranch(project.workspaceRoot, git);
        const result = await createGithubPr({
          projectPath: project.workspaceRoot, worktreePath: thread.worktreePath, branch: thread.branch, targetBranch,
          title: fields.title, body: fields.body, draft: fields.draft, runGit: git, runGh: gh,
          onCreated: () => github.invalidate(project.id),
        });
        if (!result.ok) return error(res, 409, result.error);
        return json(res, 200, { ok: true, url: result.url });
      }
      case '/api/stop':
        if (!thread) return unknownThread();
        return send(res, { type: 'thread.stop', threadId: rootThreadId(thread.id, threads), reason: 'Parado pelo CodeCraft' });
      case '/api/answer':
        if (thread?.pendingRuntimeRequest?.kind !== 'user_input') return error(res, 409, 'Essa pergunta já foi respondida.');
        if (!isAnswers(answers)) return error(res, 400, 'As respostas são inválidas.');
        return send(res, { type: 'runtime-request.respond', threadId: thread.id, requestId: thread.pendingRuntimeRequest.id, answers });
      case '/api/dismiss':
        if (!thread || thread.lineage.parentThreadId !== null || ACTIVE_STATUSES.has(thread.status)) {
          return error(res, 409, 'Só dá para dispensar uma missão que já terminou.');
        }
        return send(res, { type: 'thread.settle', threadId: thread.id });
      case '/api/model': {
        if (!thread) return unknownThread();
        const { reasoning } = body;
        if (typeof model !== 'string' || !model) return error(res, 400, 'Modelo não disponível.');
        const currentProvider = thread.modelSelection?.instanceId || thread.providerInstanceId;
        // Outro provedor é aceito: o T3 Code passa o contexto da conversa para ele (handoff) na próxima mensagem.
        const instanceId = typeof body.provider === 'string' && body.provider ? body.provider : currentProvider;
        const details = (await deps.fetchModels())?.get(instanceId)?.get(model);
        if (!details) return error(res, 400, 'Esse modelo não está disponível para esta conversa.');
        const current = thread.modelSelection;
        // Trocar de modelo zera as opções antigas (cada modelo tem as suas); manter o modelo preserva as demais.
        let options = current?.model === model && instanceId === currentProvider ? [...(current.options ?? [])] : [];
        const descriptor = details.reasoning;
        if (reasoning === '') {
          // "Padrão do modelo": tira o nível escolhido antes, para o T3 Code usar o padrão.
          if (descriptor) options = options.filter(option => option.id !== descriptor.id);
        } else if (reasoning !== undefined) {
          if (typeof reasoning !== 'string' || !descriptor?.options.some(option => option.id === reasoning)) {
            return error(res, 400, 'Nível de raciocínio não disponível.');
          }
          options = [...options.filter(option => option.id !== descriptor.id), { id: descriptor.id, value: reasoning }];
        }
        return send(res, { type: 'thread.model-selection.set', threadId: thread.id, modelSelection: { instanceId, model, options } });
      }
      case '/api/projects/add': {
        // A mesma pasta raiz que GET /api/config mostra, mesmo antes de o usuário salvar.
        const rootFolder = configStore.load().rootFolder || defaultRootFolder(shell?.projects ?? []);
        const folder = typeof body.path === 'string' && body.path ? path.resolve(body.path) : '';
        if (!folder || !rootFolder || !isInside(rootFolder, folder) || !(await stat(folder).catch(() => null))?.isDirectory()) {
          return error(res, 400, 'Escolha uma pasta existente dentro da pasta raiz.');
        }
        const [realRoot, realFolder] = await Promise.all([realpath(rootFolder), realpath(folder)]).catch(() => []);
        if (!realRoot || !realFolder || !isInside(realRoot, realFolder)) {
          return error(res, 400, 'Escolha uma pasta existente dentro da pasta raiz.');
        }
        args = ['project', 'add', folder];
        break;
      }
      case '/api/projects/open-folder': {
        const project = shell?.projects.find(item => item.id === projectId && item.archivedAt === null);
        if (!project?.workspaceRoot) return error(res, 404, 'Projeto não encontrado.');
        const { worktreePath } = body;
        if (worktreePath !== undefined && (!hasText(worktreePath) || !path.isAbsolute(worktreePath))) return error(res, 400, 'O caminho do ramo isolado é inválido.');
        const worktrees = threads.flatMap(item => item.projectId === project.id && item.worktreePath ? [item.worktreePath] : []);
        const [requested, ...allowed] = await Promise.all(
          [worktreePath ?? project.workspaceRoot, project.workspaceRoot, ...worktrees].map(item => realpath(item).catch(() => null)),
        );
        if (!requested || !(await stat(requested).catch(() => null))?.isDirectory()) return error(res, 404, 'Essa pasta não existe mais.');
        // Só a raiz do projeto ou o ramo isolado de uma conversa DESTE projeto; nada fora disso.
        const within = (base: string | null) => base !== null && (samePath(base, requested)
          || (isInside(base, requested) && !path.relative(base, requested).startsWith('..') && !path.isAbsolute(path.relative(base, requested))));
        if (!allowed.some(within)) return error(res, 400, 'Essa pasta não pertence ao projeto.');
        const opened = await openFolder(requested);
        if (!opened.ok) return error(res, 500, opened.error);
        return json(res, 200, { ok: true });
      }
      case '/api/projects/rename': {
        const project = shell?.projects.find(item => item.id === projectId);
        if (!project) return error(res, 400, 'Projeto não encontrado.');
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        if (!title || title.length > 80) return error(res, 400, 'O nome do projeto precisa ter entre 1 e 80 caracteres.');
        if (!safeCliText(title)) return error(res, 400, 'O nome do projeto não pode começar com "-" nem ter quebras de linha.');
        args = ['project', 'rename', project.id, title];
        break;
      }
      case '/api/message': {
        if (!thread) return unknownThread();
        const raw = body.attachments;
        const attachments: ChatAttachmentRef[] = [];
        if (raw !== undefined) {
          if (!Array.isArray(raw) || raw.length > 8) return error(res, 400, 'Informe até 8 anexos por mensagem.');
          for (const value of raw) {
            const attachment = parseAttachment(value);
            if (!attachment) return error(res, 400, 'A mensagem contém um anexo inválido.');
            attachments.push(attachment);
          }
        }
        if (text.length > 20000 || (!text && !attachments.length)) return badText();
        if (attachments.length) {
          if (!deps.sendWithAttachments) return error(res, 503, 'O envio de mensagens com anexos não está disponível.');
          const result = await deps.sendWithAttachments(thread.id, text, attachments);
          if (!result.ok) return error(res, 502, result.message || 'Não foi possível enviar a mensagem com anexos.');
          refresh(true);
          return json(res, 200, { ok: true });
        }
        args = ['thread', 'send', thread.id, '-', '--json'];
        stdinText = text;
        break;
      }
      case '/api/missions': {
        const { reasoning, title: rawTitle, autoTitle, worktreeBase, branchName } = body;
        const badReasoning = () => error(res, 400, 'Nível de raciocínio não disponível.');
        if (typeof projectId !== 'string' || !shell?.projects.some(project => project.id === projectId && !project.archivedAt)) {
          return error(res, 400, 'Projeto não encontrado.');
        }
        if (!text || text.length > 20000) return badText();
        if (rawTitle !== undefined && (typeof rawTitle !== 'string' || rawTitle.length > 120)) {
          return error(res, 400, 'O título curto pode ter até 120 caracteres.');
        }
        if (typeof rawTitle === 'string' && rawTitle.trim() && !safeCliText(rawTitle.trim())) {
          return error(res, 400, 'O título curto não pode começar com "-" nem ter quebras de linha.');
        }
        if (worktreeBase !== undefined && (typeof worktreeBase !== 'string' || worktreeBase.length > 120 || !safeGitRef(worktreeBase))) {
          return error(res, 400, 'A base do ramo isolado é inválida.');
        }
        if (branchName !== undefined && (!worktreeBase || typeof branchName !== 'string' || branchName.length > 120 ||
          !/^[A-Za-z0-9._/-]+$/.test(branchName) || !safeGitRef(branchName))) {
          return error(res, 400, 'O nome do novo ramo é inválido ou não há uma base definida.');
        }
        let selection: { provider: string; model: string; option?: string } | undefined;
        const wantsReasoning = reasoning !== undefined && reasoning !== '';
        if (wantsReasoning && (typeof reasoning !== 'string' || typeof provider !== 'string' || typeof model !== 'string')) return badReasoning();
        if (provider !== undefined || model !== undefined) {
          if (typeof provider !== 'string' || typeof model !== 'string') return error(res, 400, 'Modelo não disponível.');
          const favorite = readModelOptions(deps.home).some(option => option.provider === provider && option.model === model);
          const catalog = !favorite || wantsReasoning ? await deps.fetchModels() : null;
          const details = catalog?.get(provider)?.get(model);
          if (!favorite && !details) return error(res, 400, 'Modelo não disponível.');
          selection = { provider, model };
          if (wantsReasoning) {
            const descriptor = details?.reasoning;
            if (!descriptor?.options.some(option => option.id === reasoning)) return badReasoning();
            selection.option = `${descriptor.id}=${reasoning}`;
          }
        }
        args = threadStartArgs(projectId, { title: rawTitle?.trim(), autoTitle: autoTitle !== false, worktreeBase, branchName, selection });
        stdinText = text;
        break;
      }
      default: return notFound();
    }
    const runT3 = deps.getRunT3();
    if (!runT3) return error(res, 503, 'O comando do T3 Code não foi encontrado. Abra o T3 Code uma vez e tente de novo.');
    const result = stdinText === undefined ? await runT3(args) : await runT3(args, stdinText);
    if (result.code !== 0) return error(res, 502, cleanCliError(result.stderr));
    refresh(true);
    if (pathname !== '/api/missions') return json(res, 200, { ok: true });
    let missionId: string | null = null;
    try {
      const value: unknown = JSON.parse(result.stdout);
      if (isObject(value) && typeof value.threadId === 'string') missionId = value.threadId;
    } catch { /* The CLI may succeed without a usable id. */ }
    json(res, 200, { ok: true, threadId: missionId });
  }

  // Quando o último trabalho em segundo plano termina e não há abas abertas, o poller e as sentinelas descansam.
  const stopWhenIdle = poller.onChange(() => {
    if (connections === 0 && !backgroundWork()) stopBackground();
  });
  const server = http.createServer((req, res) => {
    void handle(req, res).catch((cause: unknown) => {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else if (cause instanceof CampaignError) error(res, 400, cause.message);
      else if (cause instanceof ArenaError) {
        json(res, cause.status, { ok: false, error: cause.message, ...(cause.conflicts?.length && { conflicts: cause.conflicts }) });
      } else if (cause instanceof SentinelError) error(res, cause.status, cause.message);
      else if (cause instanceof RunnerError) error(res, cause.status, cause.message);
      else error(res, 500, 'O CodeCraft não conseguiu concluir a solicitação.');
    });
  });
  // O hook onShell (sentinelas) termina depois da publicação do mapa e pode não gerar nova mudança:
  // uma checagem periódica garante que o poller descanse quando o trabalho em segundo plano acabar.
  const idleCheck = setInterval(() => {
    if (connections === 0 && !backgroundWork()) stopBackground();
  }, 30_000);
  idleCheck.unref();
  server.once('close', () => {
    stopWhenIdle();
    clearInterval(idleCheck);
  });
  return server;
}
