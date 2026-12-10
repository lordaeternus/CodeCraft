import { useRef, useSyncExternalStore } from 'react';
import type { HeroView, RepoHealthView, SentinelsSnapshot, WorldState } from '../shared/types';
import { cameraBus, type LabelMode } from './game/cameraBus';
import { applyTheme, parseTheme, preferenceStorageKey, readStoredPreference, type Theme } from './preferences';
import { parseRunnerHeight } from './runnerView';
import { dedupeSlots } from './splitView';
import type { ViewMode } from './topBarView';

export interface FeedEvent {
  id: number;
  time: string;
  kind: 'ouro' | 'alerta' | 'falha' | 'info';
  text: string;
  heroId?: string;
  projectId?: string;
}

export type Selection =
  | { kind: 'project'; id: string }
  | { kind: 'hero'; id: string; deliveryAdjustment?: boolean }
  | { kind: 'mission'; projectId: string | null; draftTitle?: string; draftText?: string }
  | { kind: 'config' }
  | null;

export interface AppState {
  world: WorldState;
  selection: Selection;
  hoveredHero: { hero: HeroView; x: number; y: number } | null;
  connected: boolean;
  muted: boolean;
  /** Tema visual; aplicado em `document.documentElement.dataset.theme`. */
  theme: Theme;
  notify: boolean;
  viewMode: ViewMode;
  labelMode: LabelMode;
  groupTools: boolean;
  dockCollapsed: boolean;
  chatWide: boolean;
  /** Conversa fixada no painel lateral secundário (Split View); só vale em memória, não é salva. */
  splitThreadId: string | null;
  paletteOpen: boolean;
  feedOpen: boolean;
  energyOpen: boolean;
  workflowsOpen: boolean;
  /** Seletor de modelo aberto (é modal e fica acima dos demais diálogos). */
  modelPickerOpen: boolean;
  decisionsOpen: boolean;
  squadsOpen: boolean;
  sentinelsOpen: boolean;
  sentinels: SentinelsSnapshot | null;
  /** Raio-X Git por projeto (GET /api/repo-health); chega separado do mapa para não martelar o git. */
  repoHealth: Record<string, RepoHealthView>;
  squadDraft?: { projectId?: string | null; title?: string; goal?: string } | null;
  /** Rascunho de duelo (ex.: vindo de uma tarefa do repositório): a Arena abre o diálogo de novo duelo já preenchido. */
  arenaDraft?: { projectId?: string | null; title?: string; goal?: string } | null;
  deliveryThreadId: string | null;
  /** Drawer da Forja (console ao vivo) aberto. Não é salvo: a tela sempre abre com ele recolhido. */
  runnerOpen: boolean;
  /** Altura do drawer da Forja em px (260 até 55% da janela); é salva como preferência. */
  runnerHeight: number;
  /** Processo mostrado no drawer; `null` escolhe o mais recente sozinho. */
  runnerSelectedRunId: string | null;
  /** Projetos com script rodando (ordenados); o prédio do mapa mostra o ▶. Vem do estado da Forja. */
  runnerRunningProjects: string[];
  events: FeedEvent[];
  /** Instante (performance.now) em que o painel de herói/projeto foi fechado; impede o 2º clique de reabrir o que está atrás. */
  lastPanelClosedAt: number;
  toasts: { id: number; text: string; tone: 'ok' | 'erro' }[];
}

function readPreference(key: string): string | null {
  return readStoredPreference(typeof localStorage === 'undefined' ? null : localStorage, key);
}

const savedLabelMode = readPreference('labelMode');

