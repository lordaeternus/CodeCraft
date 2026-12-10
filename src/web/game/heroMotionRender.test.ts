import { describe, expect, it, vi } from 'vitest';
import { RACE_SHAPE, raceKey } from '../../shared/races';
import type { HeroView } from '../../shared/types';
import { motionBeat, motionSeed, type MotionBeat } from './heroMotion';
import { HeroMotionClock, HeroMotionRender, isPointOnScreen, pickDispatchFlipLeft, resolveMotionMode } from './heroMotionRender';

const story = {
  role: 'lider', state: 'trabalhando', activity: 'delegando', detail: 'Plano', updatedAt: '2026-12-01', mana: null,
} satisfies Pick<HeroView, 'role' | 'state' | 'activity' | 'detail' | 'updatedAt' | 'mana'>;
const ponder = { ...story, activity: 'pensando' } as const;
const id = 'hero-1';
const seed = motionSeed(id);

describe('resolveMotionMode', () => {
  it('gives non-map views and hidden tabs precedence over reduced motion', () => {
    expect(resolveMotionMode('board', false, false)).toBe('suspended');
    expect(resolveMotionMode('arena', false, true)).toBe('suspended');
    expect(resolveMotionMode('map', true, false)).toBe('suspended');
    expect(resolveMotionMode('map', true, true)).toBe('suspended');
    expect(resolveMotionMode('map', false, true)).toBe('reduced');
    expect(resolveMotionMode('map', false, false)).toBe('full');
  });
});

describe('isPointOnScreen', () => {
  const view = { x: 200, y: 300, width: 400, height: 500 };

  it('treats the camera as uninitialized if the view is missing or either dimension is not positive', () => {
    const point = { x: -1000, y: -1000 };
    expect(isPointOnScreen(point, undefined)).toBe(true);
    expect(isPointOnScreen(point, { ...view, width: 0 })).toBe(true);
    expect(isPointOnScreen(point, { ...view, height: 0 })).toBe(true);
    expect(isPointOnScreen(point, { ...view, height: -1 })).toBe(true);
  });

  it('includes the edges of the camera margin on both axes', () => {
    expect(isPointOnScreen({ x: 300, y: 400 }, view)).toBe(true);
    expect(isPointOnScreen({ x: 80, y: 180 }, view)).toBe(true);
    expect(isPointOnScreen({ x: 720, y: 920 }, view)).toBe(true);
    for (const point of [{ x: 79, y: 180 }, { x: 721, y: 920 }, { x: 80, y: 179 }, { x: 720, y: 921 }]) {
      expect(isPointOnScreen(point, view, 120)).toBe(false);
    }
  });
});

const leader = { id: 'leader', projectId: 'p', x: 0, y: 0 };
const candidate = (x: number, y: number, changes: Partial<HeroView> = {}, atPost = true) => ({
  x, y, atPost, view: { id: 'child', projectId: 'p', parentId: leader.id, state: 'trabalhando' as const, ...changes },
});

describe('pickDispatchFlipLeft', () => {
  it('uses distance on both axes, then lexicographic id (not iteration order)', () => {
    expect(pickDispatchFlipLeft(leader, [candidate(-1, 20), candidate(8, 6, { state: 'esperando_voce' })])).toBe(false);
    const right = candidate(3, 4, { id: 'z' });
    const left = candidate(-4, -3, { id: 'a' });
    expect(pickDispatchFlipLeft(leader, [right, left])).toBe(true);
    expect(pickDispatchFlipLeft(leader, [left, right])).toBe(true);
  });

  it('ignores children missing from the snapshot, away from their post, or inactive', () => {
    const invalid = [
      { ...candidate(-1, 0), view: undefined }, candidate(-1, 0, {}, false),
      candidate(-1, 0, { projectId: 'other' }), candidate(-1, 0, { parentId: 'other' }),
      ...(['concluido', 'falhou', 'ocioso', 'interrompido'] as const).map(state => candidate(-1, 0, { state })),
    ];
    expect(pickDispatchFlipLeft(leader, invalid)).toBeUndefined();
    expect(pickDispatchFlipLeft(leader, [...invalid, candidate(20, 0)])).toBe(false);
    expect(pickDispatchFlipLeft(leader, [candidate(0, 1), candidate(-2, 0)])).toBeUndefined();
  });
});

