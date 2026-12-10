import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { ArenaCompetitor, ArenaMatch } from '../shared/types';
import { discardWorktree, inspectDelivery, mergeWorktree, type ActionResult, type RunGit } from './delivery';
import { samePath } from './folders';
import { atomicWriteFileSync } from './fsAtomic';
import { safeCliText, safeGitRef } from './security';
import { detailThreadDefaults, threadStartArgs } from './squads/engine';
import type { T3Projection, T3Response, T3Shell, T3Thread } from './t3/api';
import { cleanCliError, type RunT3 } from './t3/cli';
import type { T3Command } from './t3/commands';
import type { ModelCatalog } from './t3/models';
import { manaOf } from './world/chat';
import { ACTIVE_STATUSES, heroStateOf, needsUser } from './world/heroes';

// ----- Persistência -----

export interface ArenaStore { load(): ArenaMatch[]; save(matches: ArenaMatch[]): void }

const ARENA_LIMIT = 30;
const MATCH_STATUSES: ReadonlySet<string> = new Set<ArenaMatch['status']>(['rodando', 'pronta_comparacao', 'encerrada', 'cancelada']);
// Duelos que ainda dependem do motor ou do usuário: nunca podem ser descartados pelo corte.
const ACTIVE_MATCH: ReadonlySet<ArenaMatch['status']> = new Set<ArenaMatch['status']>(['rodando', 'pronta_comparacao']);

function isStoredMatch(value: unknown): value is ArenaMatch {
  if (value === null || typeof value !== 'object') return false;
  const { id, createdAt, status, competitors } = value as Partial<ArenaMatch>;
  return typeof id === 'string' && id !== '' && typeof createdAt === 'string' && typeof status === 'string'
    && MATCH_STATUSES.has(status) && Array.isArray(competitors);
}

function normalize(matches: readonly ArenaMatch[]): ArenaMatch[] {
  const sorted = [...matches].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let room = Math.max(0, ARENA_LIMIT - sorted.filter(match => ACTIVE_MATCH.has(match.status)).length);
  return sorted.filter(match => {
    if (ACTIVE_MATCH.has(match.status)) return true;
    if (room === 0) return false;
    room--;
    return true;
  });
}

export function fileArenaStore(filePath: string): ArenaStore {
  return {
    load() {
      let text: string;
      try { text = fs.readFileSync(filePath, 'utf8'); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return [];
      }
      let saved: { arenas?: unknown } | null;
      try { saved = JSON.parse(text) as { arenas?: unknown } | null; }
      catch { return []; } // JSON corrompido: começa vazio em vez de derrubar a API com erro 500
      return Array.isArray(saved?.arenas) ? normalize(saved.arenas.filter(isStoredMatch)) : [];
    },
    save(matches) {
      atomicWriteFileSync(filePath, JSON.stringify({ arenas: normalize(matches) }, null, 2));
    },
  };
}

// ----- Motor -----

/** Erro de uso do duelo; `status` é o código HTTP correspondente e `conflicts` lista os arquivos em conflito de um merge recusado. */
export class ArenaError extends Error {
  status: 400 | 404 | 409 | 502 | 503;
  conflicts?: string[];
  constructor(message: string, status: 400 | 404 | 409 | 502 | 503 = 409, conflicts?: string[]) {
    super(message);
    this.status = status;
    this.conflicts = conflicts;
  }
}

export interface ArenaEngineDeps {
  store: ArenaStore;
  getRunT3(): RunT3 | null;
  fetchDetail(threadId: string): Promise<T3Response<T3Projection>>;
  sendCommand(command: T3Command): Promise<{ ok: boolean }>;
  getShell(): T3Shell | null;
  refresh(forceShell?: boolean): Promise<void> | void;
  now(): Date;
  fetchModels(): Promise<ModelCatalog | null>;
  runGit: RunGit;
  /** Avisa o motor de esquadrões quando um ramo é aplicado ou descartado (mesmo gancho das rotas de entrega). */
  markDeliverySettled?(target: { threadId?: string; branch?: string | null }, outcome: 'merged' | 'discarded'): unknown;
  /** Gera o id do duelo (os testes injetam um fixo para conferir os nomes dos ramos). */
  newId?(): string;
}

