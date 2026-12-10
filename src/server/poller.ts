import { AsyncLocalStorage } from 'node:async_hooks';
import type { ArenaMatch, CampaignRun, WorldState } from '../shared/types';
import type { T3Projection, T3Response, T3Shell } from './t3/api';
import type { T3Runtime } from './t3/runtime';
import type { StoredToken } from './t3/token';
import { activeThreadIds, buildWorld, emptyWorld } from './world/build';
import type { GuarnicaoConfig } from './world/projects';

export interface PollerDeps {
  readRuntime(): T3Runtime | null;
  getToken(): Promise<StoredToken | null>;
  /** `failedToken`: o token recusado; se já foi renovado por outro chamador, devolve o atual sem emitir outro. */
  reissueToken(failedToken?: string): Promise<StoredToken | null>;
  fetchShell(origin: string, token: string): Promise<T3Response<T3Shell>>;
  fetchThreadDetail(origin: string, token: string, id: string): Promise<T3Response<T3Projection>>;
  loadConfig(): GuarnicaoConfig;
  saveConfig(c: GuarnicaoConfig): void;
  /** Roda fora do ciclo de leitura. Devolver `true` avisa que o hook mudou algo (o mapa é relido sem nova busca do shell). */
  onShell?: (shell: T3Shell) => Promise<void | boolean> | void | boolean;
  getCampaigns?: () => CampaignRun[];
  getArenas?: () => ArenaMatch[];
  now(): Date;
}

export interface Poller {
  tick(): Promise<void>;
  refresh(forceShell?: boolean): Promise<void>;
  getWorld(): WorldState;
  getShell(): T3Shell | null;
  onChange(listener: (w: WorldState) => void): () => void;
  start(): void;
  stop(): void;
}

const STATUS_MESSAGES = {
  offline: 'O T3 Code está fechado. Abra o T3 Code.',
  sem_permissao: 'O CodeCraft não conseguiu permissão de leitura no T3 Code.',
  incompativel: 'O T3 Code foi atualizado e mudou de formato. O CodeCraft precisa de ajuste.',
};

function comparable(state: WorldState): string {
  return JSON.stringify({ ...state, generatedAt: '' });
}

