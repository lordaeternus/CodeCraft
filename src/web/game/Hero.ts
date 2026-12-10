import Phaser from 'phaser';
import type { LabelBoxInput, LabelBoxResult } from '../../shared/labelLayout';
import { RACE_SHAPE, raceKey, raceOf } from '../../shared/races';
import type { FactionColor, HeroState, HeroView, Role } from '../../shared/types';
import { store } from '../store';
import type { LabelMode } from './cameraBus';
import { motionBeat, resolveHeroPose, type MotionMode } from './heroMotion';
import { HeroMotionClock, HeroMotionRender } from './heroMotionRender';
import { clampToLand, savedPost, savePost } from './heroPositions';
import { isMapClick } from './mapGeometry';
import type { MapScene } from './MapScene';

type Point = { x: number; y: number };
const font = '"Segoe UI", sans-serif';
const width = 140;
const tabHeight = 13;
const roleName: Record<Role, string> = { lider: 'LÍDER', implementador: 'IMPLEMENTADOR', revisor: 'REVISOR', batedor: 'BATEDOR' };
const roleColor: Record<Role, number> = { lider: 0x9a620e, implementador: 0x24686b, revisor: 0x664290, batedor: 0x3e6c35 };
const statusColor: Record<HeroState, number> = {
  trabalhando: 0x24686b, esperando_voce: 0x9a620e, concluido: 0x397237,
  falhou: 0xc93d33, ocioso: 0x776550, interrompido: 0x776550,
};

function fitText(text: Phaser.GameObjects.Text, value: string, maxWidth: number, limit = Infinity): void {
  const chars = [...value];
  let count = Math.min(chars.length, limit);
  const ctx = text.context;
  text.style.syncFont(text.canvas, ctx);
  let line = value;
  do {
    line = count === chars.length ? value : `${chars.slice(0, count - 1).join('')}…`;
    if (ctx.measureText(line).width * 0.5 <= maxWidth) break;
  } while (--count > 0);
  text.setText(line);
}

export class Hero {
  private readonly sprite: Phaser.GameObjects.Sprite;
  private readonly shadow: Phaser.GameObjects.Image;
  private readonly motionRender: HeroMotionRender;
  private readonly motionClock: HeroMotionClock;
  private readonly ring: Phaser.GameObjects.Ellipse;
  private readonly stem: Phaser.GameObjects.Graphics;
  private readonly plate: Phaser.GameObjects.Container;
  private readonly plateArt: Phaser.GameObjects.Graphics;
  private readonly title: Phaser.GameObjects.Text;
  private readonly status: Phaser.GameObjects.Text;
  /** Etiqueta com o nome do papel, presa em cima da placa. */
  private readonly roleTag: Phaser.GameObjects.Text;
  private readonly campaignTag: Phaser.GameObjects.Text;
  private campaignBadge: string | null = null;
  /** Selo `🥊 A` de quem está num duelo da Arena. */
  private readonly arenaTag: Phaser.GameObjects.Text;
  private arenaBadge: string | null = null;
  private readonly hitArea = new Phaser.Geom.Rectangle();
  private phase: 'entrando' | 'no_posto' | 'saindo' = 'entrando';
  private facingLeft = false;
  private dispatchFlipLeft?: boolean;
  private destroyed = false;
  private onScreen = true;
  private deferredWalkFacing?: boolean;
  private moveToken = 0;
  private tween?: Phaser.Tweens.Tween;
  private pulse?: Phaser.Tweens.Tween;
  private jump?: Phaser.Tweens.Tween;
  private readonly dust = new Set<Phaser.GameObjects.Sprite>();
  private mode: LabelMode = 'full';
  private selected = false;
  private hovered = false;
  private lastX = NaN;
  private lastY = NaN;
  private lastDust = -Infinity;
  private nextClock = -Infinity;
  private plateKey = '';
  private dragging = false;
  /** Onde o herói fica parado: o lugar padrão do pátio ou onde o usuário o arrastou. */
  private post: Point;
  /** Altura do personagem já com a escala da raça. */
  private readonly bodyHeight: number;
  /** Distância dos pés até a base da placa. */
  private readonly anchorOffset: number;

