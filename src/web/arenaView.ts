import type { ArenaCompetitor, ArenaMatch, DeliveryReportView, ModelOption, TrustLevel } from '../shared/types';
import { tokenLabel } from './contextView';
import { deliveryTrustLabels } from './deliveryView';
import { modelKey } from './modelPick';
import { formatDuration } from './runnerView';

// Lógica pura do Modo Arena (sem React), para ser testada sozinha.

export type ArenaSlot = ArenaCompetitor['slot'];
export type ArenaStatus = ArenaMatch['status'];
export type CompetitorStatus = ArenaCompetitor['status'];

export const ARENA_SLOTS: readonly ArenaSlot[] = ['A', 'B', 'C'];
export const ARENA_TITLE_MAX = 120;
export const ARENA_GOAL_MAX = 20_000;
export const ARENA_BASE_MAX = 120;
export const ARENA_DEFAULT_BASE = 'HEAD';
export const ARENA_MIN_COMPETITORS = 2;
export const ARENA_MAX_COMPETITORS = 3;

export const arenaStatusLabels: Record<ArenaStatus, string> = {
  rodando: 'Em andamento',
  pronta_comparacao: 'Pronto para comparar',
  encerrada: 'Encerrado',
  cancelada: 'Cancelado',
};

export const competitorStatusLabels: Record<CompetitorStatus, string> = {
  pendente: 'Na fila',
  rodando: 'Trabalhando',
  esperando_voce: 'Precisa de você',
  concluido: 'Concluído',
  falhou: 'Falhou',
  descartado: 'Descartado',
  vencedor: 'Vencedor',
};

export const isActiveArena = ({ status }: Pick<ArenaMatch, 'status'>): boolean => status === 'rodando' || status === 'pronta_comparacao';

export const activeArenaCount = (arenas: readonly ArenaMatch[] = []): number => arenas.filter(isActiveArena).length;

/** Duelos ativos primeiro; dentro de cada grupo, o mais recente no topo. */
export function sortArenas(arenas: readonly ArenaMatch[] = []): ArenaMatch[] {
  return [...arenas].sort((a, b) => Number(isActiveArena(b)) - Number(isActiveArena(a))
    || b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt));
}

const settled = new Set<CompetitorStatus>(['concluido', 'falhou', 'descartado', 'vencedor']);

/** Texto curto de progresso do duelo, como "2/3 terminaram". */
export function arenaProgressText({ competitors }: Pick<ArenaMatch, 'competitors'>): string {
  const done = competitors.filter(({ status }) => settled.has(status)).length;
  return `${done}/${competitors.length} ${done === 1 ? 'terminou' : 'terminaram'}`;
}

// ----- Formulário do novo duelo -----

export interface ArenaSelection { provider: string; model: string; reasoning: string }
type Catalog = { favorites: readonly ModelOption[]; all: readonly ModelOption[] };

export const emptySelection = (): ArenaSelection => ({ provider: '', model: '', reasoning: '' });
export const selectionKey = (selection: { provider: string; model: string }): string => modelKey(selection);

/** Favoritos primeiro, depois o resto do catálogo, sem repetir o mesmo modelo. */
export function catalogModels(catalog: Catalog): ModelOption[] {
  return [...new Map([...catalog.favorites, ...catalog.all].map(option => [modelKey(option), option])).values()];
}

export const selectionOf = (option: ModelOption): ArenaSelection => ({
  provider: option.provider, model: option.model, reasoning: option.reasoning?.default ?? '',
});

export interface ArenaPreset { id: string; label: string; selections: ArenaSelection[] }

const MAX_PRESETS = 8;
const isClaude = (option: ModelOption) => option.provider === 'claudeAgent' || /claude/i.test(`${option.model} ${option.label}`);
const isGemini = (option: ModelOption) => /gemini/i.test(`${option.model} ${option.label}`);

/**
 * Atalhos do botão "Presets": "Claude vs Gemini" e combinações dos favoritos do T3 Code.
 * Só aparece preset cujos modelos existem no catálogo.
 */
export function arenaPresets(catalog: Catalog): ArenaPreset[] {
  const models = catalogModels(catalog);
  const favorites = catalogModels({ favorites: catalog.favorites, all: [] });
  const favoriteKeys = new Set(favorites.map(modelKey));
  const find = (test: (option: ModelOption) => boolean) => models.find(option => favoriteKeys.has(modelKey(option)) && test(option)) ?? models.find(test);
  const presets: ArenaPreset[] = [];
  const seen = new Set<string>();
  const add = (id: string, label: string, options: ModelOption[]) => {
    const signature = options.map(modelKey).sort().join('|');
    if (seen.has(signature) || presets.length >= MAX_PRESETS) return;
    seen.add(signature);
    presets.push({ id, label, selections: options.map(selectionOf) });
  };
  const claude = find(isClaude);
  const gemini = find(isGemini);
  if (claude && gemini && modelKey(claude) !== modelKey(gemini)) add('claude-vs-gemini', 'Claude vs Gemini', [claude, gemini]);
  const pool = favorites.slice(0, 4);
  for (const [first, a] of pool.entries()) for (const b of pool.slice(first + 1)) add(`favoritos-${modelKey(a)}-${modelKey(b)}`, `${a.label} vs ${b.label}`, [a, b]);
  if (favorites.length >= 3) add('favoritos-trio', favorites.slice(0, 3).map(({ label }) => label).join(' vs '), favorites.slice(0, 3));
  return presets;
}

