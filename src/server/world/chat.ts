import os from 'node:os';
import type { ChangedFileView, ChatItem, ContextTelemetry, QuestionView, SubagentView, TodoItemView } from '../../shared/types';
import type { T3Projection, T3Thread, T3TokenUsage, T3TurnItem } from '../t3/api';
import { classifyItem, EDIT_TOOLS } from './activity';

const toolTypes = new Set(['command_execution', 'dynamic_tool', 'file_change', 'file_search', 'web_search', 'subagent']);
const isOpen = (item: T3TurnItem) => ['running', 'pending', 'waiting'].includes(item.status);

const listKeys = ['items', 'todos', 'steps'] as const;
const textKeys = ['text', 'content', 'title', 'step'] as const;
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
const getText = (value: unknown) => {
  const data = record(value);
  return [value, ...textKeys.map(key => data[key])]
    .find((text): text is string => typeof text === 'string' && text.trim().length > 0)?.trim() ?? '';
};
const getList = (value: unknown): unknown[] | undefined => {
  const data = record(value);
  return [value, ...listKeys.map(key => data[key])].find(Array.isArray);
};

function chatItem(item: T3TurnItem): ChatItem | undefined {
  const { id, type } = item;
  const text = typeof item.text === 'string' ? item.text : '';
  const running = isOpen(item);
  if (type === 'dynamic_tool' && item.toolName?.toLowerCase() === 'askuserquestion') return;
  if (toolTypes.has(type)) {
    const { label, detail, activity } = classifyItem(item);
    const failed = item.status === 'failed';
    return { id, kind: 'ferramenta', text: label + (detail ? `: ${detail}` : '') + (failed ? ' (falhou)' : ''), running, failed, toolActivity: activity };
  }
  switch (type) {
    case 'user_message': {
      if (text) return { id, kind: 'voce', text, running: false };
      return Array.isArray(item.attachments) && item.attachments.length > 0
        ? { id, kind: 'voce', text: `[${item.attachments.length} anexo(s)]`, running: false } : undefined;
    }
    case 'assistant_message': return text ? { id, kind: 'ia', text, running: running || item.streaming === true } : undefined;
    case 'user_input_request': {
      const lines = (item.questions ?? []).map(question => question.question);
      if (item.questionAnswer?.answers) {
        const answers = Object.values(item.questionAnswer.answers).map(value => Array.isArray(value) ? value.join(', ') : String(value));
        lines.push(`Resposta: ${answers.join('; ')}`);
      }
      return { id, kind: 'pergunta', text: lines.join('\n'), running };
    }
    case 'proposed_plan': {
      const steps = (getList(item) ?? getList(item.input) ?? []).map(getText).filter(Boolean);
      return { id, kind: 'plano', text: getText(item) || steps.join('\n') || getText(item.input)
        || 'A IA propôs um plano para sua aprovação.', running: false };
    }
    case 'reasoning': return text.trim() ? { id, kind: 'pensamento', text, running } : undefined;
    case 'approval_request': return { id, kind: 'aviso', text: 'A IA pediu uma permissão.', running };
    case 'error': {
      const message = [text, 'message' in item && item.message, 'title' in item && item.title]
        .find((value): value is string => typeof value === 'string' && value.length > 0);
      return { id, kind: 'erro', text: message ?? 'Erro', running: false };
    }
    case 'run_interrupt_result': return { id, kind: 'aviso', text: 'Interrompido.', running: false };
    case 'compaction': return { id, kind: 'aviso', text: 'Conversa resumida para caber na memória.', running: false };
    default: return;
  }
}

export const MAX_CHAT_ITEMS = 150;

/** `truncated` = a conversa carregada tem mais itens do que o painel mostra (os mais antigos ficam de fora). */
export function buildChat(turnItems: T3TurnItem[]): { items: ChatItem[]; truncated: boolean } {
  const all = [...turnItems].sort((a, b) => a.ordinal - b.ordinal).flatMap(item => {
    const entry = chatItem(item);
    return entry ? [{ ...entry, text: entry.text.slice(0, 20000) }] : [];
  });
  return { items: all.slice(-MAX_CHAT_ITEMS), truncated: all.length > MAX_CHAT_ITEMS };
}

/**
 * Converte a saída de `t3 thread show --messages N --json` em itens do painel.
 * `null` = a saída não segue o contrato `{ messages: [{ role, text }] }`. Mensagens sem texto são ignoradas.
 */
export function parseThreadHistory(stdout: string): ChatItem[] | null {
  let value: unknown;
  try { value = JSON.parse(stdout); } catch { return null; }
  const { messages } = record(value);
  if (!Array.isArray(messages)) return null;
  return messages.flatMap((entry, index) => {
    const { role, text } = record(entry);
    if (typeof text !== 'string' || !text.trim()) return [];
    return [{ id: `history-${index}`, kind: role === 'user' ? 'voce' : 'ia', text: text.slice(0, 20000), running: false } satisfies ChatItem];
  });
}

/** Com `requestId`, prioriza a pergunta do pedido pendente; sem correspondência, usa a última aberta. */
export function pendingQuestions(turnItems: T3TurnItem[], requestId?: string): QuestionView[] {
  const open = turnItems.filter(item => item.type === 'user_input_request' && isOpen(item))
    .sort((a, b) => a.ordinal - b.ordinal);
  const item = (requestId ? open.filter(candidate => candidate.requestId === requestId).at(-1) : undefined) ?? open.at(-1);
  return (item?.questions ?? []).map(question => ({
    id: question.id, header: question.header ?? '', question: question.question, multi: question.multiSelect === true,
    options: (question.options ?? []).map(option => ({ label: option.label, value: option.value ?? option.label, description: option.description ?? '' })),
  }));
}