  constructor(
    private readonly scene: MapScene,
    private hero: HeroView,
    readonly color: FactionColor,
    readonly door: Point,
    readonly spot: Point,
    spawnAtPost: boolean,
    private motionMode: MotionMode,
    private readonly labelsChanged: () => void,
    colors: { ink: string; gold: string; teal: string },
  ) {
    const race = raceOf(hero.id);
    const shape = RACE_SHAPE[race];
    this.bodyHeight = Math.round(shape.height * shape.sy);
    this.anchorOffset = this.bodyHeight + 8;
    this.post = savedPost(hero.id, door) ?? spot;
    const atPost = spawnAtPost || this.motionMode !== 'full';
    const { x, y } = atPost ? this.post : door;
    this.sprite = scene.add.sprite(x, y, raceKey(race, color, 'idle')).setOrigin(0.5, 0.6667).setScale(shape.sx, shape.sy).setDepth(y)
      .setInteractive({ hitArea: new Phaser.Geom.Rectangle(60, 12, 72, 120),
        hitAreaCallback: Phaser.Geom.Rectangle.Contains, draggable: true })
      .setData('draggableHero', true);
    this.motionRender = new HeroMotionRender(scene, this.sprite, race, color);
    this.motionClock = new HeroMotionClock(hero.id, hero);
    this.shadow = scene.add.image(x, y, 'shadow').setScale(0.42, 0.38).setAlpha(0.3);
    this.ring = scene.add.ellipse(x, y, 52, 18, 0xffe173, 0.22).setStrokeStyle(2, 0xffe173).setVisible(false);
    this.stem = scene.add.graphics().setDepth(5999);
    this.plateArt = scene.add.graphics();
    this.title = scene.add.text(0, 0, '', { fontFamily: font, fontSize: '26px', fontStyle: 'bold' }).setScale(0.5).setOrigin(0, 0.5);
    this.status = scene.add.text(0, 0, '', { fontFamily: font, fontSize: '22px' }).setScale(0.5).setOrigin(0, 0.5);
    this.roleTag = scene.add.text(0, 0, roleName[hero.role], { fontFamily: font, fontSize: '17px', fontStyle: 'bold', color: '#ffffff' })
      .setScale(0.5).setOrigin(0, 0.5);
    this.campaignTag = scene.add.text(0, 0, '', { fontFamily: font, fontSize: '17px', fontStyle: 'bold',
      color: colors.ink, backgroundColor: colors.gold, padding: { x: 6 } })
      .setScale(0.5).setOrigin(1, 0.5).setVisible(false);
    this.arenaTag = scene.add.text(0, 0, '', { fontFamily: font, fontSize: '17px', fontStyle: 'bold',
      color: '#241912', backgroundColor: colors.teal, padding: { x: 6 } })
      .setScale(0.5).setOrigin(1, 0.5).setVisible(false);
    this.plate = scene.add.container(x, y - this.anchorOffset, [this.plateArt, this.title, this.status, this.roleTag, this.campaignTag, this.arenaTag])
      .setDepth(6000).setVisible(false).setInteractive(this.hitArea, Phaser.Geom.Rectangle.Contains);
    for (const target of [this.sprite, this.plate]) {
      target.input!.cursor = 'pointer';
      target.on('pointerover', (pointer: Phaser.Input.Pointer) => this.hover(pointer));
      target.on('pointerout', () => this.clearHover());
      target.on('pointerup', (pointer: Phaser.Input.Pointer) => {
        if (this.active && this.phase !== 'saindo'
          && isMapClick(pointer, scene.game.canvas, scene.registry.get('wasDragging'), store.get().lastPanelClosedAt)) {
          this.clearHover();
          store.set({ selection: { kind: 'hero', id: this.hero.id } });
        }
      });
    }
    this.setupDrag();
    if (atPost) this.takePost();
    else this.walkTo(this.post, () => this.takePost());
  }

  private takePost(): void {
    if (!this.active || this.phase !== 'entrando') return;
    this.phase = 'no_posto';
    this.deferredWalkFacing = undefined;
    this.facingLeft = this.post.x > this.door.x;
    this.sprite.anims.stop();
    this.motionRender.invalidate();
    const time = this.scene.time.now;
    this.motionClock.setPaused(time, this.motionMode !== 'full');
    this.applyPost(time);
    this.refreshPlate(Date.now());
    this.labelsChanged();
  }

  private get postFacingLeft(): boolean { return this.dispatchFlipLeft ?? this.facingLeft; }

