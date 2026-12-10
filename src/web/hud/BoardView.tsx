import { useEffect, useRef, useState } from 'react';
import { faceUrl, raceOf } from '../../shared/races';
import { pullRequestLinks } from '../../shared/urls';
import type { HeroState, HeroView, ProjectView, WorldState } from '../../shared/types';
import { isDemo, post } from '../api';
import { filterBoardHeroes } from '../filter';
import { store, toast, useAppSelector } from '../store';
import { ConfirmDialog } from './ConfirmDialog';
import { openHeroBeside, showHeroOnMap } from './navigation';
import { RepoHealthBar } from './RepoHealthBar';
import { useSplitAllowed } from './useSplitAllowed';

const columns: { key: string; title: string; states: HeroState[] }[] = [
  { key: 'waiting', title: 'Precisam de você', states: ['esperando_voce'] },
  { key: 'running', title: 'Em campo', states: ['trabalhando'] },
  { key: 'done', title: 'Concluídas', states: ['concluido'] },
  { key: 'failed', title: 'Falharam / Paradas', states: ['falhou', 'interrompido', 'ocioso'] },
];
const canDismiss = (hero: HeroView) => hero.parentId === null && hero.canMessage
  && hero.state !== 'trabalhando' && hero.state !== 'esperando_voce';

function BoardCard({ hero, project, now, busy, onDismiss }: {
  hero: HeroView; project?: ProjectView; now: number; busy: boolean; onDismiss: () => void;
}) {
  const splitAllowed = useSplitAllowed();
  const mana = hero.mana;
  const usage = mana && mana.max > 0 ? Math.max(0, Math.min(100, mana.used / mana.max * 100)) : 0;
  const end = hero.state === 'trabalhando' || hero.state === 'esperando_voce' ? now : Date.parse(hero.updatedAt);
  const minutes = hero.startedAt ? Math.floor((end - Date.parse(hero.startedAt)) / 60_000) : NaN;
  const elapsed = Number.isFinite(minutes) ? (minutes > 0 ? `${minutes} min` : 'agora') : '';
  return <article className="board-card">
    <header>
      <img src={faceUrl(raceOf(hero.id), project?.color ?? 'Blue')} alt="" width={36} height={36} loading="lazy" />
      <h3 title={hero.title}>{hero.title}</h3>
    </header>
    <div className="board-badges">
      {project && <span className="board-tag"><i className="faction-dot" data-faction={project.color} />{project.title}</span>}
      {hero.model && <span className="board-tag"><span aria-hidden="true">◇</span> {hero.model}{hero.reasoningLevel && ` · ${hero.reasoningLevel}`}</span>}
      {(hero.branch || hero.isWorktree) && <span className="board-tag" title={hero.branch ?? undefined}>
        <span aria-hidden="true">⑂</span> {hero.isWorktree ? 'Ramo isolado' : 'Ramo'}{hero.branch && `: ${hero.branch}`}
      </span>}
      {pullRequestLinks(hero.pullRequests).map((pr) => <a className="board-tag" key={pr.url}
        href={pr.href} target="_blank" rel="noreferrer" title={pr.title}>PR{pr.number !== null && ` #${pr.number}`} ↗</a>)}
    </div>
    <p className="board-activity">{[[hero.label || 'Sem atividade', hero.detail].filter(Boolean).join(' '), elapsed].filter(Boolean).join(' · ')}</p>
    {mana && <div className="board-mana">
      <small>Contexto <b>{Math.round(usage)}%</b></small>
      <div className="mana-bar" role="meter" aria-label="Contexto" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(usage)}>
        <span data-tone={usage < 70 ? 'green' : usage <= 85 ? 'amber' : 'red'} style={{ width: `${usage}%` }} />
      </div>
    </div>}
    {hero.state === 'falhou' && hero.lastError && <p className="board-error" title={hero.lastError}>{hero.lastError}</p>}
    <footer>
      <button type="button" className="btn-secondary" title={splitAllowed ? 'Shift+Clique abre ao lado' : undefined}
        onClick={(event) => event.shiftKey && splitAllowed ? openHeroBeside(hero.id) : store.set({ selection: { kind: 'hero', id: hero.id } })}>Abrir conversa</button>
      {splitAllowed && <button type="button" className="btn-ghost" title="Abrir a conversa no painel do lado" onClick={() => openHeroBeside(hero.id)}>
        <span aria-hidden="true">⊞</span> Ao lado</button>}
      <button type="button" className="btn-ghost" onClick={() => showHeroOnMap(hero.id)}>Ver no mapa</button>
      {canDismiss(hero) && <button type="button" className="btn-ghost board-dismiss" disabled={busy} onClick={onDismiss}>Dispensar</button>}
    </footer>
  </article>;
}

