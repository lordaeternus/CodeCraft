import type { ProjectScriptSpec, RunnerLogEvent, RunnerProcessView, RunnerVerifyResult, TrustLevel, WorldState } from '../shared/types';
import { safeExternalHref } from '../shared/urls';

/** Linhas de log guardadas por processo no navegador (o servidor também guarda no máximo 1000). */
export const MAX_RUNNER_LINES = 1000;
/** Processos lembrados ao mesmo tempo; os mais antigos que já terminaram saem primeiro. */
export const MAX_RUNNER_PROCESSES = 40;
/** Linhas do log que vão no bloco "Enviar erro para a IA". */
export const ERROR_BLOCK_LINES = 80;
/** Uma falha vale como "recente" (pílula vermelha) por este tempo depois que o processo terminou. */
export const RECENT_FAILURE_MS = 10 * 60_000;
export const MIN_RUNNER_HEIGHT = 260;
const MAX_RUNNER_HEIGHT_RATIO = 0.55;
const MAX_ERROR_LINE_CHARS = 400;
const MAX_ERROR_BLOCK_CHARS = 12_000;
/** Mesmo limite do campo de mensagem do chat e da nova missão. */
export const MAX_DRAFT_CHARS = 20_000;

type RunStatus = RunnerProcessView['status'];

// ---- Estado ao vivo (processos + linhas de log) ----

export interface RunnerLogState {
  lines: string[];
  /** Quantas linhas antigas já caíram do teto de 1000; serve de base para chaves de lista estáveis. */
  dropped: number;
  /** `true` depois que o histórico completo (`/api/runner/logs`) foi carregado. */
  loaded: boolean;
}

export interface RunnerState {
  processes: Record<string, RunnerProcessView>;
  logs: Record<string, RunnerLogState>;
}

export const emptyRunnerState: RunnerState = { processes: {}, logs: {} };

const emptyLog = (): RunnerLogState => ({ lines: [], dropped: 0, loaded: false });

/** Soma linhas ao fim do log respeitando o teto; as mais antigas saem. Não altera o objeto recebido. */
export function appendLogLines(log: RunnerLogState | undefined, lines: readonly string[]): RunnerLogState {
  const base = log ?? emptyLog();
  if (lines.length === 0) return base;
  const merged = base.lines.concat(lines);
  const overflow = Math.max(0, merged.length - MAX_RUNNER_LINES);
  return { ...base, lines: overflow > 0 ? merged.slice(overflow) : merged, dropped: base.dropped + overflow };
}

const startedMs = (process: RunnerProcessView): number => Date.parse(process.startedAt) || 0;

/** Abas: o que está rodando primeiro; dentro de cada grupo, o mais novo antes. */
export function sortRunnerProcesses(processes: Iterable<RunnerProcessView>): RunnerProcessView[] {
  return [...processes].sort((a, b) => {
    const running = Number(b.status === 'running') - Number(a.status === 'running');
    return running || startedMs(b) - startedMs(a) || a.runId.localeCompare(b.runId);
  });
}

/** Aplica o evento SSE `runner` (processo novo ou atualizado). Passou do limite, esquece os mais antigos já terminados. */
export function applyRunnerProcess(state: RunnerState, incoming: RunnerProcessView): RunnerState {
  // Um processo encerrado nunca volta a rodar: uma foto atrasada (ex.: resposta de /logs) não desfaz o fim vindo do fluxo.
  const current = state.processes[incoming.runId];
  const process = current && current.status !== 'running' && incoming.status === 'running'
    ? current
    : current ? { ...incoming, previewUrls: [...new Set([...current.previewUrls, ...incoming.previewUrls])].slice(0, 4) } : incoming;
  let processes = { ...state.processes, [process.runId]: process };
  let logs = state.logs;
  const ids = Object.keys(processes);
  if (ids.length > MAX_RUNNER_PROCESSES) {
    const evictable = sortRunnerProcesses(Object.values(processes)).filter(item => item.status !== 'running' && item.runId !== process.runId).reverse();
    const drop = evictable.slice(0, ids.length - MAX_RUNNER_PROCESSES).map(item => item.runId);
    if (drop.length > 0) {
      processes = Object.fromEntries(Object.entries(processes).filter(([runId]) => !drop.includes(runId)));
      logs = Object.fromEntries(Object.entries(logs).filter(([runId]) => !drop.includes(runId)));
    }
  }
  return { processes, logs };
}

