import { describe, expect, it } from 'vitest';
import type { Activity, HeroState, Role } from '../../shared/types';
import type { RaceAnim } from '../../shared/races';
import { motionBeat, motionSeed, resolveHeroPose } from './heroMotion';
import type { MotionBeat, MotionPhase, PoseId } from './heroMotion';

const activities = [
  'pensando', 'editando', 'comando', 'testando', 'lendo', 'pesquisando', 'delegando', 'nenhuma',
] as const satisfies readonly Activity[];
const working = [
  ['lider', ['brief', 'brief', 'brief', 'brief', 'brief', 'brief', 'dispatch', 'rest']],
  ['implementador', ['study', 'craft', 'console', 'verify', 'study', 'study', 'study', 'rest']],
  ['revisor', ['inspect', 'mark', 'inspect', 'mark', 'inspect', 'inspect', 'inspect', 'rest']],
  ['batedor', ['survey', 'plot', 'survey', 'survey', 'plot', 'survey', 'survey', 'rest']],
] as const satisfies readonly (readonly [Role, readonly PoseId[]])[];
const nonWorking = [
  ['ocioso', 'rest'], ['esperando_voce', 'attention'], ['concluido', 'complete'],
  ['falhou', 'fault'], ['interrompido', 'halt'],
] as const satisfies readonly (readonly [Exclude<HeroState, 'trabalhando'>, PoseId])[];

function expectNoProp(beat: MotionBeat) {
  expect(beat).not.toHaveProperty('prop');
  expect(beat).not.toHaveProperty('propFrame');
}

describe('resolveHeroPose', () => {
  it.each(working.flatMap(([role, poses]) =>
    activities.map((activity, index) => ({ role, activity, pose: poses[index] })),
  ))('$role/$activity → $pose', ({ role, activity, pose }) => {
    expect(resolveHeroPose({ role, activity, state: 'trabalhando' }, 'post')).toBe(pose);
  });

  it.each(working.flatMap(([role]) => nonWorking.flatMap(([state, pose]) =>
    (['editando', 'delegando'] as const).map((activity) => ({ role, state, activity, pose })),
  )))('$role/$state ignora $activity → $pose', ({ role, state, activity, pose }) => {
    const actual = resolveHeroPose({ role, state, activity }, 'post');
    expect(actual).toBe(pose);
    expectNoProp(motionBeat(actual, 0, 0, 'full'));
  });

  it.each([
    ['enter', 'walk'], ['exit', 'walk'], ['drag', 'rest'],
  ] as const satisfies readonly (readonly [MotionPhase, PoseId])[])('%s → %s', (phase, pose) => {
    expect(resolveHeroPose({ role: 'lider', state: 'trabalhando', activity: 'delegando' }, phase)).toBe(pose);
    expect(resolveHeroPose({ role: 'revisor', state: 'falhou', activity: 'editando' }, phase)).toBe(pose);
  });
});

const durations = {
  walk: [1000], rest: [920, 280], attention: [1000], complete: [1000], fault: [1000], halt: [1000],
  brief: [400, 160, 280, 120, 700], dispatch: [120, 130, 160, 200, 180, 260],
  study: [500, 180, 720], craft: [230, 105, 90, 145, 90, 400], console: [250, 75, 85, 75, 85, 520],
  verify: [320, 125, 720, 400], inspect: [220, 190, 280, 480, 380], mark: [270, 220, 140, 560, 430],
  survey: [300, 340, 250, 400, 440], plot: [220, 220, 140, 380, 480],
} satisfies Record<PoseId, readonly number[]>;
const maxFrame = { idle: 11, walk: 8, work: 8, cast: 9 } satisfies Record<RaceAnim, number>;

function expectValidBeat(beat: MotionBeat) {
  expect(beat.ms).toBeGreaterThan(0);
  expect(Number.isInteger(beat.frame)).toBe(true);
  expect(beat.frame).toBeGreaterThanOrEqual(0);
  expect(beat.frame).toBeLessThanOrEqual(maxFrame[beat.body]);
  if (beat.prop === undefined) expectNoProp(beat);
  else expect([0, 1, 2]).toContain(beat.propFrame);
  if (beat.body === 'work') expect([3, 4, 5, 6]).not.toContain(beat.frame);
}

