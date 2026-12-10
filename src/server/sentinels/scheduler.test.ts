import { describe, expect, it, vi } from 'vitest';
import type { CampaignRun, SentinelConfig } from '../../shared/types';
import type { T3Projection, T3Response, T3Shell, T3Thread } from '../t3/api';
import type { RunGit } from '../delivery';
import { safeGitRef } from '../security';
import { buildMorningBriefing, createSentinelScheduler, isSentinelDue, makeSentinelBranch, parseBriefingSeverity } from './scheduler';
import type { SentinelState } from './store';

const date = (h: number, m = 0) => new Date(2026, 11, 5, h, m);
const sentinel: SentinelConfig = {
  id: 's', projectId: 'p', name: 'Guarda', prompt: 'Texto só pelo stdin.', kind: 'personalizada', enabled: true,
  schedule: { type: 'diario', timeOfDay: '08:00', weekdays: [] }, readOnlyGuard: true,
  provider: '', model: '', reasoning: '', lastThreadId: null, lastRunAt: null, lastStatus: 'nunca',
};
const project = { id: 'p', title: 'Projeto', workspaceRoot: '/mock', archivedAt: null };
const thread = (id: string, at: Date, status = 'completed', parentThreadId: string | null = null): T3Thread => ({
  id, projectId: project.id, title: id, status, lineage: { parentThreadId, relationshipToParent: null },
  providerInstanceId: 'pi', modelSelection: null, pendingRuntimeRequest: null, hasActionableProposedPlan: false,
  latestRunStartedAt: null, latestRunCompletedAt: at.toISOString(), createdAt: at.toISOString(), updatedAt: at.toISOString(),
  lastErrorClass: null, settledAt: null,
});

describe('isSentinelDue', () => {
  it.each([[7, 59, false, false], [8, 0, true, false], [8, 30, true, false], [8, 31, false, true]])(
    'avalia %s:%s no horário local', (h, m, due, missed) => {
      expect(isSentinelDue(sentinel, date(h, m))).toMatchObject({ due, missed });
    });
  it('não repete depois do disparo de hoje nem dispara fora dos dias marcados', () => {
    expect(isSentinelDue({ ...sentinel, lastRunAt: date(8).toISOString() }, date(9))).toMatchObject({ due: false, missed: false });
    expect(isSentinelDue({ ...sentinel, schedule: { type: 'diario', timeOfDay: '08:00', weekdays: [5] } }, date(8))).toMatchObject({ due: false, missed: false });
  });
  it('dispara no limite exato do intervalo e no primeiro uso', () => {
    const interval: SentinelConfig = { ...sentinel, schedule: { type: 'intervalo', everyHours: 2 }, lastRunAt: date(7).toISOString() };
    expect(isSentinelDue(interval, date(8, 59)).due).toBe(false);
    expect(isSentinelDue(interval, date(9))).toMatchObject({ due: true, missed: false });
    expect(isSentinelDue({ ...interval, lastRunAt: null }, date(7)).due).toBe(true);
  });
  describe('agendamento perto da meia-noite (M1)', () => {
    const late: SentinelConfig = { ...sentinel, schedule: { type: 'diario', timeOfDay: '23:50', weekdays: [] } };
    const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m);
    it('confere o horário de ontem logo depois da meia-noite', () => {
      expect(isSentinelDue(late, at(6, 0, 5))).toMatchObject({ due: true, missed: false, nextRunLabel: 'Agora' });
      expect(isSentinelDue(late, at(6, 0, 20))).toMatchObject({ due: true, missed: false });
    });
    it('marca como atrasada passada meia hora e esquece depois de seis horas', () => {
      expect(isSentinelDue(late, at(6, 0, 21))).toMatchObject({ due: false, missed: true, nextRunLabel: 'Atrasada' });
      expect(isSentinelDue(late, at(6, 5, 50))).toMatchObject({ due: false, missed: true });
      expect(isSentinelDue(late, at(6, 5, 51))).toMatchObject({ due: false, missed: false });
      expect(isSentinelDue(late, at(6, 9))).toMatchObject({ due: false, missed: false });
    });
    it('não repete se já rodou desde ontem e respeita os dias marcados', () => {
      expect(isSentinelDue({ ...late, lastRunAt: at(5, 23, 51).toISOString() }, at(6, 0, 5))).toMatchObject({ due: false, missed: false });
      expect(isSentinelDue({ ...late, lastRunAt: at(5, 22).toISOString() }, at(6, 0, 5))).toMatchObject({ due: true });
      const only = (weekday: number): SentinelConfig => ({ ...late, schedule: { type: 'diario', timeOfDay: '23:50', weekdays: [weekday] } });
      // 5/12/2026 é sábado (6) e 6/12/2026 é domingo (0).
      expect(isSentinelDue(only(6), at(6, 0, 5))).toMatchObject({ due: true });
      expect(isSentinelDue(only(0), at(6, 0, 5))).toMatchObject({ due: false, missed: false });
    });
  });
});

