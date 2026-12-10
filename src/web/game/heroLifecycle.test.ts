import { afterEach, describe, expect, it, vi } from 'vitest';
import { SLOTS, WORLD, YARD_SPOTS } from '../../shared/layout';
import type { HeroView, ProjectView } from '../../shared/types';
import type { Hero } from './Hero';
import { motionSeed, type MotionMode } from './heroMotion';
import { MapScene } from './MapScene';

vi.mock('phaser', () => {
  class Rectangle {
    height = 0;
    setTo(_x: number, _y: number, _width: number, height: number) { this.height = height; }
  }
  return { default: { Scene: class {}, Geom: { Rectangle }, Math: { Clamp: (n: number) => n } } };
});

const running: HeroView = {
  id: 'child', projectId: 'p', parentId: 'leader', role: 'implementador', state: 'trabalhando', activity: 'editando',
  title: 'Child', label: 'Editando', detail: '', provider: '', model: '', reasoningLevel: '', mana: null,
  canMessage: true, startedAt: null, updatedAt: '2026-12-07T12:00:00Z', branch: null, isWorktree: false,
  pullRequests: [], hasProposedPlan: false, lastError: null, usageLimitResetAt: null, pinned: false, unread: false,
  interactionMode: '',
};
const completed: HeroView = { ...running, state: 'concluido' };
const project: ProjectView = {
  id: 'p', title: 'P', path: '', slot: 0, color: 'Blue', level: 1, missions: 0, running: 0, needsYou: 0, failed: 0,
  overflowHeroes: 0, totalUnsettledThreads: 0, defaultModelLabel: '', scripts: [], threads: [],
};

class GameObject {
  scene?: MapScene;
  visible = true;
  active = true;
  flipX = false;
  depth = 0;
  height = 192;
  alpha = 1;
  frame = '';
  input = { cursor: '' };
  anims = {
    isPlaying: false, isPaused: false,
    stop: vi.fn(() => { this.anims.isPlaying = false; }),
    pause: vi.fn(() => { this.anims.isPlaying = false; this.anims.isPaused = true; }),
    resume: vi.fn(() => { this.anims.isPaused = false; this.anims.isPlaying = true; }),
  };
  text = '';
  style = { syncFont: vi.fn() };
  context = { measureText: (text: string) => ({ width: text.length * 8 }) };
  private events = new Map<string, (...args: never[]) => void>();

  constructor(scene: MapScene, public x = 0, public y = 0, public key = '') { this.scene = scene; }
  get width() { return this.context.measureText(this.text).width; }
  on(event: string, callback: (...args: never[]) => void) { this.events.set(event, callback); return this; }
  once = this.on;
  emit(event: string, ...args: unknown[]) { this.events.get(event)?.(...args as never[]); }
  setPosition(x: number, y: number) { this.x = x; this.y = y; return this; }
  setTexture(key: string, frame: string) { this.key = key; this.frame = frame; return this; }
  setFrame(frame: string) { this.frame = frame; return this; }
  setAlpha(alpha: number) { this.alpha = alpha; return this; }
  setDepth(depth: number) { this.depth = depth; return this; }
  setVisible(visible: boolean) { this.visible = visible; return this; }
  setFlipX(flipX: boolean) { this.flipX = flipX; return this; }
  setText(text: string) { this.text = text; return this; }
  play(animation: string | { key: string }) {
    this.key = typeof animation === 'string' ? animation : animation.key;
    this.anims.isPlaying = true;
    this.anims.isPaused = false;
    return this;
  }
  setOrigin = vi.fn().mockReturnThis();
  setScale = vi.fn().mockReturnThis();
  setInteractive = vi.fn().mockReturnThis();
  disableInteractive = vi.fn().mockReturnThis();
  setData = vi.fn().mockReturnThis();
  setColor = vi.fn().mockReturnThis();
  setStroke = vi.fn().mockReturnThis();
  setStrokeStyle = vi.fn().mockReturnThis();
  clear = vi.fn().mockReturnThis();
  fillStyle = vi.fn().mockReturnThis();
  lineStyle = vi.fn().mockReturnThis();
  fillRoundedRect = vi.fn().mockReturnThis();
  strokeRoundedRect = vi.fn().mockReturnThis();
  destroy = vi.fn(() => {
    this.scene = undefined;
    this.active = false;
    Reflect.deleteProperty(this, 'anims');
    Reflect.deleteProperty(this, 'input');
  });
}

