import { useRef, useState, type FormEvent } from 'react';
import { LEVEL_THRESHOLDS } from '../../shared/layout';
import type { HeroState, ProjectView } from '../../shared/types';
import { safeExternalHref } from '../../shared/urls';
import { isDemo, post } from '../api';
import { truncationLabel, vscodeFolderHref } from '../repoHealthView';
import { store, toast, useAppSelector } from '../store';
import { ConfirmDialog } from './ConfirmDialog';
import { DocsScroll } from './DocsScroll';
import { GithubScroll } from './GithubScroll';
import { ProjectScripts } from './ProjectScripts';
import { RepoHealthBar } from './RepoHealthBar';
import { openHeroBeside, showProjectOnMap } from './navigation';
import { useSplitAllowed } from './useSplitAllowed';

const stateLabels: Record<HeroState, string> = {
  trabalhando: 'Trabalhando', esperando_voce: 'Precisa de você', concluido: 'Concluída',
  falhou: 'Falhou', interrompido: 'Interrompida', ocioso: 'Parada',
};
const dismissable = new Set<HeroState>(['concluido', 'falhou', 'interrompido', 'ocioso']);
const filters: { label: string; state?: HeroState }[] = [
  { label: 'Todas' }, { label: 'Ativas', state: 'trabalhando' },
  { label: 'Precisam de você', state: 'esperando_voce' }, { label: 'Concluídas', state: 'concluido' },
];
const relative = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto', style: 'short' });

function relativeTime(timestamp: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(timestamp)) / 60_000));
  if (!Number.isFinite(minutes)) return '';
  if (!minutes) return 'agora';
  if (minutes < 60) return relative.format(-minutes, 'minute');
  if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), 'hour');
  return relative.format(-Math.floor(minutes / 1440), 'day');
}

function copy(text: string, feedback: string) {
  const failed = () => toast('Não foi possível copiar.', 'erro');
  if (!navigator.clipboard) { failed(); return; }
  void navigator.clipboard.writeText(text).then(() => toast(feedback), failed);
}

