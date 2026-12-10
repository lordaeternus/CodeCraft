import Phaser from 'phaser';
import { resolveLabelCollisions, type LabelBoxInput, type RectObstacle } from '../../shared/labelLayout';
import { DOOR_DY, HQ, LAND, SLOTS, TILE, WORLD, YARD_SPOTS } from '../../shared/layout';
import type { HeroView, ProjectView } from '../../shared/types';

import { arenaMapData, type ArenaMapData } from '../arenaView';
import { campaignGroups } from '../squadView';
import { sidePanelsWidth } from '../splitView';
import { store } from '../store';
import { registerAnims } from './anims';
import { Building } from './Building';
import type { ManifestEntry } from './boot';
import { cameraBus, type LabelMode } from './cameraBus';
import { Hero } from './Hero';
import { resolveHeroPose, type MotionMode } from './heroMotion';
import { isPointOnScreen, pickDispatchFlipLeft, resolveMotionMode } from './heroMotionRender';
import { didDrag, isMapClick, ROADS, zoomScrollDelta } from './mapGeometry';
import { createRibbon } from './ribbon';

const TREES = [
  [96, 150, 'tree1'], [420, 120, 'tree2'], [770, 150, 'tree4'], [1150, 150, 'tree2'], [1500, 120, 'tree1'], [1826, 150, 'tree2'],
  [92, 520, 'tree2'], [1830, 530, 'tree1'], [92, 930, 'tree1'], [1830, 940, 'tree2'], [92, 1290, 'tree3'], [1830, 1290, 'tree3'],
  [420, 560, 'tree3'], [1500, 560, 'tree4'], [420, 980, 'tree1'], [1500, 980, 'tree2'], [770, 1000, 'tree3'], [1150, 1000, 'tree3'],
] as const;

type GoldPart = {
  expiresAt: number;
  object: Phaser.GameObjects.GameObject;
  tween?: Phaser.Tweens.Tween;
  flake?: true;
};
type GoldTransient = { parts: GoldPart[]; keepOnOwnerDestroy: boolean };

export class MapScene extends Phaser.Scene {
  private readonly heroes = new Map<string, Hero>();
  private readonly dismissed = new Set<string>();
  private readonly leaving = new Set<Hero>();
  private readonly gold = new Map<string, GoldTransient>();
  private motionMode: MotionMode = 'full';
  private readonly freeze = new URLSearchParams(location.search).get('freeze') === '1';
  private labelMode: LabelMode = 'full';
  private obstacles: RectObstacle[] = [];
  private labelsDirty = true;
  private linksDirty = true;
  private links!: Phaser.GameObjects.Graphics;
  private squadLines!: Phaser.GameObjects.Graphics;
  private squadColor = 0;
  /** Linha tracejada dos duelos da Arena: um único objeto, limpo e redesenhado; nada se acumula quando um duelo acaba. */
  private arenaLines!: Phaser.GameObjects.Graphics;
  private arenaColor = 0;
  private arenaPairs: ArenaMapData['pairs'] = [];
  private cssColors = { ink: '', gold: '', teal: '' };
  private lastLabelsAt = Number.NEGATIVE_INFINITY;
  private squads: ReturnType<typeof campaignGroups> = [];
  private readonly invalidateLabels = () => { this.labelsDirty = true; };

  preload(): void {
    const manifest = this.registry.get('manifest') as ManifestEntry[];
    for (const { key, url, type, frameWidth, frameHeight } of manifest) {
      if (type === 'sheet') this.load.spritesheet(key, url, { frameWidth: frameWidth!, frameHeight });
      else this.load.image(key, url);
    }
  }