export interface ArenaFormDraft {
  projectId: string;
  title: string;
  goal: string;
  baseRef: string;
  competitors: ArenaSelection[];
}

export interface ArenaFormErrors {
  project?: string;
  title?: string;
  goal?: string;
  baseRef?: string;
  competitors?: string;
  /** Um item por competidor do rascunho; `undefined` quando aquele está certo. */
  competitorErrors: (string | undefined)[];
}

// Mesmas regras do servidor (http.ts e arena.ts): texto sem caracteres de controle nem hífen no início, ref de Git simples.
const hasControlChars = (value: string) => /[\u0000-\u001f\u007f]/.test(value);
const safeCliText = (value: string) => !hasControlChars(value) && !value.startsWith('-');
const safeGitRef = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._/@-]*$/.test(value) && !value.includes('..');

export function validateArenaForm(draft: ArenaFormDraft, models: readonly ModelOption[], projectIds: readonly string[]): { ok: boolean; errors: ArenaFormErrors } {
  const errors: ArenaFormErrors = { competitorErrors: [] };
  if (!projectIds.includes(draft.projectId)) errors.project = 'Escolha um projeto.';
  const title = draft.title.trim();
  if (!title) errors.title = 'Dê um título ao duelo.';
  else if (title.length > ARENA_TITLE_MAX) errors.title = `O título pode ter até ${ARENA_TITLE_MAX} caracteres.`;
  else if (!safeCliText(title)) errors.title = 'O título não pode ter quebras de linha nem começar com "-".';
  const goal = draft.goal.trim();
  if (!goal) errors.goal = 'Descreva o desafio que os modelos vão resolver.';
  else if (goal.length > ARENA_GOAL_MAX || draft.goal.length > ARENA_GOAL_MAX) errors.goal = `O objetivo pode ter até ${ARENA_GOAL_MAX.toLocaleString('pt-BR')} caracteres.`;
  const baseRef = draft.baseRef.trim();
  if (!baseRef) errors.baseRef = `Informe a base Git (ex.: ${ARENA_DEFAULT_BASE}).`;
  else if (baseRef.length > ARENA_BASE_MAX || !safeGitRef(baseRef)) errors.baseRef = 'A base Git é inválida. Use letras, números, ".", "_", "/", "@" ou "-", sem "..".';
  if (draft.competitors.length < ARENA_MIN_COMPETITORS || draft.competitors.length > ARENA_MAX_COMPETITORS) {
    errors.competitors = 'Um duelo precisa de 2 ou 3 competidores.';
  }
  const byKey = new Map(models.map(option => [modelKey(option), option]));
  errors.competitorErrors = draft.competitors.map((selection) => {
    const option = selection.provider && selection.model ? byKey.get(modelKey(selection)) : undefined;
    if (!option) return 'Escolha um modelo.';
    if (selection.reasoning && !option.reasoning?.options.some(({ id }) => id === selection.reasoning)) return 'Esse nível de raciocínio não existe neste modelo.';
    return undefined;
  });
  const ok = !errors.project && !errors.title && !errors.goal && !errors.baseRef && !errors.competitors && errors.competitorErrors.every(item => item === undefined);
  return { ok, errors };
}

/** Corpo de `POST /api/arenas/start`. */
export function arenaStartBody(draft: ArenaFormDraft) {
  return {
    projectId: draft.projectId,
    title: draft.title.trim(),
    goal: draft.goal.trim(),
    baseRef: draft.baseRef.trim(),
    competitors: draft.competitors.map(({ provider, model, reasoning }) => ({ provider, model, ...(reasoning && { reasoning }) })),
  };
}

// ----- Cronômetro -----

/** Competidor que ainda está contando tempo (começou e ainda não terminou). */
export const isLiveCompetitor = (competitor: ArenaCompetitor): boolean => competitor.startedAt !== null && competitor.durationMs === null
  && (competitor.status === 'pendente' || competitor.status === 'rodando' || competitor.status === 'esperando_voce');