/** Aplica um lote de eventos SSE `log`. Linhas de processos que o cliente ainda não conhece são ignoradas (o evento `runner` vem antes). */
export function applyRunnerLogs(state: RunnerState, events: readonly RunnerLogEvent[]): RunnerState {
  const byRun = new Map<string, string[]>();
  for (const { runId, line } of events) {
    if (!state.processes[runId]) continue;
    const list = byRun.get(runId);
    if (list) list.push(line);
    else byRun.set(runId, [line]);
  }
  if (byRun.size === 0) return state;
  const logs = { ...state.logs };
  for (const [runId, lines] of byRun) logs[runId] = appendLogLines(logs[runId], lines);
  return { ...state, logs };
}

/** Troca o log inteiro de um processo pelo histórico carregado do servidor. */
export function replaceRunnerLog(state: RunnerState, runId: string, lines: readonly string[]): RunnerState {
  return { ...state, logs: { ...state.logs, [runId]: { lines: lines.slice(-MAX_RUNNER_LINES), dropped: 0, loaded: true } } };
}

/**
 * Junta o histórico recém-carregado com as linhas que o SSE entregou enquanto ele carregava.
 * As primeiras linhas recebidas podem já estar no histórico: a maior sobreposição entre o fim de um e o começo do outro é descartada.
 */
export function mergeResync(snapshot: readonly string[], received: readonly string[]): string[] {
  const limit = Math.min(snapshot.length, received.length);
  for (let overlap = limit; overlap > 0; overlap--) {
    let same = true;
    for (let index = 0; index < overlap && same; index++) same = snapshot[snapshot.length - overlap + index] === received[index];
    if (same) return [...snapshot, ...received.slice(overlap)];
  }
  return [...snapshot, ...received];
}

/** Processo que abre selecionado: o mais novo em execução; sem nenhum, o mais novo de todos. */
export function defaultRunId(processes: Iterable<RunnerProcessView>): string | null {
  return sortRunnerProcesses(processes)[0]?.runId ?? null;
}

/** Projetos com ao menos um script rodando (ordenados): o prédio do mapa mostra o ▶. */
export function runningProjectIds(processes: Iterable<RunnerProcessView>): string[] {
  return [...new Set([...processes].filter(item => item.status === 'running').map(item => item.projectId))].sort();
}

export const sameIdList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id, index) => id === b[index]);

/** Processo rodando de cada script de um projeto (o mais novo, se houver mais de um). */
export function runningScripts(processes: Iterable<RunnerProcessView>, projectId: string): Map<string, RunnerProcessView> {
  const found = new Map<string, RunnerProcessView>();
  for (const item of sortRunnerProcesses(processes)) {
    if (item.projectId === projectId && item.status === 'running' && !found.has(item.scriptName)) found.set(item.scriptName, item);
  }
  return found;
}

// ---- Rótulos ----

const statusIcons: Record<RunStatus, string> = { running: '🟢', exited: '✓', failed: '✗', stopped: '■' };

/** Texto da aba: `🟢 dev · Projeto`, `✓ test · X`, `✗ build · X`, `■ dev · X`. */
export function processTabLabel(process: RunnerProcessView): string {
  return `${statusIcons[process.status]} ${process.scriptName} · ${process.projectTitle}`;
}

/** Estado na barra do processo: `🟢 Rodando`, `✓ Terminou (código 0)`, `✗ Falhou (código 1)`, `■ parado`. */
export function processStatusLabel(process: RunnerProcessView): string {
  const code = process.exitCode === null ? '' : ` (código ${process.exitCode})`;
  switch (process.status) {
    case 'running': return '🟢 Rodando';
    case 'exited': return `✓ Terminou${code}`;
    case 'failed': return `✗ Falhou${code}`;
    case 'stopped': return '■ parado';
  }
}