it.each([['STATUS: CRITICO\nRisco', 'critico'], ['\nSTATUS: ATENCAO\nAviso', 'atencao'],
  ['STATUS: OK', 'ok'], ['Sem cabeçalho\nSTATUS: CRITICO', 'critico'],
  // H8: Markdown, linhas anteriores, crases, citações e acentos.
  ['**STATUS: CRÍTICO**\nRisco', 'critico'], ['**STATUS:** CRÍTICO', 'critico'], ['# Relatório\nSTATUS: ATENÇÃO\nAviso', 'atencao'],
  ['`STATUS: ATENÇÃO`', 'atencao'], ['> **STATUS:** ATENÇÃO', 'atencao'], ['Resumo\n\n## Status\n- STATUS: crítico', 'critico'],
  ['Resumo.\r\n**Status:** Atenção\r\nDetalhes', 'atencao'], ['O STATUS: CRITICO aparece só no meio da frase.', 'ok'],
  ['STATUS: OK\nSTATUS: CRITICO', 'ok'], ['Sem status.', 'ok']])('classifica %j', (text, severity) => {
  expect(parseBriefingSeverity(text)).toBe(severity);
});

it('reúne e limita o Jornal a 60 itens recentes, sem repetir sentinelas, campanhas ou filhas', () => {
  const stamp = (m: number) => date(8, m).toISOString();
  const shell: T3Shell = { schemaVersion: 2, projects: [project], threads: [
    thread('patrulha', date(8, 4)), thread('campanha-etapa', date(8, 3)), thread('missão', date(8, 1)),
    thread('filha', date(8, 4), 'completed', 'missão'), thread('antiga', new Date(2026, 11, 4, 7)), thread('rodando', date(8, 4), 'running'),
  ] };
  const campaign: CampaignRun = { id: 'c', projectId: 'p', projectTitle: project.title, title: 'Campanha', status: 'concluida',
    createdAt: stamp(0), updatedAt: stamp(3), recipeId: 'r', recipeName: 'Receita', goal: '', worktreeBase: 'HEAD', branch: null,
    worktreePath: null, currentStageIndex: 0, reviewRound: 0, maxReviewRounds: 0, lastError: null, stages: [],
    runs: [{ stageIndex: 0, name: 'Etapa', role: 'lider', status: 'concluida', threadId: 'campanha-etapa',
      outputSummary: 'Entregue', startedAt: stamp(0), completedAt: stamp(3) }] };
  const stored = { id: 'b', createdAt: stamp(4), source: 'sentinela' as const, projectId: 'p', projectTitle: project.title,
    title: 'Patrulha', severity: 'atencao' as const, summary: 'Aviso', threadId: 'patrulha' };
  expect(buildMorningBriefing([stored], shell, [campaign], date(9)).map(item => item.source)).toEqual(['sentinela', 'esquadrao', 'missao']);
  expect(buildMorningBriefing(Array.from({ length: 70 }, (_, i) => ({ ...stored, id: `${i}`, threadId: null })), shell, [], date(9))).toHaveLength(60);
});

