import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RACE_LABEL, raceOf } from '../../shared/races';
import type { Role } from '../../shared/types';
import type { AppState } from '../store';

const roles: Record<Role, string> = { lider: 'Líder', implementador: 'Implementador', revisor: 'Revisor', batedor: 'Batedor' };
function shortNumber(n: number): string {
  const format = (value: number) => value.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  return n >= 1_000_000 ? `${format(n / 1_000_000)}M` : n >= 1_000 ? `${format(n / 1_000)}k` : format(n);
}

export function HeroTooltip({ hover, project }: { hover: NonNullable<AppState['hoveredHero']>; project: string }) {
  const { hero, x, y } = hover;
  const card = useRef<HTMLElement>(null);
  const [now, setNow] = useState(Date.now);
  const active = hero.state === 'trabalhando' || hero.state === 'esperando_voce';
  // O texto mostra minutos: o relógio só corre com a missão ativa e não precisa bater a cada segundo.
  useEffect(() => {
    if (!hero.startedAt || !active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [hero.startedAt, active]);
  useLayoutEffect(() => {
    const node = card.current!;
    const place = () => {
      const { width, height } = node.getBoundingClientRect();
      const clamp = (n: number, max: number) => Math.max(8, Math.min(n, max - 8));
      node.style.left = `${clamp(x + 16, window.innerWidth - width)}px`;
      node.style.top = `${clamp(y - height - 12 >= 8 ? y - height - 12 : y + 16, window.innerHeight - height)}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    window.addEventListener('resize', place);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); };
  }, [x, y]);

  const model = hero.reasoningLevel ? `${hero.model} (${hero.reasoningLevel})` : hero.model;
  // O tempo só corre enquanto a missão está ativa; depois fica parado no último registro (igual ao Quadro).
  const end = active ? now : Date.parse(hero.updatedAt);
  const minutes = hero.startedAt ? Math.max(0, Math.floor((end - Date.parse(hero.startedAt)) / 60_000)) : NaN;
  const elapsed = Number.isFinite(minutes) ? (minutes > 0 ? `há ${minutes} min` : 'agora') : '';
  const mana = hero.mana;
  const usage = mana && mana.max > 0 ? Math.max(0, Math.min(1, mana.used / mana.max)) : 0;
  return (
    <aside ref={card} className="hero-tooltip" role="tooltip">
      <strong>{hero.title}</strong>
      <div className="hero-tooltip-meta">{[project, roles[hero.role], RACE_LABEL[raceOf(hero.id)], model].filter(Boolean).join(' · ')}</div>
      <div>{[[hero.label, hero.detail].filter(Boolean).join(' '), elapsed].filter(Boolean).join(' · ')}</div>
      {(hero.branch || hero.isWorktree || hero.pullRequests.length > 0) && <div className="hero-tooltip-badges">
        {(hero.branch || hero.isWorktree) && <span>{hero.isWorktree ? 'Ramo isolado' : 'Ramo'}{hero.branch && `: ${hero.branch}`}</span>}
        {hero.pullRequests.map((pr) => <span key={pr.url}>PR{pr.number === null ? '' : ` #${pr.number}`} · {pr.title}</span>)}
      </div>}
      {mana && <div className="hero-tooltip-memory">
        {mana.max > 0 ? <>
          <span>Contexto: {shortNumber(mana.used)} / {shortNumber(mana.max)} · {Math.round(usage * 100)}%</span>
          <div className="mana-bar" role="meter" aria-label="Contexto" aria-valuenow={Math.round(usage * 100)}>
            <span data-tone={usage < 0.7 ? 'green' : usage <= 0.85 ? 'amber' : 'red'} style={{ width: `${usage * 100}%` }} />
          </div>
        </> : <span>Tokens no turno: {shortNumber(mana.used)}</span>}
      </div>}
      <footer>Clique para abrir a conversa</footer>
    </aside>
  );
}
