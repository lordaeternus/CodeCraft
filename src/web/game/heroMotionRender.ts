import type Phaser from 'phaser';
import { RACE_SHAPE, raceKey, type Race } from '../../shared/races';
import type { FactionColor, HeroView } from '../../shared/types';
import type { ViewMode } from '../topBarView';
import { motionBeat, motionSeed, resolveHeroPose, type MotionBeat, type MotionInput, type MotionMode, type PoseId, type PropId } from './heroMotion';

export function resolveMotionMode(viewMode: ViewMode, hidden: boolean, reduced: boolean): MotionMode {
  return viewMode !== 'map' || hidden ? 'suspended' : reduced ? 'reduced' : 'full';
}

type Point = { x: number; y: number };

export function isPointOnScreen(point: Point, view: (Point & { width: number; height: number }) | undefined, margin = 120): boolean {
  if (!view || view.width <= 0 || view.height <= 0) return true;
  return point.x >= view.x - margin && point.x <= view.x + view.width + margin
    && point.y >= view.y - margin && point.y <= view.y + view.height + margin;
}

type DispatchCandidate = Point & {
  view: Pick<HeroView, 'id' | 'parentId' | 'projectId' | 'state'> | undefined;
  atPost: boolean;
};

export function pickDispatchFlipLeft(
  leader: Point & Pick<HeroView, 'id' | 'projectId'>,
  candidates: Iterable<DispatchCandidate>,
): boolean | undefined {
  let best: { id: string; distance: number; dx: number } | undefined;
  for (const { view, atPost, x, y } of candidates) {
    if (!view || !atPost || view.parentId !== leader.id || view.projectId !== leader.projectId
      || (view.state !== 'trabalhando' && view.state !== 'esperando_voce')) continue;
    const dx = x - leader.x;
    const distance = dx ** 2 + (y - leader.y) ** 2;
    if (!best || distance < best.distance || (distance === best.distance && view.id < best.id)) {
      best = { id: view.id, distance, dx };
    }
  }
  return best?.dx ? best.dx < 0 : undefined;
}

export class HeroMotionClock {
  private readonly seed: number;
  private pending: { key: string; pose: PoseId };
  private sampledKey?: string;
  private startedAt = 0;
  private pausedAt?: number;
  private dispatchConsumed = false;

  constructor(id: string, input: MotionInput) {
    this.seed = motionSeed(id);
    this.pending = HeroMotionClock.resolve(input);
  }

  update(input: MotionInput): void {
    this.pending = HeroMotionClock.resolve(input);
  }

  setPaused(time: number, paused: boolean): void {
    if (paused) this.pausedAt ??= time;
    else if (this.pausedAt !== undefined) {
      this.startedAt += time - this.pausedAt;
      this.pausedAt = undefined;
    }
  }

  consumeOffscreenDispatch(time: number): void {
    if (this.pending.pose !== 'dispatch') return;
    this.syncEpisode(this.pausedAt ?? time);
    this.dispatchConsumed = true;
  }

  sample(time: number, mode: MotionMode = 'full'): MotionBeat {
    const { pose } = this.pending;
    const trackTime = this.pausedAt ?? time;
    this.syncEpisode(trackTime);
    if (pose === 'dispatch' && mode !== 'full') this.dispatchConsumed = true;
    return motionBeat(pose, this.dispatchConsumed ? Number.MAX_SAFE_INTEGER : trackTime - this.startedAt, this.seed, mode);
  }

  private syncEpisode(trackTime: number): void {
    if (this.sampledKey === this.pending.key) return;
    this.sampledKey = this.pending.key;
    this.startedAt = trackTime;
    this.dispatchConsumed = false;
  }

  private static resolve(input: MotionInput): { key: string; pose: PoseId } {
    const pose = resolveHeroPose(input, 'post');
    return { key: `${input.role}:${pose}`, pose };
  }
}

const PROP_ANCHORS = {
  order: { x: 19, y: -52 }, bench: { x: 20, y: -25 },
  lens: { x: 17, y: -55 }, compass: { x: 17, y: -51 },
} satisfies Record<PropId, { x: number; y: number }>;

type AppliedFrame = { key: string; frame: string };

export class HeroMotionRender {
  private prop?: Phaser.GameObjects.Image;
  private propId?: PropId;
  private flipLocal = false;
  private bodyFrame?: AppliedFrame;
  private propFrame?: AppliedFrame;
  private hasValidBody = false;