it('H7: campanha aguardando entrega aparece no Jornal da Manhã com atenção; as demais pendentes não', () => {
  const stamp = (m: number) => date(8, m).toISOString();
  const base: CampaignRun = { id: 'c', projectId: 'p', projectTitle: project.title, title: 'Campanha', status: 'aguardando_entrega',
    createdAt: stamp(0), updatedAt: stamp(3), recipeId: 'r', recipeName: 'Receita', goal: '', worktreeBase: 'HEAD', branch: 'esquadrao/c',
    worktreePath: '/mock/ramo', currentStageIndex: 1, reviewRound: 0, maxReviewRounds: 0, lastError: null, stages: [],
    runs: [{ stageIndex: 0, name: 'Etapa', role: 'revisor', status: 'concluida', threadId: 'revisor', outputSummary: 'Revisão aprovada.',
      startedAt: stamp(0), completedAt: stamp(3) }] };
  const items = buildMorningBriefing([], null, [base, { ...base, id: 'rodando', status: 'rodando', runs: [] },
    { ...base, id: 'pausada', status: 'pausada_erro', runs: [] }], date(9));
  expect(items).toEqual([expect.objectContaining({ id: 'esquadrao:c', source: 'esquadrao', severity: 'atencao',
    summary: 'Pronta para revisão e entrega! Revisão aprovada.', threadId: 'revisor' })]);
  expect(buildMorningBriefing([], null, [{ ...base, status: 'concluida' }], date(9))[0])
    .toMatchObject({ severity: 'ok', summary: 'Revisão aprovada.' });
});

function setup(at = date(8), fetchModels: Parameters<typeof createSentinelScheduler>[0]['fetchModels'] = async () => null,
  extra: Partial<Parameters<typeof createSentinelScheduler>[0]> = {}) {
  let state: SentinelState = { globalEnabled: false, lastSeenBriefingAt: null, sentinels: [sentinel], briefing: [] };
  const store = { load: () => structuredClone(state), save: (saved: SentinelState) => { state = structuredClone(saved); } };
  const shell: T3Shell = { schemaVersion: 2, projects: [project], threads: [] };
  const runT3 = vi.fn(async (_args: string[], _text?: string) => {
    expect(state.sentinels[0]).toMatchObject({ lastStatus: 'rodando', lastRunAt: at.toISOString(), lastThreadId: null });
    return { code: 0, stdout: '{"threadId":"nova"}', stderr: '' };
  });
  const detail: T3Projection = { providerTurns: [], subagents: [], messages: [], turnItems: [
    { id: 'msg', type: 'assistant_message', status: 'completed', ordinal: 1, text: 'STATUS: ATENCAO\nConfira a cobertura.' },
  ] };
  const fetchDetail = vi.fn(async (_id: string): Promise<T3Response<T3Projection>> => ({ ok: true, data: detail }));
  const scheduler = createSentinelScheduler({ store, getRunT3: () => runT3, getShell: () => shell, getCampaigns: () => [],
    fetchDetail, fetchModels, now: () => new Date(at), ...extra });
  return { scheduler, store, runT3, fetchDetail, shell };
}

it('bloqueia automático com a chave geral desligada; manual usa stdin e não duplica', async () => {
  const { scheduler, runT3 } = setup();
  await scheduler.tick();
  expect(runT3).not.toHaveBeenCalled();
  await scheduler.runNow('s');
  await expect(scheduler.runNow('s')).rejects.toThrow('já está rodando');
  expect(runT3).toHaveBeenCalledExactlyOnceWith(['thread', 'start', 'p', '-', '--json', '--title', '[Sentinela] Guarda'],
    expect.stringMatching(/^MODO SENTINELA SOMENTE LEITURA:.*\n\nTexto só pelo stdin\.$/));
});

it('só executa automaticamente quando ativa, no horário e com a chave geral ligada', async () => {
  const { scheduler, runT3, store } = setup();
  scheduler.toggleGlobal(true);
  store.save({ ...store.load(), sentinels: [{ ...sentinel, enabled: false }] });
  await scheduler.tick();
  expect(runT3).not.toHaveBeenCalled();
  store.save({ ...store.load(), sentinels: [sentinel] });
  await scheduler.tick();
  await scheduler.tick();
  expect(runT3).toHaveBeenCalledTimes(1);
});

it('depois do primeiro conferido ao iniciar, só dispara no intervalo de 60 segundos e para ao fechar', async () => {
  vi.useFakeTimers();
  const now = new Date(2026, 11, 5, 7, 59, 30);
  const { scheduler, runT3 } = setup(now);
  try {
    scheduler.toggleGlobal(true);
    scheduler.start();
    scheduler.start();
    now.setHours(8, 0, 0);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(runT3).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(runT3).toHaveBeenCalledTimes(1);
    scheduler.stop();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    scheduler.stop();
    vi.useRealTimers();
  }
});

