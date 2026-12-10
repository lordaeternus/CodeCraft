import Phaser from 'phaser';
import { LEVEL_BUILDINGS, SLOTS } from '../../shared/layout';
import type { ProjectView, RepoHealthView } from '../../shared/types';
import { repoTagSegments } from '../repoHealthView';
import { store } from '../store';
import { isMapClick } from './mapGeometry';
import { createRepoTag } from './repoTag';
import { createRibbon } from './ribbon';

const HEIGHTS = [192, 192, 192, 256, 256, 256, 320, 256] as const;
// Regra do plano (base - altura - 6), presa ao topo do mundo: na fileira de cima o mosteiro (320 px) jogaria o selo para fora da tela.
// A faixa do nome está em y + 24 (48 px de altura); a etiqueta do raio-X fica logo abaixo dela.
const TAG_OFFSET = 64;
const alertY = (y: number, level: number) => Math.max(y - HEIGHTS[level - 1] - 6, 16);

function createBadge(scene: Phaser.Scene, color: string, fill: number) {
  const background = scene.add.graphics();
  const label = scene.add.text(0, 0, '', {
    fontFamily: '"Segoe UI", sans-serif', fontSize: '22px', fontStyle: 'bold', color,
  }).setOrigin(0.5);
  const container = scene.add.container(0, 0, [background, label]).setDepth(5800);
  const hitArea = new Phaser.Geom.Rectangle();
  return {
    container,
    makeClickable(select: (pointer: Phaser.Input.Pointer) => void) {
      container.setInteractive(hitArea, Phaser.Geom.Rectangle.Contains).on('pointerup', select);
      container.input!.cursor = 'pointer';
    },
    update(x: number, y: number, count: number, prefix = '') {
      container.setPosition(x, y).setVisible(count > 0);
      label.setText(`${prefix}${count}`);
      const width = Math.max(30, label.width + 18);
      hitArea.setTo(-width / 2, -15, width, 30);
      background.clear().fillStyle(fill).fillRoundedRect(hitArea.x, hitArea.y, width, 30, 15);
    },
  };
}

export class Building {
  private readonly image: Phaser.GameObjects.Image;
  private readonly alert: Phaser.GameObjects.Text;
  private readonly fire: Phaser.GameObjects.Sprite;
  private readonly shadow: Phaser.GameObjects.Image;
  private readonly overflow: ReturnType<typeof createBadge>;
  private readonly activeCount: ReturnType<typeof createBadge>;
  private readonly pulse: Phaser.Tweens.Tween;
  private readonly repoTag: ReturnType<typeof createRepoTag>;
  private ribbon: Phaser.GameObjects.Container;
  private bounce: Phaser.Tweens.Tween;
  private project: ProjectView;

  constructor(private readonly scene: Phaser.Scene, project: ProjectView & { slot: number }, health?: RepoHealthView, processRunning = false) {
    this.project = project;
    const { id, slot, color, title, level, needsYou, failed } = project;
    const { x, y } = SLOTS[slot];
    this.shadow = scene.add.image(x, y + 8, 'shadow').setOrigin(0.5).setScale(1.35, 0.7).setAlpha(0.32).setDepth(y - 5);
    this.image = scene.add.image(x, y + 12, `${color}_building_${LEVEL_BUILDINGS[level - 1]}`)
      .setOrigin(0.5, 1).setDepth(y).setInteractive({ useHandCursor: true });
    const select = (pointer: Phaser.Input.Pointer) => {
      if (isMapClick(pointer, scene.game.canvas, scene.registry.get('wasDragging'), store.get().lastPanelClosedAt)) store.set({ selection: { kind: 'project', id } });
    };
    this.image.on('pointerup', select);
    this.image.on('pointerover', () => this.hover(1.03));
    this.image.on('pointerout', () => this.hover(1));
    this.ribbon = createRibbon(scene, x, y + 24, title, color);
    this.repoTag = createRepoTag(scene);
    this.repoTag.update(x, y + TAG_OFFSET, repoTagSegments(health, { processRunning }));
    this.overflow = createBadge(scene, '#241912', 0xf5c842);
    this.overflow.makeClickable(select);
    this.activeCount = createBadge(scene, '#ffffff', 0x286332);
    this.pulse = scene.tweens.add({ targets: this.activeCount.container, scale: 1.08, duration: 1000, yoyo: true, repeat: -1 });
    this.updateBadges(project, x, y);
    this.alert = scene.add.text(x, alertY(y, level), '!', {
      fontFamily: 'Georgia, serif', fontSize: '44px', fontStyle: 'bold', color: '#ffd84a',
    }).setOrigin(0.5, 0).setStroke('#2b2118', 6).setDepth(7500).setVisible(needsYou > 0);
    this.bounce = this.startBounce();
    this.fire = scene.add.sprite(x, y - 118, 'fx_fire').setOrigin(0.5).setDepth(y + 1)
      .play('fx_fire').setVisible(failed > 0);
  }

