import { levelForMissions, MAX_HEROES_PER_PROJECT, SLOT_COLORS, SLOTS } from '../shared/layout';
import type { Activity, HeroState, HeroView, Role, ThreadRow, WorldState } from '../shared/types';
import { demoWorld } from './demo';

const cast = [
  ['motion-leader', 'lider'],
  ['motion-maker', 'implementador'],
  ['motion-reviewer', 'revisor'],
  ['motion-scout', 'batedor'],
] as const satisfies readonly [string, Role][];

const script = [
  ['pensando', 'editando', 'lendo', 'pesquisando'],
  ['delegando', 'nenhuma', 'lendo', 'pesquisando'],
  ['pensando', 'comando', 'testando', 'lendo'],
  ['pensando', 'testando', 'lendo', 'pesquisando'],
  ['esperando_voce', 'editando', 'lendo', 'pesquisando'],
  ['pensando', 'concluido', 'lendo', 'pesquisando'],
  ['pensando', 'editando', 'falhou', 'pesquisando'],
  ['pensando', 'editando', 'lendo', 'interrompido'],
] as const satisfies readonly (readonly (Activity | HeroState)[])[];

const work = {
  pensando: ['Pensando', 'Planejar os próximos passos'],
  editando: ['Editando', 'src/login.tsx'],
  comando: ['Rodando comando', 'npm run build'],
  testando: ['Testando', 'npm test'],
  lendo: ['Lendo', 'docs/entrega.md'],
  pesquisando: ['Pesquisando', 'Comparar alternativas'],
  delegando: ['Delegando', 'Distribuir tarefas'],
  nenhuma: ['Trabalhando', ''],
} satisfies Record<Activity, [string, string]>;
const outcomes = {
  esperando_voce: ['! Precisa de você', 'Aguardando sua confirmação'],
  concluido: ['Concluído', 'Tarefa concluída'],
  falhou: ['Falhou', 'A revisão encontrou um erro'],
  interrompido: ['Interrompido', 'Tarefa interrompida'],
  ocioso: ['Ocioso', 'Sem atividade no momento'],
} satisfies Record<Exclude<HeroState, 'trabalhando'>, [string, string]>;
const rotation = ['pensando', 'editando', 'comando', 'testando', 'lendo', 'pesquisando', 'delegando', 'nenhuma'] as const;

function counts(heroes: HeroView[]) {
  return {
    running: heroes.filter(hero => hero.state === 'trabalhando').length,
    needsYou: heroes.filter(hero => hero.state === 'esperando_voce').length,
    failed: heroes.filter(hero => hero.state === 'falhou').length,
  };
}

export function demoHeroMotionWorld(step: number, stress = false): WorldState {
  const base = demoWorld(0);
  const phase = ((step % 8) + 8) % 8;
  const makeHero = (slot: number, id: string, roleIndex: number, parentId: string | null,
    cue: Activity | Exclude<HeroState, 'trabalhando'>): HeroView => {
    const state = cue in work ? 'trabalhando' : cue as keyof typeof outcomes;
    const activity = state === 'trabalhando' ? cue as Activity : 'nenhuma';
    const [label, detail] = state === 'trabalhando' ? work[activity] : outcomes[state];
    return {
      ...base.heroes[roleIndex], id, projectId: `demo-p${slot}`, parentId, role: cast[roleIndex][1],
      state, activity, label, detail, startedAt: base.generatedAt, updatedAt: base.generatedAt,
      pullRequests: [], lastError: state === 'falhou' ? detail : null,
    };
  };

  const projectCount = stress ? SLOTS.length : base.projects.length;
  const heroes: HeroView[] = [];
  const projects = Array.from({ length: projectCount }, (_, slot) => {
    const project = base.projects[slot] ?? {
      ...base.projects[0], id: `demo-p${slot}`, slot, color: SLOT_COLORS[slot],
      title: `Pátio de teste ${slot + 1}`, path: `C:\\ProjetosExemplo\\demo-patio-${slot + 1}`,
      level: levelForMissions(1), scripts: [],
    };
    const projectHeroes = stress
      ? Array.from({ length: MAX_HEROES_PER_PROJECT }, (_, ordinal) => {
        const rootId = `motion-stress-${slot}-0`;
        return makeHero(slot, `motion-stress-${slot}-${ordinal}`, ordinal === 0 ? 0 : (ordinal - 1) % 3 + 1,
          ordinal === 0 ? null : rootId,
          phase === 4 && ordinal === MAX_HEROES_PER_PROJECT - 1 ? 'ocioso' : rotation[(phase + ordinal) % rotation.length]);
      })
      : slot === 0 ? cast.map(([id], index) => makeHero(slot, id, index,
        index === 1 ? cast[0][0] : null, script[phase][index])) : [];
    heroes.push(...projectHeroes);
    const threads: ThreadRow[] = projectHeroes.filter(hero => hero.parentId === null).map(hero => ({
      ...hero,
      activityLabel: [hero.label, hero.detail].filter(Boolean).join(' '),
      subagentCount: projectHeroes.filter(child => child.parentId === hero.id).length,
    }));
    return {
      ...project, ...counts(projectHeroes), threads, missions: threads.length,
      overflowHeroes: 0, totalUnsettledThreads: threads.length,
    };
  });
  return {
    ...base, projects, heroes, allHeroes: heroes, campaigns: [], arenas: [],
    stats: { ...counts(heroes), goldToday: 0, hiddenNeedsYou: 0 },
  };
}
