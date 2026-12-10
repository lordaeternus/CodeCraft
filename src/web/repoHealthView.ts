import type { RepoHealthView } from '../shared/types';
import { safeExternalHref } from '../shared/urls';

export type RepoTagTone = 'branch' | 'dirty' | 'running';
export interface RepoTagSegment {
  text: string;
  tone: RepoTagTone;
}

const MAX_BRANCH_CHARS = 22;

function branchText(health: RepoHealthView): string {
  if (health.detached) return '⎇ HEAD solto';
  if (!health.branch) return '⎇ sem commits';
  const chars = [...health.branch];
  return `⎇ ${chars.length > MAX_BRANCH_CHARS ? `${chars.slice(0, MAX_BRANCH_CHARS - 1).join('')}…` : health.branch}`;
}

const changesText = (count: number) => count === 1 ? '1 alteração local' : `${count} alterações locais`;

/**
 * Peças da mini-etiqueta do prédio no mapa. Sem raio-X (ou fora do Git) não há etiqueta de ramo.
 * `processRunning` (um script da Forja rodando naquele projeto) acrescenta o ▶, mesmo numa pasta fora do Git.
 */
export function repoTagSegments(health: RepoHealthView | undefined, options: { processRunning?: boolean } = {}): RepoTagSegment[] {
  const running: RepoTagSegment[] = options.processRunning ? [{ text: '▶', tone: 'running' }] : [];
  if (!health?.isGit) return running;
  const segments: RepoTagSegment[] = [{ text: branchText(health), tone: 'branch' }];
  if (health.dirtyCount > 0) segments.push({ text: `•${health.dirtyCount}`, tone: 'dirty' });
  return [...segments, ...running];
}

export interface RepoSummary {
  branch: string;
  /** "limpo" ou "N alterações locais". */
  status: string;
  dirty: boolean;
  /** "↑2 ↓1" (só o que for maior que zero); vazio quando está em dia ou sem upstream. */
  sync: string;
}

/** Texto da barra de Raio-X do painel do projeto; `null` quando a pasta não é um repositório Git. */
export function repoSummary(health: RepoHealthView): RepoSummary | null {
  if (!health.isGit) return null;
  const sync = [health.ahead > 0 && `↑${health.ahead}`, health.behind > 0 && `↓${health.behind}`].filter(Boolean).join(' ');
  return {
    branch: branchText(health), dirty: health.dirtyCount > 0,
    status: health.dirtyCount > 0 ? changesText(health.dirtyCount) : 'limpo', sync,
  };
}

/** "Mostrando 24 de N missões abertas." quando a lista do projeto foi cortada; `null` quando está completa. */
export function truncationLabel(shown: number, total: number): string | null {
  return total > shown ? `Mostrando ${shown} de ${total} missões abertas.` : null;
}

/** Link `vscode://file/...` para abrir a pasta no VS Code, ou `null` se o caminho não gerar um link seguro. */
export function vscodeFolderHref(folder: string): string | null {
  if (!folder.trim()) return null;
  // encodeURI deixa "?" e "#" passarem; eles cortariam o caminho dentro da URL.
  const encoded = encodeURI(folder.replace(/\\/g, '/')).replace(/[?#]/g, character => encodeURIComponent(character));
  return safeExternalHref(`vscode://file/${encoded.replace(/^\/+/, '')}`, ['vscode:']);
}

/** Dois mapas de raio-X são "iguais" quando só o horário da checagem mudou: evita redesenhar o mapa sem necessidade. */
export function sameRepoHealth(a: Record<string, RepoHealthView>, b: Record<string, RepoHealthView>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => {
    const left = a[key];
    const right = b[key];
    return right !== undefined && left.isGit === right.isGit && left.branch === right.branch && left.detached === right.detached
      && left.dirtyCount === right.dirtyCount && left.ahead === right.ahead && left.behind === right.behind
      && left.githubRepo === right.githubRepo;
  });
}
