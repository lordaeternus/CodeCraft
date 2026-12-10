/** Tema visual: 'dark' (Obsidiana, padrão) ou 'parchment' (o visual clássico de pergaminho). */
export type Theme = 'dark' | 'parchment';

export const DEFAULT_THEME: Theme = 'dark';

const PREFIX = 'codecraft.';
/** Prefixo usado antes da unificação da marca; continua sendo lido quando a chave nova ainda não existe. */
const LEGACY_PREFIX = 'guarnicao.';

type ReadableStorage = Pick<Storage, 'getItem'>;

/** Nome da chave de preferência no localStorage (sempre o prefixo novo: é nele que se grava). */
export function preferenceStorageKey(key: string): string {
  return `${PREFIX}${key}`;
}

/** Lê `codecraft.<chave>`; se ela não existir, cai para a antiga `guarnicao.<chave>`. Storage indisponível ou com erro vale como "sem valor". */
export function readStoredPreference(storage: ReadableStorage | null | undefined, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(`${PREFIX}${key}`) ?? storage.getItem(`${LEGACY_PREFIX}${key}`);
  } catch {
    return null;
  }
}

/** Qualquer valor desconhecido (ou ausente) vira o tema padrão. */
export function parseTheme(value: string | null | undefined): Theme {
  return value === 'dark' || value === 'parchment' ? value : DEFAULT_THEME;
}

export function nextTheme(theme: Theme): Theme {
  return theme === 'dark' ? 'parchment' : 'dark';
}

/** Aplica o tema no elemento raiz, que é onde o CSS lê `:root[data-theme]`. Sem DOM (testes em Node), não faz nada. */
export function applyTheme(theme: Theme, root: Pick<HTMLElement, 'dataset'> | undefined = typeof document === 'undefined' ? undefined : document.documentElement): void {
  if (root) root.dataset.theme = theme;
}