/** Duração legível: `42 s`, `3 min 05 s`, `1 h 02 min`. */
export function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor((Number.isFinite(milliseconds) ? milliseconds : 0) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${String(seconds % 60).padStart(2, '0')} s`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** Quanto o processo durou (ou vem durando, se ainda roda). */
export function processDuration(process: RunnerProcessView, now: number): string {
  const end = process.endedAt ? Date.parse(process.endedAt) : now;
  return formatDuration((Number.isFinite(end) ? end : now) - startedMs(process));
}

// ---- Pílula ▶ Console ----

export interface RunnerPill {
  running: number;
  failedRecently: number;
  /** `failed` (vermelha) tem prioridade sobre `running` (verde pulsante): é o que pede atenção. */
  tone: 'idle' | 'running' | 'failed';
  label: { full: string; short: string };
  description: string;
}

export function runnerPillState(processes: Iterable<RunnerProcessView>, now: number): RunnerPill {
  let running = 0;
  let failedRecently = 0;
  for (const item of processes) {
    if (item.status === 'running') running++;
    else if (item.status === 'failed') {
      const ended = item.endedAt ? Date.parse(item.endedAt) : NaN;
      if (Number.isFinite(ended) && now - ended <= RECENT_FAILURE_MS) failedRecently++;
    }
  }
  const tone = failedRecently > 0 ? 'failed' : running > 0 ? 'running' : 'idle';
  const description = failedRecently > 0
    ? `${failedRecently} ${failedRecently === 1 ? 'script falhou' : 'scripts falharam'} há pouco${running > 0 ? `; ${running} rodando` : ''}`
    : running > 0 ? `${running} ${running === 1 ? 'script rodando' : 'scripts rodando'}` : 'Nenhum script rodando';
  return { running, failedRecently, tone, label: { full: `▶ Console (${running})`, short: `▶ ${running}` }, description };
}

// ---- "🩺 Enviar erro para a IA" ----

const ANSI = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g;
export const stripAnsi = (text: string): string => text.replace(ANSI, '');

const ERROR_LINE = new RegExp([
  String.raw`\b\w*(?:error|exception)s?\b`,
  String.raw`\b(?:erro|erros|fail|failed|failure|failing|falha|falhou|traceback|fatal|panic|unhandled|rejected|cannot|could not|not found|denied|timeout|timed out)\b`,
  String.raw`\b(?:ELIFECYCLE|ENOENT|EADDRINUSE|EACCES|ERR!|TS\d{3,5})\b`, 'npm ERR', String.raw`^\s+at\s`, String.raw`^\s*FAIL\b`, 'AssertionError',
  '[✗✕×]', String.raw`\bexpected\b.*\b(?:received|to)\b`,
].join('|'), 'i');

/** Linha que parece erro, falha ou pilha de chamadas. */
export const isErrorLine = (line: string): boolean => ERROR_LINE.test(line);

/**
 * Até 80 linhas relevantes do fim do log. Se o log é maior, o fim (onde o processo termina) fica inteiro
 * e as linhas de erro/pilha mais antigas ocupam o espaço que sobra, separadas por uma marca de corte.
 */
export function relevantLogLines(rawLines: readonly string[], max = ERROR_BLOCK_LINES): string[] {
  const lines = rawLines.map(line => {
    const clean = stripAnsi(line).replace(/\r/g, '');
    return clean.length > MAX_ERROR_LINE_CHARS ? `${clean.slice(0, MAX_ERROR_LINE_CHARS - 1)}…` : clean;
  });
  if (lines.length <= max) return lines;
  const reserve = Math.floor(max / 2);
  const tailStart = lines.length - reserve;
  const earlier = lines.slice(0, tailStart).filter(isErrorLine).slice(-(max - reserve - 1));
  if (earlier.length === 0) return lines.slice(-max);
  const tail = lines.slice(-(max - earlier.length - 1));
  return [...earlier, '[… linhas omitidas …]', ...tail];
}

/** Cerca de código mais longa que qualquer sequência de crases do texto, para o log nunca fechar o bloco. */
export function safeFence(text: string): string {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  return '`'.repeat(Math.max(3, longest + 1));
}

const statusWords: Record<RunStatus, string> = {
  running: 'ainda rodando', exited: 'terminou sem erro', failed: 'falhou', stopped: 'parado por mim',
};

export const errorActionLabel = (process: RunnerProcessView): string =>
  process.status === 'failed' ? '🩺 Enviar erro para a IA' : '🩺 Enviar trecho para a IA';

/** Bloco Markdown pronto para colar numa conversa: comando, projeto/ramo, código de saída e as linhas relevantes do log. */
export function buildErrorBlock(process: RunnerProcessView, logLines: readonly string[]): string {
  const command = `npm run ${process.scriptName}`;
  const excerpt = relevantLogLines(logLines);
  let body = excerpt.join('\n');
  if (body.length > MAX_ERROR_BLOCK_CHARS) body = `[… início cortado …]\n${body.slice(-MAX_ERROR_BLOCK_CHARS)}`;
  const fence = safeFence(body);
  const code = process.exitCode === null ? 'sem código de saída' : `código de saída ${process.exitCode}`;
  const where = [`Projeto: ${process.projectTitle}`, process.branch ? `ramo: ${process.branch}` : null].filter(Boolean).join(' · ');
  const intro = process.status === 'failed'
    ? `🩺 O script \`${command}\` falhou. Segue o trecho final do log para você analisar e corrigir.`
    : `🩺 Trecho do log do script \`${command}\` (${statusWords[process.status]}).`;
  return [
    intro, '',
    `- Comando: \`${command}\``,
    `- ${where}`,
    `- Pasta: \`${process.cwd}\``,
    `- Estado: ${statusWords[process.status]} (${code})`,
    '', `Últimas ${excerpt.length} linhas relevantes do log:`, '',
    `${fence}text`, body, fence,
    '', process.status === 'failed' ? 'Encontre a causa, corrija e confirme rodando o script de novo.' : 'O que você vê de errado aqui?',
  ].join('\n');
}

