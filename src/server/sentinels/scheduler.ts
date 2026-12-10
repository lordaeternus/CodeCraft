import { randomUUID } from 'node:crypto';
import type { BriefingItem, BriefingSeverity, CampaignRun, SentinelConfig, SentinelsSnapshot } from '../../shared/types';
import { discardWorktree, type RunGit } from '../delivery';
import { safeCliText, safeGitRef } from '../security';
import { failedStatuses, threadStartArgs } from '../squads/engine';
import type { T3Projection, T3Response, T3Shell, T3Thread } from '../t3/api';
import type { RunT3 } from '../t3/cli';
import type { ModelCatalog } from '../t3/models';
import { BRIEFING_LIMIT, type SentinelStore } from './store';

const HOUR = 3_600_000;
const RUN_TIMEOUT = 2 * HOUR;
/** Prefixo dos ramos temporários das patrulhas em pasta isolada: só ramos com ele podem ser descartados pela sentinela. */
const SENTINEL_BRANCH_PREFIX = 'sentinela/';

/** Nome do ramo temporário da patrulha: `sentinela/<slug>-<id8>`, com id novo a cada disparo. */
export function makeSentinelBranch(name: string, id: string): string {
  const slug = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
    .replace(/-+$/, '');
  const suffix = id.replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase() || 'patrulha';
  return `${SENTINEL_BRANCH_PREFIX}${slug || 'patrulha'}-${suffix}`;
}

export function isSentinelDue(sentinel: SentinelConfig, now: Date) {
  const { schedule, lastRunAt } = sentinel;
  const last = lastRunAt === null ? NaN : Date.parse(lastRunAt);
  const format = (date: Date) => date.toLocaleString('pt-BR', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  if (schedule.type === 'intervalo') {
    const next = last + schedule.everyHours * HOUR;
    const due = !Number.isFinite(next) || now.getTime() >= next;
    return { due, missed: false, nextRunLabel: due ? 'Agora' : format(new Date(next)) };
  }
  const [hours, minutes] = schedule.timeOfDay.split(':').map(Number);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes);
  const allowed = (date: Date) => !schedule.weekdays.length || schedule.weekdays.includes(date.getDay());
  const elapsed = now.getTime() - today.getTime();
  const ran = last >= today.getTime() && last <= now.getTime();
  if (elapsed < 0) {
    // Horário de ontem ainda dentro da janela (ex.: 23:50 conferido às 00:05), se ninguém rodou desde então.
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, hours, minutes);
    const lateBy = now.getTime() - yesterday.getTime();
    if (allowed(yesterday) && lateBy <= 6 * HOUR && !(last >= yesterday.getTime() && last <= now.getTime())) {
      const missed = lateBy > HOUR / 2;
      return { due: !missed, missed, nextRunLabel: missed ? 'Atrasada' : 'Agora' };
    }
  }
  if (allowed(today) && elapsed >= 0 && !ran) {
    const missed = elapsed > HOUR / 2;
    return { due: !missed, missed, nextRunLabel: missed ? 'Atrasada' : 'Agora' };
  }
  const next = new Date(today);
  if (elapsed >= 0) next.setDate(next.getDate() + 1);
  for (let offset = 0; offset < 7 && !allowed(next); offset++) next.setDate(next.getDate() + 1);
  next.setHours(hours, minutes, 0, 0);
  return { due: false, missed: false, nextRunLabel: allowed(next) && Number.isFinite(next.getTime()) ? format(next) : 'Horário indisponível' };
}

