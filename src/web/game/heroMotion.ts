import type { Activity, HeroState, HeroView, Role } from '../../shared/types';
import type { RaceAnim } from '../../shared/races';

export type MotionInput = Pick<HeroView, 'role' | 'state' | 'activity'>;
export type MotionPhase = 'enter' | 'post' | 'drag' | 'exit';
export type MotionMode = 'full' | 'reduced' | 'suspended';
export type PoseId = 'walk' | 'rest' | 'attention' | 'complete' | 'fault' | 'halt' |
  'brief' | 'dispatch' | 'study' | 'craft' | 'console' | 'verify' | 'inspect' | 'mark' | 'survey' | 'plot';
export type PropId = 'order' | 'bench' | 'lens' | 'compass';
export type MotionBeat = {
  ms: number; body: RaceAnim; frame: number; prop?: PropId;
  propFrame?: 0 | 1 | 2; flipLocal?: boolean;
};

const STATE_POSES = {
  ocioso: 'rest', esperando_voce: 'attention', concluido: 'complete',
  falhou: 'fault', interrompido: 'halt',
} satisfies Record<Exclude<HeroState, 'trabalhando'>, PoseId>;

const WORK_POSES = {
  lider: {
    pensando: 'brief', editando: 'brief', comando: 'brief', testando: 'brief',
    lendo: 'brief', pesquisando: 'brief', delegando: 'dispatch', nenhuma: 'rest',
  },
  implementador: {
    pensando: 'study', editando: 'craft', comando: 'console', testando: 'verify',
    lendo: 'study', pesquisando: 'study', delegando: 'study', nenhuma: 'rest',
  },
  revisor: {
    pensando: 'inspect', editando: 'mark', comando: 'inspect', testando: 'mark',
    lendo: 'inspect', pesquisando: 'inspect', delegando: 'inspect', nenhuma: 'rest',
  },
  batedor: {
    pensando: 'survey', editando: 'plot', comando: 'survey', testando: 'survey',
    lendo: 'plot', pesquisando: 'survey', delegando: 'survey', nenhuma: 'rest',
  },
} satisfies Record<Role, Record<Activity, PoseId>>;

export function resolveHeroPose({ role, state, activity }: MotionInput, phase: MotionPhase): PoseId {
  if (phase === 'enter' || phase === 'exit') return 'walk';
  if (phase === 'drag') return 'rest';
  return state === 'trabalhando' ? WORK_POSES[role][activity] : STATE_POSES[state];
}

type Sequence = {
  beats: readonly MotionBeat[];
  fixed: MotionBeat;
  totalMs: number;
};

function sequence(fixedIndex: number, ...beats: [MotionBeat, ...MotionBeat[]]): Sequence {
  for (const beat of beats) Object.freeze(beat);
  return { beats, fixed: beats[fixedIndex], totalMs: beats.reduce((sum, beat) => sum + beat.ms, 0) };
}

function withProp(prop: PropId) {
  return (body: RaceAnim, frame: number, ms: number, propFrame: 0 | 1 | 2, flipLocal?: true): MotionBeat =>
    flipLocal ? { body, frame, ms, prop, propFrame, flipLocal } : { body, frame, ms, prop, propFrame };
}

const order = withProp('order');
const bench = withProp('bench');
const lens = withProp('lens');
const compass = withProp('compass');

// The first argument selects the fixed sample for reduced and suspended motion.
const POSES = {
  walk: sequence(0, { body: 'walk', frame: 0, ms: 1000 }),
  rest: sequence(0, { body: 'idle', frame: 0, ms: 920 }, { body: 'idle', frame: 6, ms: 280 }),
  attention: sequence(0, { body: 'idle', frame: 0, ms: 1000 }),
  complete: sequence(0, { body: 'idle', frame: 6, ms: 1000 }),
  fault: sequence(0, { body: 'idle', frame: 0, ms: 1000 }),
  halt: sequence(0, { body: 'idle', frame: 0, ms: 1000 }),
  brief: sequence(1,
    order('idle', 0, 400, 0), order('cast', 1, 160, 1), order('cast', 2, 280, 1),
    order('cast', 1, 120, 1), order('idle', 0, 700, 0)),
  dispatch: sequence(2,
    order('idle', 0, 120, 0), order('cast', 1, 130, 1), order('cast', 3, 160, 2),
    order('cast', 5, 200, 2), order('cast', 2, 180, 1), order('idle', 0, 260, 0)),
  study: sequence(0,
    bench('work', 0, 500, 0), bench('work', 1, 180, 0), bench('work', 0, 720, 0)),
  craft: sequence(1,
    bench('work', 0, 230, 0), bench('work', 1, 105, 1), bench('work', 2, 90, 2),
    bench('work', 1, 145, 1), bench('work', 2, 90, 2), bench('work', 0, 400, 0)),
  console: sequence(4,
    bench('work', 0, 250, 0), bench('work', 1, 75, 1), bench('work', 0, 85, 0),
    bench('work', 1, 75, 1), bench('work', 0, 85, 2), bench('work', 0, 520, 0)),
  verify: sequence(2,
    bench('work', 0, 320, 0), bench('work', 2, 125, 1), bench('work', 0, 720, 2), bench('work', 0, 400, 0)),
  inspect: sequence(1,
    lens('idle', 0, 220, 0), lens('cast', 1, 190, 1), lens('cast', 2, 280, 2),
    lens('cast', 1, 480, 1), lens('idle', 0, 380, 0)),
  mark: sequence(2,
    lens('idle', 0, 270, 0), lens('cast', 1, 220, 1), lens('cast', 2, 140, 2),
    lens('cast', 1, 560, 1), lens('idle', 0, 430, 0)),
  survey: sequence(1,
    compass('idle', 0, 300, 0), compass('walk', 0, 340, 1), compass('idle', 0, 250, 0),
    compass('walk', 0, 400, 2, true), compass('idle', 0, 440, 0)),
  plot: sequence(2,
    compass('idle', 0, 220, 0), compass('cast', 1, 220, 1), compass('cast', 2, 140, 2),
    compass('cast', 1, 380, 1), compass('idle', 0, 480, 0)),
} satisfies Record<PoseId, Sequence>;

export function motionBeat(pose: PoseId, elapsedMs: number, seed: number, mode: MotionMode): MotionBeat {
  const { beats, fixed, totalMs } = POSES[pose];
  if (mode !== 'full') return fixed;
  if (beats.length === 1) return beats[0];

  const t = Number.isFinite(elapsedMs) && elapsedMs >= 0 ? elapsedMs : 0;
  const safeSeed = seed >>> 0;
  let offset: number;
  if (pose === 'dispatch') {
    offset = t;
  } else if (pose === 'rest') {
    offset = (t + safeSeed % 1200) % totalMs;
  } else {
    const delay = safeSeed % 180;
    if (t < delay) return beats[0];
    offset = (t - delay) % totalMs;
  }

  for (const beat of beats) {
    if (offset < beat.ms) return beat;
    offset -= beat.ms;
  }
  return beats[beats.length - 1]; // Dispatch holds its last beat after the sequence ends.
}

export function motionSeed(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}