export function BoardView({ world }: { world: WorldState }) {
  const [query, setQuery] = useState('');
  const [projectId, setProjectId] = useState('');
  const [now, setNow] = useState(Date.now);
  const [confirm, setConfirm] = useState<HeroView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const repoHealth = useAppSelector(state => state.repoHealth);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const projects = new Map(world.projects.map((project) => [project.id, project]));
  const selectedProject = projects.has(projectId) ? projectId : '';
  const heroes = filterBoardHeroes(world.allHeroes, new Map(world.projects.map(({ id, title }) => [id, title])), query, selectedProject);
  const completed = heroes.filter((hero) => hero.state === 'concluido' && canDismiss(hero));

  async function dismiss(items: HeroView[]) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setConfirm(null);
    let dismissed = 0;
    for (const { id: threadId } of items) {
      if (!store.get().world.allHeroes.some((hero) => hero.id === threadId && canDismiss(hero))) continue;
      const result = await post('/api/dismiss', { threadId });
      if (!result.ok) { toast(result.error, 'erro'); continue; }
      dismissed++;
      const { selection } = store.get();
      if (selection?.kind === 'hero' && selection.id === threadId) store.set({ selection: null });
    }
    if (dismissed && !isDemo()) toast(dismissed === 1 ? 'Missão dispensada.' : `${dismissed} missões dispensadas.`);
    pending.current = false;
    setBusy(false);
  }

  return <section className="board-view" aria-labelledby="board-title">
    <div className="board-toolbar">
      <div className="board-heading"><h2 id="board-title">Quadro de missões</h2><span>{heroes.length} {heroes.length === 1 ? 'missão' : 'missões'}</span></div>
      <label>Buscar missão<input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
        placeholder="Título, projeto, modelo ou ramo" /></label>
      <label>Projeto<select value={selectedProject} onChange={(event) => setProjectId(event.target.value)}>
        <option value="">Todos os projetos</option>
        {world.projects.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
      </select></label>
      {selectedProject && <RepoHealthBar health={repoHealth[selectedProject]} />}
      <button type="button" className="btn-secondary" aria-keyshortcuts="V" onClick={() => store.set({ viewMode: 'map' })}>Voltar ao Mapa <kbd>V</kbd></button>
    </div>
    <div className="board-columns">
      {columns.map(({ key, title, states }) => {
        const cards = heroes.filter((hero) => states.includes(hero.state));
        return <section className="board-column" data-column={key} key={key} aria-labelledby={`board-${key}`}>
          <header className="board-column-heading">
            <h3 id={`board-${key}`}>{title} <span className="hud-badge">{cards.length}</span></h3>
            {key === 'done' && completed.length > 0 && <button type="button" className="btn-ghost board-dismiss" disabled={busy}
              onClick={() => setConfirm(completed)}>Dispensar todas</button>}
          </header>
          {cards.length === 0 && <p className="board-empty">Nenhuma missão nesta coluna.</p>}
          {cards.map((hero) => <BoardCard hero={hero} project={projects.get(hero.projectId)} now={now} busy={busy}
            key={hero.id} onDismiss={() => setConfirm([hero])} />)}
        </section>;
      })}
    </div>
    <ConfirmDialog open={confirm !== null} title={confirm?.length === 1 ? 'Dispensar missão?' : 'Dispensar missões?'}
      text={confirm?.length === 1 ? `“${confirm[0].title}” sairá do quadro.` : `As ${confirm?.length ?? 0} missões concluídas exibidas sairão do quadro.`}
      confirmLabel="Dispensar" onCancel={() => setConfirm(null)} onConfirm={() => { if (confirm) void dismiss(confirm); }} />
  </section>;
}