export function createPoller(deps: PollerDeps): Poller {
  let world = emptyWorld('iniciando', 'Conectando ao T3 Code…', deps.now());
  let shell: T3Shell | null = null;
  let shellUsable = false;
  let lastShell = -Infinity;
  let lastDetail = -Infinity;
  let nextDetail = 0;
  let running: Promise<void> | null = null;
  let pendingRefresh: boolean | undefined;
  // Hooks de `onShell` rodam fora do poll(): um hook lento nunca segura publicação do mapa nem descarta um refresh(true) de rota HTTP.
  const insideShellHook = new AsyncLocalStorage<true>();
  let queuedShell: T3Shell | null = null;
  let shellHooks: Promise<void> | null = null;
  let goldDay = '';
  let maxGoldToday = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const details = new Map<string, T3Projection>();
  const detailTimes = new Map<string, number>();
  const listeners = new Set<(world: WorldState) => void>();

  function publish(next: WorldState): void {
    const changed = comparable(next) !== comparable(world);
    world = next;
    if (changed) for (const listener of listeners) listener(world);
  }

  function goldFloor(now: Date): number {
    if (now.toDateString() !== goldDay) {
      goldDay = now.toDateString();
      maxGoldToday = 0;
    }
    return maxGoldToday;
  }

  function fail(status: keyof typeof STATUS_MESSAGES, now: Date): void {
    shellUsable = false;
    const next = emptyWorld(status, STATUS_MESSAGES[status], now);
    next.projects = world.projects.map(project => ({
      ...project, running: 0, needsYou: 0, failed: 0, overflowHeroes: 0, totalUnsettledThreads: 0, threads: [],
    }));
    next.stats.goldToday = goldFloor(now);
    next.campaigns = readCampaigns();
    next.arenas = readArenas();
    publish(next);
  }

  function readCampaigns(): CampaignRun[] {
    try { return deps.getCampaigns?.() ?? []; } catch { return world.campaigns ?? []; }
  }

  function readArenas(): ArenaMatch[] {
    try { return deps.getArenas?.() ?? []; } catch { return world.arenas ?? []; }
  }

  /** Executa os hooks em série; se chegarem shells novos durante um hook lento, só o mais recente é entregue depois. */
  async function drainShellHooks(): Promise<void> {
    try {
      while (queuedShell) {
        const current = queuedShell;
        queuedShell = null;
        const before = engineStateKey();
        let mutated = false;
        try { mutated = (await insideShellHook.run(true, async () => deps.onShell?.(current))) === true; }
        catch { /* Uma falha no motor não impede a publicação do mapa. */ }
        if (mutated || engineStateKey() !== before) await refresh(false).catch(() => {});
      }
    } finally { shellHooks = null; }
  }

  function scheduleShellHook(next: T3Shell): void {
    if (!deps.onShell) return;
    queuedShell = next;
    shellHooks ??= drainShellHooks();
  }

  const engineStateKey = () => JSON.stringify([readCampaigns(), readArenas()]);

  async function poll(): Promise<void> {
    const now = deps.now();
    const time = now.getTime();
    const runtime = deps.readRuntime();
    if (!runtime) {
      details.clear();
      detailTimes.clear();
      return fail('offline', now);
    }
    let token = await deps.getToken();
    if (!token) return fail('sem_permissao', now);
    if (time - lastShell >= 3000) {
      lastShell = time;
      let result = await deps.fetchShell(runtime.origin, token.token);
      if (!result.ok && result.failure === 'unauthorized') {
        token = await deps.reissueToken(token.token);
        if (!token) return fail('sem_permissao', now);
        result = await deps.fetchShell(runtime.origin, token.token);
      }
      if (!result.ok) {
        if (result.failure === 'offline') return fail('offline', now);
        if (result.failure === 'incompatible') return fail('incompativel', now);
        if (result.failure === 'unauthorized') return fail('sem_permissao', now);
        return;
      }
      shell = result.data;
      shellUsable = true;
      scheduleShellHook(shell);
    }
    if (!shell || !shellUsable) return;

    const ids = activeThreadIds(shell);
    for (const id of detailTimes.keys()) {
      if (ids.includes(id)) continue;
      details.delete(id);
      detailTimes.delete(id);
    }
    const detailTime = deps.now().getTime();
    if (detailTime - lastDetail >= 1000) {
      for (let offset = 0; offset < ids.length; offset++) {
        const index = (nextDetail + offset) % ids.length;
        const id = ids[index];
        if (detailTime - (detailTimes.get(id) ?? -Infinity) < 3000) continue;
        detailTimes.set(id, detailTime);
        lastDetail = detailTime;
        nextDetail = (index + 1) % ids.length;
        let result = await deps.fetchThreadDetail(runtime.origin, token.token, id);
        if (!result.ok && result.failure === 'unauthorized') {
          const renewed = await deps.reissueToken(token.token);
          if (renewed) result = await deps.fetchThreadDetail(runtime.origin, renewed.token, id);
        }
        if (result.ok) details.set(id, result.data);
        break;
      }
    }

    const config = deps.loadConfig();
    const worldTime = deps.now();
    const next = buildWorld({
      shell, details, config, environmentId: runtime.environmentId, now: worldTime,
      goldFloor: goldFloor(worldTime), campaigns: readCampaigns(), arenas: readArenas(),
    });
    maxGoldToday = next.stats.goldToday;
    // Keep saved placements until a visible project takes their slot.
    const activeSlots = Object.fromEntries(next.projects.flatMap(p => p.slot === null ? [] : [[p.id, p.slot]]));
    const occupied = new Set(Object.values(activeSlots));
    const slots = { ...Object.fromEntries(Object.entries(config.slots).filter(([, slot]) => !occupied.has(slot))), ...activeSlots };
    if (Object.keys(slots).length !== Object.keys(config.slots).length ||
        Object.entries(slots).some(([id, slot]) => config.slots[id] !== slot)) {
      deps.saveConfig({ ...config, slots });
    }
    publish(next);
  }

  function run(forceShell = false): Promise<void> {
    if (forceShell) lastShell = -Infinity;
    running = Promise.resolve().then(poll).finally(() => {
      running = null;
      const pending = pendingRefresh;
      pendingRefresh = undefined;
      if (pending !== undefined) return run(pending);
    });
    return running;
  }

  function refresh(forceShell = true): Promise<void> {
    // Um refresh pedido de dentro do próprio hook já será coberto quando o hook terminar.
    if (insideShellHook.getStore()) return Promise.resolve();
    if (!running) return run(forceShell);
    pendingRefresh = pendingRefresh === true || forceShell;
    return running;
  }

  async function tick(): Promise<void> {
    if (!running) await run();
    await shellHooks;
  }

  return {
    tick,
    refresh,
    getWorld: () => world,
    getShell: () => shell,
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start() {
      if (timer) return;
      const cycle = () => { void tick().catch(() => fail('offline', deps.now())); };
      timer = setInterval(cycle, 1000);
      cycle();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
  };
}