describe('HeroMotionClock', () => {
  it.each(['reduced', 'suspended'] as const)('consumes dispatch in %s without replay, until a new episode', (mode) => {
    const clock = new HeroMotionClock(id, story);
    expect(clock.sample(100, mode)).toMatchObject({ body: 'cast', frame: 3, propFrame: 2 });
    expect(clock.sample(230)).toMatchObject({ body: 'idle', frame: 0, propFrame: 0 });
    clock.update(ponder);
    clock.sample(250);
    clock.update(story);
    expect(clock.sample(270)).toMatchObject({ body: 'idle', frame: 0, propFrame: 0 });
    expect(clock.sample(390)).toMatchObject({ body: 'cast', frame: 1, propFrame: 1 });
    expect(clock.sample(400, mode)).toMatchObject({ body: 'cast', frame: 3, propFrame: 2 });
    expect(clock.sample(401)).toMatchObject({ body: 'idle', frame: 0, propFrame: 0 });
  });

  it('opens once for a visible initial dispatch and holds the final frame', () => {
    const clock = new HeroMotionClock(id, story);
    clock.sample(100);
    expect(clock.sample(220)).toMatchObject({ body: 'cast', frame: 1 });
    const refresh = { ...story, detail: 'novo detalhe' };
    clock.update(refresh);
    expect(clock.sample(2000)).toMatchObject({ body: 'idle', frame: 0, propFrame: 0 });
    expect(clock.sample(4000)).toMatchObject({ body: 'idle', frame: 0, propFrame: 0 });
  });

  it('stops the local track without advancing through paused time', () => {
    const clock = new HeroMotionClock(id, story);
    clock.sample(100);
    clock.setPaused(200, true);
    expect(clock.sample(800)).toMatchObject({ body: 'idle', frame: 0 });
    clock.setPaused(1000, false);
    expect(clock.sample(1020)).toMatchObject({ body: 'cast', frame: 1 });
  });
  it('preserves the cycle when only snapshot metadata or an equivalent activity changes', () => {
    const clock = new HeroMotionClock(id, ponder);
    expect(clock.sample(2000)).toBe(motionBeat('brief', 0, seed, 'full'));
    const refresh = { ...ponder, activity: 'lendo' as const, detail: 'README.md', updatedAt: '2026-12-02', mana: { used: 10, max: 20 } };
    clock.update(refresh);
    // At this elapsed time, the first cast beat exists only if the id supplies the expected delay.
    expect(clock.sample(2000 + 400 + seed % 180 - 1).frame).toBe(0);
    expect(clock.sample(2000 + 400 + seed % 180).frame).toBe(1);
  });

  it('restarts A when B was sampled between two A episodes', () => {
    const clock = new HeroMotionClock(id, story);
    expect(clock.sample(100).body).toBe('idle');
    expect(clock.sample(350).frame).toBe(3);
    clock.update(ponder);
    expect(clock.sample(800)).toBe(motionBeat('brief', 0, seed, 'full'));
    clock.update(story);
    expect(clock.sample(1000)).toBe(motionBeat('dispatch', 0, seed, 'full'));
    expect(clock.sample(1120).frame).toBe(1);
  });

  it('only samples the last input before a tick, without restarting the current episode', () => {
    const clock = new HeroMotionClock(id, story);
    clock.sample(100);
    clock.update(ponder);
    clock.update(story);
    expect(clock.sample(350).frame).toBe(3);
    clock.update(ponder);
    clock.update({ ...story, role: 'batedor', activity: 'editando' });
    const beat = clock.sample(400);
    expect(beat).toBe(motionBeat('plot', 0, seed, 'full'));
    expect(beat.prop).toBe('compass');
  });

  it('restarts when the role changes while the pose stays the same', () => {
    const elapsed = (920 - (seed % 1200) + 1200) % 1200;
    const clock = new HeroMotionClock(id, { ...story, state: 'ocioso' });
    const initial = clock.sample(0);
    const next = initial.frame === 0 ? elapsed : 1200 - seed % 1200;
    expect(clock.sample(next)).not.toBe(initial);
    clock.update({ ...story, role: 'batedor', state: 'ocioso' });
    expect(clock.sample(next + 1)).toBe(initial);
  });
});

const race = 'dwarf';
const faction = 'Blue';
const idle = raceKey(race, faction, 'idle');
const walk = raceKey(race, faction, 'walk');
const cast = raceKey(race, faction, 'cast');
const prop = 'hero_prop_compass';
const beat: MotionBeat = { ms: 340, body: 'cast', frame: 2, prop: 'compass', propFrame: 1 };

