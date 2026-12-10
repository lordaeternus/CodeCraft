import { expect, it, vi } from 'vitest';
import { MAX_HEROES_PER_PROJECT, SLOT_COLORS, SLOTS } from '../shared/layout';
import type { HeroView, WorldState } from '../shared/types';
import * as demo from './demo';
import { demoHeroMotionWorld } from './demoHeroMotion';

function counts(heroes: HeroView[]) {
  return {
    running: heroes.filter(hero => hero.state === 'trabalhando').length,
    needsYou: heroes.filter(hero => hero.state === 'esperando_voce').length,
    failed: heroes.filter(hero => hero.state === 'falhou').length,
  };
}

function expectIntegrity(world: WorldState, base: WorldState) {
  const { heroes, allHeroes, projects } = world;
  const byId = new Map(heroes.map(hero => [hero.id, hero]));
  expect(byId.size).toBe(heroes.length);
  const identities = (list: HeroView[]) => list.map(({ id, state }) => ({ id, state }));
  expect(identities(allHeroes)).toEqual(identities(heroes));
  expect(world.campaigns).toEqual([]);
  expect(world.arenas).toEqual([]);
  expect(world.generatedAt).toBe(base.generatedAt);
  expect(world.stats).toEqual({ ...counts(heroes), goldToday: 0, hiddenNeedsYou: 0 });
  for (const hero of heroes) {
    expect(projects.some(project => project.id === hero.projectId)).toBe(true);
    if (hero.parentId !== null) expect(byId.get(hero.parentId)?.projectId).toBe(hero.projectId);
    expect(hero.startedAt).toBe(base.generatedAt);
    expect(hero.updatedAt).toBe(base.generatedAt);
    expect(hero.label).not.toBe('');
  }
  const baseThreadIds = new Set(base.projects.flatMap(project => project.threads.map(thread => thread.id)));
  for (const project of projects) {
    const occupants = heroes.filter(hero => hero.projectId === project.id);
    const roots = occupants.filter(hero => hero.parentId === null);
    expect(project).toMatchObject({
      ...counts(occupants), missions: roots.length, totalUnsettledThreads: roots.length, overflowHeroes: 0,
    });
    expect(project.threads.map(thread => thread.id)).toEqual(roots.map(hero => hero.id));
    for (const [index, thread] of project.threads.entries()) {
      const root = roots[index];
      expect(baseThreadIds.has(thread.id)).toBe(false);
      expect(thread).toMatchObject({
        state: root.state, updatedAt: root.updatedAt,
        activityLabel: [root.label, root.detail].filter(Boolean).join(' '),
        subagentCount: occupants.filter(hero => hero.parentId === root.id).length,
      });
    }
  }
}

it('demoHeroMotionWorld é determinístico e íntegro', () => {
  const base = demo.demoWorld(0);
  const original = structuredClone(base);
  const mold = vi.spyOn(demo, 'demoWorld').mockReturnValue(base);
  const now = vi.spyOn(Date, 'now');
  try {
    for (const stress of [false, true]) {
      const offset = now.mock.calls.length;
      const first = demoHeroMotionWorld(4, stress);
      const second = demoHeroMotionWorld(4, stress);
      expect(now.mock.calls.length).toBe(offset);
      expect(first).toEqual(second);
      expectIntegrity(first, base);
    }
    expect(base).toEqual(original);
  } finally {
    now.mockRestore();
    mold.mockRestore();
  }
});