export function parseBriefingSeverity(text: string): BriefingSeverity {
  // Tolera Markdown (`**STATUS:** CRÍTICO`, títulos, citações, crases) e a linha de status em qualquer posição.
  const cleaned = text.replace(/[*_`~]/g, '');
  const status = /^[ \t>#-]*STATUS[ \t]*:[ \t]*(CR[IÍ]TICO|ATEN[CÇ][AÃ]O|OK)\b/im.exec(cleaned)?.[1].toUpperCase();
  if (status?.startsWith('CR')) return 'critico';
  if (status?.startsWith('ATEN')) return 'atencao';
  return 'ok';
}

export function buildMorningBriefing(storedBriefing: readonly BriefingItem[], shell: T3Shell | null,
  campaigns: readonly CampaignRun[], now: Date): BriefingItem[] {
  const end = now.getTime();
  const recent = (stamp: string) => Date.parse(stamp) >= end - 24 * HOUR && Date.parse(stamp) <= end;
  const projects = new Map(shell?.projects.map(project => [project.id, project.title]));
  const claimed = new Set(storedBriefing.map(item => item.threadId));
  for (const campaign of campaigns) for (const run of campaign.runs) claimed.add(run.threadId);
  const items = [...storedBriefing];
  for (const campaign of campaigns) {
    if (campaign.status !== 'concluida' && campaign.status !== 'aguardando_entrega') continue;
    const run = [...campaign.runs].reverse().find(item => item.status === 'concluida');
    const delivery = campaign.status === 'aguardando_entrega';
    items.push({ id: `esquadrao:${campaign.id}`, createdAt: campaign.updatedAt, source: 'esquadrao',
      projectId: campaign.projectId, projectTitle: campaign.projectTitle, title: campaign.title,
      severity: delivery ? 'atencao' : 'ok',
      summary: delivery ? `Pronta para revisão e entrega! ${run?.outputSummary ?? ''}`.trim() : run?.outputSummary || 'Campanha concluída.',
      threadId: run?.threadId ?? null });
  }
  for (const thread of shell?.threads ?? []) {
    if (thread.lineage.parentThreadId !== null || thread.status !== 'completed'
      || !thread.latestRunCompletedAt || claimed.has(thread.id)) continue;
    items.push({ id: `missao:${thread.id}`, createdAt: thread.latestRunCompletedAt, source: 'missao',
      projectId: thread.projectId, projectTitle: projects.get(thread.projectId) ?? 'Projeto indisponível',
      title: thread.title, severity: 'ok', summary: 'Missão concluída.', threadId: thread.id });
  }
  const seen = new Set<string>();
  return items.filter(item => recent(item.createdAt)).filter(item => {
    if (!item.threadId) return true;
    if (seen.has(item.threadId)) return false;
    seen.add(item.threadId);
    return true;
  }).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, BRIEFING_LIMIT);
}

export type SentinelInput = Omit<SentinelConfig, 'id' | 'lastRunAt' | 'lastThreadId' | 'lastStatus' | 'lastRunBranch'> & { id?: string };

export class SentinelError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

interface SchedulerDeps {
  store: SentinelStore;
  getRunT3(): RunT3 | null;
  getShell(): T3Shell | null;
  isOnline?(): boolean;
  getCampaigns(): CampaignRun[];
  fetchDetail(threadId: string): Promise<T3Response<T3Projection>>;
  fetchModels(): Promise<ModelCatalog | null>;
  now(): Date;
  /** Git sem shell, usado só para descartar o worktree temporário das patrulhas com `isolatedWorktree`. */
  runGit?: RunGit;
}

export function createSentinelScheduler(deps: SchedulerDeps) {
  const { store } = deps;
  const inFlight = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let ticking = false;
  let timerGeneration = 0;
  const projectFor = (projectId: string) => deps.getShell()?.projects.find(project => project.id === projectId && !project.archivedAt);
  const stamp = () => deps.now().toISOString();

  function persist(sentinel: SentinelConfig, item?: BriefingItem) {
    const state = store.load();
    store.save({ ...state, sentinels: state.sentinels.some(entry => entry.id === sentinel.id)
      ? state.sentinels.map(entry => entry.id === sentinel.id ? sentinel : entry) : [...state.sentinels, sentinel],
    briefing: item ? [item, ...state.briefing].slice(0, BRIEFING_LIMIT) : state.briefing });
  }

  /** Descarta o worktree e o ramo temporários da patrulha. Devolve um aviso se algo ficou para trás, ou null se tudo foi limpo. */
  async function discardIsolated(sentinel: SentinelConfig, thread: Partial<T3Thread> | undefined, shell: T3Shell): Promise<string | null> {
    const projectPath = shell.projects.find(project => project.id === sentinel.projectId)?.workspaceRoot;
    const { worktreePath, branch } = thread ?? {};
    // Só o ramo temporário que esta patrulha abriu pode ser descartado; o resto (main, master, HEAD, pasta do projeto) fica protegido.
    if (!deps.runGit || !projectPath || !worktreePath || !branch?.startsWith(SENTINEL_BRANCH_PREFIX) || branch !== sentinel.lastRunBranch) {
      return 'Aviso: não consegui localizar a pasta temporária desta patrulha para descartá-la. Confira se sobrou algum ramo "sentinela/…".';
    }
    try {
      const result = await discardWorktree({ projectPath, worktreePath, branch, runGit: deps.runGit });
      return result.ok ? null : `Aviso: a pasta temporária da patrulha não foi descartada (${result.error}) Ramo: ${branch}.`;
    } catch {
      return `Aviso: não consegui descartar a pasta temporária da patrulha. Ramo: ${branch}.`;
    }
  }

  async function runNow(id: string, generation?: number) {
    const automatic = generation !== undefined;
    const state = store.load();
    const sentinel = state.sentinels.find(item => item.id === id);
    if (!sentinel) throw new SentinelError('Sentinela não encontrada.');
    if (automatic && (generation !== timerGeneration || !state.globalEnabled || !sentinel.enabled || !isSentinelDue(sentinel, deps.now()).due)) return;
    if (deps.isOnline?.() === false) throw new SentinelError('O T3 Code não está disponível.', 503);
    if (sentinel.lastStatus === 'rodando' || inFlight.has(id)) throw new SentinelError('Esta sentinela já está rodando.');
    if (!safeCliText(sentinel.projectId) || !projectFor(sentinel.projectId)) throw new SentinelError('Projeto não encontrado.');
    const runT3 = deps.getRunT3();
    if (!runT3) throw new SentinelError('O comando do T3 Code não foi encontrado.', 503);
    const title = `[Sentinela] ${sentinel.name}`;
    if (!safeCliText(title)) throw new SentinelError('O nome da sentinela contém caracteres inválidos.');
    inFlight.add(id);
    try {
      const { provider, model, reasoning } = sentinel;
      let option: string | undefined;
      if (reasoning) {
        const descriptor = (await deps.fetchModels())?.get(provider)?.get(model)?.reasoning;
        if (!descriptor?.options.some(level => level.id === reasoning) || !safeCliText(`${descriptor.id}=${reasoning}`)) {
          throw new SentinelError('Nível de raciocínio não disponível para a sentinela.');
        }
        option = `${descriptor.id}=${reasoning}`;
      }
      if (automatic && (generation !== timerGeneration || !store.load().globalEnabled
        || deps.isOnline?.() === false || !projectFor(sentinel.projectId) || !isSentinelDue(sentinel, deps.now()).due)) return;
      const branchName = sentinel.isolatedWorktree === true ? makeSentinelBranch(sentinel.name, randomUUID()) : undefined;
      if (branchName !== undefined && (!safeGitRef(branchName) || !safeGitRef('HEAD'))) {
        throw new SentinelError('Não foi possível montar o ramo temporário da sentinela.');
      }
      const args = threadStartArgs(sentinel.projectId, { title, selection: provider && model ? { provider, model, option } : undefined,
        ...(branchName !== undefined ? { worktreeBase: 'HEAD', branchName } : {}) });
      const text = sentinel.readOnlyGuard
        ? `MODO SENTINELA SOMENTE LEITURA: não edite arquivos, não faça commit nem rode comandos destrutivos.\n\n${sentinel.prompt}` : sentinel.prompt;
      const running: SentinelConfig = { ...sentinel, lastRunAt: stamp(), lastStatus: 'rodando', lastThreadId: null, lastRunBranch: branchName ?? null };
      persist(running);
      try {
        const result = await runT3(args, text);
        const reply = result.code === 0 ? JSON.parse(result.stdout) as { threadId?: unknown } | null : null;
        if (typeof reply?.threadId !== 'string' || !reply.threadId || !safeCliText(reply.threadId)) throw new Error();
        persist({ ...running, lastThreadId: reply.threadId });
      } catch {
        persist({ ...running, lastStatus: 'falhou' });
        throw new SentinelError('O T3 Code não confirmou a conversa da sentinela. Confira o projeto antes de tentar novamente.', 503);
      }
    } finally { inFlight.delete(id); }
  }

  async function tick() {
    if (ticking || !deps.getShell() || deps.isOnline?.() === false) return;
    const state = store.load();
    if (!state.globalEnabled) return;
    const generation = timerGeneration;
    ticking = true;
    try {
      for (const { id } of state.sentinels) {
        if (generation !== timerGeneration) break;
        try { await runNow(id, generation); }
        catch (cause) { if (!(cause instanceof SentinelError)) throw cause; }
      }
    } finally { ticking = false; }
  }

  return {
    snapshot(): SentinelsSnapshot {
      const now = deps.now();
      const { globalEnabled, sentinels, briefing, lastSeenBriefingAt } = store.load();
      const items = buildMorningBriefing(briefing, deps.getShell(), deps.getCampaigns(), now);
      return { globalEnabled, briefing: items, sentinels: sentinels.map(sentinel => {
        if (sentinel.lastStatus === 'rodando') return { ...sentinel, missed: false, nextRunLabel: 'Rodando' };
        if (!sentinel.enabled) return { ...sentinel, missed: false, nextRunLabel: 'Desligada' };
        const { missed, nextRunLabel } = isSentinelDue(sentinel, now);
        return { ...sentinel, missed, nextRunLabel };
      }), unreadAlerts: items.filter(item => item.severity !== 'ok'
        && (!lastSeenBriefingAt || Date.parse(item.createdAt) > Date.parse(lastSeenBriefingAt))).length };
    },
    toggleGlobal(enabled: boolean) { store.save({ ...store.load(), globalEnabled: enabled }); },
    markSeen() { store.save({ ...store.load(), lastSeenBriefingAt: stamp() }); },
    save(input: SentinelInput) {
      if (!projectFor(input.projectId)) throw new SentinelError('Projeto não encontrado.');
      const previous = input.id ? store.load().sentinels.find(item => item.id === input.id) : undefined;
      if (input.id && !previous) throw new SentinelError('Sentinela não encontrada.');
      if (previous && (inFlight.has(previous.id) || (previous.lastStatus === 'rodando' && previous.projectId !== input.projectId))) {
        throw new SentinelError('Aguarde a sentinela terminar antes de alterar o projeto ou salvar durante o disparo.');
      }
      const keepRun = previous?.projectId === input.projectId;
      persist({ ...input, id: previous?.id ?? randomUUID(), lastRunAt: keepRun ? previous.lastRunAt : null,
        lastThreadId: keepRun ? previous.lastThreadId : null, lastStatus: keepRun ? previous.lastStatus : 'nunca',
        // Desmarcar a pasta isolada no meio de uma patrulha não pode esquecer a pasta que ela já abriu.
        ...(keepRun && previous.lastRunBranch ? { lastRunBranch: previous.lastRunBranch } : {}) });
    },
    delete(id: string) {
      if (inFlight.has(id)) throw new SentinelError('Aguarde a sentinela terminar a operação atual.');
      const state = store.load();
      store.save({ ...state, sentinels: state.sentinels.filter(item => item.id !== id) });
    },
    runNow: (id: string) => runNow(id),
    async runMissed() {
      const now = deps.now();
      const missed = store.load().sentinels.filter(item => item.enabled && item.lastStatus !== 'rodando' && isSentinelDue(item, now).missed);
      let failure: unknown;
      for (const { id } of missed) {
        try { await runNow(id); } catch (cause) { failure ??= cause; }
      }
      if (failure) throw failure;
    },
    tick,
    start() {
      if (timer) return;
      timer = setInterval(() => { void tick().catch(() => {}); }, 60_000);
      timer.unref();
      void tick().catch(() => {});
    },
    stop() { clearInterval(timer); timer = undefined; timerGeneration++; },
    async onShellUpdate(shell: T3Shell) {
      for (const { id } of store.load().sentinels) {
        const sentinel = store.load().sentinels.find(entry => entry.id === id);
        if (!sentinel || sentinel.lastStatus !== 'rodando' || inFlight.has(id)) continue;
        const { lastThreadId: threadId, lastRunAt } = sentinel;
        const publish = (lastStatus: SentinelConfig['lastStatus'], severity: BriefingSeverity, summary: string, createdAt = stamp()) => {
          persist({ ...sentinel, lastStatus }, { id: randomUUID(), createdAt, source: 'sentinela',
            projectId: sentinel.projectId, projectTitle: shell.projects.find(project => project.id === sentinel.projectId)?.title ?? 'Projeto indisponível',
            title: sentinel.name, severity, summary, threadId });
        };
        // Sem o fim confirmado da conversa a pasta temporária não é apagada (ela pode estar em uso), mas o Jornal diz qual ramo sobrou.
        const withLeftover = (summary: string) => sentinel.lastRunBranch
          ? `${summary}\n\nAviso: a pasta temporária desta patrulha foi mantida, porque a conversa pode ainda estar usando. Ramo: ${sentinel.lastRunBranch}.` : summary;
        if (threadId === null) {
          publish('falhou', 'critico', withLeftover('O disparo da sentinela não foi confirmado pelo T3 Code.'));
          continue;
        }
        const listed = shell.threads.find(item => item.id === threadId && item.projectId === sentinel.projectId);
        const freshCompletion = !!listed?.latestRunCompletedAt && !!lastRunAt && Date.parse(listed.latestRunCompletedAt) > Date.parse(lastRunAt);
        const listedFailed = !!listed && failedStatuses.has(listed.status);
        if (listed && !(listedFailed ? !listed.latestRunCompletedAt || freshCompletion : listed.status === 'completed' && freshCompletion)) continue;
        inFlight.add(id);
        try {
          const detail = await deps.fetchDetail(threadId);
          if (!detail.ok) {
            if (detail.failure === 'not_found') publish('falhou', 'critico', withLeftover('A conversa da sentinela não existe mais no T3 Code.'));
            continue;
          }
          // A conversa pode ter saído da lista do T3 Code (ex.: já dispensada): o detalhe diz como ela terminou.
          const resolved = listed ?? detail.data.thread;
          const failed = failedStatuses.has(resolved?.status ?? '');
          if (!listed && !failed && resolved?.status !== 'completed') {
            const started = lastRunAt ? Date.parse(lastRunAt) : NaN;
            if (deps.now().getTime() - started > RUN_TIMEOUT) publish('falhou', 'critico', withLeftover('Tempo limite da patrulha excedido.'));
            continue;
          }
          const completed = resolved?.latestRunCompletedAt;
          const text = detail.data.turnItems.filter(item => item.type === 'assistant_message' && !item.streaming && item.text?.trim())
            .sort((a, b) => b.ordinal - a.ordinal)[0]?.text?.trim() ?? '';
          const severity = failed ? 'critico' : parseBriefingSeverity(text);
          const summary = text.slice(0, 4000) || (failed ? 'A patrulha falhou ou foi interrompida no T3 Code.' : 'Patrulha concluída sem resumo.');
          // Patrulha em pasta isolada: a pasta e o ramo temporários saem junto com o fim da patrulha; qualquer sobra vira aviso no Jornal.
          const leftover = sentinel.lastRunBranch ? await discardIsolated(sentinel, resolved, shell) : null;
          publish(failed ? 'falhou' : severity, severity, leftover ? `${summary}\n\n${leftover}` : summary, completed ?? undefined);
        } finally { inFlight.delete(sentinel.id); }
      }
    },
  };
}