describe('motionBeat', () => {
  it.each([[229, 0], [230, 1], [335, 2], [1060, 0]])('craft em %i ms dá work:%i', (time, frame) => {
    expect(motionBeat('craft', time, 0, 'full')).toMatchObject({ body: 'work', frame });
  });

  it('dispatch mantém o último quadro sem repetir e não usa atraso por seed', () => {
    expect(motionBeat('dispatch', 120, 179, 'full')).toMatchObject({ body: 'cast', frame: 1, propFrame: 1 });
    const tail = motionBeat('dispatch', 1049, 0, 'full');
    expect(tail).toMatchObject({ body: 'idle', frame: 0, prop: 'order', propFrame: 0 });
    for (const time of [1050, 1999, 4000]) expect(motionBeat('dispatch', time, 0, 'full')).toEqual(tail);
  });

  it('survey inverte apenas o quadro da segunda olhada', () => {
    expect(motionBeat('survey', 900, 0, 'full')).toMatchObject({
      body: 'walk', frame: 0, prop: 'compass', propFrame: 2, flipLocal: true,
    });
    expect(motionBeat('survey', 300, 0, 'full').flipLocal).toBeUndefined();
  });

  it.each(['reduced', 'suspended'] as const)('craft mantém quadro fixo em %s', (mode) => {
    for (const time of [0, 20000]) {
      expect(motionBeat('craft', time, 179, mode)).toMatchObject({
        body: 'work', frame: 1, prop: 'bench', propFrame: 1,
      });
    }
  });

  it('aguarda o atraso de trabalho sem pular a preparação', () => {
    const seed = 359; // 179 ms de atraso
    const first = motionBeat('craft', 0, 0, 'full');
    for (const time of [0, 178, 179, 408, 1239]) expect(motionBeat('craft', time, seed, 'full')).toEqual(first);
    expect(motionBeat('craft', 409, seed, 'full')).toMatchObject({ body: 'work', frame: 1 });
  });

  it('dessincroniza rest e volta a i0 ao completar o ciclo', () => {
    expect(motionBeat('rest', 0, 0, 'full')).toMatchObject({ body: 'idle', frame: 0 });
    expect(motionBeat('rest', 0, 2120, 'full')).toMatchObject({ body: 'idle', frame: 6 });
    expect(motionBeat('rest', 280, 2120, 'full')).toMatchObject({ body: 'idle', frame: 0 });
  });

  describe.each(Object.keys(durations) as PoseId[])('%s', (pose) => {
    it('normaliza tempos inválidos para zero', () => {
      for (const mode of ['full', 'reduced', 'suspended'] as const) {
        const first = motionBeat(pose, 0, 1019, mode);
        for (const time of [-10, NaN, Infinity, -Infinity]) {
          expect(motionBeat(pose, time, 1019, mode)).toEqual(first);
        }
      }
    });

    it('respeita a duração e os limites de todos os quadros', () => {
      let start = 0;
      for (const ms of durations[pose]) {
        const beat = motionBeat(pose, start, 0, 'full');
        expect(beat.ms).toBe(ms);
        expectValidBeat(beat);
        expect(motionBeat(pose, start + ms - 0.5, 0, 'full')).toEqual(beat);
        start += ms;
      }
      const fixed = motionBeat(pose, 0, 0, 'reduced');
      expectValidBeat(fixed);
      expect(motionBeat(pose, 20000, 1019, 'reduced')).toEqual(fixed);
      expect(motionBeat(pose, 20000, 1019, 'suspended')).toEqual(fixed);
    });
  });
});

it('motionSeed gera FNV-1a determinístico e distribui atrasos', () => {
  const seed = motionSeed('x');
  expect(seed).toBe(0xfd0c5087);
  expect(seed).toBeGreaterThanOrEqual(0);
  expect(motionSeed('x')).toBe(seed);
  const delays = new Set(Array.from({ length: 20 }, (_, index) => motionSeed(`hero-${index}`) % 180));
  expect(delays.size).toBeGreaterThan(1);
});
