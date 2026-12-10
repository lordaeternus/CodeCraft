import { randomUUID } from 'node:crypto';
import type { CampaignRun, CampaignStageRun, SquadRecipe, SquadStageRecipe } from '../../shared/types';
import { utf8Prefix, type RunGit } from '../delivery';
import { safeCliText, safeGitRef } from '../security';
import type { T3Projection, T3Response, T3Shell, T3Thread } from '../t3/api';
import type { RunT3 } from '../t3/cli';
import type { T3Command } from '../t3/commands';
import type { ModelCatalog } from '../t3/models';
import { extractChangedFiles } from '../world/chat';
import { ACTIVE_STATUSES, needsUser } from '../world/heroes';
import type { SquadStore } from './store';
import { ensureVerdictSchemaFile } from './verdictSchema';

export interface CampaignEngineDeps {
  store: SquadStore;
  getRunT3(): RunT3 | null;
  fetchDetail(threadId: string): Promise<T3Response<T3Projection>>;
  sendCommand(command: T3Command): Promise<{ ok: boolean }>;
  getShell(): T3Shell | null;
  refresh(forceShell?: boolean): Promise<void> | void;
  now(): Date;
  fetchModels?: () => Promise<ModelCatalog | null>;
  /** Git sem shell, usado só para ler o resumo do diff do worktree antes de uma revisão (`{{diff_resumo}}`). */
  runGit?: RunGit;
  /** Pasta `data/` do servidor: nela nasce `schemas/review-verdict.json`. Sem ela, a revisão usa só o veredito em texto. */
  dataDir?: string;
}

export interface StartCampaignInput {
  projectId: string;
  recipeId: string;
  goal: string;
  title?: string;
  worktreeBase?: string;
  stageOverrides?: ({ stageIndex: number } & Partial<Pick<SquadStageRecipe, 'provider' | 'model' | 'reasoning' | 'gateBeforeNext'>>)[];
}

export type ReviewFindingSeverity = 'critico' | 'alto' | 'medio' | 'baixo';
export interface ReviewFinding { severity: ReviewFindingSeverity; file: string; detail: string }
export interface StructuredReview { verdict: 'aprovado' | 'ajustes'; summary: string; findings: ReviewFinding[] }

const FINDING_SEVERITIES: ReadonlySet<string> = new Set<ReviewFindingSeverity>(['critico', 'alto', 'medio', 'baixo']);

/** Aceita o veredito do esquema (APROVADO | AJUSTES_NECESSARIOS) e o formato antigo (approve | changes_requested). */
function normalizeJsonVerdict(value: unknown): StructuredReview['verdict'] | null {
  if (typeof value !== 'string') return null;
  const verdict = value.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (verdict === 'approve' || verdict === 'aprovado') return 'aprovado';
  if (verdict === 'changes_requested' || verdict === 'ajustes_necessarios') return 'ajustes';
  return null;
}

/** Trechos que podem ser um JSON: o texto inteiro, os blocos de código e cada objeto `{...}` de nível mais alto (do último ao primeiro). */
function jsonCandidates(text: string): { json: string; end: number }[] {
  const candidates = [{ json: text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''), end: text.length }];
  for (const block of [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].reverse()) {
    candidates.push({ json: block[1].trim(), end: block.index + block[0].length });
  }
  const objects: { json: string; end: number }[] = [];
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let end = -1;
    for (let index = start; index < text.length && end === -1; index++) {
      const char = text[index];
      if (inString) {
        if (char === '\\') index++;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === '{') depth++;
      else if (char === '}' && --depth === 0) end = index;
    }
    if (end === -1) continue; // `{` sem par na prosa (ex.: trecho de código): segue para o próximo.
    objects.push({ json: text.slice(start, end + 1), end: end + 1 });
    start = end;
  }
  return [...candidates, ...objects.reverse()].filter(candidate => candidate.json);
}

/**
 * Lê o veredito estruturado (`verdict`, `summary`, `findings[]`) quando a resposta inteira, um bloco ```json
 * ou algum objeto `{...}` da resposta é um JSON válido; devolve null se não houver veredito reconhecível.
 */
export function parseStructuredReview(text: string): StructuredReview | null {
  const textual = lastTextVerdict(text);
  for (const candidate of jsonCandidates(text)) {
    let value: unknown;
    try { value = JSON.parse(candidate.json); } catch { continue; } // Não é JSON: tenta o próximo trecho e, por fim, o veredito em texto.
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
    const { verdict: rawVerdict, summary, findings } = value as Record<string, unknown>;
    const verdict = normalizeJsonVerdict(rawVerdict);
    if (!verdict) continue;
    // Um JSON citado no meio da prosa não vence a linha VEREDITO: escrita depois dele (o último sinal decide).
    if (textual && textual.index >= candidate.end) return null;
    return {
      verdict, summary: typeof summary === 'string' ? summary.trim() : '',
      findings: (Array.isArray(findings) ? findings : []).flatMap((item: unknown): ReviewFinding[] => {
        if (item === null || typeof item !== 'object') return [];
        const { severity, file, detail } = item as Record<string, unknown>;
        if (typeof detail !== 'string' || !detail.trim()) return [];
        return [{ severity: typeof severity === 'string' && FINDING_SEVERITIES.has(severity) ? severity as ReviewFindingSeverity : 'medio',
          file: typeof file === 'string' ? file.trim() : '', detail: detail.trim() }];
      }),
    };
  }
  return null;
}

