import { createRoot } from 'react-dom/client';
import type { WorldState } from '../shared/types';
import { connectEvents } from './api';
import { demoWorld } from './demo';
import { demoHeroMotionWorld } from './demoHeroMotion';
import { demoPanelFlags, demoSplitSlots, demoTheme, demoViewMode } from './demoParams';
import { loadHeroPropsManifest } from './game/anims';
import { startGame, type ManifestEntry } from './game/boot';
import { App } from './hud/App';
import { ErrorBoundary } from './hud/ErrorBoundary';
import { ingestEvents } from './hud/hudLogic';
import { shouldNotify, tabTitle } from './notify';
import { initRunner } from './runnerStore';
import { playSound, unlockAudio } from './sound';
import { applyTheme } from './preferences';
import { store } from './store';
import './styles.css';

applyTheme(store.get().theme);

window.addEventListener('pointerdown', unlockAudio, { once: true });
window.addEventListener('keydown', unlockAudio, { once: true });

let baseline: WorldState | null = null;
let nextEventId = 0;

/** Único caminho de entrada de um mundo novo (SSE ou demonstração): uma só atualização do store por mundo. */
function ingestWorld(world: WorldState): void {
  const ingest = ingestEvents(baseline, world);
  baseline = ingest.baseline;
  const { events } = ingest;
  if (world.t3.status === 'ok') document.title = tabTitle(world.stats.needsYou);
  else document.title = 'CodeCraft (offline)';
  if (events.length) {
    for (const kind of new Set(events.map((event) => event.kind))) if (kind !== 'info') playSound(kind === 'ouro' ? 'moeda' : kind);
    if ('Notification' in window) {
      const state = { enabled: store.get().notify, hidden: document.hidden, permission: Notification.permission };
      for (const event of events) {
        const hero = world.allHeroes.find(({ id }) => id === event.heroId);
        if (!shouldNotify(event, hero?.parentId === null, state)) continue;
        try {
          const notice = new Notification('CodeCraft', { body: event.text, tag: event.heroId });
          notice.onclick = () => {
            window.focus();
            if (event.heroId) store.set({ selection: { kind: 'hero', id: event.heroId } });
            notice.close();
          };
        } catch { /* O navegador pode recusar o aviso; o som e o mapa continuam valendo. */ }
      }
    }
  }
  store.set(events.length
    ? { world, connected: true, events: [...store.get().events, ...events.map((event) => ({ ...event, id: ++nextEventId }))].slice(-40) }
    : { world, connected: true });
}

const params = new URLSearchParams(location.search);
const demo = params.get('demo') === '1';
const openId = params.get('open');
if (openId) {
  const unsubscribe = store.subscribe(() => {
    if (!store.get().connected) return;
    unsubscribe();
    store.set({ selection: { kind: 'hero', id: openId } });
  });
}
if (demo) {
  // Se solicitada, a Energia abre no efeito do popover, depois de montar a barra superior.
  store.set(demoPanelFlags(params));
  const heroMotion = params.get('heroMotion') === '1';
  const view = demoViewMode(params);
  if (view) store.set({ viewMode: view }, false);
  else if (heroMotion) store.set({ viewMode: 'map' }, false);
  // O tema do demo vale só nesta sessão (persist=false): a escolha salva fora do demo continua intacta.
  const theme = demoTheme(params);
  if (theme) store.set({ theme }, false);
  if (params.get('palette') === '1') store.set({ paletteOpen: true });
  let step = 0;
  const stress = params.get('stress') === '1';
  const worldAtStep = heroMotion ? demoHeroMotionWorld : demoWorld;
  const update = () => ingestWorld(worldAtStep(step++, stress));
  update();
  const projectId = params.get('project');
  if (params.get('mission') === '1') {
    store.set({ selection: { kind: 'mission', projectId } });
  } else if (projectId && store.get().world.projects.some(project => project.id === projectId)) {
    store.set({ selection: { kind: 'project', id: projectId } });
  }
  // `?split=1`: com largura de sobra, abre duas conversas do demo lado a lado (depois do projeto/missão, para o Split View prevalecer).
  const split = demoSplitSlots(params, window.innerWidth);
  if (split) store.set(split);
  if (params.get('freeze') !== '1') setInterval(update, 2000);
} else {
  connectEvents(ingestWorld);
}

initRunner();

createRoot(document.getElementById('hud')!).render(<ErrorBoundary name="CodeCraft" onReset={() => location.reload()}><App demo={demo} /></ErrorBoundary>);

async function loadManifest(): Promise<ManifestEntry[] | null> {
  try {
    const lists = await Promise.all([
      ...['assets/ts/manifest.json', 'assets/races/manifest.json'].map(async (url) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json() as ManifestEntry[];
      }),
      loadHeroPropsManifest(),
    ]);
    // As unidades antigas (peão, guerreiro, arqueiro e monge) deram lugar às raças; só o efeito de cura do monge continua em uso.
    return lists.flat().filter(({ key }) => !/_(pawn|warrior|archer)_|_monk_(idle|run|heal)$/.test(key));
  } catch {
    document.getElementById('game')!.append('Arte não encontrada. Rode: npm run assets');
    return null;
  }
}

const manifest = await loadManifest();
if (manifest) startGame(manifest);