  /** Faixa do nome + etiqueta do raio-X: os rótulos dos heróis desviam dos dois. */
  get ribbonBounds(): Phaser.Geom.Rectangle {
    const tag = this.repoTag.bounds();
    return tag.width > 0 ? Phaser.Geom.Rectangle.Union(this.ribbon.getBounds(), tag) : this.ribbon.getBounds();
  }

  update(project: ProjectView, health?: RepoHealthView, processRunning = false): void {
    const { slot, color, title, level, needsYou, failed } = project;
    if (slot === null) return;
    const { x, y } = SLOTS[slot];
    const moved = slot !== this.project.slot;
    const levelChanged = level !== this.project.level;
    const colorChanged = color !== this.project.color;
    if (levelChanged || colorChanged) this.image.setTexture(`${color}_building_${LEVEL_BUILDINGS[level - 1]}`);
    if (moved) {
      this.image.setPosition(x, y + 12).setDepth(y);
      this.shadow.setPosition(x, y + 8).setDepth(y - 5);
      this.fire.setPosition(x, y - 118).setDepth(y + 1);
    }
    if (colorChanged || title !== this.project.title) {
      this.ribbon.destroy();
      this.ribbon = createRibbon(this.scene, x, y + 24, title, color);
    } else if (moved) {
      this.ribbon.setPosition(x, y + 24);
    }
    if (moved || levelChanged) {
      this.bounce.remove();
      this.alert.setPosition(x, alertY(y, level));
      this.bounce = this.startBounce();
    }
    this.alert.setVisible(needsYou > 0);
    this.fire.setVisible(failed > 0);
    this.repoTag.update(x, y + TAG_OFFSET, repoTagSegments(health, { processRunning }));
    this.updateBadges(project, x, y);
    if (failed > this.project.failed) {
      const explosion = this.scene.add.sprite(x, y - 100, 'fx_explosion').setDepth(y + 2);
      explosion.once('animationcomplete', () => explosion.destroy()).play({ key: 'fx_explosion', repeat: 0 });
    }
    this.project = project;
  }

  destroy(): void {
    this.bounce.remove();
    this.pulse.remove();
    this.scene.tweens.killTweensOf(this.image);
    this.shadow.destroy();
    this.overflow.container.destroy();
    this.activeCount.container.destroy();
    this.alert.destroy();
    this.fire.destroy();
    this.ribbon.destroy();
    this.repoTag.destroy();
    this.image.destroy();
  }

  private updateBadges({ overflowHeroes, running, level }: ProjectView, x: number, y: number): void {
    const badgeX = x + 82;
    this.overflow.update(badgeX, y - 10, overflowHeroes, '+');
    this.activeCount.update(badgeX, alertY(y, level) + 38, running);
  }

  private hover(scale: number): void {
    this.scene.tweens.killTweensOf(this.image);
    this.scene.tweens.add({ targets: this.image, scale, duration: 120 });
  }

  private startBounce(): Phaser.Tweens.Tween {
    return this.scene.tweens.add({ targets: this.alert, y: this.alert.y - 10, yoyo: true, repeat: -1, duration: 500 });
  }
}