/** Texto legível dos achados, usado como resumo da etapa e como correção enviada ao implementador. */
export function formatStructuredReview(review: StructuredReview): string {
  const lines = review.findings.map(({ severity, file, detail }) => `- [${severity}] ${file ? `${file}: ` : ''}${detail}`);
  return [`Veredito: ${review.verdict === 'aprovado' ? 'APROVADO' : 'AJUSTES_NECESSARIOS'}`, review.summary,
    lines.length ? `Achados:\n${lines.join('\n')}` : ''].filter(Boolean).join('\n\n');
}

/** Última linha `VEREDITO:` do texto, com a posição dela no texto original. */
function lastTextVerdict(text: string): { verdict: 'aprovado' | 'ajustes'; index: number } | null {
  // Sem marcas de Markdown (negrito, itálico, crases); o sublinhado some também de AJUSTES_NECESSARIOS, por isso o separador é opcional.
  let cleaned = '';
  const origin: number[] = [];
  for (let index = 0; index < text.length; index++) {
    if ('*_`~'.includes(text[index])) continue;
    cleaned += text[index];
    origin.push(index);
  }
  const last = [...cleaned.matchAll(/VEREDITO\s*:\s*(APROVADO|AJUSTES[_\s]*NECESS[AÁ]RIOS|REPROVADO)\b/gi)].at(-1);
  if (!last) return null;
  return { verdict: last[1].toUpperCase() === 'APROVADO' ? 'aprovado' : 'ajustes', index: origin[last.index] };
}

export function parseReviewVerdict(text: string): 'aprovado' | 'ajustes' | 'incerto' {
  const structured = parseStructuredReview(text);
  if (structured) return structured.verdict;
  return lastTextVerdict(text)?.verdict ?? 'incerto';
}

/** Resumo da etapa: plano proposto no último turno (se houver) + última resposta do assistente (com a lista `messages` de reserva). */
function readStageOutput(projection: T3Projection): { answer: string; summary: string } {
  const items = [...projection.turnItems].sort((a, b) => b.ordinal - a.ordinal);
  const lastUser = items.find(item => item.type === 'user_message')?.ordinal ?? -Infinity;
  const answer = items.find(item => item.type === 'assistant_message' && item.text?.trim())?.text?.trim()
    ?? [...projection.messages].reverse().find(message => message.role === 'assistant' && message.text.trim())?.text.trim() ?? '';
  const plan = items.find(item => item.type === 'proposed_plan' && item.ordinal > lastUser)?.text?.trim() ?? '';
  const summary = [plan ? `Plano proposto:\n${plan}` : '', answer].filter(Boolean).join('\n\n');
  return { answer, summary };
}

export const DIFF_SUMMARY_LIMIT = 6 * 1024;
const DIFF_UNAVAILABLE = '(não foi possível ler o diff)';
const DIFF_NO_WORKTREE = '(esta etapa não tem pasta isolada, então não há diff real; use o resumo da etapa anterior)';
const DIFF_CUT_MARK = '\n… (resumo do diff cortado em 6 KB)';
const TEXT_VERDICT_NOTE = '\n\nNa última linha, escreva VEREDITO: APROVADO ou VEREDITO: AJUSTES_NECESSARIOS.';
const STRUCTURED_VERDICT_NOTE = '\n\nResponda somente com o JSON do veredito, sem texto fora dele: verdict (APROVADO ou AJUSTES_NECESSARIOS), '
  + 'summary e findings (cada achado com severity critico, alto, medio ou baixo, file e detail). Use findings vazio quando aprovar.';

/**
 * Resumo do que mudou de verdade no worktree (`git diff --stat <base>..HEAD` + `git status --short`), no máximo 6 KB.
 * Com a base `HEAD` (padrão), o ponto de partida é o commit atual do projeto (`git rev-parse HEAD` na pasta do projeto,
 * comparado com `<commit>...HEAD`), para o revisor ver também o que o implementador já commitou no worktree.
 * Sem base útil, usa `git status --short` e `git diff --stat HEAD`.
 * Nunca lança: qualquer falha do Git vira um texto curto, para não derrubar a etapa.
 */