  constructor(
    private readonly scene: Phaser.Scene,
    private readonly sprite: Phaser.GameObjects.Sprite,
    private readonly race: Race,
    private readonly faction: FactionColor,
  ) {}

  apply(beat: MotionBeat, facingLeft: boolean): void {
    this.flipLocal = beat.flipLocal ?? false;
    this.sprite.setFlipX(this.flipLocal ? !facingLeft : facingLeft);

    if (!this.applyBody(raceKey(this.race, this.faction, beat.body), beat.frame)) {
      this.applyIdle();
      return;
    }

    const { prop, propFrame } = beat;
    if (prop === undefined || propFrame === undefined) {
      this.hideProp();
      return;
    }
    const key = `hero_prop_${prop}`;
    const frame = String(propFrame);
    if (!this.texture(key)?.has(frame)) {
      this.hideProp();
      return;
    }
    if (!this.prop) {
      this.prop = this.scene.add.image(this.sprite.x, this.sprite.y, key, frame).setOrigin(0.5, 0.5);
      this.propFrame = { key, frame };
    } else if (this.propFrame?.key !== key) {
      this.prop.setTexture(key, frame);
      this.propFrame = { key, frame };
    } else if (this.propFrame.frame !== frame) {
      this.prop.setFrame(frame);
      this.propFrame.frame = frame;
    }
    this.propId = prop;
    this.prop.setVisible(true);
    this.follow(this.sprite.x, this.sprite.y, facingLeft);
  }

  hideProp(): void {
    this.prop?.setVisible(false);
  }

  follow(x: number, y: number, facingLeft: boolean): void {
    if (!this.prop?.visible || this.propId === undefined) return;
    const anchor = PROP_ANCHORS[this.propId];
    const shape = RACE_SHAPE[this.race];
    const flip = this.flipLocal ? !facingLeft : facingLeft;
    const propX = x + (flip ? -anchor.x : anchor.x) * shape.sx;
    const propY = y + anchor.y * shape.sy;
    if (this.prop.x !== propX || this.prop.y !== propY) this.prop.setPosition(propX, propY);
    if (this.prop.flipX !== flip) this.prop.setFlipX(flip);
    if (this.prop.depth !== y + 0.25) this.prop.setDepth(y + 0.25);
  }

  startWalk(facingLeft: boolean): void {
    this.hideProp();
    this.invalidate();
    this.sprite.anims.stop();
    this.sprite.setFlipX(facingLeft);

    const key = raceKey(this.race, this.faction, 'walk');
    const sheet = this.texture(key);
    const animation = sheet?.has('0') ? this.scene.anims.get(key) : undefined;
    if (sheet && animation?.frames.length && animation.frames.every(({ textureFrame }) => sheet.has(String(textureFrame)))) {
      this.sprite.play(key);
      this.hasValidBody = true;
      this.sprite.setVisible(true);
    } else {
      this.applyIdle();
    }
  }

  invalidate(): void {
    this.bodyFrame = undefined;
    this.propFrame = undefined;
  }

  destroy(): void {
    this.invalidate();
    if (this.prop?.scene) this.prop.destroy();
    this.prop = undefined;
    this.propId = undefined;
  }

  private texture(key: string): Phaser.Textures.Texture | undefined {
    const textures = this.scene.textures;
    if (!textures.exists(key)) return undefined;
    const texture = textures.get(key);
    return texture.key === '__MISSING' ? undefined : texture;
  }

  private applyBody(key: string, index: number): boolean {
    // Phaser's Texture.get treats numeric zero as an omitted frame.
    const frame = String(index);
    if (!this.texture(key)?.has(frame)) return false;
    if (this.bodyFrame?.key !== key) {
      this.sprite.setTexture(key, frame);
      this.bodyFrame = { key, frame };
    } else if (this.bodyFrame.frame !== frame) {
      this.sprite.setFrame(frame);
      this.bodyFrame.frame = frame;
    }
    this.hasValidBody = true;
    this.sprite.setVisible(true);
    return true;
  }

  private applyIdle(): void {
    this.hideProp();
    if (!this.applyBody(raceKey(this.race, this.faction, 'idle'), 0) && !this.hasValidBody) {
      this.sprite.setVisible(false);
    }
  }
}