it('M1: start() confere as sentinelas na hora, sem esperar os primeiros 60 segundos, e só uma vez', async () => {
  vi.useFakeTimers();
  const { scheduler, runT3 } = setup(date(8));
  try {
    scheduler.toggleGlobal(true);
    scheduler.start();
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(runT3).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runT3).toHaveBeenCalledTimes(1);
  } finally {
    scheduler.stop();
    vi.useRealTimers();
  }
});

it('M1: o agendamento das 23:50 conferido às 00:05 roda automaticamente e, com atraso maior, só aparece como atrasado', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(2026, 11, 6, 0, 5));
    const late: SentinelConfig = { ...sentinel, schedule: { type: 'diario', timeOfDay: '23:50', weekdays: [] } };
    const { scheduler, runT3, store } = setup(new Date());
    scheduler.toggleGlobal(true);
    store.save({ ...store.load(), sentinels: [late] });
    await scheduler.tick();
    expect(runT3).toHaveBeenCalledTimes(1);
    await scheduler.tick();
    expect(runT3).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date(2026, 11, 6, 1, 30));
    const second = setup(new Date());
    second.scheduler.toggleGlobal(true);
    second.store.save({ ...second.store.load(), sentinels: [late] });
    await second.scheduler.tick();
    expect(second.runT3).not.toHaveBeenCalled();
    expect(second.scheduler.snapshot().sentinels[0]).toMatchObject({ missed: true, nextRunLabel: 'Atrasada' });
  } finally {
    vi.useRealTimers();
  }
});

it('cancela o disparo ainda em preparação se a Guarnição fechar', async () => {
  type Catalog = Awaited<ReturnType<Parameters<typeof createSentinelScheduler>[0]['fetchModels']>>;
  let resolveCatalog!: (catalog: Catalog) => void;
  const catalog = new Promise<Catalog>(resolve => { resolveCatalog = resolve; });
  const { scheduler, runT3, store } = setup(date(8), () => catalog);
  store.save({ ...store.load(), globalEnabled: true, sentinels: [{ ...sentinel, provider: 'pi', model: 'x', reasoning: 'high' }] });
  const tick = scheduler.tick();
  scheduler.stop();
  resolveCatalog(new Map([['pi', new Map([['x', { label: 'Modelo', reasoning: { id: 'effort', options: [{ id: 'high', label: 'Alto' }], default: 'high' } }]])]]));
  await tick;
  expect(runT3).not.toHaveBeenCalled();
  expect(store.load().sentinels[0].lastStatus).toBe('nunca');
});

it('não dispara atrasadas automaticamente, mas aceita pedido manual mesmo com a chave desligada', async () => {
  const { scheduler, runT3 } = setup(date(9));
  scheduler.toggleGlobal(true);
  await scheduler.tick();
  expect(runT3).not.toHaveBeenCalled();
  expect(scheduler.snapshot().sentinels[0].missed).toBe(true);
  scheduler.toggleGlobal(false);
  await scheduler.runMissed();
  expect(runT3).toHaveBeenCalledTimes(1);
  expect(scheduler.snapshot().sentinels[0].missed).toBe(false);
});

it.each([['completed', 'atencao', 'atencao'], ['failed', 'falhou', 'critico']])(
  'ignora conclusão anterior e publica %s apenas uma vez, com aviso não lido', async (status, lastStatus, severity) => {
    const now = date(8);
    const { scheduler, fetchDetail, shell } = setup(now);
    await scheduler.runNow('s');
    shell.threads = [thread('nova', date(7, 59), status)];
    await scheduler.onShellUpdate(shell);
    expect(fetchDetail).not.toHaveBeenCalled();
    now.setMinutes(2);
    shell.threads = [thread('nova', date(8, 1), status)];
    await Promise.all([scheduler.onShellUpdate(shell), scheduler.onShellUpdate(shell)]);
    expect(fetchDetail).toHaveBeenCalledTimes(1);
    const snapshot = scheduler.snapshot();
    expect(snapshot.sentinels[0].lastStatus).toBe(lastStatus);
    expect(snapshot.briefing).toEqual([expect.objectContaining({ severity, threadId: 'nova', summary: expect.stringContaining('Confira a cobertura.') })]);
    expect(snapshot.unreadAlerts).toBe(1);
    scheduler.markSeen();
    expect(scheduler.snapshot().unreadAlerts).toBe(0);
  });