  private applyPost(time: number): void {
    if (this.onScreen) this.motionRender.apply(this.motionClock.sample(time, this.motionMode), this.postFacingLeft);
  }

  get view(): HeroView { return this.hero; }
  setCampaignBadge(text: string | null): void {
    if (this.campaignBadge === text) return;
    this.campaignBadge = text;
    this.refreshPlate(Date.now());
  }

  setArenaBadge(text: string | null): void {
    if (this.arenaBadge === text) return;
    this.arenaBadge = text;
    this.refreshPlate(Date.now());
  }

  get position(): Point { return this.sprite; }
  get postPosition(): Point { return this.post; }
  get active(): boolean { return !this.destroyed && !!this.sprite.scene && this.sprite.active; }
  get atPost(): boolean { return this.phase === 'no_posto' && !this.dragging; }

  /** Área ocupada pelo corpo do herói: as placas evitam ficar em cima dela. */
  get bodyBox(): { x: number; y: number; width: number; height: number } | null {
    if (!this.sprite.active || this.phase === 'saindo') return null;
    return { x: this.sprite.x - 28, y: this.sprite.y - this.bodyHeight, width: 56, height: this.bodyHeight + 6 };
  }

  get labelBox(): LabelBoxInput | null {
    if (!this.plate.visible) return null;
    const priority = this.selected ? 0 : this.hero.state === 'esperando_voce' ? 1 : this.hero.state === 'trabalhando' ? 2 : 3;
    return { id: this.hero.id, anchorX: this.sprite.x, anchorY: this.sprite.y - this.anchorOffset,
      width, height: this.hitArea.height, priority };
  }

  placeLabel({ x, y, shifted }: LabelBoxResult): void {
    this.plate.setPosition(x, y);
    this.stem.clear();
    if (shifted) this.stem.lineStyle(1.5, 0x4d2c19, 0.8).lineBetween(x, y, this.sprite.x, this.sprite.y - Math.round(this.bodyHeight * 0.6));
  }

  setLabelMode(mode: LabelMode): void {
    this.mode = mode;
    this.refreshPlate(Date.now());
  }

  setSelected(selected: boolean): void {
    if (!this.active || selected === this.selected) return;
    this.selected = selected;
    this.syncRing();
    this.labelsChanged();
  }

  setOnScreen(visible: boolean): void {
    if (visible === this.onScreen || !this.active) return;
    this.onScreen = visible;
    this.syncRing();
    const walking = this.phase !== 'no_posto';
    if (!visible) {
      this.motionRender.hideProp();
      this.motionClock.consumeOffscreenDispatch(this.scene.time.now);
      if (walking && this.sprite.anims?.isPlaying) this.sprite.anims.pause();
    } else if (walking) {
      if (this.deferredWalkFacing !== undefined) {
        this.motionRender.startWalk(this.deferredWalkFacing);
        this.deferredWalkFacing = undefined;
      } else if (this.sprite.anims?.isPaused) this.sprite.anims.resume();
    } else if (!this.dragging) {
      this.applyPost(this.scene.time.now);
    }
  }

  private syncRing(): void {
    this.pulse?.remove();
    this.pulse = undefined;
    this.ring.setVisible(this.onScreen && this.selected && this.motionMode !== 'suspended').setAlpha(1);
    if (this.onScreen && this.selected && this.motionMode === 'full') {
      this.pulse = this.scene.tweens.add({ targets: this.ring, alpha: 0.5, duration: 650, yoyo: true, repeat: -1 });
    }
  }

  setMotionMode(mode: MotionMode): void {
    if (!this.active || this.motionMode === mode) return;
    this.motionMode = mode;
    const time = this.scene.time.now;
    if (mode !== 'full') {
      this.motionClock.setPaused(time, true);
      this.stopJump();
      this.clearDust();
      if (this.phase === 'saindo') {
        this.destroy();
        return;
      }
      if (this.phase === 'entrando') {
        this.cancelMove();
        this.sprite.setPosition(this.post.x, this.post.y);
        this.takePost();
        this.syncRing();
        return;
      }
      if (this.dragging) this.motionClock.sample(time, mode);
    }
    this.syncRing();
    if (this.atPost) this.applyPost(time);
  }

