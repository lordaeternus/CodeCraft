import type { CiState, DeliveryReportView, GithubIssueView } from '../shared/types';
import { safeExternalHref } from '../shared/urls';

/** Limites iguais aos do servidor (`validatePrFields`). */
export const MAX_PR_TITLE = 120;
export const MAX_PR_BODY = 20000;

export const PR_BODY_TRUNCATED_NOTICE = `_Texto cortado: o corpo do Pull Request aceita no máximo ${MAX_PR_BODY} caracteres._`;
const PR_FALLBACK_TITLE = 'Entrega do CodeCraft';
const ISSUE_FALLBACK_BODY = 'Sem descrição na issue.';

const checkStatusLabels: Record<DeliveryReportView['checks'][number]['status'], string> = {
  passou: '✅ Passou', falhou: '❌ Falhou', rodando: '⏳ Rodando',
};

/** Corta o texto em `max` caracteres sem partir um par substituto (emoji) e, quando possível, numa quebra de linha. */
function cutSafely(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  const lineBreak = text.lastIndexOf('\n', end - 1);
  if (lineBreak >= end / 2) end = lineBreak;
  return text.slice(0, end).trimEnd();
}

/** Garante o limite do corpo; ao cortar, acrescenta um aviso que também cabe dentro do limite. */
export function clampPrBody(body: string): string {
  if (body.length <= MAX_PR_BODY) return body;
  const suffix = `\n\n${PR_BODY_TRUNCATED_NOTICE}`;
  return `${cutSafely(body, MAX_PR_BODY - suffix.length)}${suffix}`;
}

type PrReport = Pick<DeliveryReportView, 'aiSummary' | 'files' | 'totalAdded' | 'totalRemoved' | 'checks'>;

/** Corpo padrão (Markdown) do Pull Request: resumo da IA, arquivos com +/− e as verificações do boletim. */
export function defaultPrBody(report: PrReport): string {
  const summary = report.aiSummary.trim() || 'Nenhum resumo registrado nesta entrega.';
  const files = report.files.length
    ? report.files.map(({ path, added, removed, untracked }) =>
      `- \`${path.replace(/`/g, "'")}\` (+${added}/−${removed})${untracked ? ' — novo' : ''}`).join('\n')
    : 'Nenhum arquivo alterado.';
  const checks = report.checks.length
    ? report.checks.map(({ label, command, status, superseded }) =>
      `- ${checkStatusLabels[status]} — ${label} (\`${command.replace(/`/g, "'")}\`)${superseded ? ' — falha antiga, superada por uma execução mais recente' : ''}`).join('\n')
    : 'Nenhuma verificação automática registrada.';
  return clampPrBody([
    '## Resumo', '', summary, '',
    `## Arquivos alterados (+${report.totalAdded}/−${report.totalRemoved})`, '', files, '',
    '## Verificações', '', checks, '',
    '_Gerado pelo CodeCraft._',
  ].join('\n'));
}

/** Título padrão: o da missão, em uma linha só, sem `-` inicial e com no máximo 120 caracteres. */
export function defaultPrTitle(missionTitle: string): string {
  const oneLine = missionTitle.replace(/\s+/g, ' ').replace(/^[\s-]+/, '');
  const title = cutSafely(oneLine, MAX_PR_TITLE).trim();
  return title || PR_FALLBACK_TITLE;
}

/** Mesma regra do servidor: título aparado com 1 a 120 caracteres, sem quebra de linha e sem começar com `-`. Devolve o motivo ou `null`. */
export function validatePrTitle(title: string): string | null {
  const trimmed = title.trim();
  if (!trimmed) return 'Informe o título do Pull Request.';
  if (trimmed.length > MAX_PR_TITLE) return `O título pode ter no máximo ${MAX_PR_TITLE} caracteres (agora tem ${trimmed.length}).`;
  if (/[\r\n]/.test(trimmed)) return 'O título não pode ter quebras de linha.';
  if (trimmed.startsWith('-')) return 'O título não pode começar com “-”.';
  return null;
}