it.each([
  ['interrupted', null], ['cancelled', date(8, 1).toISOString()], ['rolled_back', null],
])('publica %s como falha crítica mesmo se não houver data de conclusão', async (status, latestRunCompletedAt) => {
  const now = date(8);
  const { scheduler, shell } = setup(now);
  await scheduler.runNow('s');
  now.setMinutes(2);
  shell.threads = [{ ...thread('nova', date(8, 1), status), latestRunCompletedAt }];
  await scheduler.onShellUpdate(shell);
  expect(scheduler.snapshot().sentinels[0].lastStatus).toBe('falhou');
  expect(scheduler.snapshot().briefing).toEqual([expect.objectContaining({ severity: 'critico', threadId: 'nova' })]);
});

it.each([false, true])('marca conversa não encontrada como falha (presente no shell: %s)', async present => {
  const now = date(8);
  const { scheduler, fetchDetail, shell } = setup(now);
  await scheduler.runNow('s');
  now.setMinutes(2);
  if (present) shell.threads = [thread('nova', date(8, 1))];
  fetchDetail.mockResolvedValueOnce({ ok: false, failure: 'not_found', message: '' });
  await Promise.all([scheduler.onShellUpdate(shell), scheduler.onShellUpdate(shell)]);
  expect(fetchDetail).toHaveBeenCalledExactlyOnceWith('nova');
  expect(scheduler.snapshot().sentinels[0].lastStatus).toBe('falhou');
  expect(scheduler.snapshot().briefing).toEqual([expect.objectContaining({ severity: 'critico',
    summary: 'A conversa da sentinela não existe mais no T3 Code.' })]);
});

describe('C3: conversa da sentinela fora de shell.threads', () => {
  const resolved = (patch: Partial<T3Thread>, text = 'STATUS: CRÍTICO\nSegredo exposto.'): T3Response<T3Projection> => ({
    ok: true, data: { providerTurns: [], subagents: [], messages: [], thread: patch, turnItems: [
      { id: 'msg', type: 'assistant_message', status: 'completed', ordinal: 1, text },
    ] },
  });
  async function launch() {
    const now = date(8);
    const context = setup(now);
    await context.scheduler.runNow('s');
    now.setMinutes(2);
    return { ...context, now };
  }

  it('finaliza pelo detalhe quando a conversa terminou e publica no Jornal', async () => {
    const { scheduler, fetchDetail, shell, store } = await launch();
    fetchDetail.mockResolvedValueOnce(resolved({ status: 'completed', latestRunCompletedAt: date(8, 1).toISOString() }));
    await Promise.all([scheduler.onShellUpdate(shell), scheduler.onShellUpdate(shell)]);
    expect(fetchDetail).toHaveBeenCalledExactlyOnceWith('nova');
    expect(store.load().sentinels[0].lastStatus).toBe('critico');
    expect(scheduler.snapshot().briefing).toEqual([expect.objectContaining({ severity: 'critico', threadId: 'nova',
      summary: 'STATUS: CRÍTICO\nSegredo exposto.', createdAt: date(8, 1).toISOString() })]);
    await scheduler.onShellUpdate(shell);
    expect(fetchDetail).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'interrupted', 'cancelled', 'rolled_back'])('publica %s como falha crítica', async status => {
    const { scheduler, fetchDetail, shell } = await launch();
    fetchDetail.mockResolvedValueOnce(resolved({ status, latestRunCompletedAt: null }, ''));
    await scheduler.onShellUpdate(shell);
    expect(scheduler.snapshot().sentinels[0].lastStatus).toBe('falhou');
    expect(scheduler.snapshot().briefing).toEqual([expect.objectContaining({ severity: 'critico',
      summary: 'A patrulha falhou ou foi interrompida no T3 Code.' })]);
  });

  it('continua aguardando enquanto roda e só depois de duas horas encerra por tempo limite', async () => {
    const { scheduler, fetchDetail, shell, store, now } = await launch();
    fetchDetail.mockResolvedValue(resolved({ status: 'running', latestRunCompletedAt: null }));
    await scheduler.onShellUpdate(shell);
    now.setHours(9, 59);
    await scheduler.onShellUpdate(shell);
    expect(store.load().sentinels[0].lastStatus).toBe('rodando');
    expect(store.load().briefing).toEqual([]);
    now.setHours(10, 1);
    await scheduler.onShellUpdate(shell);
    expect(store.load().sentinels[0].lastStatus).toBe('falhou');
    expect(scheduler.snapshot().briefing).toEqual([expect.objectContaining({ severity: 'critico', summary: 'Tempo limite da patrulha excedido.' })]);
    fetchDetail.mockClear();
    await scheduler.onShellUpdate(shell);
    expect(fetchDetail).not.toHaveBeenCalled();
  });

  it('sem retrato da conversa no detalhe também espera até o limite', async () => {
    const { scheduler, shell, store, now } = await launch();
    await scheduler.onShellUpdate(shell);
    expect(store.load().sentinels[0].lastStatus).toBe('rodando');
    now.setHours(10, 30);
    await scheduler.onShellUpdate(shell);
    expect(store.load().sentinels[0].lastStatus).toBe('falhou');
  });
});