  create(): void {
    const manifest = this.registry.get('manifest') as ManifestEntry[];
    registerAnims(this, manifest);
    const { width, height, tile } = WORLD;
    const { r0, r1, c0, c1 } = LAND;
    this.add.tileSprite(0, 0, width, height, 'water').setOrigin(0).setDepth(-100);

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (r === r0 || r === r1 || c === c0 || c === c1) {
          this.add.sprite(c * tile - tile, r * tile - tile, 'foam').setOrigin(0).setDepth(-90).play('foam');
        }
      }
    }
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const left = c === c0, right = c === c1;
        const frame = r === r0 ? (left ? TILE.TL : right ? TILE.TR : TILE.T)
          : r === r1 ? (left ? TILE.BL : right ? TILE.BR : TILE.B)
          : left ? TILE.L : right ? TILE.R : TILE.C;
        this.add.image(c * tile, r * tile, 'tiles', frame).setOrigin(0).setDepth(-80);
      }
    }

    this.drawRoads();
    this.add.sprite(6, 560, 'water_rock').setOrigin(0).setDepth(-85).play('water_rock');
    this.add.sprite(1855, 1040, 'water_rock2').setOrigin(0).setDepth(-85).play('water_rock2');
    this.add.sprite(1876, 600, 'duck').setOrigin(0).setDepth(-85).play('duck');
    for (const [x, y, key] of TREES) {
      const sprite = this.add.sprite(x, y + 16, key).setOrigin(0.5, 1).setDepth(y).play(key);
      sprite.anims.setProgress(Math.random());
    }
    for (const [x, y, key] of [[770, 560, 'bush1'], [1150, 560, 'bush2'], [420, 1310, 'bush3'], [1500, 1310, 'bush4']] as const) {
      this.add.sprite(x, y + 40, key).setOrigin(0.5, 1).setDepth(y).play(key);
    }
    for (const [x, y, key] of [[800, 640, 'rock1'], [1130, 860, 'rock2'], [770, 1300, 'rock3'], [1150, 1300, 'rock4']] as const) {
      this.add.image(x, y + 16, key).setOrigin(0.5, 1).setDepth(y);
    }
    this.add.image(960, 748, 'gold_stone').setOrigin(0.5, 1).setDepth(720);
    const shine = this.add.sprite(960, 748, 'gold_stone_shine').setOrigin(0.5, 1).setDepth(721).setVisible(false);
    shine.on('animationcomplete', () => shine.setVisible(false));
    this.time.addEvent({ delay: 4000, loop: true, callback: () => {
      shine.setVisible(true).play({ key: 'gold_stone_shine', repeat: 0 });
    } });
    for (const [x, y] of [[850, 800], [1070, 780], [960, 870]]) this.addSheep(x, y);

    this.add.image(HQ.x, HQ.y + 8, 'shadow').setScale(1.35, 0.7).setAlpha(0.32).setDepth(HQ.y - 5);
    this.add.image(HQ.x, HQ.y + 12, 'Blue_building_castle').setOrigin(0.5, 1).setDepth(HQ.y)
      .setInteractive({ useHandCursor: true })
      .on('pointerup', (pointer: Phaser.Input.Pointer) => {
        if (isMapClick(pointer, this.game.canvas, this.registry.get('wasDragging'), store.get().lastPanelClosedAt)) store.set({ selection: { kind: 'mission', projectId: null } });
      });
    const guard = 'Blue_lancer_idle';
    for (const [dx, startFrame] of [[-120, 0], [120, 5]]) {
      this.add.sprite(HQ.x + dx, HQ.y + 60, guard).setOrigin(0.5, 0.6).setDepth(HQ.y + 40).play({ key: guard, startFrame });
    }
    const hqRibbon = createRibbon(this, HQ.x, HQ.y + 24, 'Quartel-General', 'Blue');
    this.links = this.add.graphics().setDepth(10);
    this.squadLines = this.add.graphics().setDepth(11);
    this.arenaLines = this.add.graphics().setDepth(12);
    // Lido uma vez só: getComputedStyle a cada herói criado força recálculo de estilo.
    const css = getComputedStyle(document.documentElement);
    this.cssColors = { ink: css.getPropertyValue('--ink').trim(), gold: css.getPropertyValue('--gold-bright').trim(), teal: css.getPropertyValue('--teal').trim() };
    this.squadColor = Phaser.Display.Color.HexStringToColor(this.cssColors.gold).color;
    this.arenaColor = Phaser.Display.Color.HexStringToColor(this.cssColors.teal).color;

    for (const [x, y, key] of [[1180, -70, 'cloud1'], [-380, 340, 'cloud2'], [-160, 1040, 'cloud3'], [1630, 1150, 'cloud4']] as const) {
      const cloud = this.add.image(x, y, key).setOrigin(0).setAlpha(0.85).setDepth(7000);
      this.tweens.add({ targets: cloud, x: x + 200, duration: 40_000, yoyo: true, repeat: -1 });
    }

    const veil = this.add.rectangle(0, 0, width, height, 0x0b1d3a, 0.45).setOrigin(0).setDepth(8000);
    const buildings = new Map<string, Building>();
    let lastWorld: ReturnType<typeof store.get>['world'] | undefined;
    let lastRepoHealth: ReturnType<typeof store.get>['repoHealth'] | undefined;
    let lastRunning: ReturnType<typeof store.get>['runnerRunningProjects'] | undefined;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncMotionMode = () => this.setMotionMode(resolveMotionMode(store.get().viewMode, document.hidden, reducedMotion.matches));
    reducedMotion.addEventListener('change', syncMotionMode);
    document.addEventListener('visibilitychange', syncMotionMode);
    const syncWorld = () => {
      syncMotionMode();
      const { world, selection, repoHealth, runnerRunningProjects } = store.get();
      if (world !== lastWorld || repoHealth !== lastRepoHealth || runnerRunningProjects !== lastRunning) {
        lastWorld = world;
        lastRepoHealth = repoHealth;
        lastRunning = runnerRunningProjects;
        syncWorldObjects(world, repoHealth, runnerRunningProjects);
      }
      for (const [id, hero] of this.heroes) hero.setSelected(selection?.kind === 'hero' && selection.id === id);
    };
    const syncWorldObjects = ({ projects, heroes, t3, campaigns, arenas }: ReturnType<typeof store.get>['world'], repoHealth: ReturnType<typeof store.get>['repoHealth'], running: readonly string[]) => {
      veil.setVisible(t3.status !== 'ok');
      const visibleIds = new Set<string>();
      for (const project of projects) {
        if (project.slot === null) continue;
        visibleIds.add(project.id);
        const building = buildings.get(project.id);
        const processRunning = running.includes(project.id);
        if (building) building.update(project, repoHealth[project.id], processRunning);
        else buildings.set(project.id, new Building(this, { ...project, slot: project.slot }, repoHealth[project.id], processRunning));
      }
      for (const [id, building] of buildings) {
        if (visibleIds.has(id)) continue;
        building.destroy();
        buildings.delete(id);
      }
      this.obstacles = [hqRibbon.getBounds(), ...[...buildings.values()].map((building) => building.ribbonBounds)];
      this.syncHeroes(heroes, projects);
      this.squads = campaignGroups(campaigns ?? [], new Set(this.heroes.keys()));
      const badges = new Map(this.squads.flatMap(({ ids, badge }) => ids.map(id => [id, badge] as const)));
      for (const [id, hero] of this.heroes) hero.setCampaignBadge(badges.get(id) ?? null);
      // Todo herói recebe o selo (ou `null`): quando o duelo acaba ou o herói some, nada fica para trás.
      const arena = arenaMapData(arenas ?? [], new Set(this.heroes.keys()));
      for (const [id, hero] of this.heroes) hero.setArenaBadge(arena.badges.get(id) ?? null);
      this.arenaPairs = arena.pairs;
      this.linksDirty = true;
      this.invalidateLabels();
    };
    syncWorld();
    const unsubscribe = store.subscribe(syncWorld);
    const stopCamera = this.setupCamera();
    cameraBus.setLabelMode(store.get().labelMode);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      unsubscribe();
      reducedMotion.removeEventListener('change', syncMotionMode);
      document.removeEventListener('visibilitychange', syncMotionMode);
      stopCamera();
      if (store.get().hoveredHero) store.set({ hoveredHero: null });
      if (this.arenaLines.scene) this.arenaLines.destroy();
      this.arenaPairs = [];
      for (const hero of this.heroes.values()) hero.destroy();
      for (const hero of this.leaving) hero.destroy();
      this.pruneGold(() => true);
      this.heroes.clear();
      this.dismissed.clear();
      this.leaving.clear();
    });
  }

  private setMotionMode(mode: MotionMode): void {
    if (mode === this.motionMode) return;
    this.motionMode = mode;
    if (mode !== 'full') this.pruneGold((part) => mode === 'suspended' || part.tween !== undefined);
    for (const hero of this.heroes.values()) hero.setMotionMode(mode);
    for (const hero of this.leaving) {
      hero.setMotionMode(mode);
      if (!hero.active) this.leaving.delete(hero);
    }
  }

  private drawRoads(): void {
    const roads = this.add.graphics().setDepth(-75);
    for (const [radius, color] of [[19, 0x8d7448], [16, 0xcbb07b]]) {
      roads.fillStyle(color);
      for (const [a, b] of ROADS) {
        // Faz a trilha entrar sob o sprite: a origem da porta já fica à frente do prédio.
        const leadIn = a.x === b.x ? DOOR_DY : 0;
        roads.fillRoundedRect(a.x - radius, a.y - radius - leadIn,
          b.x - a.x + radius * 2, b.y - a.y + radius * 2 + leadIn, radius);
      }
    }
    const rng = new Phaser.Math.RandomDataGenerator(['road']);
    roads.fillStyle(0x927854, 0.36);
    for (const [a, b] of ROADS) {
      const length = Phaser.Math.Distance.Between(a.x, a.y, b.x, b.y);
      for (let i = 0; i < length; i += 9) {
        const t = i / length;
        roads.fillEllipse(Phaser.Math.Linear(a.x, b.x, t) + rng.between(-11, 11),
          Phaser.Math.Linear(a.y, b.y, t) + rng.between(-11, 11), rng.between(3, 7), rng.between(2, 4));
      }
    }
  }

  private addSheep(x: number, y: number): void {
    const sheep = this.add.sprite(x, y + 44, 'sheep_idle').setOrigin(0.5, 1).setDepth(y).play('sheep_idle');
    const graze = () => {
      this.time.delayedCall(Phaser.Math.Between(3000, 6000), () => {
        sheep.play('sheep_grass');
        this.time.delayedCall(Phaser.Math.Between(3000, 6000), () => {
          const target = Phaser.Geom.Circle.Random(new Phaser.Geom.Circle(x, y + 44, 60));
          if (Phaser.Math.Distance.Between(sheep.x, sheep.y, target.x, target.y) < 8) {
            sheep.play('sheep_idle');
            graze();
            return;
          }
          sheep.setFlipX(target.x < sheep.x).play('sheep_move');
          this.tweens.add({ targets: sheep, x: target.x, y: target.y, duration: 2300,
            onUpdate: () => sheep.setDepth(sheep.y - 44),
            onComplete: () => { sheep.play('sheep_idle'); graze(); },
          });
        });
      });
    };
    graze();
  }

  private setupCamera(): () => void {
    const cam = this.cameras.main;
    cam.setBounds(-120, -40, WORLD.width + 600, WORLD.height + 120);
    const zoomAt = (x: number, y: number, zoom: number) => {
      const next = Phaser.Math.Clamp(zoom, 0.85, 2.5);
      // Equivale a worldBefore - worldAfter sem depender da matriz de Phaser do último render.
      cam.scrollX += zoomScrollDelta(x - cam.x - cam.width * cam.originX, cam.zoom, next);
      cam.scrollY += zoomScrollDelta(y - cam.y - cam.height * cam.originY, cam.zoom, next);
      cam.setZoom(next);
    };
    const resetView = () => { cam.panEffect.reset(); cam.setZoom(1).centerOn(WORLD.width / 2, WORLD.height / 2); };
    // O ponteiro saiu do mapa (barra, painel lateral ou fora da janela): o Phaser não avisa o herói.
    this.input.on('gameout', () => { for (const hero of this.heroes.values()) hero.clearHover(); });
    this.input.on('wheel', (pointer: Phaser.Input.Pointer, _objects: unknown, _dx: number, dy: number) => {
      cam.panEffect.reset();
      zoomAt(pointer.x, pointer.y, cam.zoom - dy * 0.0012);
    });

    let dragStart = { x: 0, y: 0 };
    let dragPosition = dragStart;
    let lastEmptyClick = -Infinity;
    // Apertar em cima de um herói arrasta o herói, não o mapa.
    let grabbedHero = false;
    this.input.dragDistanceThreshold = 6;
    this.input.on('pointerdown', ({ x, y }: Phaser.Input.Pointer, objects: Phaser.GameObjects.GameObject[]) => {
      dragStart = dragPosition = { x, y };
      grabbedHero = objects.some((object) => object.getData('draggableHero') === true);
      this.registry.set('wasDragging', false);
    });
    this.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
      // Só arrasta o mapa quem apertou em cima do próprio mapa (não ao selecionar texto num painel que passa da borda).
      if (!pointer.isDown || grabbedHero || pointer.downElement !== this.game.canvas) return;
      if (this.registry.get('wasDragging') !== true) {
        if (!didDrag(dragStart, pointer)) return;
        this.registry.set('wasDragging', true);
        cam.panEffect.reset();
        lastEmptyClick = -Infinity;
      }
      cam.scrollX -= (pointer.x - dragPosition.x) / cam.zoom;
      cam.scrollY -= (pointer.y - dragPosition.y) / cam.zoom;
      dragPosition = { x: pointer.x, y: pointer.y };
    });
    this.input.on('pointerup', (pointer: Phaser.Input.Pointer, objects: Phaser.GameObjects.GameObject[]) => {
      // Soltar o mouse sobre um painel (fim de seleção de texto, X de fechar) não é clique no mapa.
      if (objects.length || !isMapClick(pointer, this.game.canvas, this.registry.get('wasDragging'))) {
        lastEmptyClick = -Infinity;
        return;
      }
      store.set({ selection: null });
      const now = performance.now();
      if (now - lastEmptyClick < 300) { resetView(); lastEmptyClick = -Infinity; }
      else lastEmptyClick = now;
    });

    return cameraBus.subscribe((command) => {
      switch (command.type) {
        case 'setLabelMode':
          if (this.labelMode !== command.mode) {
            this.labelMode = command.mode;
            this.registry.set('labelMode', command.mode);
            for (const hero of this.heroes.values()) hero.setLabelMode(command.mode);
            this.recomputeLabels();
          }
          break;
        case 'resetView': resetView(); break;
        case 'zoomIn':
        case 'zoomOut':
          cam.panEffect.reset();
          zoomAt(cam.centerX, cam.centerY, cam.zoom + (command.type === 'zoomIn' ? 0.25 : -0.25));
          break;
        case 'focusHero':
        case 'focusProject': {
          const { world, selection, chatWide, splitThreadId } = store.get();
          const hero = command.type === 'focusHero' ? this.heroes.get(command.id) : undefined;
          const projectId = command.type === 'focusProject' ? command.id
            : world.allHeroes.find(({ id }) => id === command.id)?.projectId;
          const slot = world.projects.find(({ id }) => id === projectId)?.slot;
          const target = hero?.position ?? (slot == null ? undefined : SLOTS[slot]);
          // Painéis à direita (projeto, conversa, conversa ampliada, Split View) cobrem parte do mapa: centraliza no que sobra.
          const covered = sidePanelsWidth({ selection, chatWide, splitThreadId, viewportWidth: window.innerWidth });
          const panelOffsetX = covered / 2 / cam.zoom;
          if (target) cam.pan(target.x + panelOffsetX, target.y, 380, 'Cubic.easeOut', true);
          break;
        }
      }
    });
  }

  update(time: number): void {
    this.pruneGold((part) => time >= part.expiresAt);
    const now = Date.now();
    const worldView = this.cameras?.main?.worldView;
    for (const hero of this.heroes.values()) {
      hero.setOnScreen(isPointOnScreen(hero.position, worldView, 120));
      if (hero.tick(time, now)) this.linksDirty = true;
    }
    for (const hero of this.leaving) {
      if (!hero.active) {
        this.leaving.delete(hero);
        continue;
      }
      hero.setOnScreen(isPointOnScreen(hero.position, worldView, 120));
      hero.tick(time, now);
    }
    // Durante o arrasto de um herói, as placas são recalculadas no máximo a cada 50 ms.
    if (this.labelsDirty && (time - this.lastLabelsAt >= 50 || ![...this.heroes.values()].some((hero) => hero.isDragging))) {
      this.lastLabelsAt = time;
      this.recomputeLabels();
    }
    if (this.linksDirty) {
      this.drawTacticalLinks();
      this.drawSquadLines();
      this.drawArenaLines();
    }
  }

  private recomputeLabels(): void {
    this.labelsDirty = false;
    const inputs: LabelBoxInput[] = [];
    const bodies: RectObstacle[] = [];
    for (const hero of this.heroes.values()) {
      const box = hero.labelBox;
      if (box) inputs.push(box);
      const body = hero.bodyBox;
      if (body) bodies.push(body);
    }
    const placed = resolveLabelCollisions(inputs, [...this.obstacles, ...bodies], { minX: 0, minY: 0, maxX: WORLD.width, maxY: WORLD.height });
    for (const result of placed) this.heroes.get(result.id)?.placeLabel(result);
  }

  private drawTacticalLinks(): void {
    this.linksDirty = false;
    this.links.clear().lineStyle(2, 0xffe173, 0.68);
    for (const hero of this.heroes.values()) {
      const leader = hero.view.parentId === null ? undefined : this.heroes.get(hero.view.parentId);
      if (!leader || leader.view.projectId !== hero.view.projectId) continue;
      const { x, y } = leader.position;
      const dx = hero.position.x - x;
      const dy = hero.position.y - y;
      const length = Math.hypot(dx, dy);
      for (let start = 0; start < length; start += 14) {
        const from = start / length;
        const to = Math.min(start + 8, length) / length;
        this.links.lineBetween(x + dx * from, y + dy * from, x + dx * to, y + dy * to);
      }
    }
  }

  private drawSquadLines(): void {
    this.squadLines.clear().lineStyle(3, this.squadColor, 0.95);
    for (const { ids } of this.squads) {
      for (let index = 1; index < ids.length; index++) {
        const from = this.heroes.get(ids[index - 1])?.position;
        const to = this.heroes.get(ids[index])?.position;
        if (!from || !to) continue;
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const length = Math.hypot(dx, dy);
        for (let start = 0; start < length; start += 18) {
          const a = start / length;
          const b = Math.min(start + 11, length) / length;
          this.squadLines.lineBetween(from.x + dx * a, from.y + dy * a, from.x + dx * b, from.y + dy * b);
        }
      }
    }
  }

  /** Linha tracejada `--teal` entre os competidores de cada duelo ativo (2 → uma linha; 3 → triângulo). */
  private drawArenaLines(): void {
    this.arenaLines.clear().lineStyle(3, this.arenaColor, 0.95);
    for (const [firstId, secondId] of this.arenaPairs) {
      const from = this.heroes.get(firstId)?.position;
      const to = this.heroes.get(secondId)?.position;
      if (!from || !to) continue;
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      for (let start = 0; start < length; start += 16) {
        const a = start / length;
        const b = Math.min(start + 9, length) / length;
        this.arenaLines.lineBetween(from.x + dx * a, from.y + dy * a, from.x + dx * b, from.y + dy * b);
      }
    }
  }

  addGoldTransient(ownerId: string, x: number, y: number, textY: number, keepOnOwnerDestroy: boolean): void {
    if (this.motionMode === 'suspended') return;
    const now = this.time.now;
    this.deleteGold(ownerId);
    this.pruneGold((part) => now >= part.expiresAt);
    const full = this.motionMode === 'full';
    const text = this.add.text(x, textY, '+1 ouro', {
      fontFamily: '"Segoe UI", sans-serif', fontSize: '18px', fontStyle: 'bold', color: '#ffd84a',
    }).setOrigin(0.5, 1).setStroke('#2b2118', 3).setDepth(6501);
    const parts: GoldPart[] = [{ object: text, expiresAt: now + (full ? 1000 : 700) }];
    if (full) {
      parts[0].tween = this.tweens.add({ targets: text, y: textY - 40, alpha: 0, duration: 1000 });
      let flakes = 0;
      for (const effect of this.gold.values()) for (const part of effect.parts) if (part.flake) flakes++;
      if (flakes + 3 <= 12) {
        for (let i = 0; i < 3; i++) {
          const duration = 540 + i * 25;
          const flake = this.add.rectangle(x, y - 43, 4, 4, i % 2 === 0 ? 0xffe173 : 0xe4a632).setDepth(y + 1);
          const tween = this.tweens.add({ targets: flake, x: x + (i - 1) * 22, y: y - 62 - i * 9,
            angle: 110, alpha: 0, duration });
          parts.push({ object: flake, expiresAt: now + duration, tween, flake: true });
        }
      }
    }
    this.gold.set(ownerId, { parts, keepOnOwnerDestroy });
  }

  clearGoldForHero(ownerId: string): void {
    if (!this.gold.get(ownerId)?.keepOnOwnerDestroy) this.deleteGold(ownerId);
  }

  private deleteGold(ownerId: string): void {
    const effect = this.gold.get(ownerId);
    if (!effect) return;
    for (const part of effect.parts) this.destroyGoldPart(part);
    this.gold.delete(ownerId);
  }

  private pruneGold(remove: (part: GoldPart) => boolean): void {
    for (const [id, effect] of this.gold) {
      for (let i = effect.parts.length - 1; i >= 0; i--) {
        const part = effect.parts[i];
        if (!remove(part)) continue;
        this.destroyGoldPart(part);
        effect.parts.splice(i, 1);
      }
      if (!effect.parts.length) this.gold.delete(id);
    }
  }

  private destroyGoldPart(part: GoldPart): void {
    part.tween?.remove();
    if (part.object.scene) part.object.destroy();
  }

  private syncHeroes(views: HeroView[], projects: ProjectView[]): void {
    const byId = new Map(views.map((view) => [view.id, view]));
    const locations = new Map(projects.map((project) => [project.id, project]));
    const dispatchFacing = (leader: HeroView, position: { x: number; y: number }) => pickDispatchFlipLeft(
      { id: leader.id, projectId: leader.projectId, x: position.x, y: position.y },
      [...this.heroes].map(([id, hero]) => ({
        view: byId.get(id), atPost: hero.active && hero.atPost, x: hero.position.x, y: hero.position.y,
      })),
    );
    // Uma conversa que voltou a trabalhar pode entrar de novo pela porta.
    for (const id of this.dismissed) {
      if (byId.get(id)?.state !== 'concluido') this.dismissed.delete(id);
    }

    const dispatchEntered: Hero[] = [];
    for (const [id, hero] of this.heroes) {
      const view = byId.get(id);
      const project = locations.get(view?.projectId ?? hero.view.projectId);
      const slot = project?.slot == null ? undefined : SLOTS[project.slot];
      if (!slot || !view || hero.view.projectId !== view.projectId || hero.color !== project?.color
        || hero.door.x !== slot.x || hero.door.y !== slot.y + DOOR_DY) {
        this.heroes.delete(id);
        this.linksDirty = true;
        if (slot && !view) {
          this.clearGoldForHero(id);
          hero.leave();
          if (hero.active) this.leaving.add(hero);
        } else hero.destroy();
        continue;
      }
      const completed = view.state === 'concluido' && (hero.view.state === 'trabalhando' || hero.view.state === 'esperando_voce');
      if (view.parentId !== hero.view.parentId) this.linksDirty = true;
      const startsDispatch = resolveHeroPose(view, 'post') === 'dispatch' && resolveHeroPose(hero.view, 'post') !== 'dispatch';
      hero.update(view);
      if (startsDispatch) dispatchEntered.push(hero);
      if (completed) {
        hero.showGold();
        if (view.parentId !== null) {
          this.heroes.delete(id);
          this.dismissed.add(id);
          this.linksDirty = true;
          hero.leave(true);
        }
      }
    }

    for (const view of views) {
      if (this.dismissed.has(view.id) || this.heroes.has(view.id)) continue;
      const project = locations.get(view.projectId);
      if (!project || project.slot === null) continue;
      const { x, y } = SLOTS[project.slot];
      const occupied = [...this.heroes.values()].filter((hero) => hero.view.projectId === view.projectId);
      // O líder procura a partir do lugar 0; os demais a partir do 1, voltando ao 0 se só ele sobrar.
      const order = view.role === 'lider' ? YARD_SPOTS : [...YARD_SPOTS.slice(1), YARD_SPOTS[0]];
      const spot = order.find(({ dx, dy }) => !occupied.some((hero) => hero.spot.x === x + dx && hero.spot.y === y + dy));
      if (!spot) continue;
      // Uma saída anterior não pode limpar efeitos da próxima instância do mesmo id.
      for (const hero of this.leaving) {
        if (hero.view.id !== view.id) continue;
        hero.destroy();
        this.leaving.delete(hero);
      }
      const hero = new Hero(this, view, project.color, { x, y: y + DOOR_DY }, { x: x + spot.dx, y: y + spot.dy },
        this.freeze, this.motionMode, this.invalidateLabels, this.cssColors);
      hero.setLabelMode(this.labelMode);
      this.heroes.set(view.id, hero);
      if (resolveHeroPose(view, 'post') === 'dispatch') dispatchEntered.push(hero);
      this.linksDirty = true;
    }

    // Resolve a direção de delegação após inserir novos heróis do snapshot, usando o posto de destino do líder.
    for (const hero of dispatchEntered) {
      if (hero.active) hero.setDispatchFacing(dispatchFacing(hero.view, hero.postPosition));
    }
  }
}
