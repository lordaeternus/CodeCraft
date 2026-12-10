import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Answers, ThreadView, WorldState } from '../../shared/types';
import { getJson, isDemo, post } from '../api';
import { buildDecisionQueue, decisionIndex, isDecisionTextInput, type DecisionItem } from '../decisionQueue';
import { Markdown } from '../markdown';
import { store, toast } from '../store';
import { Questions } from './ChatPanel';
import { DeliveryPanel } from './DeliveryPanel';
import { SquadGate } from './SquadsDialog';
import { ModalToasts } from './Toasts';
import { useModalDialog } from './useModalDialog';

const close = () => store.set({ decisionsOpen: false });
const identity = (item: DecisionItem) => `${item.kind}:${item.key}`;

function ThreadDecision({ threadId, kind, updatedAt, onResolved, onQuestions }: {
  threadId: string;
  kind: 'pergunta' | 'plano';
  updatedAt: string;
  onResolved: () => void;
  onQuestions: (threadId: string, hasQuestions: boolean) => void;
}) {
  const [view, setView] = useState<ThreadView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [adjustment, setAdjustment] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const pending = useRef(false);
  const url = `/api/thread?id=${encodeURIComponent(threadId)}`;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void getJson<ThreadView>(url, signal).then((next) => {
      if (!signal.aborted) { setView(next); setError(''); }
    }).catch((cause: unknown) => {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'Não foi possível ler a conversa.');
    });
    return () => controller.abort();
  }, [url, updatedAt, retry]);

  // A fila passa a tratar como pergunta a conversa que tem plano E pergunta pendente.
  useEffect(() => { if (view) onQuestions(threadId, view.questions.length > 0); }, [view, threadId, onQuestions]);

  async function send(action: 'answer' | 'message', payload: { answers: Answers } | { text: string }, success: string) {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    const result = await post(`/api/${action}`, { threadId, ...payload });
    if (!result.ok) {
      pending.current = false;
      setBusy(false);
      toast(result.error, 'erro');
      return false;
    }
    // O próximo evento de mundo atualiza a fila; não há o que rebuscar aqui.
    if (!isDemo()) toast(success);
    onResolved();
    pending.current = false;
    setBusy(false);
    return true;
  }

  if (error) return <div>
    <p role="alert">{error}</p>
    <button type="button" className="btn-secondary" onClick={() => { setError(''); setView(null); setRetry(retry + 1); }}>Tentar novamente</button>
  </div>;
  if (!view) return <p role="status">Carregando conversa…</p>;
  if (kind === 'pergunta' || view.questions.length > 0) return view.questions.length > 0
    ? <Questions key={JSON.stringify(view.questions.map(({ id }) => id))} questions={view.questions} busy={busy}
      onAnswer={(answers) => send('answer', { answers }, 'Resposta enviada.')} />
    : <p>Não há uma pergunta disponível para responder aqui. Abra a conversa para ver a pendência.</p>;

  const plan = [...view.items].reverse().find(({ kind }) => kind === 'plano');
  if (!plan) return <p>O plano não está disponível aqui. Abra a conversa para ver os detalhes.</p>;
  const disabled = busy || !view.canMessage || !view.hasProposedPlan || view.questions.length > 0;
  return <>
    <div className="chat-item chat-plan"><Markdown text={plan.text} /></div>
    <div className="chat-actions">
      <button className="btn-success" type="button" disabled={disabled} onClick={() => void send('message', {
        text: 'Aprovado. Pode executar o plano.',
      }, 'Plano aprovado. Mensagem enviada.')}>Aprovar e executar</button>
      <button className="btn-secondary" type="button" disabled={disabled} aria-expanded={adjustment !== null}
        onClick={() => setAdjustment(adjustment === null ? '' : null)}>Pedir ajustes</button>
    </div>
    {adjustment !== null && <form className="decision-adjustment" method="post" action="/api/message" onSubmit={(event) => {
      event.preventDefault();
      if (!disabled && adjustment.trim()) void send('message', { text: adjustment.trim() }, 'Pedido de ajustes enviado.');
    }}>
      <label className="chat-text-field">O que você quer mudar no plano?
        <textarea name="text" rows={3} maxLength={20000} value={adjustment} readOnly={busy} autoFocus
          onChange={(event) => setAdjustment(event.target.value)} />
      </label>
      <button className="btn-primary" type="submit" disabled={disabled || !adjustment.trim()}>Enviar ajustes</button>
    </form>}
  </>;
}

