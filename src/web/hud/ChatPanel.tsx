import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pullRequestLinks, safeExternalHref } from '../../shared/urls';
import type { Answers, ChatAttachmentRef, ChatItem, HeroState, HeroView, QuestionView, Role, SlashCommandView, ThreadRow, ThreadView } from '../../shared/types';
import { buildAnswers, draftOf, patchDraft, type AnswerDraft } from '../answers';
import { getJson, HttpError, isDemo, post, uploadAttachment } from '../api';
import { attachmentLimitNotice, attachmentSlots, attachmentView, pickAttachments, retryBusyUpload } from '../attachmentView';
import { consumeChatFocus, readDraft, subscribeChatDraft, writeDraft } from '../chatDraft';
import { groupChatItems } from '../chatGroup';
import { clockLabel, limitRemainingLabel } from '../chatView';
import { cacheChip, cacheCountdown, contextLine, olderHistory } from '../contextView';
import { deliveryAdjustmentDraft } from '../deliveryView';
import { Markdown } from '../markdown';
import { diarySummary } from '../obsidianView';
import { appendToDraft } from '../runnerView';
import { filterSlash, slashQuery } from '../slashMenu';
import { shallowEqual, store, toast, useAppSelector } from '../store';
import { ConfirmDialog } from './ConfirmDialog';
import { ModelPicker } from './ModelPicker';
import { DiaryInlineForm } from './ObsidianScroll';
import { closeSideChat, pinSelectionBeside, showProjectOnMap, swapChatSlots } from './navigation';
import { useSplitAllowed } from './useSplitAllowed';

const stateLabels: Record<HeroState, string> = {
  trabalhando: 'Trabalhando', esperando_voce: 'Precisa de você', concluido: 'Concluído',
  falhou: 'Falhou', interrompido: 'Interrompido', ocioso: 'Parado',
};
const roleLabels: Record<Role, string> = {
  lider: 'Líder', implementador: 'Implementador', revisor: 'Revisor', batedor: 'Batedor',
};
const itemLabels = { voce: 'Você', ia: 'IA', pergunta: 'Pergunta da IA' };
type Action = 'stop' | 'dismiss' | 'answer' | 'message';
const resumeText = 'Continue de onde parou.';
const agentStatus = new Map<string, string>([
  ...Object.entries(stateLabels), ['running', 'Trabalhando'], ['pending', 'Na fila'], ['waiting', 'Aguardando'],
  ['completed', 'Concluído'], ['failed', 'Falhou'], ['interrupted', 'Interrompido'], ['cancelled', 'Cancelado'],
]);
/** O servidor ainda não envia `dismissed`; se enviar, o painel fecha. Sem o campo, vale o 404 após "Dispensar". */
type DismissibleView = ThreadView & { dismissed?: boolean };
// Elemento estável: o Markdown (memo) não renderiza de novo só por receber outro <span>.
const streamingCursor = <span className="chat-cursor" aria-hidden="true" />;

/** Cronômetro da missão: só roda o timer de 1 s enquanto a missão está ativa. */
function ElapsedClock({ startedAt, live }: { startedAt: string | null | undefined; live: boolean }) {
  const start = live ? Date.parse(startedAt ?? '') : NaN;
  const active = Number.isFinite(start);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  if (!active) return null;
  return <span title="Tempo decorrido">⏱ {clockLabel(Math.max(0, Math.floor((now - start) / 1000)))}</span>;
}

/** Aviso do limite de uso: o timer de 1 s só existe enquanto o limite não liberou. */
function LimitCountdown({ resetAt }: { resetAt: string | null | undefined }) {
  const target = Date.parse(resetAt ?? '');
  const [now, setNow] = useState(Date.now);
  const waiting = Number.isFinite(target) && target > now;
  useEffect(() => {
    if (!Number.isFinite(target)) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= target) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [target]);
  if (!waiting) return null;
  return <p className="chat-alert chat-alert-limit">Limite de uso atingido — libera em {limitRemainingLabel(target - now)}</p>;
}

/** Chip do Prompt Cache: o timer só existe enquanto o cache está quente e some quando expira. */
function CacheCountdown({ expiresAt }: { expiresAt: string | undefined }) {
  const target = Date.parse(expiresAt ?? '');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(target)) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= target) window.clearInterval(timer);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [target]);
  const state = cacheCountdown(expiresAt, now);
  if (!state) return null;
  return <span className="cache-chip" data-tone={state.tone}
    title="O Prompt Cache reaproveita o início da conversa e deixa a próxima resposta mais barata. Ele expira se a conversa ficar parada.">
    🔥 Cache quente: {state.minutes}m
  </span>;
}

const sameItem = ({ item: a }: { item: ChatItem }, { item: b }: { item: ChatItem }) =>
  a.id === b.id && a.kind === b.kind && a.text === b.text && a.running === b.running && a.failed === b.failed;

