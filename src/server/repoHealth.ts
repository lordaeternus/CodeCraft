import type { RepoHealthView } from '../shared/types';
import type { RunGit } from './delivery';

type GitResult = Awaited<ReturnType<RunGit>>;

const FAILED: GitResult = { code: 1, stdout: '', stderr: '' };
const GITHUB_REMOTE = [
  /^https?:\/\/(?:[^/@\s]+@)?github\.com(?::\d+)?\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i,
  /^(?:ssh:\/\/)?(?:[\w.-]+@)?github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i,
];

/** Extrai `owner/repo` de um remote GitHub (HTTPS ou SSH); qualquer outro host devolve null. Credenciais na URL nunca vazam. */
export function parseGithubRepo(remoteUrl: string): string | null {
  const url = remoteUrl.trim();
  for (const pattern of GITHUB_REMOTE) {
    const match = pattern.exec(url);
    if (match) return `${match[1]}/${match[2]}`;
  }
  return null;
}

/** Conta as entradas de `git status --porcelain -z`: renomeações e cópias trazem uma segunda entrada (o caminho antigo). */
export function countDirtyEntries(porcelain: string): number {
  const entries = porcelain.split('\0');
  let count = 0;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.length < 3) continue;
    count++;
    if ('RC'.includes(entry[0]) || 'RC'.includes(entry[1])) index++;
  }
  return count;
}

/** `rev-list --left-right --count @{u}...HEAD` imprime "<só no upstream>\t<só no HEAD>" = "behind\tahead". */
export function parseAheadBehind(output: string): { ahead: number; behind: number } {
  const match = /^(\d+)\s+(\d+)\s*$/.exec(output.trim());
  return match ? { behind: Number(match[1]), ahead: Number(match[2]) } : { ahead: 0, behind: 0 };
}

const safeGit = async (runGit: RunGit, cwd: string, args: string[]): Promise<GitResult> => {
  try { return await runGit(cwd, args); } catch { return FAILED; }
};

/**
 * Raio-X somente leitura de um diretório. Nunca lança: diretório fora de um repositório vira `isGit: false`
 * e a falta de upstream (`@{u}`) simplesmente zera ahead/behind.
 */
export async function inspectRepoHealth(
  projectId: string, projectPath: string, runGit: RunGit, now: () => Date = () => new Date(),
): Promise<RepoHealthView> {
  const [head, status, upstream, remote] = await Promise.all([
    safeGit(runGit, projectPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
    safeGit(runGit, projectPath, ['status', '--porcelain', '-z', '-uall']),
    safeGit(runGit, projectPath, ['rev-list', '--left-right', '--count', '@{u}...HEAD']),
    safeGit(runGit, projectPath, ['remote', 'get-url', 'origin']),
  ]);
  const checkedAt = now().toISOString();
  // Repositório recém-criado (sem commits) falha só no rev-parse; o status ainda responde.
  if (head.code !== 0 && status.code !== 0) {
    return { projectId, isGit: false, branch: null, detached: false, dirtyCount: 0, ahead: 0, behind: 0, githubRepo: null, checkedAt };
  }
  const name = head.code === 0 ? head.stdout.trim() : '';
  const detached = name === 'HEAD';
  const { ahead, behind } = upstream.code === 0 ? parseAheadBehind(upstream.stdout) : { ahead: 0, behind: 0 };
  return {
    projectId, isGit: true, branch: name && !detached ? name : null, detached,
    dirtyCount: status.code === 0 ? countDirtyEntries(status.stdout) : 0, ahead, behind,
    githubRepo: remote.code === 0 ? parseGithubRepo(remote.stdout) : null, checkedAt,
  };
}

export interface RepoHealthTarget {
  id: string;
  path: string;
}

export interface RepoHealthCache {
  /** Raio-X de vários projetos de uma vez; os projetos que sumiram da lista saem do cache. */
  getMany(targets: RepoHealthTarget[]): Promise<Record<string, RepoHealthView>>;
}

export interface RepoHealthCacheOptions {
  runGit: RunGit;
  ttlMs?: number;
  maxConcurrent?: number;
  now?: () => number;
}

/** Cache em memória por projeto: TTL, deduplicação de consultas em voo e no máximo `maxConcurrent` projetos ao mesmo tempo. */
export function createRepoHealthCache({ runGit, ttlMs = 10_000, maxConcurrent = 4, now = Date.now }: RepoHealthCacheOptions): RepoHealthCache {
  const cached = new Map<string, { path: string; at: number; value: RepoHealthView }>();
  const inFlight = new Map<string, { path: string; promise: Promise<RepoHealthView> }>();
  const waiting: (() => void)[] = [];
  let running = 0;

  // A vaga passa direto de quem sai para quem espera: ninguém "fura a fila" entre o release e o acordar.
  const acquire = (): Promise<void> => {
    if (running < maxConcurrent) {
      running++;
      return Promise.resolve();
    }
    return new Promise<void>(resolve => waiting.push(resolve));
  };
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running--;
  };

  function get({ id, path }: RepoHealthTarget): Promise<RepoHealthView> {
    const hit = cached.get(id);
    if (hit && hit.path === path && now() - hit.at < ttlMs) return Promise.resolve(hit.value);
    const pending = inFlight.get(id);
    if (pending?.path === path) return pending.promise;
    const promise = (async () => {
      await acquire();
      try {
        const value = await inspectRepoHealth(id, path, runGit, () => new Date(now()));
        cached.set(id, { path, at: now(), value });
        return value;
      } finally {
        release();
      }
    })();
    inFlight.set(id, { path, promise });
    const settle = () => { if (inFlight.get(id)?.promise === promise) inFlight.delete(id); };
    void promise.then(settle, settle);
    return promise;
  }

  return {
    async getMany(targets) {
      const ids = new Set(targets.map(target => target.id));
      for (const id of cached.keys()) if (!ids.has(id)) cached.delete(id);
      const views = await Promise.all(targets.map(get));
      return Object.fromEntries(views.map(view => [view.projectId, view]));
    },
  };
}