export async function collectDiffSummary(runGit: RunGit | undefined, worktreePath: string | null | undefined,
  base: string | null | undefined, projectPath?: string | null): Promise<string> {
  if (!worktreePath) return DIFF_NO_WORKTREE;
  if (!runGit) return DIFF_UNAVAILABLE;
  let range: string | null = !!base && base.toUpperCase() !== 'HEAD' && safeGitRef(base) ? `${base}..HEAD` : null;
  if (!range && projectPath && (!base || base.toUpperCase() === 'HEAD')) {
    // Os worktrees compartilham os objetos do repositório: o commit do projeto vale dentro do worktree.
    const head = await runGit(projectPath, ['rev-parse', 'HEAD']).catch(() => null);
    const commit = head?.code === 0 ? head.stdout.trim() : '';
    if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)) range = `${commit}...HEAD`;
  }
  const useBase = range !== null;
  const diff = { title: useBase ? `Alterações já commitadas (git diff --stat ${range})` : 'Alterações em relação ao HEAD (git diff --stat HEAD)',
    args: ['diff', '--stat', '--no-color', range ?? 'HEAD', '--'] };
  const status = { title: 'Pendências na pasta (git status --short)', args: ['status', '--short'] };
  const sections: string[] = [];
  for (const { title, args } of useBase ? [diff, status] : [status, diff]) {
    let result: Awaited<ReturnType<RunGit>>;
    try { result = await runGit(worktreePath, args); } catch { return DIFF_UNAVAILABLE; }
    if (result.code !== 0) return DIFF_UNAVAILABLE;
    sections.push(`${title}:\n${result.stdout.trimEnd() || '(nenhuma)'}`);
  }
  const text = sections.join('\n\n');
  const bytes = Buffer.from(text, 'utf8');
  return bytes.length <= DIFF_SUMMARY_LIMIT ? text : utf8Prefix(bytes, DIFF_SUMMARY_LIMIT - Buffer.byteLength(DIFF_CUT_MARK)) + DIFF_CUT_MARK;
}

export function renderStagePrompt(campaign: CampaignRun, stageIndex: number, extraNote?: string,
  options: { diffSummary?: string; structuredVerdict?: boolean } = {}): string {
  const stage = campaign.stages[stageIndex];
  const previous = campaign.runs[stage.reviewLoop?.targetStageIndex ?? stageIndex - 1];
  const values: Record<string, string> = {
    objetivo: campaign.goal, saida_anterior: previous?.outputSummary ?? '',
    ramo: campaign.branch ?? '', worktree: campaign.worktreePath ?? '', arquivos: previous?.changedFiles?.join('\n') ?? '',
    diff_resumo: options.diffSummary ?? '',
  };
  const prompt = stage.promptTemplate.replace(/\{\{(objetivo|saida_anterior|ramo|worktree|arquivos|diff_resumo)\}\}/g, (_, key: string) => values[key]);
  return prompt + (extraNote ? `\n\nObservações do comandante:\n${extraNote}` : '')
    + (stage.reviewLoop ? (options.structuredVerdict ? STRUCTURED_VERDICT_NOTE : TEXT_VERDICT_NOTE) : '');
}

export function makeBranchName(title: string, id: string): string {
  const slug = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `esquadrao/${slug(title).slice(0, 60) || 'campanha'}-${slug(id).slice(0, 40) || 'sem-id'}`;
}

export function threadStartArgs(projectId: string, flags: {
  title?: string; autoTitle?: boolean; worktreeBase?: string; branchName?: string;
  selection?: { provider: string; model: string; option?: string };
  /** Caminho absoluto de um arquivo gerado pelo CodeCraft (nunca texto do usuário): o agente deve responder em JSON deste esquema. */
  outputSchemaPath?: string;
}): string[] {
  const { title, autoTitle, worktreeBase, branchName, selection, outputSchemaPath } = flags;
  const args = ['thread', 'start', projectId, '-', '--json'];
  if (title) args.push('--title', title);
  else if (autoTitle !== false) args.push('--generate-title');
  if (worktreeBase) args.push('--worktree', worktreeBase);
  if (branchName) args.push('--branch', branchName);
  if (selection) {
    args.push('--provider', selection.provider, '--model', selection.model);
    if (selection.option) args.push('--option', selection.option);
  }
  if (outputSchemaPath) args.push('--output-schema', outputSchemaPath);
  return args;
}

export class CampaignError extends Error {}

function validateRecipe(recipe: SquadRecipe): void {
  if (!recipe.id || !recipe.name.trim() || recipe.name.length > 80 || !recipe.stages.length || recipe.stages.length > 6) {
    throw new CampaignError('Informe um nome válido e de uma a seis etapas para a receita.');
  }
  for (const [index, { reviewLoop }] of recipe.stages.entries()) {
    if (reviewLoop && (!Number.isInteger(reviewLoop.targetStageIndex) || reviewLoop.targetStageIndex < 0
      || reviewLoop.targetStageIndex >= index || !Number.isInteger(reviewLoop.maxRounds)
      || reviewLoop.maxRounds < 0 || reviewLoop.maxRounds > 5)) {
      throw new CampaignError('A revisão deve apontar para uma etapa anterior e permitir de zero a cinco correções.');
    }
  }
}

