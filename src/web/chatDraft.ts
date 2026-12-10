import { appendToDraft } from './runnerView';

/** Rascunho da conversa: guardado na sessão do navegador (por conversa) para sobreviver a fechar e reabrir o painel. */
const draftKey = (id: string) => `guarnicao.draft.${id}`;

export function readDraft(id: string): string {
  try { return sessionStorage.getItem(draftKey(id)) ?? ''; } catch { return ''; }
}

export function writeDraft(id: string, text: string): void {
  try {
    if (text) sessionStorage.setItem(draftKey(id), text);
    else sessionStorage.removeItem(draftKey(id));
  } catch { /* sem armazenamento: o rascunho vale só enquanto o painel está aberto */ }
}

/** Devolve `false` quando o rascunho não comporta o texto. */
type DraftInbox = (text: string) => boolean;
const inboxes = new Map<string, Set<DraftInbox>>();
const pendingFocus = new Set<string>();

/** O painel de uma conversa se inscreve para receber texto de fora (ex.: o log do console da Forja). Devolve o cancelamento. */
export function subscribeChatDraft(threadId: string, inbox: DraftInbox): () => void {
  const set = inboxes.get(threadId) ?? new Set<DraftInbox>();
  set.add(inbox);
  inboxes.set(threadId, set);
  return () => {
    set.delete(inbox);
    if (set.size === 0) inboxes.delete(threadId);
  };
}

/** Painel que acabou de abrir pergunta se deve focar o editor (um pedido de fora deixou o texto no rascunho). */
export function consumeChatFocus(threadId: string): boolean {
  return pendingFocus.delete(threadId);
}

/**
 * Soma o texto ao rascunho da conversa, sem enviar. Com o painel aberto, ele atualiza o campo e foca o editor;
 * fechado, o texto fica guardado e o foco acontece quando o painel abrir (`opened: false`).
 * `false` em `ok` quando o rascunho não comporta o texto.
 */
export function deliverChatDraft(threadId: string, text: string): { ok: boolean; opened: boolean } {
  const listeners = inboxes.get(threadId);
  if (listeners && listeners.size > 0) {
    return { ok: [...listeners].some(inbox => inbox(text)), opened: true };
  }
  const next = appendToDraft(readDraft(threadId), text);
  if (next === null) return { ok: false, opened: false };
  writeDraft(threadId, next);
  pendingFocus.add(threadId);
  return { ok: true, opened: false };
}
