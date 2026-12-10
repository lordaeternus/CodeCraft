import { faceUrl, raceOf } from '../../shared/races';
import { cameraBus } from '../game/cameraBus';
import { store, type AppState } from '../store';
import { dockTitle } from './hudLogic';
import { openHeroBeside } from './navigation';
import { useSplitAllowed } from './useSplitAllowed';

type HeroDockProps = Pick<AppState, 'world' | 'selection' | 'dockCollapsed'>;

export function HeroDock({ world, selection, dockCollapsed }: HeroDockProps) {
  const splitAllowed = useSplitAllowed();
  if (!world.allHeroes.length) return null;
  const projects = new Map(world.projects.map(({ id, title }) => [id, title]));
  const colors = new Map(world.projects.map(({ id, color }) => [id, color]));
  return (
    <section className="hero-dock" aria-label="Heróis do CodeCraft">
      <div className="dock-heading">
        <h2>Heróis do CodeCraft</h2>
        <button type="button" className="btn-ghost" aria-expanded={!dockCollapsed} aria-controls="hero-dock-list"
          onClick={() => store.set({ dockCollapsed: !dockCollapsed })}>{dockCollapsed ? 'Expandir' : 'Recolher'}</button>
        <button type="button" className="btn-secondary" onClick={() => store.set({ viewMode: 'board' })}>Ver todos ({world.allHeroes.length})</button>
      </div>
      <ul id="hero-dock-list" className="dock-list" hidden={dockCollapsed}>
        {world.allHeroes.slice(0, 10).map((hero) => {
          const subtitle = [projects.get(hero.projectId), hero.label || 'Sem atividade'].filter(Boolean).join(' · ');
          return <li key={hero.id} data-side={splitAllowed || undefined}>
            <button type="button" className="dock-card" data-state={hero.state} title={`${hero.title} — ${subtitle}`}
              aria-label={`${hero.title} — ${subtitle}`} aria-pressed={selection?.kind === 'hero' && selection.id === hero.id}
              onClick={(event) => {
                if (event.shiftKey) { openHeroBeside(hero.id); return; }
                store.set({ selection: { kind: 'hero', id: hero.id } });
                cameraBus.focusHero(hero.id);
              }}>
              <img src={faceUrl(raceOf(hero.id), colors.get(hero.projectId) ?? 'Blue')} alt="" width={28} height={28} />
              <span><strong>{dockTitle(hero.title)}</strong><small>{subtitle}</small></span>
            </button>
            {splitAllowed && <button type="button" className="dock-side" aria-label={`Abrir ao lado: ${hero.title}`} title="Abrir ao lado (Shift+Clique)"
              onClick={() => openHeroBeside(hero.id)}>⊞</button>}
          </li>;
        })}
      </ul>
    </section>
  );
}