export function DecisionQueueDialog({ world }: { world: WorldState }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const [resolved, setResolved] = useState<Set<string>>(() => new Set());
  const [questionThreads, setQuestionThreads] = useState<ReadonlySet<string>>(() => new Set());
  const [cursor, setCursor] = useState<{ key?: string; index: number }>({ index: 0 });
  const all = buildDecisionQueue(world, questionThreads);
  const queue = all.filter((item) => !resolved.has(identity(item)));
  const index = decisionIndex(queue, cursor.key, cursor.index);
  const item = queue[index];
  const threadId = item?.threadId;
  const campaign = item?.kind === 'portao_esquadrao' ? world.campaigns?.find(entry => entry.id === item.campaignId) : undefined;
  const allIdentities = JSON.stringify(all.map(identity));
  const reportQuestions = useCallback((threadId: string, hasQuestions: boolean) => {
    setQuestionThreads((previous) => {
      if (previous.has(threadId) === hasQuestions) return previous;
      const next = new Set(previous);
      if (hasQuestions) next.add(threadId); else next.delete(threadId);
      return next;
    });
  }, []);

  useModalDialog(dialog, close);

  useEffect(() => {
    if (item?.key !== cursor.key || index !== cursor.index) setCursor({ key: item?.key, index });
  }, [item?.key, index, cursor.key, cursor.index]);

  // Omitir uma decisão tratada só enquanto o mundo ainda a anuncia.
  useEffect(() => {
    const announced = new Set<string>(JSON.parse(allIdentities) as string[]);
    setResolved((previous) => {
      if (![...previous].some((key) => !announced.has(key))) return previous;
      return new Set([...previous].filter((key) => announced.has(key)));
    });
  }, [allIdentities]);

  const itemIdentity = item && identity(item);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
    if (!dialog.current?.contains(document.activeElement)) heading.current?.focus();
  }, [itemIdentity]);

  function goTo(index: number) {
    if (queue[index]) setCursor({ key: queue[index].key, index });
  }

  function resolve(item: DecisionItem) {
    setResolved((previous) => new Set(previous).add(identity(item)));
  }

  function openThread(threadId: string) {
    store.set({ decisionsOpen: false, selection: { kind: 'hero', id: threadId } });
  }

  return <dialog ref={dialog} id="decision-queue" className="panel decision-dialog" aria-labelledby={titleId}
    onKeyDown={(event) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.nativeEvent.isComposing
        || isDecisionTextInput(event.target) || document.querySelector('dialog[open]:not(.decision-dialog)')) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        goTo(index + (event.key === 'ArrowLeft' ? -1 : 1));
      }
    }}>
    <header className="panel-heading">
      <h2 ref={heading} id={titleId} tabIndex={-1} aria-live="polite">{item ? `Decisão ${index + 1} de ${queue.length}` : 'Tudo destravado!'}</h2>
      <button type="button" className="btn-ghost" aria-label="Fechar decisões" onClick={close}>×</button>
    </header>
    {item ? <>
      <progress className="decision-progress" aria-label="Posição na fila de decisões" max={queue.length} value={index + 1} />
      <div ref={scroll} className="decision-body">
        <h3>{item.title}</h3>
        <p>{item.projectTitle}</p>
        {item.threadId && (item.kind === 'pergunta' || item.kind === 'plano') && <ThreadDecision key={itemIdentity}
          threadId={item.threadId} kind={item.kind} updatedAt={item.updatedAt} onResolved={() => resolve(item)} onQuestions={reportQuestions} />}
        {campaign && <SquadGate key={itemIdentity} campaign={campaign} onResolved={() => {
          if (isDemo()) resolve(item);
        }} />}
        {item.threadId && item.kind === 'entrega' && <DeliveryPanel threadId={item.threadId} inline onResolved={() => resolve(item)} onClose={() => {
          const { selection } = store.get();
          if (selection?.kind === 'hero' && selection.id === item.threadId && selection.deliveryAdjustment) close();
          else resolve(item);
        }} />}
      </div>
      <footer className="decision-actions">
        <button type="button" className="btn-secondary" disabled={index === 0} onClick={() => goTo(index - 1)}>← Anterior</button>
        <button type="button" className="btn-secondary" disabled={index === queue.length - 1} onClick={() => goTo(index + 1)}>Próxima →</button>
        <button type="button" className="btn-secondary"
          onClick={() => queue.length === 1 ? close() : goTo((index + 1) % queue.length)}>Pular por enquanto</button>
        {threadId && <button type="button" className="btn-ghost" onClick={() => openThread(threadId)}>Abrir conversa completa</button>}
      </footer>
    </> : <div className="decision-empty">
      <p>Nenhuma decisão esperando você agora.</p>
      <button type="button" className="btn-primary" onClick={close}>Voltar ao mapa</button>
    </div>}
    <ModalToasts host="decisions" />
  </dialog>;
}