const watching = (campaign: CampaignRun) => campaign.status === 'rodando' || campaign.status === 'esperando_voce';
export const failedStatuses = new Set(['failed', 'interrupted', 'cancelled', 'rolled_back']);

const MAX_READ_ATTEMPTS = 3;
/** Erros do `thread start` que indicam flag ou esquema não suportado pelo CLI ou pelo provedor. */
// Só erros que falam do esquema: "unsupported option" sozinho pode ser de outra flag (ex.: --option do modelo).
const SCHEMA_REJECTED = /output[-_\s]?schema|structured\s+output|json\s+schema|schema[^\n]*(?:unsupported|not\s+supported|n[aã]o\s+suportad)|(?:unsupported|not\s+supported|n[aã]o\s+suportad)[^\n]*schema/i;
const INTERRUPTED_START = 'A abertura desta etapa foi interrompida antes da confirmação do T3 Code. Confira as conversas do projeto e use "Tentar de novo".';
const INTERRUPTED_SEND = 'O envio da mensagem foi interrompido antes da confirmação do T3 Code. Use "Tentar de novo" para reenviar.';

/** Completa o retrato parcial de uma conversa lida pelo detalhe (o T3 Code pode omitir campos ali). */
export function detailThreadDefaults(id: string, projectId: string): T3Thread {
  return {
    id, projectId, title: '', providerInstanceId: '', modelSelection: null, lineage: { parentThreadId: null, relationshipToParent: null },
    status: '', pendingRuntimeRequest: null, hasActionableProposedPlan: false, lastErrorClass: null, latestRunStartedAt: null,
    latestRunCompletedAt: null, settledAt: null, createdAt: '', updatedAt: '',
  };
}