type Tween = {
  targets: GameObject | GameObject[];
  x?: number; y?: number; duration: number; displayOriginY?: number;
  onComplete?: (tween: Tween) => void;
  remove: ReturnType<typeof vi.fn>;
};

afterEach(() => vi.unstubAllGlobals());

function setup(mode: MotionMode = 'full', freeze = false) {
  const save = vi.fn();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: save });
  vi.stubGlobal('location', { search: freeze ? '?freeze=1' : '' });
  const scene = new MapScene();
  const sprites: GameObject[] = [], texts: GameObject[] = [], flakes: GameObject[] = [], rings: GameObject[] = [];
  const props: GameObject[] = [], shadows: GameObject[] = [];
  const tweens: Tween[] = [];
  const time = { now: 0 };
  const view = { x: 0, y: 0, width: WORLD.width, height: WORLD.height };
  const readView = vi.fn(() => view);
  const cursor = vi.fn(), registry = new Map();
  const makeObject = vi.fn((x = 0, y = 0, key = '') => new GameObject(scene, x, y, key));
  const addTo = (list: GameObject[], x: number, y: number, key: string) => {
    const object = makeObject(x, y, key);
    list.push(object);
    return object;
  };
  const lines = new GameObject(scene);
  Object.assign(scene, {
    time, input: { manager: {}, setDefaultCursor: cursor }, registry,
    cameras: { main: { get worldView() { return readView(); } } },
    labelsDirty: false, linksDirty: false, links: lines, squadLines: lines, arenaLines: lines,
    add: {
      sprite: (x: number, y: number, key: string) => addTo(sprites, x, y, key),
      image: (x: number, y: number, key: string, frame = '') =>
        addTo(key.startsWith('hero_prop_') ? props : shadows, x, y, key).setFrame(frame),
      ellipse: (x: number, y: number) => addTo(rings, x, y, ''),
      text: (x: number, y: number, value: string) => addTo(texts, x, y, value).setText(value),
      rectangle: (x: number, y: number) => addTo(flakes, x, y, ''),
      graphics: () => makeObject(), container: (x: number, y: number) => makeObject(x, y),
    },
    tweens: { add: (config: Omit<Tween, 'remove'>) => {
      const tween = { ...config, remove: vi.fn() };
      tweens.push(tween);
      return tween;
    } },
    textures: { exists: () => true, get: (key: string) => ({ key, has: () => true }) },
    anims: { get: () => ({ frames: [{ textureFrame: 0 }] }) },
  });
  const internals = scene as unknown as {
    heroes: Map<string, Hero>; leaving: Set<Hero>;
    setMotionMode(mode: MotionMode): void;
    syncHeroes(views: HeroView[], projects: ProjectView[]): void;
    recomputeLabels(): void;
    labelsDirty: boolean; linksDirty: boolean;
  };
  internals.setMotionMode(mode);
  return {
    scene, sprites, rings, texts, flakes, props, shadows, tweens, time, cursor, registry, save,
    view, readView, makeObject, lines, internals,
    gold: () => texts.filter(({ text }) => text === '+1 ouro'),
    sync: (...views: HeroView[]) => internals.syncHeroes(views, [project]),
    syncProject: (view: HeroView, nextProject: ProjectView) => internals.syncHeroes([view], [nextProject]),
    mode: (next: MotionMode) => internals.setMotionMode(next),
    hero: (id = running.id) => internals.heroes.get(id),
    leaving: internals.leaving,
    tick: (now: number) => {
      time.now = now;
      internals.labelsDirty = internals.linksDirty = false;
      scene.update(now);
    },
  };
}

function completeTween(tween: Tween) {
  if (tween.targets instanceof GameObject && tween.x !== undefined && tween.y !== undefined) {
    tween.targets.setPosition(tween.x, tween.y);
  }
  tween.onComplete?.(tween);
}