/** Corpo com até 20000 caracteres e sem caractere nulo. */
export function validatePrBody(body: string): string | null {
  if (body.length > MAX_PR_BODY) return `O corpo pode ter no máximo ${MAX_PR_BODY} caracteres (agora tem ${body.length}).`;
  if (body.includes('\0')) return 'O corpo contém um caractere inválido.';
  return null;
}

/** Por que o botão de Pull Request fica desabilitado; `null` quando a entrega está pronta. */
export function prBlockedReason(report: Pick<DeliveryReportView, 'isWorktree' | 'branch' | 'targetBranch' | 'uncommittedCount'>): string | null {
  if (!report.isWorktree) return 'O Pull Request só sai de uma missão com ramo isolado (worktree).';
  if (!report.branch) return 'Não foi possível identificar o ramo da entrega.';
  if (!report.targetBranch) return 'Não foi possível identificar o ramo de destino do projeto principal.';
  if (report.targetBranch === 'HEAD') return 'O projeto principal está sem ramo (HEAD destacado). Volte para um ramo antes de abrir o Pull Request.';
  if (report.targetBranch === report.branch) return 'O ramo de destino é o mesmo do ramo da entrega.';
  if (report.uncommittedCount > 0) {
    return `O ramo isolado tem ${report.uncommittedCount} ${report.uncommittedCount === 1 ? 'alteração' : 'alterações'} sem commit. Faça o commit antes de abrir o Pull Request.`;
  }
  return null;
}

export function prConfirmationText(branch: string | null, targetBranch: string | null, draft: boolean): string {
  return `Isto vai enviar o ramo ${branch ?? 'da entrega'} para o GitHub (git push) e abrir um Pull Request${draft ? ' como rascunho' : ''} contra ${targetBranch ?? 'o ramo de destino'}. `
    + 'O ramo ficará visível no repositório remoto.';
}

export const ciLabels: Record<CiState, string> = {
  verde: 'CI verde', amarelo: 'CI em andamento', vermelho: 'CI falhou', nenhum: 'Sem checks',
};

/** Rótulo do CI e o estado (`verde`/`amarelo`/`vermelho`/`nenhum`) que o estilo usa para a cor. */
export function ciBadge(ci: CiState): { label: string; tone: CiState } {
  return { label: ciLabels[ci] ?? ciLabels.nenhum, tone: ciLabels[ci] ? ci : 'nenhum' };
}

const reviewLabels: Record<string, string> = {
  APPROVED: 'Aprovado', CHANGES_REQUESTED: 'Pediu mudanças', REVIEW_REQUIRED: 'Revisão pendente',
};
const reviewTones: Record<string, CiState> = { APPROVED: 'verde', CHANGES_REQUESTED: 'vermelho', REVIEW_REQUIRED: 'amarelo' };

/** Badge da decisão de revisão; `null` (sem badge) quando o GitHub não informa decisão. */
export function reviewBadge(decision: string): { label: string; tone: CiState } | null {
  const label = reviewLabels[decision];
  return label ? { label, tone: reviewTones[decision] } : null;
}

/** Texto pré-preenchido de missão ou esquadrão a partir de uma issue: `#123 Título`, a descrição e o link. */
export function issueMissionDraft(issue: Pick<GithubIssueView, 'number' | 'title' | 'url' | 'bodyPreview'>): { draftTitle: string; draftText: string } {
  const heading = `#${issue.number} ${issue.title}`.replace(/\s+/g, ' ').trim();
  const link = safeExternalHref(issue.url, ['https:']);
  const parts = [heading, issue.bodyPreview.trim() || ISSUE_FALLBACK_BODY, ...(link ? [`Issue no GitHub: ${link}`] : [])];
  return { draftTitle: cutSafely(heading, MAX_PR_TITLE), draftText: parts.join('\n\n') };
}