let state: AppState = {
  world: {
    t3: { status: 'iniciando', message: 'Conectando ao T3 Code…', environmentId: null },
    generatedAt: new Date().toISOString(),
    projects: [],
    heroes: [],
    allHeroes: [],
    stats: { goldToday: 0, running: 0, needsYou: 0, failed: 0, hiddenNeedsYou: 0 },
  },
  selection: null,
  hoveredHero: null,
  connected: false,
  muted: readPreference('muted') === '1',
  theme: parseTheme(readPreference('theme')),
  notify: readPreference('notify') === '1',
  viewMode: readPreference('viewMode') === 'board' ? 'board' : 'map',
  labelMode: savedLabelMode === 'compact' || savedLabelMode === 'active' ? savedLabelMode : 'full',
  groupTools: readPreference('groupTools') !== '0',
  dockCollapsed: readPreference('dockCollapsed') === '1',
  chatWide: readPreference('chatWide') === '1',
  splitThreadId: null,
  paletteOpen: false,
  feedOpen: false,
  energyOpen: false,
  workflowsOpen: false,
  modelPickerOpen: false,
  decisionsOpen: false,
  squadsOpen: false,
  sentinelsOpen: false,
  sentinels: null,
  repoHealth: {},
  deliveryThreadId: null,
  runnerOpen: false,
  runnerHeight: parseRunnerHeight(readPreference('runnerHeight')),
  runnerSelectedRunId: null,
  runnerRunningProjects: [],
  events: [],
  lastPanelClosedAt: Number.NEGATIVE_INFINITY,
  toasts: [],
};
const listeners = new Set<() => void>();

export const store = {
  get: (): AppState => state,
  set(patch: Partial<AppState>, persist = true): void {
    const previous = state;
    state = { ...state, ...patch };
    if ('selection' in patch || 'splitThreadId' in patch) {
      // A mesma conversa nunca ocupa os dois lados: vale o que foi pedido agora (a seleção, se vieram os dois).
      state = { ...state, ...dedupeSlots({ selection: state.selection, splitThreadId: state.splitThreadId }, 'selection' in patch ? 'selection' : 'split') };
    }
    // Fechar o painel principal OU a conversa fixada ao lado: o 2º clique rápido no × não pode atravessar para o mapa.
    const closedPanel = ((previous.selection?.kind === 'hero' || previous.selection?.kind === 'project') && state.selection === null)
      || (previous.splitThreadId !== null && state.splitThreadId === null);
    if (closedPanel && !('lastPanelClosedAt' in patch)) state = { ...state, lastPanelClosedAt: performance.now() };
    for (const key of ['muted', 'notify', 'viewMode', 'labelMode', 'groupTools', 'dockCollapsed', 'chatWide', 'theme', 'runnerHeight'] as const) {
      const value = state[key];
      if (!persist || value === previous[key]) continue;
      try { localStorage.setItem(preferenceStorageKey(key), typeof value === 'boolean' ? (value ? '1' : '0') : String(value)); }
      catch { /* A preferência vale em memória. */ }
    }
    if (state.theme !== previous.theme) applyTheme(state.theme);
    if (state.labelMode !== previous.labelMode) cameraBus.setLabelMode(state.labelMode);
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

export function useAppState(): AppState {
  return useSyncExternalStore(store.subscribe, store.get);
}

/** Comparação rasa: serve para fatias que são objetos simples ou listas pequenas. */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && Object.is(left[key], right[key]));
}

/** Guarda a última fatia lida: devolve a MESMA referência enquanto a fatia for igual (exigência do useSyncExternalStore). */
export function makeSliceReader() {
  let last: { state: AppState; selector: unknown; value: unknown } | null = null;
  return function read<T>(state: AppState, selector: (state: AppState) => T, equals: (a: T, b: T) => boolean = Object.is): T {
    if (last && last.state === state && last.selector === selector) return last.value as T;
    const value = selector(state);
    const stable = last && equals(last.value as T, value) ? last.value as T : value;
    last = { state, selector, value: stable };
    return stable;
  };
}

/** Assina só uma fatia do estado: o componente não renderiza de novo quando outras partes (hover, relógio…) mudam. */
export function useAppSelector<T>(selector: (state: AppState) => T, equals: (a: T, b: T) => boolean = Object.is): T {
  const reader = useRef<ReturnType<typeof makeSliceReader>>(null);
  reader.current ??= makeSliceReader();
  const read = reader.current;
  return useSyncExternalStore(store.subscribe, () => read(store.get(), selector, equals));
}

let nextToastId = 0;
export function toast(text: string, tone: 'ok' | 'erro' = 'ok'): void {
  const id = ++nextToastId;
  store.set({ toasts: [...store.get().toasts, { id, text, tone }] });
  setTimeout(() => {
    store.set({ toasts: store.get().toasts.filter((item) => item.id !== id) });
  }, 5000);
}
