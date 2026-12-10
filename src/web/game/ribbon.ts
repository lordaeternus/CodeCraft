import type Phaser from 'phaser';
import { RIBBON_ROW } from '../../shared/layout';
import type { FactionColor } from '../../shared/types';

export function createRibbon(scene: Phaser.Scene, x: number, y: number, text: string, color: FactionColor): Phaser.GameObjects.Container {
  const tex = scene.textures.get('ribbons');
  if (!tex.has('ribbon_0_l')) {
    for (const row of Object.values(RIBBON_ROW)) {
      tex.add(`ribbon_${row}_l`, 0, 0, row * 128, 128, 128);
      tex.add(`ribbon_${row}_m`, 0, 192, row * 128, 64, 128);
      tex.add(`ribbon_${row}_r`, 0, 320, row * 128, 128, 128);
    }
  }

  const chars = [...text];
  const label = scene.add.text(0, -3, chars.length > 18 ? `${chars.slice(0, 17).join('')}…` : text, {
    fontFamily: 'Georgia, serif', fontSize: '32px', fontStyle: 'bold', color: '#ffffff',
  }).setOrigin(0.5).setShadow(0, 4, 'rgba(0,0,0,0.55)', 0).setScale(0.5);
  const mid = Math.max(56, Math.ceil(label.displayWidth) + 20);
  const row = RIBBON_ROW[color];
  const left = scene.add.image(-(mid / 2 + 24), 0, 'ribbons', `ribbon_${row}_l`).setDisplaySize(48, 48);
  const middle = scene.add.image(0, 0, 'ribbons', `ribbon_${row}_m`).setDisplaySize(mid, 48);
  const right = scene.add.image(mid / 2 + 24, 0, 'ribbons', `ribbon_${row}_r`).setDisplaySize(48, 48);
  return scene.add.container(x, y, [left, middle, right, label]).setDepth(5000);
}