export interface ArenaCompetitorInput { provider: string; model: string; reasoning?: string }
export interface StartArenaInput { projectId: string; title: string; goal: string; baseRef: string; competitors: ArenaCompetitorInput[] }
export type ArenaWinnerAction = 'merge' | 'squash' | 'pr_only' | 'keep_branch';
export interface PickWinnerInput { arenaId: string; slot: ArenaCompetitor['slot']; action: ArenaWinnerAction; cleanupLosers: boolean }
export interface ArenaCleanupReport { slot: ArenaCompetitor['slot']; ok: boolean; message: string }
export interface PickWinnerResult { arena: ArenaMatch; message: string; warning?: string; cleanup: ArenaCleanupReport[] }
export interface CancelArenaResult { arena: ArenaMatch; warnings: string[]; cleanup: ArenaCleanupReport[] }

const SLOTS = ['A', 'B', 'C'] as const;
const FINAL_STATUSES: ReadonlySet<ArenaCompetitor['status']> = new Set<ArenaCompetitor['status']>(['concluido', 'falhou', 'descartado', 'vencedor']);
const ACTIONS: ReadonlySet<string> = new Set<ArenaWinnerAction>(['merge', 'squash', 'pr_only', 'keep_branch']);
const MAX_READ_ATTEMPTS = 3;
const MAX_UNREADABLE_ATTEMPTS = 5;
/** Tempo que uma abertura interrompida espera o T3 Code terminar de criar a conversa antes de ser dada como falha. */
const PENDING_GRACE_MS = 60_000;
const INTERRUPTED_BEFORE_START = 'A abertura deste competidor foi interrompida antes de começar. Inicie um novo duelo.';
const INTERRUPTED_START = 'A abertura deste competidor foi interrompida antes da confirmação do T3 Code. Confira as conversas do projeto.';
const EMPTY_PROJECTION: T3Projection = { turnItems: [], subagents: [], providerTurns: [], messages: [] };
const noDiff = async () => ({ ok: false, text: '', truncated: false });

const slugOf = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** `arena/<slug>-<id8>-a|b|c`: ASCII seguro, distinto por competidor e válido em `safeGitRef`. */
export function makeArenaBranch(title: string, id: string, slot: ArenaCompetitor['slot']): string {
  const slug = slugOf(title).slice(0, 40).replace(/-+$/, '') || 'duelo';
  const short = id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toLowerCase() || 'semid';
  return `arena/${slug}-${short}-${slot.toLowerCase()}`;
}

function threadTitleOf(title: string, slot: ArenaCompetitor['slot']): string {
  const suffix = ` — Arena ${slot}`;
  return `${title.slice(0, 120 - suffix.length).trimEnd()}${suffix}`;
}

function lastAssistantText(projection: T3Projection): string {
  const item = [...projection.turnItems].sort((a, b) => b.ordinal - a.ordinal)
    .find(candidate => candidate.type === 'assistant_message' && candidate.text?.trim());
  return (item?.text ?? [...projection.messages].reverse().find(message => message.role === 'assistant' && message.text.trim())?.text ?? '').trim();
}