export function createCampaignEngine(deps: CampaignEngineDeps) {
  const { store } = deps;
  const inFlight = new Set<string>();
  // Tentativas seguidas de ler a resposta de uma etapa já concluída; só em memória, recomeça do zero ao reiniciar.
  const finalizeAttempts = new Map<string, number>();
  // Provedores cujo `thread start` já recusou `--output-schema` nesta execução do motor; recomeça do zero ao reiniciar.
  const schemaRejected = new Set<string>();
  const list = () => store.load();
  const now = () => deps.now().toISOString();

  function persist(campaign: CampaignRun): void {
    campaign.updatedAt = now();
    const state = list();
    store.save({ ...state, campaigns: [campaign, ...state.campaigns.filter(item => item.id !== campaign.id)] });
  }

  function fail(campaign: CampaignRun, message: string): void {
    campaign.status = 'pausada_erro';
    campaign.lastError = message;
    campaign.runs[campaign.currentStageIndex].status = 'falhou';
  }

  async function act(campaign: CampaignRun, operation: () => Promise<boolean>): Promise<CampaignRun> {
    inFlight.add(campaign.id);
    try {
      let changed: boolean;
      try { changed = await operation(); }
      catch (error) {
        fail(campaign, error instanceof CampaignError ? error.message : 'Não foi possível processar esta etapa da campanha.');
        changed = true;
      }
      if (changed) persist(campaign);
      return campaign;
    } finally {
      inFlight.delete(campaign.id);
    }
  }

  // A atualização do poller já publica as mudanças feitas pelo hook, sem pedir outra atualização.
  async function publishAction(action: Promise<CampaignRun>): Promise<CampaignRun> {
    const campaign = await action;
    try { await deps.refresh(true); } catch { /* O próximo ciclo publica a campanha salva. */ }
    return campaign;
  }

  /** Caminho do esquema do veredito; sem `dataDir` ou se não der para gravar, a revisão cai no veredito em texto. */
  function verdictSchemaPath(): string | undefined {
    if (!deps.dataDir) return undefined;
    try { return ensureVerdictSchemaFile(deps.dataDir); } catch { return undefined; }
  }

  async function dispatch(args: string[], text: string, plain?: { args: string[]; text: string; providerKey: string }) {
    const runT3 = deps.getRunT3();
    if (!runT3) throw new CampaignError('O comando do T3 Code não foi encontrado.');
    let result = await runT3(args, text);
    if (result.code !== 0 && plain && SCHEMA_REJECTED.test(result.stderr)) {
      schemaRejected.add(plain.providerKey);
      result = await runT3(plain.args, plain.text);
    }
    if (result.code !== 0) throw new CampaignError('O T3 Code não aceitou a ação da campanha. Confira a conversa antes de tentar novamente.');
    return result;
  }

  function running(campaign: CampaignRun, run: CampaignStageRun): void {
    campaign.status = 'rodando';
    campaign.lastError = null;
    campaign.pendingFinalize = null;
    run.status = 'rodando';
    run.outputSummary = '';
    run.verdict = null;
    run.completedAt = null;
  }

  async function resolveStageSelection({ provider, model, reasoning }: SquadStageRecipe) {
    if (!provider && !model && !reasoning) return;
    if (!provider || !model || !safeCliText(provider) || !safeCliText(model)) {
      throw new CampaignError('Escolha um provedor e um modelo válidos para a etapa.');
    }
    if (!reasoning) return { provider, model };
    const descriptor = (await deps.fetchModels?.())?.get(provider)?.get(model)?.reasoning;
    if (!descriptor?.options.some(option => option.id === reasoning)) {
      throw new CampaignError('Nível de raciocínio não disponível para a etapa.');
    }
    return { provider, model, option: `${descriptor.id}=${reasoning}` };
  }

  async function startStage(campaign: CampaignRun, index: number, note?: string, retry = false,
    prevalidatedSelection?: Awaited<ReturnType<typeof resolveStageSelection>>): Promise<boolean> {
    campaign.currentStageIndex = index;
    const stage = campaign.stages[index];
    const run = campaign.runs[index];
    const title = `${campaign.title} — ${stage.name}`;
    const create = stage.worktreeMode === 'create';
    const branchName = create ? makeBranchName(campaign.title, retry ? `${campaign.id.slice(0, 8)}-${randomUUID()}` : campaign.id) : undefined;
    if (create && (!safeGitRef(campaign.worktreeBase) || !branchName || !safeGitRef(branchName))) {
      throw new CampaignError('A base ou o nome do ramo isolado é inválido.');
    }
    if (stage.worktreeMode === 'reuse_prev' && (!campaign.worktreePath || !campaign.branch)) {
      throw new CampaignError('A etapa anterior não informou o ramo e a pasta do worktree.');
    }
    const selection = prevalidatedSelection ?? await resolveStageSelection(stage);
    const diffSummary = stage.promptTemplate.includes('{{diff_resumo}}')
      ? await collectDiffSummary(deps.runGit, campaign.worktreePath, campaign.worktreeBase,
        deps.getShell()?.projects.find(item => item.id === campaign.projectId)?.workspaceRoot) : undefined;
    const flags = {
      title: safeCliText(title.trimStart()) && safeCliText(title) ? title.trim().slice(0, 120) : undefined,
      worktreeBase: create ? campaign.worktreeBase : undefined,
      branchName, selection,
    };
    // Por projeto e provedor: sem override, o provedor padrão de cada projeto pode ser outro.
    const providerKey = `${campaign.projectId}\u0000${selection?.provider ?? ''}`;
    const outputSchemaPath = stage.reviewLoop && !schemaRejected.has(providerKey) ? verdictSchemaPath() : undefined;
    const text = renderStagePrompt(campaign, index, note, { diffSummary, structuredVerdict: !!outputSchemaPath });
    const args = threadStartArgs(campaign.projectId, { ...flags, outputSchemaPath });
    // Se o T3 Code recusar a flag, a mesma abertura é repetida uma vez, sem esquema e com o veredito em texto.
    const plain = outputSchemaPath ? { args: threadStartArgs(campaign.projectId, flags), text: renderStagePrompt(campaign, index, note, { diffSummary }), providerKey } : undefined;
    run.threadId = null;
    run.startedAt = now();
    // Grava antes de chamar o T3 Code: se o servidor cair no meio, a campanha não fica sem rastro (veja `update`).
    campaign.status = 'rodando';
    campaign.lastError = null;
    persist(campaign);
    const result = await dispatch(args, text, plain);
    let reply: { threadId?: unknown } | null = null;
    try { reply = JSON.parse(result.stdout); } catch { /* Tratado pela validação de threadId. */ }
    if (typeof reply?.threadId !== 'string' || !reply.threadId || !safeCliText(reply.threadId)) {
      throw new CampaignError('O T3 Code não informou a conversa criada. Confira o projeto antes de tentar novamente.');
    }
    run.threadId = reply.threadId;
    run.changedFiles = [];
    if (create) {
      campaign.branch = branchName!;
      campaign.worktreePath = null;
    }
    running(campaign, run);
    return true;
  }

  async function send(campaign: CampaignRun, index: number, text: string): Promise<boolean> {
    const run = campaign.runs[index];
    if (!run.threadId || !safeCliText(run.threadId)) throw new CampaignError('A etapa não tem uma conversa para receber a mensagem.');
    campaign.currentStageIndex = index;
    run.startedAt = now();
    campaign.pendingMessage = { stageIndex: index, text };
    // Grava a mensagem pendente antes do envio: se o servidor cair, "Tentar de novo" reenvia para a mesma conversa.
    campaign.status = 'rodando';
    campaign.lastError = null;
    persist(campaign);
    await dispatch(['thread', 'send', run.threadId, '-', '--json'], text);
    campaign.pendingMessage = null;
    running(campaign, run);
    return true;
  }

  async function next(campaign: CampaignRun, index: number, note?: string): Promise<boolean> {
    if (index < campaign.stages.length) return startStage(campaign, index, note);
    campaign.status = campaign.worktreePath ? 'aguardando_entrega' : 'concluida';
    campaign.lastError = null;
    return true;
  }

  async function completeStage(campaign: CampaignRun, index: number, complete: string, projection: T3Projection): Promise<boolean> {
    const run = campaign.runs[index];
    const stage = campaign.stages[index];
    const { answer, summary } = readStageOutput(projection);
    campaign.currentStageIndex = index;
    campaign.pendingFinalize = null;
    finalizeAttempts.delete(campaign.id);
    run.outputSummary = summary.slice(0, 4000);
    run.changedFiles = [...new Set([...(run.changedFiles ?? []),
      ...extractChangedFiles(projection.turnItems).map(file => file.path)])].slice(0, 100);
    run.completedAt = complete;
    run.status = 'concluida';
    if (stage.reviewLoop) {
      const review = parseStructuredReview(answer);
      run.verdict = review?.verdict ?? parseReviewVerdict(answer);
      // Veredito estruturado: o resumo vira a lista legível de achados, que também segue para o implementador.
      if (review && (review.summary || review.findings.length)) run.outputSummary = formatStructuredReview(review).slice(0, 4000);
      if (run.verdict === 'incerto') {
        campaign.status = 'aguardando_aprovacao';
        campaign.lastError = 'A revisão não trouxe um veredito claro. Peça uma revisão ou aprove o avanço manualmente.';
        return true;
      }
      if (run.verdict === 'ajustes') {
        if (campaign.reviewRound < Math.min(stage.reviewLoop.maxRounds, campaign.maxReviewRounds)) {
          campaign.reviewRound++;
          run.status = 'pendente';
          return send(campaign, stage.reviewLoop.targetStageIndex,
            `Corrija os problemas apontados na revisão do ramo isolado. Rode as verificações e atualize a entrega.\n\nAchados:\n${run.outputSummary}`);
        }
        // Rodadas esgotadas com ajustes pendentes: nunca avança sozinho, quem decide é o comandante.
        campaign.status = 'aguardando_aprovacao';
        campaign.lastError = 'Limite de rodadas de revisão atingido com ajustes ainda pendentes. Revise os achados antes de aprovar ou pedir nova correção.';
        return true;
      }
    }
    const reviewIndex = campaign.stages.findIndex((candidate, i) => i > index &&
      candidate.reviewLoop?.targetStageIndex === index && campaign.runs[i].status === 'pendente' && campaign.runs[i].verdict === 'ajustes');
    if (reviewIndex !== -1) return startStage(campaign, reviewIndex);
    if (index + 1 < campaign.stages.length && stage.gateBeforeNext === 'manual') {
      campaign.status = 'aguardando_aprovacao';
      return true;
    }
    return next(campaign, index + 1);
  }

  /** Lê a resposta de uma etapa concluída. Falha transitória guarda `pendingFinalize` e tenta de novo, sem recriar conversa nem worktree. */
  async function finalizeStage(campaign: CampaignRun, index: number, threadId: string, complete: string,
    known?: T3Projection): Promise<boolean> {
    campaign.pendingFinalize = { stageIndex: index, threadId, completedAt: complete };
    const result: T3Response<T3Projection> = known ? { ok: true, data: known } : await deps.fetchDetail(threadId);
    if (result.ok) return completeStage(campaign, index, complete, result.data);
    if (result.failure === 'not_found') {
      campaign.pendingFinalize = null;
      throw new CampaignError('A conversa da etapa não existe mais no T3 Code.');
    }
    if (result.failure === 'offline' || result.failure === 'other') {
      const attempts = (finalizeAttempts.get(campaign.id) ?? 0) + 1;
      if (attempts < MAX_READ_ATTEMPTS) {
        finalizeAttempts.set(campaign.id, attempts);
        return true;
      }
      finalizeAttempts.delete(campaign.id);
    }
    throw new CampaignError('Não foi possível ler a resposta da etapa no T3 Code. Use "Tentar de novo" para ler a conversa existente.');
  }

  async function resumeFinalize(campaign: CampaignRun, pending: NonNullable<CampaignRun['pendingFinalize']>): Promise<boolean> {
    campaign.currentStageIndex = pending.stageIndex;
    campaign.status = 'rodando';
    campaign.lastError = null;
    finalizeAttempts.set(campaign.id, MAX_READ_ATTEMPTS - 1);
    return finalizeStage(campaign, pending.stageIndex, pending.threadId, pending.completedAt);
  }

  async function update(campaign: CampaignRun, shell: T3Shell): Promise<boolean> {
    const index = campaign.currentStageIndex;
    const run = campaign.runs[index];
    const stage = campaign.stages[index];
    // Só chega aqui sem ação em andamento: sobras de uma gravação antes do envio indicam que o servidor caiu no meio.
    if (campaign.pendingMessage) { fail(campaign, INTERRUPTED_SEND); return true; }
    if (!run.threadId) { fail(campaign, INTERRUPTED_START); return true; }
    let thread: T3Thread | undefined = shell.threads.find(item => item.id === run.threadId && item.projectId === campaign.projectId);
    let detail: T3Projection | undefined;
    if (!thread) {
      // A conversa saiu da lista do T3 Code (ex.: já dispensada): o detalhe diz como ela terminou.
      const result = await deps.fetchDetail(run.threadId);
      if (!result.ok) {
        if (result.failure === 'not_found') throw new CampaignError('A conversa da etapa não existe mais no T3 Code.');
        return false;
      }
      const resolved = result.data.thread;
      if (!resolved?.status) return false;
      detail = result.data;
      thread = { ...detailThreadDefaults(run.threadId, campaign.projectId), ...resolved,
        latestRunCompletedAt: resolved.latestRunCompletedAt ?? (resolved.status === 'completed' ? resolved.updatedAt ?? null : null) };
    }
    let changed = false;
    if (stage.worktreeMode === 'create') {
      if (thread.branch && campaign.branch !== thread.branch) { campaign.branch = thread.branch; changed = true; }
      if (thread.worktreePath && campaign.worktreePath !== thread.worktreePath) { campaign.worktreePath = thread.worktreePath; changed = true; }
    }
    if (needsUser(thread)) {
      changed ||= campaign.status !== 'esperando_voce';
      campaign.status = run.status = 'esperando_voce';
      return changed;
    }
    const complete = thread.latestRunCompletedAt;
    const startedAt = run.startedAt ? Date.parse(run.startedAt) : NaN;
    const fresh = !!complete && startedAt < Date.parse(complete);
    if (failedStatuses.has(thread.status)) {
      // Sem data de conclusão, só vale uma falha que o T3 Code registrou depois do envio (não o resto de uma rodada anterior).
      const recorded = !complete && (!thread.updatedAt || startedAt < Date.parse(thread.updatedAt));
      if (fresh || recorded) {
        if (fresh) run.completedAt = complete;
        fail(campaign, 'A conversa da etapa falhou ou foi interrompida no T3 Code.');
        return true;
      }
    }
    if (fresh && thread.status === 'completed') return finalizeStage(campaign, index, thread.id, complete, detail);
    if (campaign.status === 'esperando_voce') {
      campaign.status = run.status = 'rodando';
      return true;
    }
    return changed;
  }

  function action(id: string, allowed: (campaign: CampaignRun) => boolean, op: (campaign: CampaignRun) => Promise<boolean>) {
    if (inFlight.has(id)) throw new CampaignError('Já há uma ação em andamento nesta campanha.');
    const campaign = list().campaigns.find(item => item.id === id);
    if (!campaign) throw new CampaignError('Campanha não encontrada.');
    if (!allowed(campaign)) throw new CampaignError('Esta ação não está disponível no estado atual da campanha.');
    return publishAction(act(campaign, () => op(campaign)));
  }

  return {
    list,
    saveRecipe(recipe: SquadRecipe): SquadRecipe {
      const state = list();
      if (state.recipes.some(item => item.id === recipe.id && item.builtIn)) {
        throw new CampaignError('As receitas padrão não podem ser substituídas.');
      }
      validateRecipe(recipe);
      const custom = { ...recipe, builtIn: false };
      store.save({ ...state, recipes: [...state.recipes.filter(item => item.id !== recipe.id), custom] });
      return custom;
    },
    deleteRecipe(id: string): void {
      const state = list();
      if (state.recipes.some(item => item.id === id && item.builtIn)) throw new CampaignError('As receitas padrão não podem ser apagadas.');
      store.save({ ...state, recipes: state.recipes.filter(item => item.id !== id) });
    },
    async startCampaign(input: StartCampaignInput): Promise<CampaignRun> {
      const project = deps.getShell()?.projects.find(item => item.id === input.projectId && !item.archivedAt);
      if (!project || !safeCliText(project.id)) throw new CampaignError('Projeto não encontrado.');
      const recipe = list().recipes.find(item => item.id === input.recipeId);
      if (!recipe) throw new CampaignError('Receita de esquadrão não encontrada.');
      const goal = input.goal.trim();
      if (!goal || goal.length > 20_000) throw new CampaignError('O objetivo deve ter de um a 20.000 caracteres.');
      const worktreeBase = input.worktreeBase ?? 'HEAD';
      if (worktreeBase.length > 120 || !safeGitRef(worktreeBase)) throw new CampaignError('A base do ramo isolado é inválida.');
      const stages = structuredClone(recipe.stages);
      for (const { stageIndex, provider, model, reasoning, gateBeforeNext } of input.stageOverrides ?? []) {
        const stage = stages[stageIndex];
        if (!stage) throw new CampaignError('A etapa personalizada não existe na receita.');
        if (provider !== undefined) stage.provider = provider;
        if (model !== undefined) stage.model = model;
        if (reasoning !== undefined) stage.reasoning = reasoning;
        if (gateBeforeNext !== undefined) stage.gateBeforeNext = gateBeforeNext;
      }
      validateRecipe({ ...recipe, stages });
      const [firstSelection] = await Promise.all(stages.map(resolveStageSelection));
      const createdAt = now();
      const campaign: CampaignRun = {
        id: randomUUID(), projectId: project.id, projectTitle: project.title, recipeId: recipe.id, recipeName: recipe.name,
        goal, title: input.title?.trim() || goal.split(/\r?\n/, 1)[0].slice(0, 80).trim() || 'Campanha', worktreeBase,
        branch: null, worktreePath: null, status: 'rodando', currentStageIndex: 0, reviewRound: 0,
        maxReviewRounds: Math.max(0, ...stages.map(stage => stage.reviewLoop?.maxRounds ?? 0)), lastError: null, stages,
        runs: stages.map(({ name, role }, stageIndex) => ({
          stageIndex, name, role, threadId: null, status: 'pendente', outputSummary: '', startedAt: null, completedAt: null,
        })), createdAt, updatedAt: createdAt,
      };
      return publishAction(act(campaign, () => startStage(campaign, 0, undefined, false, firstSelection)));
    },
    async onShellUpdate(shell: T3Shell): Promise<void> {
      for (const { id } of list().campaigns.filter(watching)) {
        if (inFlight.has(id)) continue;
        const campaign = list().campaigns.find(item => item.id === id);
        if (campaign && watching(campaign)) await act(campaign, () => update(campaign, shell));
      }
    },
    async advanceCampaign(id: string, note?: string) {
      return action(id, campaign => campaign.status === 'aguardando_aprovacao',
        campaign => next(campaign, campaign.currentStageIndex + 1, note));
    },
    async reviseCampaign(id: string, note: string) {
      if (!note.trim()) throw new CampaignError('Escreva uma observação para pedir a revisão.');
      return action(id, campaign => campaign.status === 'aguardando_aprovacao', campaign => send(campaign, campaign.currentStageIndex, note));
    },
    async retryCampaign(id: string) {
      return action(id, campaign => campaign.status === 'pausada_erro', campaign => {
        const pending = campaign.pendingMessage;
        if (pending) return send(campaign, pending.stageIndex, pending.text);
        // A etapa já terminou no T3 Code e só faltou ler a resposta: reaproveita a conversa e o worktree.
        if (campaign.pendingFinalize) return resumeFinalize(campaign, campaign.pendingFinalize);
        return startStage(campaign, campaign.currentStageIndex, undefined, true);
      });
    },
    async cancelCampaign(id: string) {
      return action(id, campaign => !['concluida', 'cancelada'].includes(campaign.status), async campaign => {
        const run = campaign.runs[campaign.currentStageIndex];
        const thread = deps.getShell()?.threads.find(item => item.id === run.threadId);
        const sentAfterShell = watching(campaign) && run.startedAt !== null
          && (!thread || Date.parse(thread.updatedAt) <= Date.parse(run.startedAt));
        let warning: string | null = null;
        if (run.threadId && (sentAfterShell || (thread && (ACTIVE_STATUSES.has(thread.status) || needsUser(thread))))) {
          // T3 Code fora do ar ou conversa que já não existe não podem prender a campanha: cancela e avisa.
          const result = await deps.sendCommand({ type: 'thread.stop', threadId: run.threadId, reason: 'Campanha cancelada pelo comandante.' })
            .catch(() => ({ ok: false }));
          if (!result.ok) warning = 'Campanha cancelada, mas o T3 Code não confirmou a interrupção da conversa. Confira se ela ainda está em andamento.';
        }
        if (run.status === 'rodando' || run.status === 'esperando_voce') run.status = 'falhou';
        campaign.status = 'cancelada';
        campaign.lastError = warning;
        campaign.pendingMessage = null;
        campaign.pendingFinalize = null;
        finalizeAttempts.delete(campaign.id);
        return true;
      });
    },
    /** Fecha as campanhas em `aguardando_entrega` cuja entrega (mesclar ou descartar o worktree) já foi resolvida. */
    markDeliverySettled({ threadId, branch }: { threadId?: string; branch?: string | null }, outcome: 'merged' | 'discarded'): number {
      const state = list();
      let settled = 0;
      const campaigns = state.campaigns.map(campaign => {
        if (campaign.status !== 'aguardando_entrega' || inFlight.has(campaign.id)) return campaign;
        const matches = (!!threadId && campaign.runs.some(run => run.threadId === threadId)) || (!!branch && campaign.branch === branch);
        if (!matches) return campaign;
        settled++;
        return { ...campaign, status: outcome === 'merged' ? 'concluida' as const : 'cancelada' as const, lastError: null, updatedAt: now() };
      });
      if (settled > 0) store.save({ ...state, campaigns });
      return settled;
    },
  };
}
