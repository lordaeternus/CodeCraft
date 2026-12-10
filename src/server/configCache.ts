import type { T3Runtime } from './t3/runtime';

export const CONFIG_TTL_MS = 30_000;

export interface ConfigFetcherDeps {
  readRuntime(): T3Runtime | null;
  /** Busca a configuração no T3 Code. Devolve null quando não foi possível. */
  fetchRemote(): Promise<{ ok: true; data: unknown } | { ok: false }>;
  now(): number;
  ttlMs?: number;
}

/** A configuração do T3 Code é grande (mais de mil modelos): vale por 30 s, chamadas simultâneas dividem uma busca só e o cache cai quando o T3 Code fecha ou muda de origem. */
export function createConfigFetcher(deps: ConfigFetcherDeps): () => Promise<unknown | null> {
  const ttl = deps.ttlMs ?? CONFIG_TTL_MS;
  let cache: { at: number; origin: string; value: unknown } | null = null;
  let inFlight: { origin: string; promise: Promise<unknown | null> } | null = null;

  return async () => {
    const runtime = deps.readRuntime();
    if (!runtime) {
      cache = null;
      inFlight = null;
      return null;
    }
    if (cache && cache.origin !== runtime.origin) cache = null;
    if (cache && deps.now() - cache.at < ttl) return cache.value;
    if (inFlight?.origin === runtime.origin) return inFlight.promise;
    const { origin } = runtime;
    const promise = (async () => {
      const result = await deps.fetchRemote();
      if (!result.ok) return null;
      // Só grava se o T3 Code continua na mesma origem (ele pode ter reiniciado durante a busca).
      if (deps.readRuntime()?.origin === origin) cache = { at: deps.now(), origin, value: result.data };
      return result.data;
    })().finally(() => { if (inFlight?.promise === promise) inFlight = null; });
    inFlight = { origin, promise };
    return promise;
  };
}