const ChatEntry = memo(function ChatEntry({ item }: { item: ChatItem }) {
  const { kind, text, running } = item;
  if (kind === 'pensamento') return <li className="chat-item">
    <details className="chat-thinking"><summary>Raciocínio interno</summary><Markdown text={text} /></details>
  </li>;
  if (kind === 'plano') return <li className="chat-item chat-plan">
    <strong>Plano proposto pela IA</strong><Markdown text={text} />
  </li>;
  const label = kind in itemLabels ? itemLabels[kind as keyof typeof itemLabels] : null;
  return (
    <li className={`chat-item chat-item-${kind}`}>
      {label && <strong>{label}</strong>}
      {kind === 'ferramenta' && <span aria-hidden="true">› </span>}
      {kind === 'voce' || kind === 'ia' || kind === 'pergunta'
        ? <Markdown text={text} trailing={running && kind === 'ia' ? streamingCursor : undefined} />
        : text}
      {running && kind === 'ferramenta' && <> <span className="chat-pulse">· Em andamento</span></>}
      {item.failed && kind === 'ferramenta' && <strong className="chat-tool-failed">Falhou</strong>}
    </li>
  );
}, sameItem);

type MissionDetailsProps = Pick<ThreadView, 'subagents' | 'todos' | 'changedFiles'>;
const sameDetails = (a: MissionDetailsProps, b: MissionDetailsProps) =>
  a.subagents === b.subagents && a.todos === b.todos && a.changedFiles === b.changedFiles
  || JSON.stringify([a.subagents, a.todos, a.changedFiles]) === JSON.stringify([b.subagents, b.todos, b.changedFiles]);

const MissionDetails = memo(function MissionDetails({ subagents, todos, changedFiles }: MissionDetailsProps) {
  return <>
    {subagents.length > 0 && <details className="chat-disclosure">
      <summary>Ajudantes desta missão ({subagents.length})</summary>
      <ul>{subagents.map((agent) => <li key={agent.id}>
        {agent.canOpen ? <button className="btn-ghost" type="button" onClick={() => store.set({ selection: { kind: 'hero', id: agent.id } })}>
          {agent.title}
        </button> : <strong>{agent.title}</strong>}
        <small>{[agentStatus.get(agent.status) ?? 'Status indisponível', agent.progress, agent.model].filter(Boolean).join(' · ')}</small>
      </li>)}</ul>
    </details>}
    {todos.length > 0 && <details className="chat-disclosure">
      <summary>Progresso: {todos.filter(({ done }) => done).length}/{todos.length} passos</summary>
      <ul>{todos.map(({ text, done, active }, index) => <li key={index}>
        <span className="chat-step" data-done={done}>{done ? '✓ Concluído' : active ? '◉ Em andamento' : '○ Pendente'}</span> {text}
      </li>)}</ul>
    </details>}
    {changedFiles.length > 0 && <details className="chat-disclosure">
      <summary>Arquivos alterados ({changedFiles.length})</summary>
      <ul>{changedFiles.map(({ path, changes }) => <li key={path}>
        <strong>{path.split(/[/\\]/).at(-1)}</strong>{changes > 1 && <span> · {changes} alterações</span>}
        <small>{path}</small>
      </li>)}</ul>
    </details>}
  </>;
}, sameDetails);

export function Questions({ questions, busy, onAnswer }: {
  questions: QuestionView[];
  busy: boolean;
  onAnswer: (answers: Answers) => Promise<boolean>;
}) {
  const [drafts, setDrafts] = useState<Record<string, AnswerDraft>>({});
  const titleId = useId();
  const answers = buildAnswers(questions, drafts);
  return (
    <form className="chat-questions" aria-labelledby={titleId} method="post" action="/api/answer"
      onSubmit={async (event) => {
        event.preventDefault();
        if (answers && await onAnswer(answers)) setDrafts({});
      }}>
      <h3 id={titleId}>A IA está esperando sua resposta</h3>
      {questions.map(({ id, header, question, multi, options }) => {
        const draft = draftOf(drafts, id);
        const update = (patch: Partial<AnswerDraft>) => setDrafts((previous) => patchDraft(previous, id, patch));
        const free = options.length === 0;
        return (
          <fieldset key={id} disabled={busy}>
            <legend>{header && <strong>{header} · </strong>}{question}</legend>
            <div className="chat-options">
              {options.map(({ value, label, description }) => (
                <label key={value}>
                  <input type={multi ? 'checkbox' : 'radio'} name={id} value={value} checked={draft.selected.includes(value)}
                    onChange={(event) => {
                      const { checked } = event.target;
                      setDrafts((previous) => {
                        const current = draftOf(previous, id).selected;
                        const selected = !multi ? [value]
                          : checked ? [...current.filter((item) => item !== value), value] : current.filter((item) => item !== value);
                        return patchDraft(previous, id, { selected });
                      });
                    }} />
                  <span>{label}{description && <small>{description}</small>}</span>
                </label>
              ))}
            </div>
            <label className="chat-text-field">{free ? 'Sua resposta' : 'Outra resposta (opcional)'}
              <input name={`other-${id}`} maxLength={5000} value={draft.other} required={free} aria-required={free || undefined}
                onChange={(event) => update({ other: event.target.value })} />
            </label>
          </fieldset>
        );
      })}
      <button className="btn-primary" type="submit" disabled={busy || !answers}>Responder</button>
    </form>
  );
}