export function rootThreadId(threadId: string, threads: T3Thread[]): string {
  const byId = new Map(threads.map(thread => [thread.id, thread]));
  const root = byId.get(threadId)?.lineage.rootThreadId;
  if (typeof root === 'string' && root.trim()) return root;
  let current = threadId;
  for (let i = 0; i < 10; i++) {
    const parent = byId.get(current)?.lineage.parentThreadId;
    if (parent == null || !byId.has(parent)) break;
    current = parent;
  }
  return current;
}

export function extractTodos(turnItems: T3TurnItem[]): TodoItemView[] {
  const item = turnItems.filter(item => item.type === 'todo_list' || (item.type === 'dynamic_tool'
    && ['todowrite', 'update_steps'].includes(item.toolName?.toLowerCase() ?? '')))
    .sort((a, b) => b.ordinal - a.ordinal)[0];
  return (getList(item) ?? getList(item?.input) ?? []).flatMap(entry => {
    const text = getText(entry);
    if (!text) return [];
    const { status, done, completed } = record(entry);
    const normalized = typeof status === 'string' ? status.trim().toLowerCase().replace(/[ -]+/g, '_') : '';
    const isDone = done === true || completed === true || ['done', 'completed'].includes(normalized);
    return [{ text, done: isDone, active: !isDone && ['in_progress', 'active', 'running'].includes(normalized) }];
  });
}

export function extractSubagents(projection: T3Projection, threads: T3Thread[]): SubagentView[] {
  const ids = new Set(threads.map(thread => thread.id));
  const active = (status: string) => Number(['pending', 'running', 'waiting'].includes(status));
  return [...projection.subagents].sort((a, b) => active(b.status) - active(a.status)).map(subagent => ({
    id: subagent.childThreadId ?? subagent.id, title: subagent.title, model: subagent.model ?? '', status: subagent.status,
    progress: subagent.progress ?? '', canOpen: subagent.childThreadId !== null && ids.has(subagent.childThreadId),
  }));
}

const finite = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function usableUsage(usage: T3TokenUsage | null | undefined): usage is T3TokenUsage {
  return Boolean(usage) && [usage?.maxTokens, usage?.usedTokens, usage?.inputTokens, usage?.outputTokens]
    .some(value => (finite(value) ?? 0) > 0);
}

/** Uso de contexto do turno mais recente. Lê `tokenUsage` (Claude) e, na falta, `turnTokenUsage` (Antigravity e outros). */
export function manaOf(projection: T3Projection): ContextTelemetry | null {
  let latest: { ordinal: number; usage: T3TokenUsage } | undefined;
  for (const turn of projection.providerTurns) {
    const usage = [turn.tokenUsage, turn.turnTokenUsage].find(usableUsage);
    if (usage && (!latest || turn.ordinal > latest.ordinal)) latest = { ordinal: turn.ordinal, usage };
  }
  const usage = latest?.usage;
  if (!usage) return null;
  const input = finite(usage.inputTokens);
  const cached = finite(usage.cachedInputTokens);
  const output = finite(usage.outputTokens);
  const reasoning = finite(usage.reasoningOutputTokens);
  const max = finite(usage.maxTokens);
  const expires = typeof usage.promptCacheExpiresAt === 'string' && usage.promptCacheExpiresAt ? usage.promptCacheExpiresAt : undefined;
  return {
    used: finite(usage.usedTokens) ?? (input ?? 0) + (output ?? 0),
    max: max !== undefined && max > 0 ? max : 0,
    ...(input !== undefined && { inputTokens: input }),
    ...(cached !== undefined && { cachedInputTokens: cached }),
    ...(output !== undefined && { outputTokens: output }),
    ...(reasoning !== undefined && { reasoningOutputTokens: reasoning }),
    ...(input !== undefined && input > 0 && cached !== undefined && { cacheHitPercent: Math.min(100, Math.max(0, Math.round(cached / input * 100))) }),
    ...(expires && { promptCacheExpiresAt: expires }),
  };
}

const normalizeWindowsPath = (file: string) => file.replace(/^\/([A-Za-z]:[\\/])/, '$1');
const comparablePath = (file: string) => file.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const isUnder = (file: string, root: string) => {
  const target = comparablePath(file);
  const base = comparablePath(root);
  return target === base || target.startsWith(`${base}/`);
};

/** Caminhos internos do T3 Code ou da pasta temporária que não pertencem ao projeto. */
function isScratchPath(file: string, workspaceRoot: string): boolean {
  if (isUnder(file, workspaceRoot)) return false;
  return /\/\.t3\/userdata\//i.test(comparablePath(file)) || isUnder(file, os.tmpdir());
}

/** Arquivos que a IA editou nas mensagens carregadas, do mais alterado para o menos. */
export function extractChangedFiles(turnItems: T3TurnItem[], workspaceRoot?: string): ChangedFileView[] {
  const files = new Map<string, number>();
  for (const item of turnItems) {
    if (item.status === 'failed') continue;
    let file: unknown;
    if (item.type === 'file_change') file = item.fileName;
    else if (item.type === 'dynamic_tool' && EDIT_TOOLS.includes(item.toolName?.toLowerCase() ?? '')) {
      const input = record(item.input);
      file = input.file_path ?? input.Path ?? input.path ?? input.target_file ?? input.filename ?? input.fileName;
    }
    const name = typeof file === 'string' ? normalizeWindowsPath(file.trim()).slice(0, 300) : '';
    if (!name || (workspaceRoot && isScratchPath(name, workspaceRoot))) continue;
    files.set(name, (files.get(name) ?? 0) + 1);
  }
  return [...files].map(([path, changes]) => ({ path, changes })).sort((a, b) => b.changes - a.changes).slice(0, 100);
}
