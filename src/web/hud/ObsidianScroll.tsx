import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { ObsidianProjectView, ObsidianTodoView, ProjectView } from '../../shared/types';
import { getJson, isDemo, post } from '../api';
import { missionDraft, splitObsidianTodos } from '../obsidianView';
import { store, toast } from '../store';

export function fetchObsidianProject(projectId: string, signal?: AbortSignal) {
  return getJson<ObsidianProjectView>(`/api/obsidian/project?projectId=${encodeURIComponent(projectId)}`, signal);
}

export function DiaryInlineForm({ projectId, title, summary, onCancel, onSaved }: {
  projectId: string; title?: string; summary?: string; onCancel: () => void; onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = new FormData(event.currentTarget);
    const title = String(form.get('title') ?? '').trim();
    const summary = String(form.get('summary') ?? '').trim();
    if (!title || !summary) {
      setError('Preencha o título e o resumo.');
      return;
    }
    pending.current = true;
    setBusy(true);
    setError('');
    const result = await post('/api/obsidian/diary', { projectId, title, summary });
    pending.current = false;
    setBusy(false);
    if (result.ok) {
      if (!isDemo()) toast('Registrado no Diário do Obsidian.');
      onSaved();
    } else {
      setError(result.error);
    }
  }

  return <form className="diary-inline-form" method="post" action="/api/obsidian/diary"
    aria-label="Registrar no Diário" aria-busy={busy} onSubmit={save}>
    <label>Título <input name="title" defaultValue={title} maxLength={120} required disabled={busy} /></label>
    <label>Resumo <textarea name="summary" defaultValue={summary} maxLength={3000} rows={3} required disabled={busy} /></label>
    {error && <p className="mission-error" role="alert">{error}</p>}
    <div className="mission-actions">
      <button type="button" className="btn-secondary" disabled={busy} onClick={onCancel}>Cancelar</button>
      <button type="submit" disabled={busy}>{busy ? 'Salvando…' : 'Salvar no Diário'}</button>
    </div>
  </form>;
}

function loadError(cause: unknown) {
  return cause instanceof Error ? cause.message : 'Não foi possível carregar a memória do projeto.';
}

/** Memória do projeto no Obsidian. O pai usa `key` do projeto; `initial` evita o "Carregando…" quando ele já leu o cofre. */
export function ObsidianScroll({ project, initial }: { project: ProjectView; initial?: ObsidianProjectView }) {
  const projectId = project.id;
  const [data, setData] = useState<ObsidianProjectView | undefined>(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const pending = useRef(false);
  const current = useRef<AbortController | null>(null);

  /** Só vale a leitura mais recente: pedir de novo cancela a anterior. Num erro, os dados que já estavam na tela ficam. */
  const refresh = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setError('');
    try {
      const next = await fetchObsidianProject(projectId, controller.signal);
      if (!controller.signal.aborted) setData(next);
    } catch (cause) {
      if (!controller.signal.aborted) setError(loadError(cause));
    }
  }, [projectId]);

  useEffect(() => {
    void refresh();
    return () => current.current?.abort();
  }, [refresh]);

  async function toggle({ lineIndex, text, done }: ObsidianTodoView) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const result = await post('/api/obsidian/todo', { projectId, lineIndex, text, done: !done });
    if (result.ok) await refresh();
    else setError(result.error);
    pending.current = false;
    setBusy(false);
  }

  if (!data) return <div className="obsidian-scroll">
    {error ? <><p role="alert">{error}</p><button className="btn-secondary" type="button" onClick={() => void refresh()}>Tentar novamente</button></>
      : <p role="status">Carregando memória…</p>}
  </div>;
  if (!data.available) return <div className="obsidian-scroll">
    <p>{data.reason || 'A memória deste projeto não está disponível.'}</p>
    <button className="btn-secondary" type="button" onClick={() => store.set({ selection: { kind: 'config' } })}>
      Configurar pasta do Obsidian
    </button>
  </div>;

  const { noteName, summary, stateBullets, diary, hasDiary } = data;
  const { open, done } = splitObsidianTodos(data.todos);
  const todoRow = (todo: ObsidianTodoView) => <li key={todo.lineIndex} className="obsidian-todo-row">
    <label><input type="checkbox" checked={todo.done} disabled={busy || writing}
      onChange={() => void toggle(todo)} /><span>{todo.text}</span></label>
    {!todo.done && <button className="btn-secondary" type="button" onClick={() => store.set({
      selection: { kind: 'mission', projectId, ...missionDraft(todo.text, noteName) },
    })}>Virar missão</button>}
  </li>;

  return <div className="obsidian-scroll">
    <section><h3>Resumo</h3><p>{summary || 'Nenhum resumo registrado.'}</p></section>
    <section><h3>Estado atual</h3>
      {stateBullets.length ? <ul>{stateBullets.map((bullet, index) => <li key={index}>{bullet}</li>)}</ul>
        : <p>Nenhum estado registrado.</p>}
    </section>
    <section aria-busy={busy}><h3>Pendências abertas ({open.length})</h3>
      {error && <p className="mission-error" role="alert">{error}</p>}
      {open.length ? <ul className="obsidian-todos">{open.map(todoRow)}</ul> : <p>Nenhuma pendência aberta.</p>}
      <details className="hud-disclosure">
        <summary>Pendências concluídas ({done.length})</summary>
        {done.length ? <ul className="obsidian-todos">{done.map(todoRow)}</ul> : <p>Nenhuma pendência concluída.</p>}
      </details>
    </section>
    <section><h3>Diário recente</h3>
      {diary.map((entry, index) => <article key={index}>
        <h4>{entry.heading}</h4>
        <ul>{entry.bullets.map((bullet, bulletIndex) => <li key={bulletIndex}>{bullet}</li>)}</ul>
      </article>)}
      {!diary.length && <p>{hasDiary ? 'Nenhuma entrada recente.' : 'Este projeto não tem um arquivo de Diário.'}</p>}
      {hasDiary && (writing ? <DiaryInlineForm projectId={projectId} onCancel={() => setWriting(false)} onSaved={() => {
        setWriting(false);
        setBusy(true);
        void refresh().finally(() => setBusy(false));
      }} /> : <button className="btn-secondary" type="button" disabled={busy} onClick={() => setWriting(true)}>+ Registrar no Diário</button>)}
    </section>
  </div>;
}
