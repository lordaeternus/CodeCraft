import { useRef } from 'react';
import { cameraBus } from '../game/cameraBus';
import { store, type AppState, type FeedEvent } from '../store';
import { showHeroOnMap, showProjectOnMap } from './navigation';
import { useManualPopover } from './useManualPopover';

const timeFormat = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
const eventLabels: Record<FeedEvent['kind'], string> = { ouro: 'Conclusão', alerta: 'Pendência', falha: 'Falha', info: 'Evento' };

export function ActivityFeed({ events, world }: Pick<AppState, 'events' | 'world'>) {
  const popover = useRef<HTMLElement>(null);
  const projects = new Map(world.projects.map((project) => [project.id, project.title]));
  const heroes = new Set(world.allHeroes.map(({ id }) => id));
  for (const { threads } of world.projects) for (const thread of threads) heroes.add(thread.id);
  const close = () => store.set({ feedOpen: false });

  useManualPopover(popover, 'more-toggle', close);

  return <aside id="activity-feed" className="panel activity-feed" ref={popover} popover="manual" aria-labelledby="activity-title">
    <header className="panel-heading">
      <div><h2 id="activity-title">Atividade da sessão</h2><p>Eventos mais recentes primeiro</p></div>
      <button type="button" className="btn-ghost" disabled={!events.length} onClick={() => store.set({ events: [] })}>Limpar</button>
    </header>
    {events.length === 0 ? <p className="feed-empty">Ainda não há eventos nesta sessão.</p> : <ol>
      {Array.from(events).reverse().map((event) => {
        const { heroId, projectId } = event;
        const hasHero = heroId && heroes.has(heroId);
        const onMap = heroId && world.allHeroes.some(({ id }) => id === heroId);
        const project = projectId && projects.get(projectId);
        const time = new Date(event.time);
        const content = <>
          <span className="feed-event-meta"><time dateTime={event.time}>{Number.isNaN(+time) ? '—' : timeFormat.format(time)}</time>
            <span>{eventLabels[event.kind]}{project && ` · ${project}`}</span></span>
          <strong>{event.text}</strong>
        </>;
        return <li key={event.id} data-kind={event.kind}>
          {hasHero || project ? <button type="button" className="btn-secondary" onClick={() => {
            close();
            if (hasHero) {
              showHeroOnMap(heroId, true);
              if (!onMap && projectId) cameraBus.focusProject(projectId);
            } else if (projectId) showProjectOnMap(projectId);
          }}>{content}</button> : <div className="feed-event-static">{content}</div>}
        </li>;
      })}
    </ol>}
  </aside>;
}
