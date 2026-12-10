import Phaser from 'phaser';
import { MapScene } from './MapScene';

export interface ManifestEntry {
  key: string;
  url: string;
  type: 'image' | 'sheet';
  width: number;
  height: number;
  frameWidth?: number;
  frameHeight?: number;
  frames?: number;
}

export function startGame(manifest: ManifestEntry[]): Phaser.Game {
  const game = new Phaser.Game({
    type: new URLSearchParams(location.search).has('canvas') ? Phaser.CANVAS : Phaser.AUTO,
    parent: 'game',
    width: 1920,
    height: 1408,
    backgroundColor: '#47aba9',
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH, autoRound: true },
    render: { antialias: true, pixelArt: false },
    scene: [MapScene],
    callbacks: {
      preBoot: (game) => { game.registry.set('manifest', manifest); },
      postBoot: (game) => {
        const parent = document.getElementById('game');
        if (!parent) return;
        const observer = new ResizeObserver(() => {
          game.scale.getParentBounds();
          game.scale.refresh();
        });
        observer.observe(parent);
        game.events.once(Phaser.Core.Events.DESTROY, () => observer.disconnect());
      },
    },
  });
  return game;
}