export function ProjectPanel({ project }: { project: ProjectView }) {
  const [filter, setFilter] = useState(0);
  const [tab, setTab] = useState<'missions' | 'docs' | 'github'>('missions');
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [renameError, setRenameError] = useState('');
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const splitAllowed = useSplitAllowed();
  const health = useAppSelector(state => state.repoHealth[project.id]);
  const [opening, setOpening] = useState(false);
  const pending = useRef(false);
  const renaming = useRef(false);
  const finished = project.threads.filter(thread => thread.state === 'concluido');
  const state = filters[filter].state;
  const rows = state ? project.threads.filter(thread => thread.state === state) : project.threads;
  const levelStart = LEVEL_THRESHOLDS[project.level - 1];
  const nextLevel = LEVEL_THRESHOLDS[project.level];
  const levelProgress = nextLevel ? Math.round(100 * Math.max(0, Math.min(1, (project.missions - levelStart) / (nextLevel - levelStart)))) : 100;
  const newMission = () => store.set({ selection: { kind: 'mission', projectId: project.id } });
  const vscodeHref = vscodeFolderHref(project.path);
  const truncation = truncationLabel(project.threads.length, project.totalUnsettledThreads);

  async function openFolder() {
    if (opening) return;
    setOpening(true);
    const result = await post('/api/projects/open-folder', { projectId: project.id });
    setOpening(false);
    if (!result.ok) toast(result.error, 'erro');
  }

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = draft?.trim();
    if (!title || renaming.current) return;
    renaming.current = true;
    setSaving(true);
    setRenameError('');
    const result = await post('/api/projects/rename', { projectId: project.id, title });
    renaming.current = false;
    setSaving(false);
    if (!result.ok) setRenameError(result.error);
    else {
      setDraft(null);
      if (!isDemo()) toast('Projeto renomeado.');
    }
  }

  async function dismiss(ids: string[]) {
    if (pending.current) return;
    pending.current = true;
    setProgress({ done: 0, total: ids.length });
    let done = 0;
    for (const threadId of ids) {
      const result = await post('/api/dismiss', { threadId });
      if (!result.ok) { toast(result.error, 'erro'); break; }
      setProgress({ done: ++done, total: ids.length });
    }
    pending.current = false;
    setProgress(null);
    if (!isDemo() && done) toast(done === 1 ? '1 missão dispensada.' : `${done} missões dispensadas.`);
  }

  return (
    <aside className="panel side-panel project-panel" aria-labelledby="project-title">
      <header className="panel-heading">
        <h2 id="project-title"><i className="faction-dot" data-faction={project.color} />{project.title}</h2>
        <div className="project-actions">
          <button type="button" className="btn-ghost" aria-label="Renomear projeto" title="Renomear projeto" disabled={draft !== null}
            onClick={() => { setDraft(project.title); setRenameError(''); }}>✎</button>
          <button type="button" className="btn-ghost" aria-label="Focar prédio no mapa" title="Focar prédio no mapa" disabled={project.slot === null}
            onClick={() => showProjectOnMap(project.id)}>⌖</button>
          <button type="button" className="secondary" aria-label="Fechar" onClick={() => store.set({ selection: null })}>×</button>
        </div>
      </header>
      {draft !== null && <form className="project-rename" onSubmit={rename} aria-busy={saving}>
        <label>Novo nome <input autoFocus value={draft} onChange={event => setDraft(event.target.value)} maxLength={80} required /></label>
        <div className="project-actions">
          <button type="submit" disabled={saving || !draft.trim()}>{saving ? 'Salvando…' : 'Salvar'}</button>
          <button type="button" className="secondary" disabled={saving} onClick={() => setDraft(null)}>Cancelar</button>
        </div>
        {renameError && <p className="mission-error" role="alert">{renameError}</p>}
      </form>}
      <RepoHealthBar health={health} />
      {project.path && <div className="repo-actions">
        {vscodeHref && <a className="repo-action" href={vscodeHref}>Abrir no VS Code</a>}
        <button type="button" className="btn-secondary" disabled={opening} onClick={() => void openFolder()}>Abrir pasta</button>
      </div>}
      {project.path && <div className="project-path"><code>{project.path}</code>
        <button type="button" className="btn-ghost" onClick={() => copy(project.path, 'Caminho copiado.')}>Copiar caminho</button>
      </div>}
      <div className="project-level">
        <div><strong>Nível {project.level}</strong><span>{project.missions} missões no total</span></div>
        <div className="mana-bar" role="meter" aria-label="Progresso para o próximo nível" aria-valuemin={0} aria-valuemax={100} aria-valuenow={levelProgress}>
          <span style={{ width: `${levelProgress}%` }} />
        </div>
        <small>{nextLevel ? `Faltam ${nextLevel - project.missions} missões para o nível ${project.level + 1}` : 'Nível máximo'}</small>
      </div>
      <div className="project-tabs" aria-label="Seções do projeto">
        <button className="btn-secondary" type="button" aria-pressed={tab === 'missions'} onClick={() => setTab('missions')}>Missões</button>
        <button className="btn-secondary" type="button" aria-pressed={tab === 'docs'} onClick={() => setTab('docs')}>Docs &amp; Tarefas</button>
        <button className="btn-secondary" type="button" aria-pressed={tab === 'github'} onClick={() => setTab('github')}>GitHub</button>
      </div>
      {tab === 'docs' ? <DocsScroll key={project.id} project={project} /> : tab === 'github' ? <GithubScroll key={project.id} project={project} /> : <>
      <div className="project-missions-heading"><h3>Missões abertas</h3>
        {!!project.threads.length && <button type="button" onClick={newMission}>+ Nova missão</button>}
      </div>
      {!!project.threads.length && <div className="project-filters" role="group" aria-label="Filtrar missões">
        {filters.map((item, index) => <button type="button" key={item.label} className="btn-secondary" aria-pressed={index === filter}
          onClick={() => setFilter(index)}>{item.label} <span className="hud-badge">{item.state
            ? project.threads.filter(thread => thread.state === item.state).length : project.threads.length}</span></button>)}
      </div>}
      {finished.length >= 2 && <button type="button" className="btn-ghost" disabled={progress !== null}
        onClick={() => setConfirm(finished.map(thread => thread.id))}>Dispensar concluídas ({finished.length})</button>}
      {progress && <div className="project-progress" role="status">
        Dispensando missões: {progress.done} de {progress.total}
        <div className="mana-bar" aria-hidden="true"><span style={{ width: `${progress.done / progress.total * 100}%` }} /></div>
      </div>}
      {!project.threads.length ? <div className="project-empty"><p>Nenhuma missão aberta neste projeto. O que vamos fazer primeiro?</p>
        <button type="button" onClick={newMission}>Criar primeira missão</button>
      </div> : !rows.length ? <p className="project-empty">Nenhuma missão neste filtro.</p> : <ul className="thread-list">
        {rows.map(thread => <li key={thread.id} className="project-thread">
          <button type="button" className="btn-ghost thread-row" title={splitAllowed ? 'Shift+Clique abre ao lado' : undefined}
            onClick={(event) => event.shiftKey && splitAllowed ? openHeroBeside(thread.id) : store.set({ selection: { kind: 'hero', id: thread.id } })}>
            <strong>{thread.title}</strong>
            <span className="project-thread-status"><i className="project-state-dot" data-state={thread.state} />
              {stateLabels[thread.state]}{thread.updatedAt && <> · <time dateTime={thread.updatedAt}>{relativeTime(thread.updatedAt)}</time></>}
            </span>
          </button>
          {thread.activityLabel && <p>{thread.activityLabel}</p>}
          <div className="board-badges">
            {thread.model && <span className="board-tag"><span aria-hidden="true">◇ </span>{thread.model}{thread.reasoningLevel && ` · ${thread.reasoningLevel}`}</span>}
            {(thread.branch || thread.isWorktree) && <span className="board-tag" title={thread.isWorktree ? 'Ramo isolado' : 'Ramo'}>
              <span aria-hidden="true">⑂ </span>{thread.branch || 'Ramo isolado'}
            </span>}
            {thread.pullRequests.flatMap(pr => {
              const href = safeExternalHref(pr.url, ['http:', 'https:']);
              return href ? [<a className="board-tag" key={pr.url} href={href} target="_blank" rel="noreferrer" title={pr.title}>
                PR{pr.number !== null && ` #${pr.number}`} ↗</a>] : [];
            })}
            {thread.subagentCount > 0 && <span className="board-tag">+{thread.subagentCount} {thread.subagentCount === 1 ? 'ajudante' : 'ajudantes'}</span>}
          </div>
          {splitAllowed && <button type="button" className="btn-ghost thread-side" aria-label={`Abrir ao lado: ${thread.title}`}
            title="Abrir ao lado (Shift+Clique)" onClick={() => openHeroBeside(thread.id)}>⊞</button>}
          {dismissable.has(thread.state) && <button type="button" className="btn-ghost thread-dismiss" aria-label={`Dispensar: ${thread.title}`}
            disabled={progress !== null} onClick={() => void dismiss([thread.id])}>Dispensar</button>}
        </li>)}
      </ul>}
      {truncation && <div className="project-truncation">
        {truncation}
        <button type="button" className="btn-ghost" onClick={() => store.set({ selection: null, viewMode: 'board' })}>Abrir Quadro</button>
      </div>}
      <ProjectScripts projectId={project.id} />
      </>}
      <ConfirmDialog open={confirm !== null} title="Dispensar missões concluídas?"
        text={`As ${confirm?.length ?? 0} missões selecionadas sairão do mapa. As conversas continuam no T3 Code.`}
        confirmLabel="Dispensar" onCancel={() => setConfirm(null)} onConfirm={() => {
          if (confirm) void dismiss(confirm);
          setConfirm(null);
        }} />
    </aside>
  );
}