export type ErrorTarget =
  | { kind: 'chat'; threadId: string }
  | { kind: 'mission'; projectId: string; draftTitle: string };

/**
 * Para onde vai o bloco: a conversa que iniciou o processo; senão uma conversa já aberta do mesmo projeto;
 * senão a Nova missão no projeto, com título pronto.
 */
export function chooseErrorTarget(process: RunnerProcessView, openChats: readonly { id: string; projectId: string | null }[]): ErrorTarget {
  if (process.threadId) return { kind: 'chat', threadId: process.threadId };
  const open = openChats.find(chat => chat.projectId === process.projectId);
  if (open) return { kind: 'chat', threadId: open.id };
  return { kind: 'mission', projectId: process.projectId, draftTitle: `Corrigir erro em ${process.scriptName}`.slice(0, 120) };
}

/** Conversas que estão abertas na tela (a principal e a fixada ao lado) e a que projeto pertencem; só as que aceitam mensagem. */
export function openChatThreads(input: { selectionId: string | null; splitThreadId: string | null; world: Pick<WorldState, 'projects' | 'allHeroes'> }): { id: string; projectId: string | null }[] {
  const { world } = input;
  return [input.selectionId, input.splitThreadId].flatMap((id): { id: string; projectId: string | null }[] => {
    if (!id) return [];
    const hero = world.allHeroes.find(candidate => candidate.id === id);
    if (hero) return hero.canMessage ? [{ id, projectId: hero.projectId }] : [];
    const project = world.projects.find(({ threads }) => threads.some(thread => thread.id === id));
    return project ? [{ id, projectId: project.id }] : [{ id, projectId: null }];
  });
}

/** Soma o bloco ao rascunho existente (separado por linha em branco); `null` se não couber no limite do campo. */
export function appendToDraft(existing: string, block: string, max = MAX_DRAFT_CHARS): string | null {
  const text = existing.trim() ? `${existing.trimEnd()}\n\n${block}` : block;
  return text.length <= max ? text : null;
}

// ---- Preview local ----

const LOCAL_PREVIEW_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** URL de preview segura para link e iframe: só `http://` em localhost, 127.0.0.1 ou [::1], com porta e sem login embutido. */
export function localPreviewHref(url: string | null | undefined): string | null {
  const href = safeExternalHref(url, ['http:']);
  if (!href) return null;
  let parsed: URL;
  try { parsed = new URL(href); } catch { return null; }
  if (!LOCAL_PREVIEW_HOSTS.has(parsed.hostname.toLowerCase()) || !parsed.port || parsed.username || parsed.password) return null;
  return href;
}

/**
 * O iframe leva `allow-scripts` e `allow-same-origin` juntos, o que só é seguro com outra origem:
 * a página do próprio CodeCraft (mesma porta) nunca é embutida, em qualquer um dos nomes de host locais.
 */
export function canEmbedPreview(url: string | null | undefined, ownPort: string): boolean {
  const href = localPreviewHref(url);
  if (!href) return false;
  return new URL(href).port !== ownPort;
}

export function localPreviewUrls(urls: readonly string[]): string[] {
  return [...new Set(urls.flatMap(url => localPreviewHref(url) ?? []))];
}

// ---- Verificação real x semáforo do boletim ----

export const VERIFY_SCRIPT_NAMES = ['typecheck', 'test', 'build', 'lint'] as const;

export interface TrustSummary { trust: TrustLevel; headline: string; reasons: string[] }

const names = (list: readonly string[]) => list.join(', ');

/**
 * Reflete a verificação real no semáforo do boletim: qualquer script que falhou ou foi interrompido deixa vermelho (com o motivo);
 * se todos terminaram bem, o resultado é somado às razões e o verde ganha o destaque "Verificação real passou". Nunca sobe amarelo/vermelho para verde.
 */