type AttachmentChip = {
  key: number;
  name: string;
  view: ReturnType<typeof attachmentView>;
  preview?: string;
  controller: AbortController;
} & (
  | { status: 'Na fila'; file: File }
  | { status: 'Enviando…' }
  | { status: 'Falhou'; file: File }
  | { status: 'Pronto'; attachment: ChatAttachmentRef }
);

const isPendingAttachment = (chip: AttachmentChip) => chip.status === 'Na fila' || chip.status === 'Enviando…';

function releaseAttachment(chip: AttachmentChip) {
  chip.controller.abort();
  if (chip.preview) URL.revokeObjectURL(chip.preview);
}

export function ChatPanel({ id, hero, thread, slot = 'primary' }: { id: string; hero?: HeroView; thread?: ThreadRow; slot?: 'primary' | 'secondary' }) {
  const secondary = slot === 'secondary';
  const [view, setView] = useState<ThreadView | null>(null);
  const [notice, setNotice] = useState('Carregando…');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessageState] = useState(() => readDraft(id));
  const [commands, setCommands] = useState<SlashCommandView[]>([]);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashClosed, setSlashClosed] = useState(false);
  const slashList = useRef<HTMLUListElement>(null);
  function setMessage(text: string) {
    setMessageState(text);
    writeDraft(id, text);
    setSlashIndex(0);
    setSlashClosed(false);
  }
  const [confirmation, setConfirmation] = useState<'stop' | 'resume' | null>(null);
  const titleId = useId();
  const menuId = useId();
  const planTitleId = useId();
  const messageLabelId = useId();
  const [adjustingPlan, setAdjustingPlan] = useState(false);
  const [diaryDraft, setDiaryDraft] = useState<{ projectId: string; title: string; summary: string } | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  // Texto vindo de fora (console da Forja: "Enviar erro para a IA") entra no rascunho, sem enviar, e o editor ganha o foco.
  const focusEditorAtEnd = () => requestAnimationFrame(() => {
    const field = editor.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    field.scrollTop = field.scrollHeight;
  });
  // O texto atual do editor (em memória) é a fonte: o sessionStorage pode estar bloqueado ou cheio.
  const messageNow = useRef(message);
  messageNow.current = message;
  useEffect(() => subscribeChatDraft(id, (text) => {
    const next = appendToDraft(messageNow.current, text);
    if (next === null) return false;
    setMessage(next);
    focusEditorAtEnd();
    return true;
  }), [id]);
  const loadedForFocus = view !== null;
  useEffect(() => {
    if (loadedForFocus && consumeChatFocus(id)) focusEditorAtEnd();
  }, [id, loadedForFocus]);
  const filePicker = useRef<HTMLInputElement>(null);
  const uploads = useRef(new Map<AbortController, AttachmentChip>());
  const drainingUploads = useRef(false);
  const nextChipKey = useRef(0);
  const [chips, setChips] = useState<AttachmentChip[]>([]);
  const [draggingFiles, setDraggingFiles] = useState(false);

  useEffect(() => {
    const current = uploads.current;
    return () => {
      for (const chip of current.values()) releaseAttachment(chip);
      current.clear();
    };
  }, []);
  const reloadNow = useRef<(() => void) | null>(null);
  const pending = useRef(false);
  // Só vale enquanto um "Dispensar" está em andamento; sumir da lista (404) nesse intervalo fecha o painel.
  const dismissRequested = useRef(false);
  const lastJson = useRef<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const nearEnd = useRef(true);
  // Histórico completo sob demanda: `history` guarda a resposta de /api/thread/history; a mescla com a conversa atual é recalculada a cada leitura.
  const [history, setHistory] = useState<ChatItem[] | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const historyRequest = useRef<AbortController | null>(null);
  // Altura e posição da rolagem antes de somar as mensagens antigas, para o texto que se lia não pular.
  const scrollAnchor = useRef<{ height: number; top: number } | null>(null);

  useEffect(() => {
    setHistory(null);
    setHistoryBusy(false);
    setHistoryError('');
    scrollAnchor.current = null;
    return () => historyRequest.current?.abort();
  }, [id]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const openedAt = Date.now();
    let inFlight = false;
    let reloadPending = false;
    lastJson.current = null;
    async function load(immediate = false) {
      if (signal.aborted) return;
      if (inFlight) {
        if (immediate) reloadPending = true;
        return;
      }
      inFlight = true;
      try {
        const next = await getJson<ThreadView>(`/api/thread?id=${encodeURIComponent(id)}`, signal);
        if (signal.aborted) return;
        // Só troca o objeto quando algo mudou: o sondeio de 2 s não re-renderiza uma conversa parada.
        const signature = JSON.stringify(next);
        if (signature !== lastJson.current) {
          lastJson.current = signature;
          setView(next);
        }
        setError('');
      } catch (failure) {
        if (signal.aborted) return;
        if (failure instanceof HttpError && failure.status === 404) {
          if (dismissRequested.current) closePanel();
          nearEnd.current = true;
          lastJson.current = null;
          setView(null);
          setError('');
          setNotice(Date.now() - openedAt < 10000 ? 'Carregando…' : 'Conversa não encontrada.');
        } else {
          setError(failure instanceof Error ? failure.message : 'Não foi possível ler a conversa.');
        }
      } finally {
        inFlight = false;
        if (reloadPending) {
          reloadPending = false;
          void load(true);
        }
      }
    }
    reloadNow.current = () => void load(true);
    void load();
    const timer = window.setInterval(() => void load(), 2000);
    return () => {
      reloadNow.current = null;
      window.clearInterval(timer);
      controller.abort();
    };
  }, [id]);

  const canMessage = view?.canMessage === true;
  useEffect(() => {
    if (!canMessage) return;
    const controller = new AbortController();
    void getJson<{ items: SlashCommandView[] }>(`/api/commands?id=${encodeURIComponent(id)}`, controller.signal)
      .then(({ items }) => setCommands(items)).catch(() => {});
    return () => controller.abort();
  }, [id, canMessage]);

  const { groupTools, chatWide, hasSplit, deliveryAdjustment } = useAppSelector(({ groupTools, chatWide, selection, splitThreadId }) => ({
    groupTools, chatWide, hasSplit: splitThreadId !== null,
    deliveryAdjustment: !secondary && selection?.kind === 'hero' && selection.id === id && selection.deliveryAdjustment === true,
  }), shallowEqual);
  const splitAllowed = useSplitAllowed();
  const splitActive = hasSplit && splitAllowed;
  // Com duas conversas na tela cada uma tem a largura do Split View; "Ampliar" só vale para uma conversa sozinha.
  const showWide = chatWide && !splitActive && !secondary;
  useEffect(() => {
    if (!deliveryAdjustment || !view) return;
    const draft = deliveryAdjustmentDraft(message);
    setMessageState(draft);
    writeDraft(id, draft);
    setSlashIndex(0);
    setSlashClosed(false);
    store.set({ selection: { kind: 'hero', id } });
    editor.current?.focus();
  }, [deliveryAdjustment, id, message, view]);
  const items = view?.items;
  const older = useMemo(() => history && items ? olderHistory(items, history) : [], [history, items]);
  const shownItems = useMemo(() => older.length > 0 ? [...older, ...(items ?? [])] : items ?? [], [older, items]);
  const entries = useMemo(() => groupTools ? groupChatItems(shownItems)
    : shownItems.map(item => ({ type: 'item' as const, item })), [shownItems, groupTools]);
  const last = items?.at(-1);
  const lastReply = items?.filter((item) => item.kind === 'ia' && !item.running && item.text.trim()).at(-1);
  const diaryProjectId = view?.state === 'concluido' ? view.projectId : null;
  useLayoutEffect(() => {
    const list = scroll.current;
    if (list && nearEnd.current) list.scrollTop = list.scrollHeight;
  }, [view?.items.length, last?.id, last?.text, groupTools]);
  useLayoutEffect(() => {
    const list = scroll.current;
    const anchor = scrollAnchor.current;
    if (!list || !anchor) return;
    scrollAnchor.current = null;
    list.scrollTop = anchor.top + (list.scrollHeight - anchor.height);
  }, [history]);

  async function loadHistory() {
    if (historyBusy) return;
    const controller = new AbortController();
    historyRequest.current = controller;
    setHistoryBusy(true);
    setHistoryError('');
    try {
      const data = await getJson<{ items: ChatItem[] }>(`/api/thread/history?id=${encodeURIComponent(id)}&messages=500`, controller.signal);
      if (controller.signal.aborted) return;
      const list = scroll.current;
      scrollAnchor.current = list ? { height: list.scrollHeight, top: list.scrollTop } : null;
      setHistory(data.items);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setHistoryError(failure instanceof Error ? failure.message : 'Não foi possível carregar o histórico.');
    } finally {
      if (!controller.signal.aborted) setHistoryBusy(false);
    }
  }

  async function send(action: Action, body: unknown, success: string): Promise<boolean> {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    // Enviar mensagem, resposta ou retomar uma conversa cancela qualquer fechamento automático pendente.
    dismissRequested.current = action === 'dismiss';
    const result = await post(`/api/${action}`, body);
    pending.current = false;
    setBusy(false);
    if (!result.ok) {
      dismissRequested.current = false;
      toast(result.error, 'erro');
      return false;
    }
    reloadNow.current?.();
    if (!isDemo()) toast(success);
    if (action === 'dismiss') {
      dismissRequested.current = false;
      closePanel();
    }
    return true;
  }

  // Fecha só se o painel desta conversa ainda é o que está aberto (no slot dela).
  function closePanel() {
    const { selection, splitThreadId } = store.get();
    if (secondary) {
      if (splitThreadId === id) store.set({ splitThreadId: null });
    } else if (selection?.kind === 'hero' && selection.id === id) store.set({ selection: null });
  }

  // Fecha sozinho só quando o servidor diz de forma explícita que a conversa foi dispensada
  // (ou quando o "Dispensar" deste painel dá certo / a conversa some com 404 logo depois dele).
  // Perder o botão "Dispensar" por si só NÃO fecha: acontece ao responder ou retomar a conversa.
  useEffect(() => {
    if ((view as DismissibleView | null)?.dismissed === true) closePanel();
  }, [view]);

  function removeAttachment(chip: AttachmentChip) {
    releaseAttachment(chip);
    uploads.current.delete(chip.controller);
    setChips([...uploads.current.values()]);
  }

  function retryAttachment(chip: AttachmentChip) {
    if (chip.status !== 'Falhou' || !view?.canMessage || pending.current) return;
    // Uma falha não ocupava vaga: só volta para a fila se ainda couber no limite de anexos.
    const used = [...uploads.current.values()].filter(other => other.status !== 'Falhou').length;
    if (attachmentSlots(used, 1).accepted === 0) {
      toast(attachmentLimitNotice, 'erro');
      return;
    }
    uploads.current.set(chip.controller, { ...chip, status: 'Na fila' });
    setChips([...uploads.current.values()]);
    void drainUploads(view.id);
  }

  async function drainUploads(threadId: string) {
    if (drainingUploads.current) return;
    drainingUploads.current = true;
    const queue = uploads.current;
    try {
      for (;;) {
        const next = [...queue.values()].find(chip => chip.status === 'Na fila');
        if (!next) break;
        const { file, ...chip } = next;
        const { controller } = chip;
        const { signal } = controller;
        queue.set(controller, { ...chip, status: 'Enviando…' });
        setChips([...queue.values()]);
        const result = await retryBusyUpload(() => uploadAttachment(threadId, file, signal), signal);
        if (signal.aborted) continue;
        queue.set(controller, result.ok ? { ...chip, status: 'Pronto', attachment: result.attachment }
          : { ...chip, file, status: 'Falhou' });
        setChips([...queue.values()]);
        if (!result.ok) toast(`${chip.name}: ${result.error}`, 'erro');
      }
    } finally {
      drainingUploads.current = false;
    }
  }

  function addAttachments(files: FileList) {
    if (!view?.canMessage || pending.current) return;
    // Falhas não ocupam vaga: ficam na lista só para tentar de novo ou remover.
    const used = [...uploads.current.values()].filter(chip => chip.status !== 'Falhou').length;
    const { accepted, rejected, overflow } = pickAttachments(Array.from(files), used);
    for (const { name, error } of rejected) toast(`${name}: ${error}`, 'erro');
    if (overflow) toast(attachmentLimitNotice, 'erro');
    for (const { file, display } of accepted) {
      const controller = new AbortController();
      const chip: AttachmentChip = {
        key: nextChipKey.current++, name: file.name, view: display, controller, status: 'Na fila', file,
        preview: display.kind === 'image' ? URL.createObjectURL(file) : undefined,
      };
      uploads.current.set(controller, chip);
    }
    setChips([...uploads.current.values()]);
    void drainUploads(view.id);
  }

  async function sendMessage() {
    const text = message.trim();
    const current = [...uploads.current.values()];
    if (!view?.canMessage || current.some(isPendingAttachment)) return;
    const attachments = current.flatMap(chip => chip.status === 'Pronto' ? [chip.attachment] : []);
    const body = { threadId: view.id, text, attachments: attachments.length ? attachments : undefined };
    if ((text || attachments.length) && await send('message', body, 'Mensagem enviada.')) {
      // Anexos que falharam não seguiram na mensagem: continuam na lista, visíveis, para tentar de novo ou remover.
      let failed = 0;
      for (const [controller, chip] of [...uploads.current]) {
        if (chip.status === 'Falhou') { failed++; continue; }
        releaseAttachment(chip);
        uploads.current.delete(controller);
      }
      setChips([...uploads.current.values()]);
      if (failed) toast(`A mensagem seguiu sem ${failed === 1 ? '1 anexo que falhou' : `${failed} anexos que falharam`}. ${failed === 1 ? 'Ele continua' : 'Eles continuam'} na lista para tentar de novo ou remover.`, 'erro');
      setMessage('');
      nearEnd.current = true;
    }
  }

  async function copyReply(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Última resposta copiada.');
    } catch {
      toast('Não foi possível copiar a última resposta.', 'erro');
    }
  }

  const state = view?.state ?? hero?.state ?? thread?.state;
  const model = view?.model || hero?.model || thread?.model;
  const reasoning = view?.reasoningLevel || hero?.reasoningLevel || thread?.reasoningLevel;
  const mana = view?.mana;
  const context = mana ? contextLine(mana) : null;
  const percent = context?.percent ?? null;
  const cache = mana ? cacheChip(mana) : null;
  // O cronômetro só corre enquanto a missão está ativa.
  const live = view?.state === 'trabalhando' || view?.state === 'esperando_voce';
  const proposedPlan = view?.hasProposedPlan && view.questions.length === 0;
  const t3Href = safeExternalHref(view?.link);
  const t3Link = t3Href && <a href={t3Href}>Abrir no T3 Code ↗</a>;
  const slash = slashQuery(message);
  const suggestions = slash === null || slashClosed ? [] : filterSlash(commands, slash);
  const activeSlash = Math.min(slashIndex, suggestions.length - 1);
  function pickCommand(command: SlashCommandView) {
    setMessage(`/${command.name} `);
    editor.current?.focus();
  }
  useLayoutEffect(() => {
    slashList.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeSlash, suggestions.length]);

  return (
    <aside className="panel side-panel chat-panel" data-slot={slot} data-wide={showWide || undefined} data-dragging={draggingFiles || undefined} aria-labelledby={titleId}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        // Sempre cancela o padrão: soltar um arquivo em qualquer ponto do painel não pode navegar para fora do app.
        event.preventDefault();
        const accepting = view?.canMessage === true && !busy;
        event.dataTransfer.dropEffect = accepting ? 'copy' : 'none';
        if (accepting) setDraggingFiles(true);
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDraggingFiles(false);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDraggingFiles(false);
        addAttachments(event.dataTransfer.files);
      }}>
      <header className="chat-header">
        <div className="panel-heading">
          {view?.projectId ? <button className="btn-ghost chat-project" type="button" onClick={() => {
            if (view.projectId) showProjectOnMap(view.projectId);
          }}>← {view.projectTitle || 'Projeto'}</button> : <span />}
          <div className="chat-window-actions">
            {!secondary && splitAllowed && <button className="btn-ghost" type="button" onClick={pinSelectionBeside}
              title={splitActive ? 'Fixa esta conversa no painel do lado, no lugar da que está lá' : 'Fixa esta conversa no painel do lado e libera este painel para outra conversa'}>
              <span aria-hidden="true">⊞</span> Fixar ao lado</button>}
            {secondary && <button className="btn-ghost" type="button" onClick={swapChatSlots}
              title="Troca de lugar com a conversa do painel principal"><span aria-hidden="true">⇄</span> Trocar de lado</button>}
            {!secondary && !splitActive && <button className="btn-ghost" type="button" aria-pressed={chatWide} title={chatWide ? 'Voltar ao tamanho normal' : 'Ampliar a janela da conversa'}
              onClick={() => store.set({ chatWide: !chatWide })}><span aria-hidden="true">{chatWide ? '⤡' : '⤢'}</span> {chatWide ? 'Reduzir' : 'Ampliar'}</button>}
            <button className="btn-ghost panel-close" type="button" aria-label={secondary ? 'Fechar conversa ao lado' : 'Fechar'}
              onClick={secondary ? closeSideChat : () => store.set({ selection: null })}>×</button>
          </div>
        </div>
        <h2 id={titleId}>{view?.title ?? hero?.title ?? thread?.title ?? 'Conversa'}</h2>
        <div className="chat-badges">
          {(hero || thread) && <span>♟ {hero ? roleLabels[hero.role] : 'Líder'}</span>}
          {model && <span>◇ {model}{reasoning && ` · ${reasoning}`}</span>}
          {state && <span>● {stateLabels[state]}</span>}
          {view?.branch && <span title={view.isWorktree ? 'Ramo isolado' : 'Ramo Git'}>⎇ {view.branch}{view.isWorktree && ' · isolado'}</span>}
          {pullRequestLinks(view?.pullRequests ?? []).map((pr) => <a key={pr.url} href={pr.href} target="_blank" rel="noreferrer noopener"
            title={pr.title}>PR{pr.number !== null && ` #${pr.number}`} ↗</a>)}
          <ElapsedClock startedAt={view?.startedAt} live={live} />
          {!!view?.queuedCount && <span>＋{view.queuedCount} na fila</span>}
        </div>
        {mana && context && <div className="chat-memory">
          <div className="chat-memory-line">
            <span>{context.label}</span>
            {cache && <span className="cache-chip" data-tone="hit" title={cache.title}>{cache.label}</span>}
            <CacheCountdown expiresAt={mana.promptCacheExpiresAt} />
          </div>
          {percent !== null && <div className="mana-bar" role="meter" aria-label="Contexto da conversa" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <span data-tone={percent < 70 ? 'green' : percent <= 85 ? 'amber' : 'red'} style={{ width: `${percent}%` }} />
          </div>}
          {percent !== null && percent >= 85 && <small>O contexto está quase cheio; a IA pode resumir a conversa em breve.</small>}
        </div>}
        {view && <div className="chat-actions">
          {(view.isWorktree || view.changedFiles.length > 0 || view.state === 'concluido') &&
            <button className="btn-secondary" type="button" onClick={() => store.set({ deliveryThreadId: view.id })}>Boletim de entrega</button>}
          {view.stopTargetId !== null && <button className="btn-danger" type="button" disabled={busy}
            onClick={() => setConfirmation('stop')}>Parar</button>}
          {view.canDismiss && <button className="btn-secondary" type="button" disabled={busy}
            onClick={() => void send('dismiss', { threadId: view.id }, 'Missão dispensada.')}>Dispensar</button>}
          {lastReply && <button className="btn-secondary" type="button" onClick={() => void copyReply(lastReply.text)}>Copiar última resposta</button>}
          {diaryProjectId && <button className="btn-secondary" type="button" disabled={diaryDraft !== null}
            aria-expanded={diaryDraft !== null} onClick={() => setDiaryDraft({
              projectId: diaryProjectId, title: view.title, summary: diarySummary(lastReply?.text, view.changedFiles),
            })}>Registrar no Diário</button>}
          {view.canMessage && <ModelPicker threadId={view.id} provider={view.provider} model={view.model}
            reasoning={view.reasoningLevel} onApplied={() => reloadNow.current?.()} />}
          {t3Link}
        </div>}
        {error && <p className="chat-fetch-error" role="alert">{error}</p>}
      </header>
      <div className="chat-body">
        <section className="chat-scroll" ref={scroll} aria-label="Mensagens da conversa"
          onScroll={(event) => {
            const list = event.currentTarget;
            nearEnd.current = list.scrollHeight - list.clientHeight - list.scrollTop < 80;
          }}>
          {view ? <>
            {view.lastError && <div className="chat-alert chat-alert-error">
              <p>{view.lastError}</p>
              {view.canMessage && <button className="btn-secondary" type="button" disabled={busy}
                onClick={() => setConfirmation('resume')}>Tentar continuar</button>}
            </div>}
            <LimitCountdown resetAt={view.usageLimitResetAt} />
            <MissionDetails subagents={view.subagents} todos={view.todos} changedFiles={view.changedFiles} />
            {view.hasOlder && <div className="chat-history">
              {history === null
                ? <button className="btn-secondary" type="button" disabled={historyBusy} onClick={() => void loadHistory()}>
                  {historyBusy ? 'Carregando histórico…' : '📜 Carregar histórico completo'}</button>
                : <p className="chat-meta">{older.length > 0
                  ? `Histórico carregado: ${older.length} ${older.length === 1 ? 'mensagem anterior' : 'mensagens anteriores'}.`
                  : 'Não há mensagens anteriores além das exibidas.'}</p>}
              {t3Link}
              {historyError && <p className="chat-fetch-error" role="alert">{historyError}</p>}
            </div>}
            {shownItems.length > 0 ? <ol className="chat-items">
              {entries.map((entry) => entry.type === 'item' ? <ChatEntry key={entry.item.id} item={entry.item} /> : (
                <li key={`group-${entry.items[0].id}`} className="chat-item">
                  <details className="chat-tool-group">
                    <summary>{entry.summary}</summary>
                    <ul>{entry.items.map((item) => <ChatEntry key={item.id} item={item} />)}</ul>
                  </details>
                </li>
              ))}
            </ol> : <p>Ainda não há mensagens nesta conversa.</p>}
          </> : !error && <p role="status">{notice}</p>}
        </section>
        {view?.needsApproval && <p className="chat-approval" role="status">
          A IA pediu uma permissão. Isso só pode ser aprovado no T3 Code. {t3Link}
        </p>}
        {!!view?.questions.length && <Questions key={JSON.stringify(view.questions.map(({ id }) => id))}
          questions={view.questions} busy={busy}
          onAnswer={(answers) => send('answer', { threadId: view.id, answers }, 'Resposta enviada.')} />}
      </div>
      {view && proposedPlan && <section className="chat-plan-approval" aria-labelledby={planTitleId}>
        <h3 id={planTitleId}>A IA montou um plano e aguarda seu OK</h3>
        <div className="chat-actions">
          <button className="btn-success" type="button" disabled={busy || !view.canMessage} onClick={() => void send('message', {
            threadId: view.id, text: 'Aprovado. Pode executar o plano.',
          }, 'Plano aprovado. Mensagem enviada.')}>Aprovar e executar</button>
          <button className="btn-secondary" type="button" disabled={busy || !view.canMessage} onClick={() => {
            setAdjustingPlan(true);
            editor.current?.focus();
          }}>Pedir ajustes</button>
          {t3Link}
        </div>
      </section>}
      {diaryDraft && <DiaryInlineForm {...diaryDraft} onCancel={() => setDiaryDraft(null)} onSaved={() => setDiaryDraft(null)} />}
      {view && <footer className={`chat-footer${view.canMessage ? ' attachment-drop' : ''}`}>
        {view.canMessage ? (
          <form method="post" action="/api/message" aria-labelledby={messageLabelId} onSubmit={(event) => {
            event.preventDefault();
            void sendMessage();
          }}>
            {suggestions.length > 0 && <ul id={menuId} className="slash-menu" role="listbox" aria-label="Comandos e skills" ref={slashList}>
              {suggestions.map((command, index) => <li key={command.name} id={`${menuId}-${index}`} role="option" aria-selected={index === activeSlash}
                onMouseDown={(event) => event.preventDefault()} onClick={() => pickCommand(command)}>
                <span><strong>/{command.name}</strong>{command.kind === 'skill' && <em>Skill</em>}{command.hint && <code>{command.hint}</code>}</span>
                {command.description && <small>{command.description}</small>}
              </li>)}
            </ul>}
            {chips.length > 0 && <ul className="chat-attachments" aria-label="Anexos da mensagem">
              {chips.map(chip => <li className="attachment-chip" key={chip.key} data-status={chip.status}>
                {chip.preview && <img src={chip.preview} alt="" />}
                <div className="attachment-details">
                  <strong title={chip.name}>{chip.name}</strong>
                  <small>{chip.view.size} · <span role="status">{chip.status}</span></small>
                  {chip.view.warning && <small>{chip.view.warning}</small>}
                </div>
                {chip.status === 'Falhou' && <button className="btn-ghost" type="button" aria-label={`Tentar enviar ${chip.name} de novo`} disabled={busy}
                  onClick={() => retryAttachment(chip)}>↻ Tentar de novo</button>}
                <button className="btn-ghost" type="button" aria-label={`Remover ${chip.name}`} disabled={busy}
                  onClick={() => removeAttachment(chip)}>×</button>
              </li>)}
            </ul>}
            <label className="chat-text-field"><span id={messageLabelId}>Mensagem para a IA</span>
              <textarea ref={editor} name="text" rows={2} maxLength={20000} value={message} readOnly={busy}
                placeholder={proposedPlan && adjustingPlan ? 'Descreva o que você quer mudar no plano…' : 'Digite / para ver comandos e skills'}
                role="combobox" aria-expanded={suggestions.length > 0} aria-controls={suggestions.length > 0 ? menuId : undefined}
                aria-activedescendant={suggestions.length > 0 ? `${menuId}-${activeSlash}` : undefined} aria-autocomplete="list"
                onChange={(event) => setMessage(event.target.value)} onPaste={(event) => {
                  if (!event.clipboardData.files.length) return;
                  event.preventDefault();
                  addAttachments(event.clipboardData.files);
                }} onKeyDown={(event) => {
                  if (suggestions.length > 0 && !event.nativeEvent.isComposing) {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault();
                      setSlashIndex((activeSlash + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length);
                      return;
                    }
                    if (event.key === 'Enter' || event.key === 'Tab') {
                      event.preventDefault();
                      pickCommand(suggestions[activeSlash]);
                      return;
                    }
                    if (event.key === 'Escape') {
                      // Fecha só a lista; o painel continua aberto (o atalho global ignora eventos já tratados).
                      event.preventDefault();
                      setSlashClosed(true);
                      return;
                    }
                  }
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }} />
            </label>
            {view.state === 'trabalhando' && <small>A IA está ocupada. Sua mensagem entra na fila e é lida em seguida.</small>}
            <input ref={filePicker} type="file" multiple hidden onChange={(event) => {
              if (event.currentTarget.files) addAttachments(event.currentTarget.files);
              event.currentTarget.value = '';
            }} />
            <div className="chat-actions">
              <button className="btn-secondary" type="button" disabled={busy} onClick={() => filePicker.current?.click()}>📎 Anexar</button>
              <button className="btn-primary" type="submit" disabled={busy || chips.some(isPendingAttachment)
                || (!message.trim() && !chips.some(chip => chip.status === 'Pronto'))}>Enviar</button>
            </div>
          </form>
        ) : <>
          <p>Este é um ajudante interno do líder. Para falar com ele, mande a mensagem ao líder.</p>
          {hero?.parentId && <button className="secondary" type="button" onClick={() => {
            if (hero.parentId) store.set({ selection: { kind: 'hero', id: hero.parentId } });
          }}>Abrir conversa do líder</button>}
        </>}
      </footer>}
      <ConfirmDialog open={confirmation !== null} title={confirmation === 'resume' ? 'Tentar continuar?' : 'Parar esta missão?'}
        text={confirmation === 'resume' ? `Vamos enviar à IA: “${resumeText}”` : 'A IA interrompe o que está fazendo agora.'}
        confirmLabel={confirmation === 'resume' ? 'Continuar' : 'Parar'} onCancel={() => setConfirmation(null)} onConfirm={() => {
          setConfirmation(null);
          if (confirmation === 'resume' && view?.canMessage) {
            void send('message', { threadId: view.id, text: resumeText }, 'Mensagem enviada.');
          } else if (confirmation === 'stop' && view?.stopTargetId != null) {
            void send('stop', { threadId: view.stopTargetId }, 'Pedido de parada enviado.');
          }
        }} />
    </aside>
  );
}