it.each([false, true])('tenta ler o detalhe novamente após falha transitória (presente no shell: %s)', async present => {
  const now = date(8);
  const { scheduler, fetchDetail, shell, store } = setup(now);
  await scheduler.runNow('s');
  now.setMinutes(2);
  if (present) shell.threads = [thread('nova', date(8, 1))];
  fetchDetail.mockResolvedValueOnce({ ok: false, failure: 'offline', message: '' });
  await scheduler.onShellUpdate(shell);
  expect(store.load().sentinels[0].lastStatus).toBe('rodando');
  expect(store.load().briefing).toEqual([]);
  shell.threads = [thread('nova', date(8, 1))];
  await scheduler.onShellUpdate(shell);
  expect(fetchDetail).toHaveBeenCalledTimes(2);
  expect(store.load().sentinels[0].lastStatus).toBe('atencao');
});

it('recupera a sentinela sem conversa após reinício sem disparar outra patrulha', async () => {
  const { scheduler, store, shell, runT3, fetchDetail } = setup();
  store.save({ ...store.load(), sentinels: [{ ...sentinel, lastRunAt: date(8).toISOString(), lastStatus: 'rodando' }] });
  await scheduler.onShellUpdate(shell);
  expect(store.load().sentinels[0].lastStatus).toBe('falhou');
  expect(runT3).not.toHaveBeenCalled();
  expect(fetchDetail).not.toHaveBeenCalled();
});

it('preserva a sentinela sem conversa enquanto o disparo está em andamento', async () => {
  const { scheduler, store, shell, runT3, fetchDetail } = setup();
  type Reply = Awaited<ReturnType<typeof runT3>>;
  let resolveRun!: (reply: Reply) => void;
  runT3.mockReturnValueOnce(new Promise<Reply>(resolve => { resolveRun = resolve; }));
  const running = scheduler.runNow('s');
  await scheduler.onShellUpdate(shell);
  expect(store.load().sentinels[0]).toMatchObject({ lastStatus: 'rodando', lastThreadId: null });
  expect(store.load().briefing).toEqual([]);
  expect(fetchDetail).not.toHaveBeenCalled();
  resolveRun({ code: 0, stdout: '{"threadId":"nova"}', stderr: '' });
  await running;
  expect(store.load().sentinels[0]).toMatchObject({ lastStatus: 'rodando', lastThreadId: 'nova' });
});

