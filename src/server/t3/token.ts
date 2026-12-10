import fs from 'node:fs';
import { atomicWriteFileSync } from '../fsAtomic';
import type { RunT3 } from './cli';

export interface StoredToken { sessionId: string; token: string; expiresAt: string }
export interface TokenStore { load(): StoredToken | null; save(t: StoredToken): void }

function parseToken(text: string): StoredToken | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object') return null;
    const { sessionId, token, expiresAt } = value as Record<string, unknown>;
    if (typeof sessionId !== 'string' || typeof token !== 'string' || typeof expiresAt !== 'string') return null;
    return { sessionId, token, expiresAt };
  } catch { return null; }
}

export function fileTokenStore(filePath: string): TokenStore {
  return {
    load() {
      try { return parseToken(fs.readFileSync(filePath, 'utf8')); } catch { return null; }
    },
    save(t) {
      atomicWriteFileSync(filePath, JSON.stringify(t));
    },
  };
}

/** Emite um token novo com o CLI, grava no store e revoga o anterior (se havia). */
export async function issueToken(runT3: RunT3, store: TokenStore): Promise<StoredToken | null> {
  const result = await runT3(['auth', 'session', 'issue', '--scope', 'orchestration:read', '--scope', 'orchestration:operate', '--ttl', '30d', '--label', 'Guarnicao', '--json']);
  if (result.code !== 0) return null;
  const token = parseToken(result.stdout);
  if (!token) return null;
  const previous = store.load();
  store.save(token);
  if (previous && previous.sessionId !== token.sessionId) {
    try { await runT3(['auth', 'session', 'revoke', previous.sessionId]); } catch { /* best effort */ }
  }
  return token;
}

function validToken(store: TokenStore, now: Date): StoredToken | null {
  const token = store.load();
  return token && Date.parse(token.expiresAt) - now.getTime() > 24 * 60 * 60 * 1000 ? token : null;
}

export function createTokenManager(getRunT3: () => RunT3 | null, store: TokenStore, now: () => Date) {
  let inFlight: Promise<StoredToken | null> | null = null;

  /** `failedToken`: o token que o chamador viu falhar. Se outro chamador já o renovou, devolve o atual sem emitir nem revogar nada. */
  function refresh(failedToken?: string): Promise<StoredToken | null> {
    return inFlight ??= Promise.resolve().then(() => {
      const current = validToken(store, now());
      if (current && failedToken && current.token !== failedToken) return current;
      const runT3 = getRunT3();
      return runT3 ? issueToken(runT3, store) : null;
    }).finally(() => { inFlight = null; });
  }

  return {
    async getValid(): Promise<StoredToken | null> {
      return validToken(store, now()) ?? refresh();
    },
    refresh,
  };
}
