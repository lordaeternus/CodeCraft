import Phaser from 'phaser';
import type { RepoTagSegment, RepoTagTone } from '../repoHealthView';

// A etiqueta tem fundo escuro próprio, então o contraste vale nos temas escuro e pergaminho.
const TONE_COLOR: Record<RepoTagTone, string> = { branch: '#fdf6e4', dirty: '#ffc24a', running: '#6fe08a' };
const HEIGHT = 26;
const PADDING = 10;
const GAP = 8;

/** Mini-etiqueta tática abaixo da faixa do prédio: `⎇ main  •3`. Sem peças, fica escondida. */
export function createRepoTag(scene: Phaser.Scene) {
  const background = scene.add.graphics();
  const container = scene.add.container(0, 0, [background]).setDepth(5001).setVisible(false);
  let texts: Phaser.GameObjects.Text[] = [];
  let key = '';
  let width = 0;
  return {
    update(x: number, y: number, segments: RepoTagSegment[]): void {
      container.setPosition(x, y).setVisible(segments.length > 0);
      const next = segments.map(({ text, tone }) => `${tone}:${text}`).join('|');
      if (next === key) return;
      key = next;
      for (const text of texts) text.destroy();
      texts = segments.map(({ text, tone }) => scene.add.text(0, 0, text, {
        fontFamily: '"Segoe UI", sans-serif', fontSize: '16px', fontStyle: 'bold', color: TONE_COLOR[tone],
      }).setOrigin(0, 0.5));
      width = texts.reduce((total, text) => total + text.width, 0) + GAP * Math.max(0, texts.length - 1) + PADDING * 2;
      let cursor = -width / 2 + PADDING;
      for (const text of texts) {
        text.setX(cursor);
        cursor += text.width + GAP;
      }
      container.add(texts);
      background.clear().fillStyle(0x241912, 0.84).fillRoundedRect(-width / 2, -HEIGHT / 2, width, HEIGHT, 8)
        .lineStyle(1, 0x6b3f24, 1).strokeRoundedRect(-width / 2, -HEIGHT / 2, width, HEIGHT, 8);
    },
    /** Retângulo ocupado no mundo (vazio quando escondida), para os rótulos dos heróis desviarem dele. */
    bounds(): Phaser.Geom.Rectangle {
      return container.visible ? new Phaser.Geom.Rectangle(container.x - width / 2, container.y - HEIGHT / 2, width, HEIGHT)
        : new Phaser.Geom.Rectangle(container.x, container.y, 0, 0);
    },
    destroy(): void { container.destroy(); },
  };
}