function elapsedMs(startedAt: string | null, end: string): number | null {
  const ms = startedAt ? Date.parse(end) - Date.parse(startedAt) : NaN;
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

function isModelText(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= 120 && value === value.trim() && safeCliText(value);
}

export function createArenaEngine(deps: ArenaEngineDeps) {
  const { store } = deps;
  const inFlight = new Set<string>();
  // Tentativas seguidas de ler a conversa de um competidor; só em memória, recomeça do zero ao reiniciar.
  const unreadable = new Map<string, number>();
  const readAttempts = new Map<string, number>();
  const list = () => store.load();
  const now = () => deps.now().toISOString();

  function persist(match: ArenaMatch): void {
    match.updatedAt = now();
    store.save([match, ...list().filter(item => item.id !== match.id)]);
  }

  /** A atualização do poller já publica as mudanças do hook; ações HTTP pedem um refresh ao terminar. */
  async function published<T>(work: Promise<T>): Promise<T> {
    const result = await work;
    try { await deps.refresh(true); } catch { /* O próximo ciclo publica o duelo salvo. */ }
    return result;
  }

  /** Confere existência e ação concorrente de forma síncrona: quem chama já registra o duelo em `inFlight` antes de qualquer `await`. */
  function claim(id: string): ArenaMatch {
    const match = list().find(item => item.id === id);
    if (!match) throw new ArenaError('Duelo não encontrado.', 404);
    if (inFlight.has(id)) throw new ArenaError('Já há uma ação em andamento neste duelo.', 409);
    return match;
  }

  // ----- Abertura -----

  async function resolveSelections(competitors: ArenaCompetitorInput[]) {
    const catalog = await deps.fetchModels();
    if (!catalog) throw new ArenaError('Não consegui ler o catálogo de modelos do T3 Code. Confira se ele está aberto.', 502);
    return competitors.map((input, index) => {
      const slot = SLOTS[index];
      const { provider, model, reasoning } = input;
      if (!isModelText(provider) || !isModelText(model)) throw new ArenaError(`Escolha um provedor e um modelo válidos para o competidor ${slot}.`, 400);
      const details = catalog.get(provider)?.get(model);
      if (!details) throw new ArenaError(`O modelo do competidor ${slot} não está disponível no T3 Code.`, 400);
      if (reasoning === undefined || reasoning === '') {
        return { slot, provider, model, label: details.label, selection: { provider, model } };
      }
      const descriptor = details.reasoning;
      if (!isModelText(reasoning) || !descriptor?.options.some(option => option.id === reasoning)) {
        throw new ArenaError(`Nível de raciocínio não disponível para o competidor ${slot}.`, 400);
      }
      return { slot, provider, model, reasoning, label: `${details.label} (${reasoning})`,
        selection: { provider, model, option: `${descriptor.id}=${reasoning}` } };
    });
  }

  async function launch(match: ArenaMatch, competitor: ArenaCompetitor, selection: { provider: string; model: string; option?: string },
    runT3: RunT3): Promise<void> {
    const args = threadStartArgs(match.projectId, {
      title: threadTitleOf(match.title, competitor.slot), worktreeBase: match.baseRef, branchName: competitor.branch!, selection,
    });
    competitor.startedAt = now();
    // Grava antes de chamar o T3 Code: se o servidor cair no meio, o competidor fica rastreável (veja `recoverPending`).
    persist(match);
    try {
      const result = await runT3(args, match.goal);
      if (result.code !== 0) throw new ArenaError(cleanCliError(result.stderr, 'O T3 Code não aceitou abrir este competidor.'));
      let reply: { threadId?: unknown } | null = null;
      try { reply = JSON.parse(result.stdout) as { threadId?: unknown } | null; } catch { /* Tratado pela validação do threadId. */ }
      if (typeof reply?.threadId !== 'string' || !reply.threadId || !safeCliText(reply.threadId)) {
        throw new ArenaError('O T3 Code não informou a conversa criada. Confira o projeto antes de tentar novamente.');
      }
      competitor.threadId = reply.threadId;
      competitor.status = 'rodando';
      competitor.lastError = null;
    } catch (error) {
      competitor.status = 'falhou';
      competitor.branch = null;
      competitor.completedAt = now();
      competitor.lastError = error instanceof ArenaError ? error.message : 'Não foi possível abrir este competidor no T3 Code.';
    }
    persist(match);
  }

  async function startArena(input: StartArenaInput): Promise<ArenaMatch> {
    const project = deps.getShell()?.projects.find(item => item.id === input.projectId && !item.archivedAt);
    if (!project || !safeCliText(project.id)) throw new ArenaError('Projeto não encontrado.', 400);
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title || title.length > 120 || !safeCliText(title)) {
      throw new ArenaError('O título do duelo deve ter de 1 a 120 caracteres, sem quebras de linha nem começar com "-".', 400);
    }
    const goal = typeof input.goal === 'string' ? input.goal.trim() : '';
    if (!goal || goal.length > 20_000) throw new ArenaError('O objetivo deve ter de 1 a 20.000 caracteres.', 400);
    if (typeof input.baseRef !== 'string' || input.baseRef.length > 120 || !safeGitRef(input.baseRef)) {
      throw new ArenaError('A base do ramo isolado é inválida.', 400);
    }
    if (!Array.isArray(input.competitors) || input.competitors.length < 2 || input.competitors.length > 3) {
      throw new ArenaError('Um duelo precisa de 2 ou 3 competidores.', 400);
    }
    const resolved = await resolveSelections(input.competitors);
    const runT3 = deps.getRunT3();
    if (!runT3) throw new ArenaError('O comando do T3 Code não foi encontrado. Abra o T3 Code uma vez e tente de novo.', 503);
    const id = (deps.newId ?? randomUUID)();
    const createdAt = now();
    const competitors = resolved.map(({ slot, provider, model, reasoning, label }): ArenaCompetitor => ({
      slot, label, provider, model, ...(reasoning !== undefined && { reasoning }), threadId: null,
      branch: makeArenaBranch(title, id, slot), worktreePath: null, status: 'pendente', startedAt: null, completedAt: null,
      durationMs: null, summary: '', changedFiles: 0, addedLines: 0, removedLines: 0, trust: null, tokensUsed: null, lastError: null,
    }));
    if (competitors.some(({ branch }) => !branch || branch.length > 120 || !safeGitRef(branch))) {
      throw new ArenaError('Não consegui montar nomes de ramo válidos para o duelo.', 400);
    }
    const match: ArenaMatch = {
      id, projectId: project.id, projectTitle: project.title, title, goal, baseRef: input.baseRef, status: 'rodando',
      winnerSlot: null, competitors, createdAt, updatedAt: createdAt,
    };
    inFlight.add(id);
    try {
      // Tudo é gravado ANTES de abrir qualquer conversa: se o servidor cair no meio, o próximo ciclo recupera ou marca como falha.
      persist(match);
      for (const [index, competitor] of competitors.entries()) await launch(match, competitor, resolved[index].selection, runT3);
      if (competitors.every(competitor => competitor.status === 'falhou')) match.status = 'cancelada';
      persist(match);
    } finally {
      inFlight.delete(id);
    }
    return match;
  }

  // ----- Acompanhamento -----

  function failCompetitor(competitor: ArenaCompetitor, message: string, completedAt?: string | null): boolean {
    competitor.status = 'falhou';
    competitor.lastError = message;
    competitor.completedAt = completedAt ?? competitor.completedAt ?? now();
    competitor.durationMs = elapsedMs(competitor.startedAt, competitor.completedAt);
    return true;
  }

  /** Conversa ilegível por vários ciclos seguidos: dá o competidor como falho em vez de segurar o duelo para sempre. */
  function countUnreadable(key: string, competitor: ArenaCompetitor): boolean {
    const attempts = (unreadable.get(key) ?? 0) + 1;
    if (attempts < MAX_UNREADABLE_ATTEMPTS) { unreadable.set(key, attempts); return false; }
    unreadable.delete(key);
    return failCompetitor(competitor, 'Não consegui ler a conversa deste competidor no T3 Code.');
  }

  /** Competidor gravado antes da abertura que o servidor nunca confirmou: adota a conversa criada pelo ramo ou marca falha. */
  function recoverPending(match: ArenaMatch, competitor: ArenaCompetitor, shell: T3Shell): boolean {
    const adopted = competitor.branch
      ? shell.threads.find(thread => thread.projectId === match.projectId && thread.branch === competitor.branch) : undefined;
    if (adopted) {
      competitor.threadId = adopted.id;
      competitor.status = 'rodando';
      competitor.lastError = null;
      return true;
    }
    if (competitor.startedAt === null) { competitor.branch = null; return failCompetitor(competitor, INTERRUPTED_BEFORE_START); }
    // O comando do T3 Code pode ter continuado depois da queda do servidor: espera a conversa aparecer antes de desistir.
    if (Date.parse(now()) - Date.parse(competitor.startedAt) < PENDING_GRACE_MS) return false;
    competitor.branch = null;
    return failCompetitor(competitor, INTERRUPTED_START);
  }

  /** Métricas leves do ramo (arquivos, linhas, semáforo): roda uma única vez, quando o competidor conclui. */
  async function collectMetrics(match: ArenaMatch, competitor: ArenaCompetitor, thread: T3Thread, projection: T3Projection | undefined,
    shell: T3Shell): Promise<void> {
    const project = shell.projects.find(item => item.id === match.projectId);
    // Sem pasta isolada o Git olharia o projeto principal: melhor deixar as métricas zeradas do que mostrar números de outro lugar.
    if (!project?.workspaceRoot || !competitor.worktreePath) return;
    try {
      const report = await inspectDelivery({
        thread: { ...thread, branch: competitor.branch, worktreePath: competitor.worktreePath }, projection: projection ?? EMPTY_PROJECTION,
        projectPath: project.workspaceRoot, projectTitle: project.title, runGit: deps.runGit, runDiff: noDiff,
      });
      competitor.changedFiles = report.files.length;
      competitor.addedLines = report.totalAdded;
      competitor.removedLines = report.totalRemoved;
      competitor.trust = projection ? report.trust : null;
    } catch { /* As métricas são um extra: o resumo e o estado do competidor continuam valendo. */ }
  }

  async function conclude(match: ArenaMatch, competitor: ArenaCompetitor, thread: T3Thread, complete: string,
    known: T3Projection | undefined, shell: T3Shell): Promise<boolean> {
    const key = `${match.id}/${competitor.slot}`;
    let projection = known;
    if (!projection) {
      const result = await deps.fetchDetail(thread.id);
      if (result.ok) projection = result.data;
      else if (result.failure === 'not_found') return failCompetitor(competitor, 'A conversa deste competidor não existe mais no T3 Code.');
      else {
        const attempts = (readAttempts.get(key) ?? 0) + 1;
        if (attempts < MAX_READ_ATTEMPTS) { readAttempts.set(key, attempts); return false; }
      }
    }
    readAttempts.delete(key);
    competitor.status = 'concluido';
    competitor.completedAt = complete;
    competitor.durationMs = elapsedMs(competitor.startedAt, complete);
    competitor.lastError = projection ? null : 'Não consegui ler o resumo e as verificações desta conversa no T3 Code.';
    if (projection) {
      competitor.summary = lastAssistantText(projection).slice(0, 4000);
      competitor.tokensUsed = manaOf(projection)?.used ?? null;
    }
    await collectMetrics(match, competitor, thread, projection, shell);
    return true;
  }

  async function track(match: ArenaMatch, competitor: ArenaCompetitor, shell: T3Shell): Promise<boolean> {
    if (!competitor.threadId) return recoverPending(match, competitor, shell);
    const key = `${match.id}/${competitor.slot}`;
    let thread: T3Thread | undefined = shell.threads.find(item => item.id === competitor.threadId && item.projectId === match.projectId);
    let detail: T3Projection | undefined;
    if (!thread) {
      // A conversa saiu da lista do T3 Code (ex.: já dispensada): o detalhe diz como ela terminou.
      const result = await deps.fetchDetail(competitor.threadId);
      if (!result.ok) {
        if (result.failure === 'not_found') return failCompetitor(competitor, 'A conversa deste competidor não existe mais no T3 Code.');
        return countUnreadable(key, competitor);
      }
      const resolved = result.data.thread;
      if (!resolved?.status) return countUnreadable(key, competitor);
      detail = result.data;
      thread = { ...detailThreadDefaults(competitor.threadId, match.projectId), ...resolved,
        latestRunCompletedAt: resolved.latestRunCompletedAt ?? (resolved.status === 'completed' ? resolved.updatedAt ?? null : null) };
    }
    unreadable.delete(key);
    let changed = false;
    if (thread.worktreePath && competitor.worktreePath !== thread.worktreePath) { competitor.worktreePath = thread.worktreePath; changed = true; }
    if (thread.branch && competitor.branch !== thread.branch) { competitor.branch = thread.branch; changed = true; }
    const state = heroStateOf(thread);
    if (state === 'esperando_voce') {
      changed ||= competitor.status !== 'esperando_voce';
      competitor.status = 'esperando_voce';
      return changed;
    }
    if (state === 'concluido' && thread.latestRunCompletedAt) {
      return await conclude(match, competitor, thread, thread.latestRunCompletedAt, detail, shell) || changed;
    }
    if (state === 'falhou' || state === 'interrompido') {
      const reason = typeof thread.lastError === 'string' ? thread.lastError.trim().slice(0, 240) : '';
      return failCompetitor(competitor, reason || 'A conversa deste competidor falhou ou foi interrompida no T3 Code.', thread.latestRunCompletedAt);
    }
    if (competitor.status === 'esperando_voce') { competitor.status = 'rodando'; changed = true; }
    return changed;
  }

  async function update(match: ArenaMatch, shell: T3Shell): Promise<boolean> {
    let changed = false;
    for (const competitor of match.competitors) {
      if (FINAL_STATUSES.has(competitor.status)) continue; // Sem trabalho em dobro: quem já terminou não é lido nem inspecionado de novo.
      try { changed = await track(match, competitor, shell) || changed; }
      catch { changed = (competitor.threadId ? countUnreadable(`${match.id}/${competitor.slot}`, competitor) : false) || changed; }
    }
    if (match.competitors.every(competitor => FINAL_STATUSES.has(competitor.status))) {
      match.status = 'pronta_comparacao';
      changed = true;
    }
    return changed;
  }

  // ----- Vencedor e cancelamento -----

  async function discardCompetitor(projectPath: string, competitor: ArenaCompetitor): Promise<ArenaCleanupReport> {
    const { slot, worktreePath, branch } = competitor;
    if (!worktreePath || !branch) return { slot, ok: true, message: 'Não havia pasta isolada para limpar.' };
    let result: ActionResult;
    try { result = await discardWorktree({ projectPath, worktreePath, branch, runGit: deps.runGit }); }
    catch { result = { ok: false, error: 'Não consegui limpar a pasta isolada.' }; }
    if (!result.ok) {
      competitor.lastError = result.error;
      return { slot, ok: false, message: result.error };
    }
    competitor.worktreePath = null;
    deps.markDeliverySettled?.({ threadId: competitor.threadId ?? undefined, branch }, 'discarded');
    return { slot, ok: true, message: result.message };
  }

  async function pickWinner({ arenaId, slot, action, cleanupLosers }: PickWinnerInput): Promise<PickWinnerResult> {
    const match = claim(arenaId);
    if (!ACTIONS.has(action)) throw new ArenaError('Escolha uma ação válida para o vencedor.', 400);
    const winner = match.competitors.find(competitor => competitor.slot === slot);
    if (!winner) throw new ArenaError('Esse competidor não existe neste duelo.', 400);
    if (match.status !== 'pronta_comparacao') throw new ArenaError('Só dá para eleger o vencedor quando todos os competidores terminaram.', 409);
    if (winner.status !== 'concluido') throw new ArenaError('Só um competidor que concluiu a missão pode ser o vencedor.', 409);
    const projectPath = deps.getShell()?.projects.find(item => item.id === match.projectId)?.workspaceRoot;
    if (!projectPath) throw new ArenaError('Projeto não encontrado no T3 Code.', 409);
    // Guardado antes do merge, que pode limpar a pasta do vencedor: nenhum perdedor apaga o que foi eleito.
    const winnerBranch = winner.branch;
    const winnerPath = winner.worktreePath;
    inFlight.add(arenaId);
    try {
      let message = 'Vencedor eleito. O ramo foi mantido.';
      let warning: string | undefined;
      if (action === 'merge' || action === 'squash') {
        const merged = await mergeWorktree({
          projectPath, worktreePath: winner.worktreePath, branch: winner.branch, runGit: deps.runGit, strategy: action,
          cleanupWorktree: true, commitMessage: `CodeCraft Arena: ${match.title} (vencedor ${slot})`,
        });
        // Em conflito nada é descartado e o duelo continua aberto: o usuário resolve e tenta de novo.
        if (!merged.ok) throw new ArenaError(merged.error, 409, merged.conflicts?.length ? merged.conflicts : undefined);
        message = merged.message;
        warning = merged.warning;
        if (merged.cleanedUp) winner.worktreePath = null;
        deps.markDeliverySettled?.({ threadId: winner.threadId ?? undefined, branch: winner.branch }, 'merged');
      }
      const cleanup: ArenaCleanupReport[] = [];
      for (const loser of match.competitors.filter(competitor => competitor.slot !== slot)) {
        // Um perdedor com problema na limpeza vira aviso: não desfaz o merge nem impede os demais.
        if (cleanupLosers) {
          const shared = loser.branch === winnerBranch || (!!loser.worktreePath && !!winnerPath && samePath(loser.worktreePath, winnerPath));
          cleanup.push(shared
            ? { slot: loser.slot, ok: false, message: 'Este competidor usa a mesma pasta ou o mesmo ramo do vencedor; mantive tudo para não apagar o trabalho eleito.' }
            : await discardCompetitor(projectPath, loser));
        }
        loser.status = 'descartado';
      }
      winner.status = 'vencedor';
      match.winnerSlot = slot;
      match.status = 'encerrada';
      persist(match);
      return { arena: match, message, ...(warning && { warning }), cleanup };
    } finally {
      inFlight.delete(arenaId);
    }
  }

  async function cancelArena(arenaId: string, cleanupWorktrees = false): Promise<CancelArenaResult> {
    const match = claim(arenaId);
    if (match.status === 'cancelada') return { arena: match, warnings: [], cleanup: [] };
    if (match.status === 'encerrada') throw new ArenaError('Este duelo já foi encerrado com um vencedor.', 409);
    inFlight.add(arenaId);
    try {
      const shell = deps.getShell();
      const warnings: string[] = [];
      const cleanup: ArenaCleanupReport[] = [];
      for (const competitor of match.competitors) {
        if (competitor.status !== 'pendente' && competitor.status !== 'rodando' && competitor.status !== 'esperando_voce') continue;
        if (competitor.threadId) {
          const thread = shell?.threads.find(item => item.id === competitor.threadId);
          // Conversa que já terminou no T3 Code não precisa de parada; sem notícia dela, para por segurança.
          if (!thread || ACTIVE_STATUSES.has(thread.status) || needsUser(thread)) {
            const stopped = await deps.sendCommand({ type: 'thread.stop', threadId: competitor.threadId, reason: 'Duelo cancelado pelo comandante.' })
              .catch(() => ({ ok: false }));
            if (!stopped.ok) warnings.push(`O T3 Code não confirmou a interrupção da conversa do competidor ${competitor.slot}. Confira se ela ainda está em andamento.`);
          }
        }
        competitor.status = 'descartado';
        competitor.completedAt ??= now();
      }
      if (cleanupWorktrees) {
        const projectPath = shell?.projects.find(item => item.id === match.projectId)?.workspaceRoot;
        if (!projectPath) warnings.push('Não encontrei o projeto no T3 Code; as pastas isoladas foram mantidas.');
        else for (const competitor of match.competitors) {
          // Cancelado logo após abrir: o shell já sabe a pasta isolada antes de o acompanhamento registrá-la.
          const thread = competitor.threadId ? shell?.threads.find(item => item.id === competitor.threadId && item.projectId === match.projectId) : undefined;
          if (thread?.worktreePath && !competitor.worktreePath) competitor.worktreePath = thread.worktreePath;
          if (thread?.branch && !competitor.branch) competitor.branch = thread.branch;
          const report = await discardCompetitor(projectPath, competitor);
          cleanup.push(report);
          if (!report.ok) warnings.push(`Competidor ${competitor.slot}: ${report.message}`);
        }
      }
      match.status = 'cancelada';
      persist(match);
      return { arena: match, warnings, cleanup };
    } finally {
      inFlight.delete(arenaId);
    }
  }

  return {
    list,
    startArena: (input: StartArenaInput) => published(startArena(input)),
    pickWinner: (input: PickWinnerInput) => published(pickWinner(input)),
    cancelArena: (arenaId: string, cleanupWorktrees = false) => published(cancelArena(arenaId, cleanupWorktrees)),
    /** Acompanha os duelos em andamento a cada leitura do shell do T3 Code. */
    async onShellUpdate(shell: T3Shell): Promise<void> {
      for (const { id } of list().filter(item => item.status === 'rodando')) {
        if (inFlight.has(id)) continue;
        const match = list().find(item => item.id === id);
        if (!match || match.status !== 'rodando') continue;
        inFlight.add(id);
        try { if (await update(match, shell)) persist(match); }
        catch { /* Uma falha neste duelo não pode impedir o acompanhamento dos demais. */ }
        finally { inFlight.delete(id); }
      }
    },
  };
}