it('segue o roteiro normal de oito passos sem trocar a ordem, os papéis ou os vínculos', () => {
  const base = demo.demoWorld(0);
  const expected = [
    ['pensando', 'editando', 'lendo', 'pesquisando'],
    ['delegando', 'nenhuma', 'lendo', 'pesquisando'],
    ['pensando', 'comando', 'testando', 'lendo'],
    ['pensando', 'testando', 'lendo', 'pesquisando'],
    ['esperando_voce', 'editando', 'lendo', 'pesquisando'],
    ['pensando', 'concluido', 'lendo', 'pesquisando'],
    ['pensando', 'editando', 'falhou', 'pesquisando'],
    ['pensando', 'editando', 'lendo', 'interrompido'],
  ];
  const cast = [
    ['motion-leader', 'lider', null],
    ['motion-maker', 'implementador', 'motion-leader'],
    ['motion-reviewer', 'revisor', null],
    ['motion-scout', 'batedor', null],
  ];
  const buildings = (world: WorldState) => world.projects.map(({ id, title, slot, color, level }) => ({ id, title, slot, color, level }));
  for (const [step, cues] of expected.entries()) {
    const world = demoHeroMotionWorld(step);
    expect(buildings(world)).toHaveLength(9);
    expect(buildings(world)).toEqual(buildings(base));
    expect(world.heroes.map(({ id, role, parentId }) => [id, role, parentId])).toEqual(cast);
    expect(world.heroes.every(hero => hero.projectId === 'demo-p0')).toBe(true);
    expect(world.heroes.map(({ state, activity }) => [state, activity])).toEqual(cues.map(cue =>
      ['esperando_voce', 'concluido', 'falhou', 'interrompido'].includes(cue) ? [cue, 'nenhuma'] : ['trabalhando', cue]));
    expectIntegrity(world, base);
  }
  expect(demoHeroMotionWorld(8)).toEqual(demoHeroMotionWorld(0));
  expect(demoHeroMotionWorld(-1)).toEqual(demoHeroMotionWorld(7));
});

it('ocupa as 156 vagas do stress, gira atividades e deixa apenas o último de cada pátio ocioso no passo 4', () => {
  const base = demo.demoWorld(0);
  const first = demoHeroMotionWorld(0, true);
  const identities = (world: WorldState) => world.heroes.map(({ id, parentId, role, projectId }) => [id, parentId, role, projectId]);
  expect(first.projects).toHaveLength(13);
  expect(first.heroes).toHaveLength(156);
  expect(first.projects.map(project => project.slot)).toEqual(SLOTS.map((_, slot) => slot));
  for (const [slot, project] of first.projects.entries()) {
    const rootId = `motion-stress-${slot}-0`;
    expect(project.id).toBe(`demo-p${slot}`);
    expect(project.color).toBe(SLOT_COLORS[slot]);
    if (slot >= base.projects.length) expect(project).toMatchObject({
      title: `Pátio de teste ${slot + 1}`, path: `C:\\ProjetosExemplo\\demo-patio-${slot + 1}`, scripts: [],
    });
    const roles = ['implementador', 'revisor', 'batedor'];
    expect(identities(first).filter(([, , , projectId]) => projectId === project.id)).toEqual(
      Array.from({ length: MAX_HEROES_PER_PROJECT }, (_, ordinal) => [
        `motion-stress-${slot}-${ordinal}`, ordinal === 0 ? null : rootId,
        ordinal === 0 ? 'lider' : roles[(ordinal - 1) % 3], project.id,
      ]),
    );
  }
  let previousActivities: string[] = [];
  for (let step = 0; step < 8; step++) {
    const world = demoHeroMotionWorld(step, true);
    expect(identities(world)).toEqual(identities(first));
    const idle = world.heroes.filter(hero => hero.state !== 'trabalhando');
    expect(idle.map(({ id, state, activity }) => [id, state, activity])).toEqual(step === 4
      ? SLOTS.map((_, slot) => [`motion-stress-${slot}-11`, 'ocioso', 'nenhuma']) : []);
    const activities = world.heroes.map(hero => hero.activity);
    if (step > 0) expect(activities).not.toEqual(previousActivities);
    previousActivities = activities;
    expectIntegrity(world, base);
  }
  expect(demoHeroMotionWorld(-4, true)).toEqual(demoHeroMotionWorld(4, true));
});