function fakeImage(x: number, y: number, key: string, frame: string) {
  return {
    x, y, key, frame, visible: true, flipX: false, depth: 0,
    setTexture: vi.fn(function (this: { key: string; frame: string }, key: string, frame: string) { this.key = key; this.frame = frame; }),
    setFrame: vi.fn(function (this: { frame: string }, frame: string) { this.frame = frame; }),
    setVisible(visible: boolean) { this.visible = visible; },
    setFlipX(flipX: boolean) { this.flipX = flipX; },
    setPosition(x: number, y: number) { this.x = x; this.y = y; },
    setDepth(depth: number) { this.depth = depth; },
    setOrigin: vi.fn().mockReturnThis(),
    destroy: vi.fn(),
  };
}

function setup() {
  const sheets = new Map<string, string[]>([[idle, ['0', '6']], [cast, ['1', '2']], [prop, ['0', '1', '2']]]);
  const images: ReturnType<typeof fakeImage>[] = [];
  const sprite = { ...fakeImage(100, 200, idle, '0'), play: vi.fn(), anims: { stop: vi.fn() } };
  const scene = {
    textures: {
      exists: vi.fn((key: string) => sheets.has(key)),
      get: vi.fn((key: string) => sheets.has(key)
        ? { key, has: (frame: string) => sheets.get(key)!.includes(frame) }
        : { key: '__MISSING', has: () => true }),
    },
    anims: { get: vi.fn((key: string) => key === walk ? { frames: [{ textureFrame: 0 }, { textureFrame: 1 }] } : undefined) },
    add: {
      image: vi.fn((x: number, y: number, key: string, frame: string) => {
        const image = { ...fakeImage(x, y, key, frame), scene };
        images.push(image);
        return image;
      }),
    },
  };
  type Args = ConstructorParameters<typeof HeroMotionRender>;
  const render = new HeroMotionRender(scene as unknown as Args[0], sprite as unknown as Args[1], race, faction);
  return { render, sprite, scene, sheets, images };
}