  setDispatchFacing(flipLeft: boolean | undefined): void {
    if (!this.active || resolveHeroPose(this.hero, 'post') !== 'dispatch') return;
    this.dispatchFlipLeft = flipLeft;
    if (this.atPost) this.applyPost(this.scene.time.now);
  }

  update(hero: HeroView, dispatchFlipLeft?: boolean): void {
    if (this.destroyed || !this.sprite.scene) return;
    const pose = resolveHeroPose(hero, 'post');
    if (pose !== 'dispatch') this.dispatchFlipLeft = undefined;
    else if (resolveHeroPose(this.hero, 'post') !== 'dispatch') this.dispatchFlipLeft = dispatchFlipLeft;
    this.hero = hero;
    this.motionClock.update(hero);
    if (!this.onScreen) this.motionClock.consumeOffscreenDispatch(this.scene.time.now);
    else if (this.motionMode !== 'full') this.motionClock.sample(this.scene.time.now, this.motionMode);
    this.refreshPlate(Date.now());
  }

  showGold(): void {
    if (!this.active || this.motionMode === 'suspended') return;
    const { x, y } = this.sprite;
    const childCompleted = this.hero.parentId !== null;
    this.scene.addGoldTransient(this.hero.id, x, y, y - this.anchorOffset - 26, childCompleted);
    if (this.motionMode === 'full' && !childCompleted && this.atPost) {
      this.stopJump();
      this.jump = this.scene.tweens.add({ targets: this.sprite, displayOriginY: this.sprite.height * 0.74,
        duration: 180, yoyo: true, ease: 'Sine.easeOut', onComplete: (tween) => {
          if (this.jump !== tween) return;
          this.jump = undefined;
          this.restoreOrigin();
        } });
    }
  }

  leave(immediate = false): void {
    if (!this.active || this.phase === 'saindo') return;
    this.phase = 'saindo';
    if (immediate || this.motionMode !== 'full') {
      this.destroy();
      return;
    }
    this.endDrag();
    this.setSelected(false);
    this.clearHover();
    this.stopJump();
    this.sprite.setOrigin(0.5, 0.6667).disableInteractive();
    this.refreshPlate(Date.now());
    this.walkTo(this.door, () => this.move({ targets: [this.sprite, this.shadow], alpha: 0, duration: 300 }, () => this.destroy()));
  }

  tick(time: number, now: number): boolean {
    if (!this.active) return false;
    if (this.plate.visible && this.hero.startedAt && now >= this.nextClock) this.refreshPlate(now);
    if (this.onScreen && this.atPost) {
      // The first frame after a hidden tab can jump past scene.time.now from visibilitychange.
      if (this.motionMode === 'full') this.motionClock.setPaused(time, false);
      this.applyPost(time);
    }
    const { x, y } = this.sprite;
    if (x === this.lastX && y === this.lastY) return false;
    const moved = Number.isFinite(this.lastX);
    this.lastX = x;
    this.lastY = y;
    this.sprite.setDepth(y);
    this.shadow.setPosition(x, y).setDepth(y - 2);
    this.ring.setPosition(x, y).setDepth(y - 1);
    this.motionRender.follow(x, y, this.postFacingLeft);
    if (moved && this.onScreen && this.motionMode === 'full' && this.phase !== 'no_posto' && time >= this.lastDust + 280) {
      this.lastDust = time;
      const dust = this.scene.add.sprite(x, y, 'fx_dust').setScale(0.55).setAlpha(0.4).setDepth(y - 1);
      this.dust.add(dust);
      dust.once('animationcomplete', () => {
        this.dust.delete(dust);
        dust.destroy();
      }).play({ key: 'fx_dust', repeat: 0 });
    }
    return true;
  }

  private clearDust(): void {
    for (const dust of this.dust) if (dust.scene) dust.destroy();
    this.dust.clear();
  }

  /** O pulo mexe na origem do sprite; ao parar por qualquer motivo, ela volta ao lugar. */
  private restoreOrigin(): void {
    if (this.sprite.scene) this.sprite.setOrigin(0.5, 0.6667);
  }

  private stopJump(): void {
    if (!this.jump) return;
    const jump = this.jump;
    this.jump = undefined;
    jump.remove();
    this.restoreOrigin();
  }

