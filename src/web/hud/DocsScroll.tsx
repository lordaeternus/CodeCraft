import { useCallback, useEffect, useRef, useState } from 'react';
import type { ObsidianProjectView, ProjectView, RepoDocFileView, RepoDocsView, RepoTodoView } from '../../shared/types';
import { fetchRepoDocFile, fetchRepoDocs, toggleRepoTodo } from '../api';
import { Markdown } from '../markdown';
import { countTodos, docSummaryLine, groupRepoTodos, keepSelectedDoc, repoTodoDraft, repoTodoKey, showObsidianTab, type RepoTodoGroup } from '../repoDocsView';
import { store } from '../store';
import { fetchObsidianProject, ObsidianScroll } from './ObsidianScroll';

type Reader = { state: 'loading' } | { state: 'ready'; doc: RepoDocFileView } | { state: 'error'; message: string };

const messageOf = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message : fallback;

/**
 * Aba "Docs & Tarefas": documentos Markdown do próprio repositório, as tarefas `- [ ]` deles (com ações) e,
 * só quando o cofre Obsidian está configurado e tem a memória do projeto, a sub-aba "Obsidian".
 * O pai usa `key` do projeto: ao trocar de projeto tudo recomeça e as leituras em andamento são canceladas.
 */
export function DocsScroll({ project }: { project: ProjectView }) {
  const projectId = project.id;
  const [view, setView] = useState<RepoDocsView>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [reader, setReader] = useState<Reader>({ state: 'loading' });
  const [readerNonce, setReaderNonce] = useState(0);
  const [obsidian, setObsidian] = useState<ObsidianProjectView | null>(null);
  const [subTab, setSubTab] = useState<'docs' | 'obsidian'>('docs');
  const current = useRef<AbortController | null>(null);
  const pending = useRef(false);

  /** Só vale a leitura mais recente; num erro, a lista que já estava na tela fica. */
  const load = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setLoading(true);
    setError('');
    try {
      const next = await fetchRepoDocs(projectId, controller.signal);
      if (!controller.signal.aborted) {
        setView(next);
        // O leitor acompanha a releitura: relê o documento aberto, ou fecha se ele sumiu.
        setSelected(previous => keepSelectedDoc(previous, next.docs));
        setReaderNonce(value => value + 1);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(messageOf(cause, 'Não foi possível ler os documentos do projeto.'));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => current.current?.abort();
  }, [load]);

  // O conector Obsidian é opcional: qualquer falha só significa "sem sub-aba".
  useEffect(() => {
    const controller = new AbortController();
    fetchObsidianProject(projectId, controller.signal).then(next => {
      if (!controller.signal.aborted) setObsidian(next);
    }).catch(() => { if (!controller.signal.aborted) setObsidian(null); });
    return () => controller.abort();
  }, [projectId]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setReader(previous => previous.state === 'ready' && previous.doc.file === selected ? previous : { state: 'loading' });
    fetchRepoDocFile(projectId, selected, controller.signal).then(doc => {
      if (!controller.signal.aborted) setReader({ state: 'ready', doc });
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setReader({ state: 'error', message: messageOf(cause, 'Não foi possível abrir o documento.') });
    });
    return () => controller.abort();
  }, [projectId, selected, readerNonce]);

  async function toggle(todo: RepoTodoView) {
    if (pending.current) return;
    pending.current = true;
    setBusyKey(repoTodoKey(todo));
    setError('');
    const result = await toggleRepoTodo({ projectId, file: todo.file, line: todo.lineNumber, text: todo.text, done: !todo.done });
    pending.current = false;
    setBusyKey(null);
    if (result.ok) {
      // Uma releitura iniciada antes da gravação traria a lista velha: a resposta do toggle é a mais nova.
      if (current.current && !current.current.signal.aborted) { current.current.abort(); setLoading(false); }
      setView(result.data);
      if (selected === todo.file) setReaderNonce(value => value + 1);
    } else {
      setError(result.error);
      // O arquivo mudou fora do CodeCraft (409) ou sumiu: a lista na tela está velha.
      if (result.status === 409 || result.status === 404) void load();
    }
  }

  const missionFor = (todo: RepoTodoView) => store.set({ selection: { kind: 'mission', projectId, ...repoTodoDraft(todo) } });
  const squadFor = (todo: RepoTodoView) => {
    const { draftTitle, draftText } = repoTodoDraft(todo);
    store.set({ selection: null, squadsOpen: true, squadDraft: { projectId, title: draftTitle, goal: draftText } });
  };
  const arenaFor = (todo: RepoTodoView) => {
    const { draftTitle, draftText } = repoTodoDraft(todo);
    store.set({ selection: null, viewMode: 'arena', arenaDraft: { projectId, title: draftTitle, goal: draftText } });
  };

  const refreshButton = (label: string) => <button type="button" className="btn-secondary" disabled={loading} onClick={() => void load()}>{label}</button>;

  const todoRow = (todo: RepoTodoView) => {
    const key = repoTodoKey(todo);
    return <li key={key} className="docs-todo-row">
      <label><input type="checkbox" checked={todo.done} disabled={busyKey !== null}
        aria-label={`${todo.done ? 'Reabrir' : 'Concluir'}: ${todo.text} (${todo.file}, linha ${todo.lineNumber})`}
        onChange={() => void toggle(todo)} /><span>{todo.text}</span></label>
      <small className="docs-todo-where">linha {todo.lineNumber}</small>
      {!todo.done && <div className="docs-todo-actions">
        <button type="button" className="btn-secondary" title={`Virar missão: ${todo.text}`} onClick={() => missionFor(todo)}>Virar Missão</button>
        <button type="button" className="btn-secondary" title={`Abrir um esquadrão com: ${todo.text}`} onClick={() => squadFor(todo)}>⚔️ Esquadrão</button>
        <button type="button" className="btn-secondary" title={`Abrir um duelo na Arena com: ${todo.text}`} onClick={() => arenaFor(todo)}>🥊 Arena</button>
      </div>}
    </li>;
  };
  const groups = (items: RepoTodoGroup[]) => items.map(group => <div key={group.file} className="docs-todo-group">
    <h4>{group.title} <code>{group.file}</code></h4>
    <ul className="obsidian-todos">{group.todos.map(todoRow)}</ul>
  </div>);

  const showObsidian = showObsidianTab(obsidian);
  const tab = showObsidian ? subTab : 'docs';

  const subTabs = showObsidian && <div className="project-tabs docs-subtabs" aria-label="Fontes de conhecimento">
    <button className="btn-secondary" type="button" aria-pressed={tab === 'docs'} onClick={() => setSubTab('docs')}>Repositório</button>
    <button className="btn-secondary" type="button" aria-pressed={tab === 'obsidian'} onClick={() => setSubTab('obsidian')}>Obsidian</button>
  </div>;

  if (tab === 'obsidian') return <>{subTabs}<ObsidianScroll key={projectId} project={project} initial={obsidian ?? undefined} /></>;

  if (!view) return <div className="obsidian-scroll docs-scroll" aria-busy={loading}>
    {subTabs}
    {error ? <><p className="mission-error" role="alert">{error}</p>{refreshButton('Tentar novamente')}</>
      : <p role="status">Lendo os documentos do projeto…</p>}
  </div>;

  if (!view.available) return <div className="obsidian-scroll docs-scroll" aria-busy={loading}>
    {subTabs}
    <h3>Documentos indisponíveis</h3>
    <p>{view.reason || 'Não foi possível acessar a pasta deste projeto.'}</p>
    {error && <p className="mission-error" role="alert">{error}</p>}
    {refreshButton(loading ? 'Verificando…' : 'Verificar novamente')}
  </div>;

  const { open, done } = groupRepoTodos(view);
  const openCount = countTodos(open);
  const doneCount = countTodos(done);

  return <div className="obsidian-scroll docs-scroll" aria-busy={loading || busyKey !== null}>
    {subTabs}
    <div className="github-toolbar">
      <span>Lê README, AGENTS, CLAUDE, TODO, ROADMAP, CONTRIBUTING e <code>docs/*.md</code>.</span>
      {refreshButton(loading ? 'Atualizando…' : 'Atualizar')}
    </div>
    {error && <p className="mission-error" role="alert">{error}</p>}
    <section><h3>Tarefas abertas ({openCount})</h3>
      {openCount ? groups(open) : <p>{view.docs.length ? 'Nenhuma tarefa aberta nos documentos.' : 'Nenhuma tarefa encontrada.'}</p>}
      <details className="hud-disclosure">
        <summary>Tarefas concluídas ({doneCount})</summary>
        {doneCount ? groups(done) : <p>Nenhuma tarefa concluída.</p>}
      </details>
    </section>
    <section><h3>Documentos ({view.docs.length})</h3>
      {view.docs.length ? <ul className="docs-doc-list">{view.docs.map(doc => <li key={doc.file}>
        <button type="button" className="btn-ghost docs-doc" aria-pressed={selected === doc.file}
          onClick={() => setSelected(selected === doc.file ? null : doc.file)}>
          <strong>{doc.title}</strong><small>{docSummaryLine(doc)}</small>
        </button>
      </li>)}</ul> : <p>{view.reason || 'Nenhum documento encontrado.'}</p>}
    </section>
    {selected && <section className="docs-reader" aria-label={`Leitura de ${selected}`} aria-busy={reader.state === 'loading'}>
      <div className="docs-reader-bar">
        <code>{selected}</code>
        <button type="button" className="btn-secondary" onClick={() => setSelected(null)}>Fechar leitura</button>
      </div>
      {reader.state === 'loading' && <p role="status">Abrindo o documento…</p>}
      {reader.state === 'error' && <div role="alert">
        <p className="mission-error">{reader.message}</p>
        <button type="button" className="btn-secondary" onClick={() => setReaderNonce(value => value + 1)}>Tentar novamente</button>
      </div>}
      {reader.state === 'ready' && reader.doc.file === selected && <Markdown text={reader.doc.markdown} />}
    </section>}
  </div>;
}