function startDrag(sprite: GameObject) {
  sprite.emit('dragstart', { worldX: sprite.x, worldY: sprite.y });
  sprite.emit('drag', { worldX: sprite.x - 10, worldY: sprite.y + 10 });
}

describe('Hero lifecycle without Phaser runtime', () => {
  it('snaps arrival to its post once and invalidates a stale walk callback', () => {
    const f = setup();
    f.sync(running);
    const hero = f.hero()!;
    const [sprite] = f.sprites;
    const [walk] = f.tweens;
    const stop = sprite.anims.stop;
    expect(hero.atPost).toBe(false);
    expect(walk.duration).toBeCloseTo(Math.hypot(walk.x! - sprite.x, walk.y! - sprite.y) / 120 * 1000);
    hero.tick(0, 0);
    sprite.setPosition(sprite.x + 1, sprite.y + 1);
    hero.tick(16, 0);
    expect(f.sprites.some(({ key }) => key === 'fx_dust')).toBe(true);
    f.mode('reduced');
    expect(hero.atPost).toBe(true);
    expect(sprite).toMatchObject({ x: walk.x, y: walk.y });
    expect(walk.remove).toHaveBeenCalledTimes(1);
    expect(f.sprites.find(({ key }) => key === 'fx_dust')?.active).toBe(false);
    const stopsAtPost = stop.mock.calls.length;
    walk.onComplete?.(walk);
    f.mode('reduced');
    expect(stop).toHaveBeenCalledTimes(stopsAtPost);
    f.mode('full');
    expect(f.tweens).toHaveLength(1);
  });

  it.each(['walk', 'fade'] as const)('destroys an exiting hero once, interrupting its %s', (stage) => {
    const f = setup('full', true);
    f.sync(running);
    const hero = f.hero()!;
    f.sync();
    expect(f.leaving.has(hero)).toBe(true);
    const [walk] = f.tweens;
    if (stage === 'fade') {
      completeTween(walk);
      expect(f.tweens[1].duration).toBe(300);
    }
    const pending = f.tweens.at(-1)!;
    f.mode('reduced');
    expect(pending.remove).toHaveBeenCalledTimes(1);
    expect(f.leaving.size).toBe(0);
    const count = f.tweens.length;
    walk.onComplete?.(walk);
    pending.onComplete?.(pending);
    hero.destroy();
    expect(f.tweens).toHaveLength(count);
    expect(f.sprites[0].destroy).toHaveBeenCalledTimes(1);
  });

  it('invalidates the entering instance on slot or color replacement', () => {
    const f = setup();
    f.sync(running);
    const old = f.hero()!;
    const [oldWalk] = f.tweens;
    f.syncProject(running, { ...project, slot: 1, color: 'Red' });
    expect(f.hero()).not.toBe(old);
    expect(oldWalk.remove).toHaveBeenCalledOnce();
    oldWalk.onComplete?.(oldWalk);
    expect(old.atPost).toBe(false);
    expect(f.sprites[0].destroy).toHaveBeenCalledOnce();
    expect(f.hero()?.atPost).toBe(false);
  });

  it('does not enqueue a reduced-motion departure and tolerates already-destroyed sprites', () => {
    const f = setup('reduced');
    f.sync(running);
    const first = f.hero()!;
    f.sync();
    expect(first.active).toBe(false);
    expect(f.leaving.size).toBe(0);
    expect(f.tweens).toHaveLength(0);
    f.sync(running);
    const second = f.hero()!;
    const sprite = f.sprites.at(-1)!;
    sprite.destroy();
    expect(() => {
      second.update(completed);
      second.destroy();
      second.destroy();
      second.update(completed);
    }).not.toThrow();
    expect(sprite.destroy).toHaveBeenCalledTimes(1);
    expect(second.view.state).toBe('trabalhando');
  });

  it.each(['enter', 'drag', 'post'] as const)('dismisses a completed child during %s and lets work resume', (phase) => {
    const f = setup('full', phase !== 'enter');
    f.sync(running);
    const hero = f.hero()!;
    const [sprite] = f.sprites;
    const enter = f.tweens[0];
    if (phase === 'drag') startDrag(sprite);
    const x = sprite.x;
    f.sync(completed);
    f.sync({ ...completed });
    expect(f.hero()).toBeUndefined();
    expect(f.leaving.size).toBe(0);
    expect(sprite.destroy).toHaveBeenCalledTimes(1);
    expect(f.gold()).toHaveLength(1);
    expect(f.gold()[0]).toMatchObject({ x, active: true });
    expect(f.tweens.some(({ displayOriginY }) => displayOriginY !== undefined)).toBe(false);
    if (phase === 'enter') enter.onComplete?.(enter);
    if (phase === 'drag') {
      expect(hero.isDragging).toBe(false);
      expect(f.cursor).toHaveBeenLastCalledWith('default');
      expect(f.registry.get('wasDragging')).toBe(true);
      sprite.emit('dragend');
      expect(f.save).not.toHaveBeenCalled();
    }
    f.sync(running);
    expect(f.hero()).not.toBe(hero);
    expect(f.hero()?.active).toBe(true);
    expect(f.gold()[0].active).toBe(true);
    f.tick(1000);
    expect(f.gold()[0].active).toBe(false);
  });

  it('cancels drag on a regular leave and never saves its position', () => {
    const f = setup('full', true);
    f.sync(running);
    const hero = f.hero()!;
    const [sprite] = f.sprites;
    startDrag(sprite);
    f.sync();
    expect(hero.isDragging).toBe(false);
    expect(f.cursor).toHaveBeenLastCalledWith('default');
    sprite.emit('dragend');
    expect(f.save).not.toHaveBeenCalled();
    expect(f.leaving.has(hero)).toBe(true);
  });

  it('immediately renders the latest view when drag ends and saves only the completed drag', () => {
    const f = setup('reduced');
    f.sync(running);
    const [sprite] = f.sprites;
    expect(sprite.key).toMatch(/_work$/);
    startDrag(sprite);
    expect(sprite.key).toMatch(/_idle$/);
    f.sync({ ...running, state: 'falhou', label: 'Falhou' });
    expect(f.texts.some(({ text }) => text === 'Falhou')).toBe(true);
    f.sync({ ...running, role: 'revisor', activity: 'lendo' });
    sprite.emit('dragend');
    expect(sprite).toMatchObject({ frame: '1', flipX: true });
    expect(sprite.key).toMatch(/_cast$/);
    expect(f.save).toHaveBeenCalledTimes(1);
  });

  it('pins dispatch to the child side until the pose changes, including when the leader is arriving', () => {
    const f = setup();
    f.sync(running);
    completeTween(f.tweens[0]);
    const child = f.hero()!;
    const root: HeroView = { ...running, id: 'leader', role: 'lider', parentId: null, activity: 'delegando' };
    // The root's spot is straight ahead (habitual facing right); the child is on the left.
    const childSprite = f.sprites[0];
    childSprite.x = child.door.x - 100;
    f.sync(running, root);
    const rootSprite = f.sprites[1];
    const arrival = f.tweens.at(-1)!;
    childSprite.x = child.door.x + 100;
    completeTween(arrival);
    expect(rootSprite.flipX).toBe(true);
    f.sync(running, { ...root, detail: 'novo' });
    f.hero(root.id)!.tick(400, 0);
    expect(rootSprite.flipX).toBe(true);
    f.sync({ ...root, activity: 'pensando' });
    f.hero(root.id)!.tick(500, 0);
    expect(rootSprite.flipX).toBe(false);
  });

  it('drops a proposed dispatch side if the episode ends before arrival', () => {
    const f = setup();
    f.sync(running);
    completeTween(f.tweens[0]);
    const root: HeroView = { ...running, id: 'leader', role: 'lider', parentId: null, activity: 'pensando' };
    const child = f.hero()!;
    const childSprite = f.sprites[0];
    childSprite.x = child.door.x - 100;
    f.sync(running, root);
    const arrival = f.tweens.at(-1)!;
    f.sync(running, { ...root, activity: 'delegando' });
    f.sync(running, root);
    completeTween(arrival);
    expect(f.sprites[1].flipX).toBe(false);
  });

  it('uses the leader post position when arriving and resolves children spawned in the same snapshot', () => {
    // 1. Saved post of leader is to the right (+200) while child stands between door and post (+80):
    // from door (0), child (+80) is to the right, but from post (+200), child (+80) is to the LEFT (flipX = true).
    const f1 = setup('full', false);
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({ leader: { x: 200, y: 120 } }),
      setItem: vi.fn(),
    });
    f1.sync(running);
    completeTween(f1.tweens[0]);
    const childSprite = f1.sprites[0];
    childSprite.x = f1.hero()!.door.x + 80;
    const root: HeroView = { ...running, id: 'leader', role: 'lider', parentId: null, activity: 'delegando' };
    f1.sync(running, root);
    completeTween(f1.tweens.at(-1)!);
    expect(f1.sprites[1].flipX).toBe(true);

    // 2. In reduced/freeze mode, leader listed BEFORE child in the same initial snapshot still faces the child.
    const f2 = setup('reduced', true);
    f2.sync(root, running);
    // Spot 0 (leader) has dx=0, spot 1 (child) has dx=-102 (left of leader) => leader must face left (flipX = true).
    expect(f2.sprites[0].flipX).toBe(true);
  });

  it('does not advance the work track by hidden tab time or replay dispatch on reentry', () => {
    const f = setup('full', true);
    const root = { ...running, role: 'lider', parentId: null, activity: 'pensando' } as const;
    f.sync(root);
    f.tick(16);
    f.mode('suspended');
    f.mode('full');
    // The browser did not deliver any scene frames while hidden.
    f.tick(5600);
    expect(f.sprites[0]).toMatchObject({ frame: '0' });
    expect(f.sprites[0].key).toMatch(/_idle$/);
    f.mode('suspended');
    f.sync({ ...root, activity: 'delegando' });
    f.mode('full');
    f.tick(20_000);
    f.tick(20_120);
    expect(f.sprites[0].key).toMatch(/_idle$/);
    expect(f.sprites[0].frame).toBe('0');
  });

  it('uses a static selection ring in reduced motion and removes its pulse when suspended', () => {
    const f = setup('reduced');
    f.sync(running);
    f.hero()!.setSelected(true);
    expect(f.rings[0]).toMatchObject({ visible: true, alpha: 1 });
    expect(f.tweens).toHaveLength(0);
    f.mode('full');
    const [pulse] = f.tweens;
    expect(pulse.targets).toBe(f.rings[0]);
    f.mode('suspended');
    expect(pulse.remove).toHaveBeenCalledTimes(1);
    f.mode('reduced');
    expect(f.rings[0].visible).toBe(true);
    expect(f.tweens).toHaveLength(1);
  });
});