describe('HeroMotionRender', () => {
  it('does not reapply textures or frames for identical beats, and uses setFrame within a sheet', () => {
    const { render, sprite, scene, images } = setup();
    expect(scene.add.image).not.toHaveBeenCalled();
    render.apply(beat, false);
    expect(scene.add.image).toHaveBeenCalledExactlyOnceWith(100, 200, prop, '1');
    expect(images[0].setOrigin).toHaveBeenCalledExactlyOnceWith(0.5, 0.5);
    render.apply({ ...beat }, true);
    expect(sprite.setTexture).toHaveBeenCalledExactlyOnceWith(cast, '2');
    expect(sprite.setFrame).not.toHaveBeenCalled();
    expect(images[0].setTexture).not.toHaveBeenCalled();
    expect(images[0].setFrame).not.toHaveBeenCalled();

    const next = { ...beat, frame: 1, propFrame: 2 } as const;
    render.apply(next, true);
    render.apply(next, true);
    expect(scene.add.image).toHaveBeenCalledTimes(1);
    expect(sprite.setTexture).toHaveBeenCalledTimes(1);
    expect(sprite.setFrame).toHaveBeenCalledExactlyOnceWith('1');
    expect(images[0].setTexture).not.toHaveBeenCalled();
    expect(images[0].setFrame).toHaveBeenCalledExactlyOnceWith('2');
  });

  it('keeps the body and hides or reuses the prop when its sheet or frame is unavailable', () => {
    const { render, sprite, sheets, images, scene } = setup();
    const missing = { ...beat, prop: 'lens' } as const;
    render.apply(missing, false);
    expect(images).toHaveLength(0);
    render.apply(beat, false);
    render.apply(missing, false);
    expect(images[0].visible).toBe(false);
    expect(sprite.key).toBe(cast);
    expect(sprite.frame).toBe('2');

    render.apply(beat, false);
    render.apply({ ...beat, propFrame: undefined }, false);
    expect(images[0].visible).toBe(false);
    render.apply(beat, false);
    sheets.set(prop, ['0']);
    render.apply(beat, false);
    expect(images[0].visible).toBe(false);
    expect(sprite.setTexture).toHaveBeenCalledTimes(1);

    sheets.set('hero_prop_lens', ['1']);
    render.apply(missing, false);
    expect(scene.add.image).toHaveBeenCalledTimes(1);
    expect(images[0].setTexture).toHaveBeenCalledExactlyOnceWith('hero_prop_lens', '1');
    expect(images[0].visible).toBe(true);
  });

  it('falls back to idle:0 of the same race and faction without displaying a prop', () => {
    const { render, sprite, images } = setup();
    render.apply(beat, false);
    render.apply({ ...beat, frame: 99 }, false);
    expect(sprite.setTexture).toHaveBeenLastCalledWith(idle, '0');
    expect(images[0].visible).toBe(false);
    render.apply({ ...beat, body: 'work' }, false);
    expect(sprite.setTexture).toHaveBeenCalledTimes(2);
    expect(images[0].visible).toBe(false);
  });

  it('ignores __MISSING even when its frame check succeeds, keeping the last valid body without idle:0', () => {
    const { render, sprite, sheets, images, scene } = setup();
    render.apply(beat, false);
    sheets.set(idle, ['6']);
    scene.textures.get.mockReturnValueOnce({ key: '__MISSING', has: () => true });
    render.invalidate();
    render.apply(beat, false);
    expect(sprite.setTexture).toHaveBeenCalledTimes(1);
    expect(sprite.key).toBe(cast);
    expect(sprite.frame).toBe('2');
    expect(sprite.visible).toBe(true);
    expect(images[0].visible).toBe(false);
  });

  it('hides an unrenderable initial body until a valid one is applied', () => {
    const { render, sprite, sheets, images } = setup();
    sheets.delete(idle);
    render.apply({ ...beat, frame: 99 }, false);
    expect(sprite.visible).toBe(false);
    expect(sprite.setTexture).not.toHaveBeenCalled();
    expect(images).toHaveLength(0);
    render.apply(beat, false);
    expect(sprite.visible).toBe(true);
    expect(images[0].visible).toBe(true);
  });

  it('validates walk before playing and uses idle if the sheet or an animation frame is missing', () => {
    const { render, sprite, sheets, images, scene } = setup();
    render.apply(beat, false);
    render.startWalk(true);
    expect(scene.anims.get).not.toHaveBeenCalled();
    expect(sprite.play).not.toHaveBeenCalled();
    expect(sprite.flipX).toBe(true);
    expect(sprite.setTexture).toHaveBeenLastCalledWith(idle, '0');
    expect(images[0].visible).toBe(false);

    sheets.set(walk, ['0']);
    render.startWalk(false);
    expect(sprite.play).not.toHaveBeenCalled();
    expect(sprite.setTexture).toHaveBeenLastCalledWith(idle, '0');
    sheets.set(walk, ['0', '1']);
    render.startWalk(false);
    expect(sprite.play).toHaveBeenCalledExactlyOnceWith(walk);
  });

  it('mirrors the prop and follows the scaled feet anchor only while visible', () => {
    const { render, sprite, images } = setup();
    const { sx, sy } = RACE_SHAPE[race];
    render.apply(beat, false);
    const image = images[0];
    expect(image).toMatchObject({ x: 100 + 17 * sx, y: 200 - 51 * sy, depth: 200.25, flipX: false });
    render.apply(beat, true);
    expect(sprite.flipX).toBe(true);
    expect(image).toMatchObject({ x: 100 - 17 * sx, flipX: true });
    render.apply({ ...beat, flipLocal: true }, true);
    expect(sprite.flipX).toBe(false);
    expect(image).toMatchObject({ x: 100 + 17 * sx, flipX: false });

    render.follow(130, 220, false);
    expect(image).toMatchObject({ x: 130 - 17 * sx, y: 220 - 51 * sy, depth: 220.25, flipX: true });
    render.hideProp();
    render.follow(160, 260, true);
    expect(image).toMatchObject({ x: 130 - 17 * sx, y: 220 - 51 * sy, depth: 220.25, flipX: true, visible: false });
    expect(sprite).toMatchObject({ x: 100, y: 200, flipX: false });
  });

  it('invalidates both sentinels and destroys only the prop, safely when called twice', () => {
    const { render, sprite, scene, images } = setup();
    render.destroy();
    render.apply(beat, false);
    render.invalidate();
    render.apply(beat, false);
    expect(sprite.setTexture).toHaveBeenCalledTimes(2);
    expect(images[0].setTexture).toHaveBeenCalledExactlyOnceWith(prop, '1');
    expect(scene.add.image).toHaveBeenCalledTimes(1);
    render.destroy();
    render.destroy();
    expect(images[0].destroy).toHaveBeenCalledTimes(1);
    expect(sprite.destroy).not.toHaveBeenCalled();
  });
});