/** `durationMs` quando já terminou; senão agora − `startedAt`. `null` se nunca começou. */
export function competitorElapsedMs(competitor: ArenaCompetitor, now: number): number | null {
  if (competitor.durationMs !== null) return competitor.durationMs;
  const start = competitor.startedAt ? Date.parse(competitor.startedAt) : Number.NaN;
  if (!Number.isFinite(start)) return null;
  if (isLiveCompetitor(competitor)) return Math.max(0, now - start);
  const end = competitor.completedAt ? Date.parse(competitor.completedAt) : Number.NaN;
  return Number.isFinite(end) ? Math.max(0, end - start) : null;
}

export function competitorClock(competitor: ArenaCompetitor, now: number): string {
  const elapsed = competitorElapsedMs(competitor, now);
  return elapsed === null ? '—' : formatDuration(elapsed);
}

// ----- Métricas comparativas -----

export interface CompetitorReportSummary { trust: TrustLevel; checksPassed: number; checksTotal: number }

/** Verificações valem sem as falhas antigas já superadas por uma execução mais nova. */
export function summarizeReport(report: Pick<DeliveryReportView, 'trust' | 'checks'>): CompetitorReportSummary {
  const checks = report.checks.filter(({ superseded }) => !superseded);
  return { trust: report.trust, checksPassed: checks.filter(({ status }) => status === 'passou').length, checksTotal: checks.length };
}

export interface MetricCell { slot: ArenaSlot; text: string; best: boolean }
export interface MetricRow { id: 'files' | 'lines' | 'checks' | 'time' | 'tokens' | 'trust'; label: string; cells: MetricCell[] }

const hasMetrics = (competitor: ArenaCompetitor) => competitor.status === 'concluido' || competitor.status === 'vencedor'
  || (competitor.status === 'descartado' && competitor.completedAt !== null);
const trustRank: Record<TrustLevel, number> = { verde: 0, amarelo: 1, vermelho: 2 };
const NONE = '—';

/** Marca o melhor valor da linha. Sem pelo menos 2 valores comparáveis, ou com todos iguais, ninguém é destacado. */
function bestFlags(values: readonly (number | null)[], prefer: 'min' | 'max'): boolean[] {
  const numbers = values.filter((value): value is number => value !== null);
  if (numbers.length < 2 || numbers.every(value => value === numbers[0])) return values.map(() => false);
  const target = prefer === 'min' ? Math.min(...numbers) : Math.max(...numbers);
  return values.map(value => value === target);
}

/**
 * Linhas da tabela comparativa. Só destaca o melhor de cada linha em que há critério objetivo
 * (menos tempo, mais verificações, semáforo melhor); nunca declara um vencedor: quem elege é o usuário.
 */
export function arenaMetricRows(competitors: readonly ArenaCompetitor[], reports: Partial<Record<ArenaSlot, CompetitorReportSummary>> = {}): MetricRow[] {
  const row = (id: MetricRow['id'], label: string, text: (competitor: ArenaCompetitor) => string, values?: { of: (competitor: ArenaCompetitor) => number | null; prefer: 'min' | 'max' }): MetricRow => {
    const flags = values ? bestFlags(competitors.map(values.of), values.prefer) : competitors.map(() => false);
    return { id, label, cells: competitors.map((competitor, index) => ({ slot: competitor.slot, text: text(competitor), best: flags[index] })) };
  };
  const whenDone = (text: (competitor: ArenaCompetitor) => string) => (competitor: ArenaCompetitor) => hasMetrics(competitor) ? text(competitor) : NONE;
  const trustOf = (competitor: ArenaCompetitor): TrustLevel | null => reports[competitor.slot]?.trust ?? (hasMetrics(competitor) ? competitor.trust : null);
  return [
    row('files', 'Arquivos', whenDone(({ changedFiles }) => String(changedFiles))),
    row('lines', '+ / − linhas', whenDone(({ addedLines, removedLines }) => `+${addedLines} / −${removedLines}`)),
    row('checks', 'Verificações', ({ slot }) => {
      const report = reports[slot];
      return report ? `${report.checksPassed}/${report.checksTotal} passaram` : NONE;
    }, { of: ({ slot }) => reports[slot]?.checksPassed ?? null, prefer: 'max' }),
    row('time', 'Tempo', whenDone(({ durationMs, startedAt, completedAt }) => {
      const elapsed = durationMs ?? (startedAt && completedAt ? Date.parse(completedAt) - Date.parse(startedAt) : Number.NaN);
      return Number.isFinite(elapsed) ? formatDuration(elapsed) : NONE;
    }), { of: competitor => hasMetrics(competitor) ? competitorElapsedMs(competitor, 0) : null, prefer: 'min' }),
    row('tokens', 'Contexto/Tokens', whenDone(({ tokensUsed }) => tokensUsed === null ? NONE : tokenLabel(tokensUsed))),
    row('trust', 'Semáforo', (competitor) => {
      const trust = trustOf(competitor);
      return trust ? deliveryTrustLabels[trust] : NONE;
    }, { of: (competitor) => { const trust = trustOf(competitor); return trust ? trustRank[trust] : null; }, prefer: 'min' }),
  ];
}