  /** Está sendo arrastado agora (usado para espaçar o recálculo das placas durante o arrasto). */
  get isDragging(): boolean { return this.dragging; }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelMove();
    this.endDrag();
    this.clearHover();
    this.stopJump();
    this.pulse?.remove();
    this.pulse = undefined;
    this.clearDust();
    this.motionRender.destroy();
    this.scene.clearGoldForHero(this.hero.id);
    for (const object of [this.sprite, this.shadow, this.ring, this.stem, this.plate]) if (object.scene) object.destroy();
  }

  private refreshPlate(now: number): void {
    const { label, state, role, title, detail, startedAt, mana } = this.hero;
    const active = state === 'trabalhando' || state === 'esperando_voce' || state === 'falhou';
    const visible = this.phase === 'no_posto' && (this.mode !== 'active' || active);
    const started = startedAt ? Date.parse(startedAt) : NaN;
    const elapsed = Number.isFinite(started) ? Math.max(0, Math.floor(((active ? now : Date.parse(this.hero.updatedAt)) - started) / 60_000)) : NaN;
    this.nextClock = active && Number.isFinite(elapsed) ? started + (elapsed + 1) * 60_000 : Infinity;
    const compact = this.mode === 'compact';
    const line = state === 'concluido' ? '✓ Concluído' : [label, detail].filter(Boolean).join(' ');
    const time = Number.isFinite(elapsed) ? ` · ${elapsed}m` : '';
    const ratio = mana && mana.max > 0 ? Phaser.Math.Clamp(mana.used / mana.max, 0, 1) : null;
    const key = JSON.stringify([visible, compact, title, line, time, ratio, state, role, this.campaignBadge, this.arenaBadge]);
    if (key === this.plateKey) return;
    this.plateKey = key;
    this.plate.setVisible(visible);
    this.stem.setVisible(visible);
    this.labelsChanged();
    if (!visible) return;
    const height = compact ? 22 : 36;
    const left = -width / 2;
    const top = -height;
    const bg = state === 'esperando_voce' ? 0xffe173 : state === 'concluido' ? 0xd7f2ce
      : state === 'falhou' ? 0xc93d33 : 0xfffbe8;
    const ink = state === 'falhou' ? '#ffffff' : '#241912';
    this.hitArea.setTo(left, top - tabHeight, width, height + tabHeight);
    const g = this.plateArt.clear().fillStyle(bg).lineStyle(2, 0x4d2c19);
    g.fillRoundedRect(left + 1, top + 1, width - 2, height - 2, 5);
    g.strokeRoundedRect(left + 1, top + 1, width - 2, height - 2, 5);
    // Etiqueta do papel: uma aba na cor do papel, encostada na borda de cima da placa.
    this.roleTag.setText(roleName[role]);
    const tabWidth = Math.ceil(this.roleTag.width * 0.5) + 10;
    const tabX = left + 6;
    const tabRadius = { tl: 4, tr: 4, bl: 0, br: 0 };
    g.fillStyle(roleColor[role]).fillRoundedRect(tabX, top - tabHeight + 2, tabWidth, tabHeight, tabRadius);
    g.lineStyle(1.5, 0x4d2c19).strokeRoundedRect(tabX, top - tabHeight + 2, tabWidth, tabHeight, tabRadius);
    this.roleTag.setPosition(tabX + 5, top - tabHeight / 2 + 2);
    this.campaignTag.setVisible(this.campaignBadge !== null).setText(this.campaignBadge ?? '')
      .setPosition(width / 2 - 6, top - tabHeight / 2 + 2);
    // O selo do duelo fica na mesma borda; se a placa também tem o selo de campanha, ele vai para a esquerda dele.
    const arenaRight = width / 2 - 6 - (this.campaignBadge === null ? 0 : Math.ceil(this.campaignTag.width * 0.5) + 4);
    this.arenaTag.setVisible(this.arenaBadge !== null).setText(this.arenaBadge ?? '')
      .setPosition(arenaRight, top - tabHeight / 2 + 2);
    const emblemY = top + 11;
    this.title.setPosition(left + 7, emblemY).setColor(ink);
    fitText(this.title, title, width - (compact ? 24 : 14), 22);
    this.status.setVisible(!compact);
    if (compact) g.fillStyle(state === 'falhou' ? 0xffffff : statusColor[state]).fillCircle(width / 2 - 8, emblemY, 3);
    else {
      this.status.setPosition(left + 6, top + 24).setColor(ink);
      this.status.style.syncFont(this.status.canvas, this.status.context);
      fitText(this.status, line, width - 12 - this.status.context.measureText(time).width * 0.5);
      this.status.setText(this.status.text + time);
      if (ratio !== null) {
        g.fillStyle(0x4d2c19, 0.22).fillRect(left + 6, -5, width - 12, 3);
        g.fillStyle(ratio < 0.7 ? 0x3f8f3a : ratio <= 0.85 ? 0xd98218 : 0x9e261e)
          .fillRect(left + 6, -5, (width - 12) * ratio, 3);
      }
    }
  }

  private setupDrag(): void {
    const { sprite } = this;
    let offset = { x: 0, y: 0 };
    sprite.on('dragstart', (pointer: Phaser.Input.Pointer) => {
      if (!this.active || !this.atPost) return;
      this.dragging = true;
      this.scene.registry.set('wasDragging', true);
      this.clearHover();
      this.stopJump();
      sprite.setOrigin(0.5, 0.6667);
      this.motionClock.setPaused(this.scene.time.now, true);
      this.motionRender.hideProp();
      if (this.onScreen) this.motionRender.apply(motionBeat('rest', 0, 0, 'reduced'), this.facingLeft);
      offset = { x: sprite.x - pointer.worldX, y: sprite.y - pointer.worldY };
      this.scene.input.setDefaultCursor('grabbing');
    });
    sprite.on('drag', (pointer: Phaser.Input.Pointer) => {
      if (!this.dragging) return;
      const next = clampToLand({ x: pointer.worldX + offset.x, y: pointer.worldY + offset.y });
      if (next.x !== sprite.x) {
        this.facingLeft = next.x < sprite.x;
        sprite.setFlipX(this.facingLeft);
      }
      sprite.setPosition(next.x, next.y);
      this.motionRender.follow(next.x, next.y, this.facingLeft);
      this.labelsChanged();
    });
    sprite.on('dragend', () => {
      if (!this.dragging || !this.active) return;
      this.endDrag();
      this.post = { x: sprite.x, y: sprite.y };
      savePost(this.hero.id, this.door, this.post);
      const time = this.scene.time.now;
      this.motionClock.setPaused(time, this.motionMode !== 'full');
      this.applyPost(time);
      this.labelsChanged();
    });
  }

  private endDrag(): void {
    if (!this.dragging) return;
    this.dragging = false;
    if (this.scene.input?.manager) this.scene.input.setDefaultCursor('default');
  }

  private hover(pointer: Phaser.Input.Pointer): void {
    if (this.dragging) return;
    if (this.scene.registry.get('wasDragging') === true && pointer.isDown) return;
    const bounds = this.scene.game.canvas.getBoundingClientRect();
    this.hovered = true;
    this.plate.setDepth(6500);
    store.set({ hoveredHero: { hero: this.hero,
      x: bounds.left + pointer.x * bounds.width / this.scene.scale.gameSize.width,
      y: bounds.top + pointer.y * bounds.height / this.scene.scale.gameSize.height } });
  }

  clearHover(): void {
    if (!this.hovered) return;
    this.hovered = false;
    if (this.plate.scene) this.plate.setDepth(6000);
    if (store.get().hoveredHero?.hero.id === this.hero.id) store.set({ hoveredHero: null });
  }

  private walkTo({ x, y }: Point, onComplete: () => void): void {
    const facingLeft = x < this.sprite.x;
    if (this.onScreen) this.motionRender.startWalk(facingLeft);
    else this.deferredWalkFacing = facingLeft;
    const duration = Math.hypot(x - this.sprite.x, y - this.sprite.y) / 120 * 1000;
    this.move({ targets: this.sprite, x, y, duration }, onComplete);
  }

  private cancelMove(): void {
    ++this.moveToken;
    this.tween?.remove();
    this.tween = undefined;
  }

  private move(config: Phaser.Types.Tweens.TweenBuilderConfig, onComplete: () => void): void {
    this.cancelMove();
    const token = this.moveToken;
    const phase = this.phase;
    this.tween = this.scene.tweens.add({ ...config, onComplete: () => {
      if (token !== this.moveToken || phase !== this.phase || !this.active) return;
      ++this.moveToken;
      this.tween = undefined;
      onComplete();
    } });
  }
}