describe('Y13: patrulha em pasta isolada temporária (isolatedWorktree)', () => {
  const isolated: SentinelConfig = { ...sentinel, isolatedWorktree: true };
  const worktree = '/mock/worktrees/patrulha';
  const gitFor = (branch: string, patch: (args: string[]) => { code: number } | undefined = () => undefined) => vi.fn<RunGit>(async (_cwd, args) => ({
    code: 0, stdout: args[0] === 'rev-parse' ? `${branch}\n` : '', stderr: '', ...patch(args),
  }));
  async function startIsolated(runGit?: RunGit) {
    const now = date(8);
    const ctx = setup(now, async () => null, { runGit });
    ctx.store.save({ ...ctx.store.load(), sentinels: [isolated] });
    await ctx.scheduler.runNow('s');
    const args = ctx.runT3.mock.calls[0][0];
    return { ...ctx, now, args, branch: args[args.indexOf('--branch') + 1] };
  }
  const finishPatrol = async (ctx: Awaited<ReturnType<typeof startIsolated>>, patch: Partial<T3Thread>) => {
    ctx.now.setMinutes(2);
    ctx.shell.threads = [{ ...thread('nova', date(8, 1)), ...patch }];
    await ctx.scheduler.onShellUpdate(ctx.shell);
  };

  it('abre a conversa com --worktree HEAD e um ramo sentinela/<nome>-<id8> seguro, diferente a cada disparo', async () => {
    const first = await startIsolated();
    expect(first.args).toEqual(['thread', 'start', 'p', '-', '--json', '--title', '[Sentinela] Guarda', '--worktree', 'HEAD', '--branch', first.branch]);
    expect(first.branch).toMatch(/^sentinela\/guarda-[a-f0-9]{8}$/);
    expect(safeGitRef(first.branch)).toBe(true);
    expect(first.runT3.mock.calls[0][1]).toMatch(/Texto só pelo stdin\.$/);
    const second = await startIsolated();
    expect(second.branch).not.toBe(first.branch);
  });

  it('sem a opção, nada de worktree, ramo ou descarte', async () => {
    const runGit = gitFor('qualquer');
    const now = date(8);
    const ctx = setup(now, async () => null, { runGit });
    await ctx.scheduler.runNow('s');
    expect(ctx.runT3.mock.calls[0][0]).not.toContain('--worktree');
    expect(ctx.runT3.mock.calls[0][0]).not.toContain('--branch');
    now.setMinutes(2);
    ctx.shell.threads = [{ ...thread('nova', date(8, 1)), branch: 'sentinela/x-12345678', worktreePath: worktree }];
    await ctx.scheduler.onShellUpdate(ctx.shell);
    expect(runGit).not.toHaveBeenCalled();
    expect(ctx.scheduler.snapshot().briefing).toHaveLength(1);
    expect(ctx.scheduler.snapshot().briefing[0].summary).not.toContain('Aviso');
  });

  it('ao terminar, descarta o worktree e o ramo temporários com o mesmo descarte da entrega', async () => {
    const runGit = gitFor('x');
    const ctx = await startIsolated(runGit);
    runGit.mockImplementation(async (_cwd, args) => ({ code: 0, stdout: args[0] === 'rev-parse' ? `${ctx.branch}\n` : '', stderr: '' }));
    await finishPatrol(ctx, { branch: ctx.branch, worktreePath: worktree });
    expect(runGit.mock.calls).toEqual([
      [worktree, ['rev-parse', '--abbrev-ref', 'HEAD']],
      ['/mock', ['worktree', 'remove', '--force', worktree]],
      ['/mock', ['branch', '-D', ctx.branch]],
    ]);
    const [item] = ctx.scheduler.snapshot().briefing;
    expect(item.summary).toBe('STATUS: ATENCAO\nConfira a cobertura.');
    expect(ctx.scheduler.snapshot().sentinels[0].lastStatus).toBe('atencao');
  });

  it('descarta também quando a patrulha falha', async () => {
    const runGit = gitFor('x');
    const ctx = await startIsolated(runGit);
    runGit.mockImplementation(async (_cwd, args) => ({ code: 0, stdout: args[0] === 'rev-parse' ? `${ctx.branch}\n` : '', stderr: '' }));
    await finishPatrol(ctx, { branch: ctx.branch, worktreePath: worktree, status: 'failed' });
    expect(runGit.mock.calls.map(([, args]) => args[0])).toEqual(['rev-parse', 'worktree', 'branch']);
    expect(ctx.scheduler.snapshot().sentinels[0].lastStatus).toBe('falhou');
  });

  it('nunca descarta ramo que não seja da sentinela, a pasta do projeto ou o que o Git não confirma, e avisa no Jornal', async () => {
    for (const patch of [{ branch: 'main', worktreePath: worktree }, { branch: 'master', worktreePath: worktree },
      { branch: 'sentinela/ok-12345678', worktreePath: '/mock' }, { branch: 'sentinela/ok-12345678', worktreePath: null }, {},
      // Ramo de sentinela, mas não o que esta patrulha abriu.
      { branch: 'sentinela/ok-12345678', worktreePath: worktree }]) {
      const runGit = gitFor('x');
      const ctx = await startIsolated(runGit);
      await finishPatrol(ctx, patch);
      expect(runGit.mock.calls.filter(([, args]) => args[0] !== 'rev-parse')).toEqual([]);
      expect(ctx.scheduler.snapshot().briefing[0].summary).toContain('Aviso');
    }
    const runGit = gitFor('outro-ramo');
    const ctx = await startIsolated(runGit);
    await finishPatrol(ctx, { branch: ctx.branch, worktreePath: worktree });
    expect(runGit.mock.calls.map(([, args]) => args[0])).toEqual(['rev-parse']);
    expect(ctx.scheduler.snapshot().briefing[0].summary).toContain('Aviso');
  });

  it('se o Git recusar a remoção, o resumo da patrulha é preservado e vem com aviso', async () => {
    const runGit = gitFor('x');
    const ctx = await startIsolated(runGit);
    runGit.mockImplementation(async (_cwd, args) => ({ code: args[0] === 'worktree' ? 1 : 0, stdout: args[0] === 'rev-parse' ? `${ctx.branch}\n` : '', stderr: '' }));
    await finishPatrol(ctx, { branch: ctx.branch, worktreePath: worktree });
    const [item] = ctx.scheduler.snapshot().briefing;
    expect(item.summary).toContain('Confira a cobertura.');
    expect(item.summary).toContain('Aviso: a pasta temporária da patrulha não foi descartada');
    expect(item.summary).toContain(ctx.branch);
    expect(runGit.mock.calls.some(([, args]) => args[0] === 'branch')).toBe(false);
  });

  it('sem Git injetado a patrulha ainda é publicada, com aviso', async () => {
    const ctx = await startIsolated();
    await finishPatrol(ctx, { branch: ctx.branch, worktreePath: worktree });
    expect(ctx.scheduler.snapshot().briefing[0].summary).toContain('Aviso');
  });

  it('desmarcar a pasta isolada no meio da patrulha não esquece a pasta que ela já abriu', async () => {
    const runGit = gitFor('x');
    const ctx = await startIsolated(runGit);
    const { id, lastRunAt: _a, lastThreadId: _t, lastStatus: _s, lastRunBranch: _b, ...input } = ctx.store.load().sentinels[0];
    ctx.scheduler.save({ ...input, id, isolatedWorktree: false });
    expect(ctx.store.load().sentinels[0]).toMatchObject({ isolatedWorktree: false, lastStatus: 'rodando', lastRunBranch: ctx.branch });
    runGit.mockImplementation(async (_cwd, args) => ({ code: 0, stdout: args[0] === 'rev-parse' ? `${ctx.branch}\n` : '', stderr: '' }));
    await finishPatrol(ctx, { branch: ctx.branch, worktreePath: worktree });
    expect(runGit.mock.calls.map(([, args]) => args[0])).toEqual(['rev-parse', 'worktree', 'branch']);
  });

  it.each([
    ['a conversa sumiu do T3 Code', 'A conversa da sentinela não existe mais no T3 Code.'],
    ['a patrulha estourou o tempo limite', 'Tempo limite da patrulha excedido.'],
  ])('quando %s, o Jornal avisa qual ramo temporário ficou no disco', async (name, summary) => {
    const runGit = gitFor('x');
    const ctx = await startIsolated(runGit);
    if (name.includes('sumiu')) ctx.fetchDetail.mockResolvedValueOnce({ ok: false, failure: 'not_found', message: '' });
    else {
      ctx.fetchDetail.mockResolvedValueOnce({ ok: true, data: { providerTurns: [], subagents: [], messages: [], turnItems: [],
        thread: { status: 'running', latestRunCompletedAt: null } } });
      ctx.now.setHours(11);
    }
    await ctx.scheduler.onShellUpdate(ctx.shell);
    const [item] = ctx.scheduler.snapshot().briefing;
    expect(item.summary).toContain(summary);
    expect(item.summary).toContain(`Ramo: ${ctx.branch}`);
    expect(runGit).not.toHaveBeenCalled();
  });

  it('monta nomes de ramo seguros a partir de nomes com acento, símbolos e tamanho absurdo', () => {
    expect(makeSentinelBranch('Guarda de Saúde', 'abcdef12-3456')).toBe('sentinela/guarda-de-saude-abcdef12');
    for (const name of ['😃', '../-\r\nÁ/' + 'Z'.repeat(200), '---']) {
      const branch = makeSentinelBranch(name, '--HEAD--');
      expect(safeGitRef(branch)).toBe(true);
      expect(branch.startsWith('sentinela/')).toBe(true);
      expect(branch.length).toBeLessThan(70);
    }
  });
});