export function combineVerifyWithTrust(base: TrustSummary, verify: RunnerVerifyResult | null): TrustSummary {
  if (!verify) return base;
  const { results } = verify;
  if (results.length === 0) {
    return { ...base, reasons: ['A verificação real não encontrou scripts typecheck, test, build ou lint neste projeto.', ...base.reasons] };
  }
  const bad = results.filter(({ status }) => status === 'failed' || status === 'stopped');
  if (bad.length > 0) {
    const reasons = bad.map(({ scriptName, status, exitCode }) => status === 'stopped'
      ? `✗ A verificação real de ${scriptName} foi interrompida.`
      : `✗ A verificação real de ${scriptName} falhou${exitCode === null ? '' : ` (código ${exitCode})`}.`);
    return { trust: 'vermelho', headline: `A verificação real falhou: ${names(bad.map(({ scriptName }) => scriptName))}`, reasons: [...reasons, ...base.reasons] };
  }
  if (results.some(({ status }) => status === 'running')) return { ...base, headline: 'Verificação real em andamento' };
  const passed = `✓ Verificação real passou: ${names(results.map(({ scriptName }) => scriptName))}.`;
  return { trust: base.trust, headline: base.trust === 'verde' ? 'Verificação real passou' : base.headline, reasons: [passed, ...base.reasons] };
}

/** `runId` nulo: a etapa nem chegou a iniciar (ex.: limite de processos atingido no meio da verificação). */
export interface VerifyStep { scriptName: string; runId: string | null; status: RunStatus; exitCode: number | null }

/**
 * Andamento ao vivo da verificação: o pedido só responde no fim, então os passos saem dos processos da missão
 * (typecheck, test, build, lint) iniciados depois do clique. Ordem fixa; se um script rodou mais de uma vez, vale o mais novo.
 */
export function verificationProgress(processes: Iterable<RunnerProcessView>, input: { threadId: string; since: number }): VerifyStep[] {
  const newest = new Map<string, RunnerProcessView>();
  for (const item of processes) {
    if (item.threadId !== input.threadId || !(VERIFY_SCRIPT_NAMES as readonly string[]).includes(item.scriptName)) continue;
    if (startedMs(item) < input.since - 5000) continue;
    const current = newest.get(item.scriptName);
    if (!current || startedMs(item) > startedMs(current)) newest.set(item.scriptName, item);
  }
  return VERIFY_SCRIPT_NAMES.flatMap(name => {
    const item = newest.get(name);
    return item ? [{ scriptName: name, runId: item.runId, status: item.status, exitCode: item.exitCode }] : [];
  });
}

export function verifyStepLabel(step: VerifyStep): string {
  switch (step.status) {
    case 'running': return `◉ ${step.scriptName} rodando…`;
    case 'exited': return `✓ ${step.scriptName} passou`;
    case 'failed': return step.runId === null ? `✗ ${step.scriptName} não conseguiu iniciar`
      : `✗ ${step.scriptName} falhou${step.exitCode === null ? '' : ` (código ${step.exitCode})`}`;
    case 'stopped': return `■ ${step.scriptName} interrompido`;
  }
}

// ---- Scripts do projeto ----

/** Por que um script não tem botão ▶ Rodar (ou `null` quando roda). */
export function scriptDisabledReason(script: ProjectScriptSpec): string | null {
  return script.source === 't3'
    ? 'Script cadastrado no T3 Code: só consulta. Para rodar pelo CodeCraft, declare-o em "scripts" no package.json do projeto.'
    : null;
}

// ---- Altura do drawer ----

/** Altura entre 260 px e 55% da janela (a janela muito baixa nunca fica abaixo de 260 px). */
export function clampRunnerHeight(height: number, viewportHeight: number): number {
  const max = Math.max(MIN_RUNNER_HEIGHT, Math.floor(viewportHeight * MAX_RUNNER_HEIGHT_RATIO));
  if (!Number.isFinite(height)) return MIN_RUNNER_HEIGHT;
  return Math.min(max, Math.max(MIN_RUNNER_HEIGHT, Math.round(height)));
}

export function parseRunnerHeight(stored: string | null | undefined): number {
  const value = Number(stored);
  return stored && Number.isFinite(value) ? Math.max(MIN_RUNNER_HEIGHT, Math.round(value)) : MIN_RUNNER_HEIGHT;
}

/** Compacto (260 px) ou alto (55% da janela). */
export const runnerHeightPreset = (preset: 'compact' | 'tall', viewportHeight: number): number =>
  preset === 'compact' ? MIN_RUNNER_HEIGHT : clampRunnerHeight(viewportHeight, viewportHeight);
