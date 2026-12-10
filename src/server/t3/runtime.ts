import fs from 'node:fs';
import path from 'node:path';
import type { ModelOption } from '../../shared/types';

export interface T3Runtime { origin: string; environmentId: string | null }

/** Só aceita a origem local do T3 Code: http, 127.0.0.1/localhost, sem credenciais, caminho, consulta ou fragmento. */
function loopbackOrigin(origin: string): string | null {
  let url: URL;
  try { url = new URL(origin); } catch { return null; }
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
    && !url.username && !url.password && url.pathname === '/' && url.search === '' && url.hash === '' ? url.origin : null;
}

/** Lê server-runtime.json e environment-id. Retorna null se o T3 Code estiver fechado. */
export function readT3Runtime(home: string): T3Runtime | null {
  const userdata = path.join(home, 'userdata');
  let origin: unknown;
  try {
    origin = JSON.parse(fs.readFileSync(path.join(userdata, 'server-runtime.json'), 'utf8'))?.origin;
  } catch { return null; }
  const safeOrigin = typeof origin === 'string' ? loopbackOrigin(origin) : null;
  if (!safeOrigin) return null;

  let environmentId: string | null = null;
  try { environmentId = fs.readFileSync(path.join(userdata, 'environment-id'), 'utf8').trim() || null; } catch { /* optional */ }
  return { origin: safeOrigin, environmentId };
}

/** Lê os favoritos de settings.json. Em qualquer erro, retorna []. */
export function readModelOptions(home: string): ModelOption[] {
  try {
    const favorites: unknown = JSON.parse(fs.readFileSync(path.join(home, 'userdata', 'settings.json'), 'utf8'))?.favorites;
    if (!Array.isArray(favorites)) return [];
    const options: ModelOption[] = [];
    for (const entry of favorites) {
      if (typeof entry?.provider !== 'string' || typeof entry?.model !== 'string') continue;
      const { provider, model } = entry;
      options.push({ provider, model, label: `${model} (${provider})` });
    }
    return options;
  } catch { return []; }
}
