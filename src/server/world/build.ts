import { MAX_HEROES_PER_PROJECT } from '../../shared/layout';
import type { ArenaMatch, CampaignRun, HeroState, HeroView, T3Status, WorldState } from '../../shared/types';
import type { T3Projection, T3Shell } from '../t3/api';
import { ACTIVE_STATUSES, needsUser, selectHeroes } from './heroes';
import { buildProjects, type GuarnicaoConfig } from './projects';

export interface BuildInputs {
  shell: T3Shell; details: Map<string, T3Projection>; config: GuarnicaoConfig;
  environmentId: string | null; now: Date; goldFloor?: number; campaigns?: CampaignRun[];
  arenas?: ArenaMatch[];
}

// Prioridade no excesso de heróis de um prédio: quem precisa de você, quem trabalha e quem falhou vêm antes dos demais.
const priority: Partial<Record<HeroState, number>> = { esperando_voce: 0, trabalhando: 1, falhou: 2 };
const OTHER_PRIORITY = 3;
const timeOf = (hero: HeroView) => { const time = Date.parse(hero.updatedAt); return Number.isFinite(time) ? time : 0; };

export function buildWorld({ shell, details, config, environmentId, now, goldFloor = 0, campaigns = [], arenas = [] }: BuildInputs): WorldState {
  const eligible = selectHeroes({ threads: shell.threads, details, now });
  const projects = buildProjects(shell, eligible, config);
  const visible = new Set(projects.filter(project => project.slot !== null).map(project => project.id));
  const counts = new Map<string, number>();
  const ordered = [...eligible].sort((a, b) => (priority[a.state] ?? OTHER_PRIORITY) - (priority[b.state] ?? OTHER_PRIORITY)
    || timeOf(b) - timeOf(a) || a.id.localeCompare(b.id));
  const heroes = ordered.filter(hero => {
    if (!visible.has(hero.projectId)) return false;
    const count = counts.get(hero.projectId) ?? 0;
    if (count >= MAX_HEROES_PER_PROJECT) return false;
    counts.set(hero.projectId, count + 1);
    return true;
  });
  const today = now.toDateString();
  const goldToday = shell.threads.filter(thread => thread.lineage.parentThreadId === null
    && thread.status === 'completed' && thread.latestRunCompletedAt !== null
    && new Date(thread.latestRunCompletedAt).toDateString() === today).length;
  const needsYou = ordered.filter(hero => hero.state === 'esperando_voce').length;
  return {
    t3: { status: 'ok', message: '', environmentId }, generatedAt: now.toISOString(), projects, heroes, allHeroes: ordered, campaigns, arenas,
    stats: {
      goldToday: Math.max(goldToday, goldFloor), running: ordered.filter(hero => hero.state === 'trabalhando').length,
      needsYou, failed: ordered.filter(hero => hero.state === 'falhou').length,
      hiddenNeedsYou: needsYou - heroes.filter(hero => hero.state === 'esperando_voce').length,
    },
  };
}

const messages: Record<T3Status, string> = {
  ok: '',
  offline: 'O T3 Code está fechado. Abra o T3 Code.',
  sem_permissao: 'O CodeCraft não conseguiu permissão de leitura no T3 Code.',
  incompativel: 'O T3 Code foi atualizado e mudou de formato. O CodeCraft precisa de ajuste.',
  iniciando: 'Conectando ao T3 Code…',
};

export function emptyWorld(status: T3Status, message: string, now: Date): WorldState {
  return {
    t3: { status, message: message || messages[status], environmentId: null }, generatedAt: now.toISOString(),
    projects: [], heroes: [], allHeroes: [], stats: { goldToday: 0, running: 0, needsYou: 0, failed: 0, hiddenNeedsYou: 0 },
  };
}

export function activeThreadIds(shell: T3Shell): string[] {
  return shell.threads.filter(thread => needsUser(thread) || ACTIVE_STATUSES.has(thread.status))
    .sort((a, b) => Number(needsUser(b)) - Number(needsUser(a)) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 16).map(thread => thread.id);
}