// ----- Eleger o vencedor -----

export const WINNER_BUTTON_LABEL = '🏆 Eleger Vencedor';

export type WinnerOptionId = 'squash' | 'merge' | 'keep_branch';
export interface WinnerOption {
  id: WinnerOptionId;
  action: 'squash' | 'merge' | 'keep_branch';
  cleanupLosers: boolean;
  /** Texto do botão de opção; "perdedor" fica no plural quando o duelo tem 3 competidores. */
  label: (losers: number) => string;
  description: string;
}

const withCleanup = (base: string) => (losers: number) => `${base} + ${losers > 1 ? 'Limpar perdedores' : 'Limpar perdedor'}`;

export const winnerOptions: readonly WinnerOption[] = [
  { id: 'squash', action: 'squash', cleanupLosers: true, label: withCleanup('Squash & Aplicar'),
    description: 'Junta o trabalho do vencedor em um único commit na branch de destino e apaga o ramo e a pasta dele.' },
  { id: 'merge', action: 'merge', cleanupLosers: true, label: withCleanup('Merge'),
    description: 'Aplica o vencedor na branch de destino preservando o histórico de commits e apaga o ramo e a pasta dele.' },
  { id: 'keep_branch', action: 'keep_branch', cleanupLosers: true, label: withCleanup('Manter ramo para abrir PR'),
    description: 'Não aplica nada agora: o ramo do vencedor fica guardado para você abrir um Pull Request.' },
];

/** Corpo de `POST /api/arenas/pick-winner` para a opção escolhida. */
export function winnerRequest(arenaId: string, slot: ArenaSlot, optionId: WinnerOptionId) {
  const option = winnerOptions.find(({ id }) => id === optionId) ?? winnerOptions[0];
  return { arenaId, slot, action: option.action, cleanupLosers: option.cleanupLosers };
}

/** `🏆 Eleger Vencedor` só vale com o duelo pronto para comparar e o competidor concluído. */
export const canPickWinner = (arena: Pick<ArenaMatch, 'status'>, competitor: Pick<ArenaCompetitor, 'status'>): boolean =>
  arena.status === 'pronta_comparacao' && competitor.status === 'concluido';

/** Por que o botão está desligado (ou `null` quando pode eleger). */
export function pickWinnerBlockedReason(arena: Pick<ArenaMatch, 'status'>, competitor: Pick<ArenaCompetitor, 'status'>): string | null {
  if (canPickWinner(arena, competitor)) return null;
  if (arena.status === 'encerrada') return 'O duelo já foi encerrado.';
  if (arena.status === 'cancelada') return 'O duelo foi cancelado.';
  if (arena.status === 'rodando') return 'Espere todos os competidores terminarem para comparar.';
  return competitor.status === 'falhou' ? 'Este competidor falhou e não pode ser eleito.' : 'Só um competidor concluído pode ser eleito.';
}

export const canCancelArena = (arena: Pick<ArenaMatch, 'status'>): boolean => isActiveArena(arena);

export function cleanupLine(report: { slot: ArenaSlot; ok: boolean; message: string }): string {
  return `${report.ok ? '✓' : '✗'} Competidor ${report.slot}: ${report.message}`;
}

// ----- Mapa -----

export interface ArenaMapData {
  /** id do herói → selo na placa (`🥊 A`). */
  badges: Map<string, string>;
  /** Pares de heróis da mesma arena ativa que recebem a linha tracejada (2 competidores → 1 par; 3 → triângulo). */
  pairs: [string, string][];
}

export const arenaBadge = (slot: ArenaSlot): string => `🥊 ${slot}`;

/** Selos e linhas do mapa: só de duelos ativos e só de competidores cujo herói está visível no mapa. */
export function arenaMapData(arenas: readonly ArenaMatch[], visibleIds: ReadonlySet<string>): ArenaMapData {
  const badges = new Map<string, string>();
  const pairs: [string, string][] = [];
  for (const arena of arenas) {
    if (!isActiveArena(arena)) continue;
    const present = arena.competitors
      .filter((competitor): competitor is ArenaCompetitor & { threadId: string } => competitor.threadId !== null && visibleIds.has(competitor.threadId))
      .sort((a, b) => a.slot.localeCompare(b.slot));
    for (const competitor of present) badges.set(competitor.threadId, arenaBadge(competitor.slot));
    for (const [index, first] of present.entries()) for (const second of present.slice(index + 1)) pairs.push([first.threadId, second.threadId]);
  }
  return { badges, pairs };
}