describe('Hero presentation outside the camera', () => {
  it.each(['full', 'reduced'] as const)('gates post frames and selection in %s without changing the plate', (mode) => {
    const f = setup(mode, true);
    f.sync(running);
    const hero = f.hero()!;
    const [sprite] = f.sprites;
    const [prop] = f.props;
    hero.setSelected(true);
    const pulse = f.tweens[0];
    f.tick(0);
    const spriteTexture = vi.spyOn(sprite, 'setTexture');
    const spriteFrame = vi.spyOn(sprite, 'setFrame');
    const propTexture = vi.spyOn(prop, 'setTexture');
    const propFrame = vi.spyOn(prop, 'setFrame');
    const propVisible = vi.spyOn(prop, 'setVisible');
    expect(prop.visible).toBe(true);
    expect(f.rings[0].visible).toBe(true);
    expect(hero.labelBox?.priority).toBe(0);

    hero.setOnScreen(false);
    hero.setOnScreen(false);
    expect(propVisible).toHaveBeenCalledExactlyOnceWith(false);
    expect(f.rings[0].visible).toBe(false);
    if (mode === 'full') expect(pulse.remove).toHaveBeenCalledOnce();
    else expect(f.tweens).toHaveLength(0);
    f.sync({ ...running, role: 'revisor', activity: 'lendo' });
    f.time.now = 700;
    expect(hero.tick(700, 0)).toBe(false);
    for (const spy of [spriteTexture, spriteFrame, propTexture, propFrame]) expect(spy).not.toHaveBeenCalled();
    expect(f.sprites).toHaveLength(1);
    expect(hero.labelBox?.priority).toBe(0);

    hero.setOnScreen(true);
    expect(prop).toMatchObject({ key: 'hero_prop_lens', visible: true });
    expect(f.props).toHaveLength(1);
    expect(f.rings[0].visible).toBe(true);
    if (mode === 'full') {
      expect(f.tweens).toHaveLength(2);
      expect(f.tweens[1].targets).toBe(f.rings[0]);
    } else {
      expect(sprite.key).toMatch(/_cast$/);
      expect(sprite.frame).toBe('1');
      expect(f.tweens).toHaveLength(0);
    }
  });

  it('returns immediately to the current work beat, without restarting the loop', () => {
    const f = setup('full', true);
    f.sync(running);
    const hero = f.hero()!;
    expect(f.sprites[0].frame).toBe('0');
    hero.setOnScreen(false);
    f.time.now = 230 + motionSeed(running.id) % 180;
    expect(f.sprites[0].frame).toBe('0');
    hero.setOnScreen(true);
    expect(f.sprites[0].frame).toBe('1');
    expect(f.props[0]).toMatchObject({ visible: true, frame: '1' });
  });

  it.each(['full', 'reduced'] as const)('handles offscreen dispatch on return in %s without replaying in full', (mode) => {
    const f = setup(mode, true);
    const root = { ...running, role: 'lider', parentId: null, activity: 'pensando' } as const;
    f.sync(root);
    const hero = f.hero()!;
    const [sprite] = f.sprites;
    hero.setOnScreen(false);
    const texture = vi.spyOn(sprite, 'setTexture');
    const frame = vi.spyOn(sprite, 'setFrame');
    f.time.now = 50;
    f.sync({ ...root, activity: 'delegando' });
    expect(texture).not.toHaveBeenCalled();
    expect(frame).not.toHaveBeenCalled();
    expect(f.props[0].visible).toBe(false);
    hero.setOnScreen(true);
    if (mode === 'reduced') {
      expect(sprite.key).toMatch(/_cast$/);
      expect(sprite.frame).toBe('3');
      expect(f.props[0]).toMatchObject({ visible: true, frame: '2' });
      f.mode('full');
      hero.tick(170, 0);
      expect(sprite.key).toMatch(/_idle$/);
      expect(f.props[0].frame).toBe('0');
    } else {
      expect(sprite.key).toMatch(/_idle$/);
      expect(sprite.frame).toBe('0');
      expect(f.props[0]).toMatchObject({ visible: true, frame: '0' });
      hero.tick(170, 0); // At the first cast beat if the opening restarted on return.
      expect(sprite.key).toMatch(/_idle$/);
      expect(f.props[0].frame).toBe('0');
    }
  });

  it('ignores setOnScreen safely when Phaser already destroyed the sprite', () => {
    const f = setup('full', true);
    f.sync(running);
    const hero = f.hero()!;
    f.sprites[0].destroy();
    expect(() => {
      hero.setOnScreen(false);
      hero.setOnScreen(true);
    }).not.toThrow();
  });

  it('skips the rest of a dispatch already opening when it leaves the screen', () => {
    const f = setup('full', true);
    f.sync({ ...running, role: 'lider', parentId: null, activity: 'delegando' });
    f.tick(120);
    expect(f.sprites[0].key).toMatch(/_cast$/);
    const hero = f.hero()!;
    hero.setOnScreen(false);
    hero.setOnScreen(true);
    expect(f.sprites[0].key).toMatch(/_idle$/);
    expect(f.props[0]).toMatchObject({ visible: true, frame: '0' });
  });

  it('pauses and resumes only walk frames while arrival and departure keep moving offscreen', () => {
    const f = setup();
    f.sync(running);
    const hero = f.hero()!;
    const [sprite] = f.sprites;
    const [enter] = f.tweens;
    f.tick(0);
    f.view.x = WORLD.width * 2;
    f.tick(1);
    expect(sprite.anims.pause).toHaveBeenCalledOnce();
    expect(enter.remove).not.toHaveBeenCalled();
    sprite.setPosition(sprite.x - 5, sprite.y + 5);
    f.tick(300);
    expect(f.shadows[0]).toMatchObject({ x: sprite.x, y: sprite.y });
    expect(f.sprites).toHaveLength(1);
    f.view.x = 0;
    f.tick(301);
    expect(sprite.anims.resume).toHaveBeenCalledOnce();
    expect(sprite.anims.isPlaying).toBe(true);

    f.view.x = WORLD.width * 2;
    f.tick(302);
    const texture = vi.spyOn(sprite, 'setTexture');
    completeTween(enter);
    expect(hero.atPost).toBe(true);
    expect(texture).not.toHaveBeenCalled();
    expect(f.props).toHaveLength(0);
    f.view.x = 0;
    f.tick(303);
    expect(sprite.anims.resume).toHaveBeenCalledOnce();
    expect(f.props[0].visible).toBe(true);

    f.sync();
    const exit = f.tweens.at(-1)!;
    const readVisibility = vi.spyOn(hero, 'setOnScreen');
    const tickHero = vi.spyOn(hero, 'tick');
    f.view.x = WORLD.width * 2;
    f.readView.mockClear();
    f.tick(304);
    expect(f.readView).toHaveBeenCalledOnce();
    expect(readVisibility).toHaveBeenCalledExactlyOnceWith(false);
    expect(readVisibility).toHaveBeenCalledBefore(tickHero);
    expect(sprite.anims.pause).toHaveBeenCalledTimes(3);
    expect(exit.remove).not.toHaveBeenCalled();
    completeTween(exit);
    expect(f.shadows[0].active).toBe(true);
    const fade = f.tweens.at(-1)!;
    f.tick(605);
    expect(f.shadows[0]).toMatchObject({ x: hero.door.x, y: hero.door.y });
    expect(fade.duration).toBe(300);
    expect(fade.remove).not.toHaveBeenCalled();
    expect(f.sprites).toHaveLength(1);
    completeTween(fade);
    f.tick(905);
    expect(hero.active).toBe(false);
    expect(f.leaving.size).toBe(0);
  });

  it('defers starting a departure walk until a previously culled hero is visible again', () => {
    const f = setup('full', true);
    f.sync(running);
    const hero = f.hero()!;
    const [sprite] = f.sprites;
    const play = vi.spyOn(sprite, 'play');
    f.view.x = WORLD.width * 2;
    f.tick(1);
    f.sync();
    expect(play).not.toHaveBeenCalled();
    expect(f.tweens.at(-1)).toMatchObject(hero.door);
    f.view.x = 0;
    f.tick(2);
    expect(play).toHaveBeenCalledOnce();
    expect(sprite.anims.isPlaying).toBe(true);
    expect(sprite.key).toMatch(/_walk$/);
  });

  it('does not allocate game objects or invalidate labels or links during post loops at capacity', () => {
    const f = setup('full', true);
    const projects = SLOTS.map((_, slot) => ({ ...project, slot, id: `p${slot}` }));
    const views = projects.flatMap(({ id }) => YARD_SPOTS.map((_, spot) => ({
      ...running, id: `${id}-h${spot}`, projectId: id, parentId: null,
    })));
    f.internals.syncHeroes(views, projects);
    f.tick(0); // Prime position tracking and create one tool per hero.
    expect(f.sprites).toHaveLength(156);
    expect(f.props).toHaveLength(f.sprites.length);
    const allocate = f.makeObject.mock.calls.length;
    const redraw = f.lines.clear.mock.calls.length;
    const relabel = vi.spyOn(f.internals, 'recomputeLabels');
    const tick = vi.spyOn(f.hero(views[0].id)!, 'tick');
    const frame = vi.spyOn(f.sprites[0], 'setFrame');
    f.readView.mockClear();
    for (let i = 1; i <= 64; i++) {
      f.view.x = i >= 16 && i < 48 ? WORLD.width * 2 : 0;
      f.tick(i * 75);
      if (i === 16) expect(f.props.every(prop => !prop.visible)).toBe(true);
    }
    expect(frame).toHaveBeenCalled();
    expect(tick.mock.results).toHaveLength(64);
    expect(tick.mock.results.every(result => result.type === 'return' && result.value === false)).toBe(true);
    expect(f.readView).toHaveBeenCalledTimes(64);
    expect(f.makeObject).toHaveBeenCalledTimes(allocate);
    expect(f.props.every(prop => prop.visible)).toBe(true);
    expect(f.lines.clear).toHaveBeenCalledTimes(redraw);
    expect(relabel).not.toHaveBeenCalled();
  });
});

describe('Scene-owned gold', () => {
  it('does not reward initial completion or duplicate reward, and jumps a full-mode root once without moving its feet coordinates', () => {
    const f = setup('full', true);
    const root = { ...running, parentId: null };
    f.sync({ ...root, state: 'concluido' });
    expect(f.gold()).toHaveLength(0);
    f.sync(root);
    const { x, y } = f.sprites[0];
    f.sync({ ...root, state: 'concluido' });
    f.sync({ ...root, state: 'concluido' });
    expect(f.gold()).toHaveLength(1);
    const [jump] = f.tweens.filter(({ displayOriginY }) => displayOriginY !== undefined);
    expect(jump).toMatchObject({ duration: 180 });
    expect(f.tweens.filter(({ displayOriginY }) => displayOriginY !== undefined)).toHaveLength(1);
    expect(jump).not.toHaveProperty('x');
    expect(jump).not.toHaveProperty('y');
    expect(f.sprites[0]).toMatchObject({ x, y });
    f.hero()!.destroy();
    expect(f.gold()[0].active).toBe(false);
  });

  it('allows at most one set per owner and 12 live flakes, with text-only overflow', () => {
    const f = setup();
    const add = (id: string) => f.scene.addGoldTransient(id, 20, 30, 10, false);
    for (const id of ['1', '2', '3', '4', '5']) add(id);
    expect(f.gold()).toHaveLength(5);
    expect(f.flakes).toHaveLength(12);
    expect(f.tweens.filter(({ targets }) => f.flakes.includes(targets as GameObject)).map(({ duration }) => duration))
      .toEqual(Array.from({ length: 4 }, () => [540, 565, 590]).flat());
    add('1');
    expect(f.gold()[0].active).toBe(false);
    expect(f.flakes.slice(0, 3).every(({ active }) => !active)).toBe(true);
    expect(f.flakes.filter(({ active }) => active)).toHaveLength(12);
    f.tick(590);
    expect(f.flakes.filter(({ active }) => active)).toHaveLength(0);
    expect(f.gold().filter(({ active }) => active)).toHaveLength(5);
    f.tick(1000);
    expect(f.gold().filter(({ active }) => active)).toHaveLength(0);
  });

  it.each(['reduced', 'suspended'] as const)('limits the gold effect in %s mode', (mode) => {
    const f = setup(mode);
    f.sync({ ...running, parentId: null });
    f.sync({ ...completed, parentId: null });
    expect(f.flakes).toHaveLength(0);
    expect(f.tweens).toHaveLength(0);
    expect(f.gold()).toHaveLength(mode === 'reduced' ? 1 : 0);
    f.tick(699);
    if (mode === 'reduced') expect(f.gold()[0].active).toBe(true);
    f.tick(700);
    if (mode === 'reduced') expect(f.gold()[0].active).toBe(false);
  });

  it('cleans a removed owner’s effects but preserves the normal child ending until expiry', () => {
    const f = setup();
    f.scene.addGoldTransient('root', 0, 0, 0, false);
    f.scene.addGoldTransient('child', 0, 0, 0, true);
    f.scene.clearGoldForHero('root');
    f.scene.clearGoldForHero('child');
    expect(f.gold().map(({ active }) => active)).toEqual([false, true]);
    expect(f.flakes.map(({ active }) => active)).toEqual([false, false, false, true, true, true]);
    f.tick(999);
    expect(f.gold()[1].active).toBe(true);
    f.tick(1000);
    expect(f.gold()[1].active).toBe(false);
  });
});
