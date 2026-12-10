import type { DeliveryCategory, DeliveryCheckView, DeliveryFileView, DeliveryMergeRequest, DeliveryStrategy, TrustLevel } from '../shared/types';
import { vscodeFolderHref } from './repoHealthView';

export const deliveryCategoryLabels: Record<DeliveryCategory, string> = {
  visual: 'Telas e visual',
  servidor: 'Servidor e regras',
  dados: 'Dados e banco',
  seguranca: 'Configuração e segurança',
  testes: 'Testes',
  documentacao: 'Documentação',
  outros: 'Outros',
};

export const deliveryCheckLabels: Record<DeliveryCheckView['status'], string> = {
  passou: '✓ Passou',
  falhou: '✕ Falhou',
  rodando: '◉ Rodando',
};

export const deliveryTrustLabels: Record<TrustLevel, string> = {
  verde: 'Verde', amarelo: 'Amarelo', vermelho: 'Vermelho',
};

export function deliveryImageUrl(threadId: string, file: string): string {
  return `/api/delivery/image?id=${encodeURIComponent(threadId)}&file=${encodeURIComponent(file)}`;
}

export function mergeConfirmationText(targetBranch: string | null): string {
  return targetBranch
    ? `As alterações desta entrega entrarão no ramo ${targetBranch} do projeto principal.`
    : 'Não foi possível identificar o ramo de destino do projeto principal.';
}

type DiffLineKind = 'added' | 'removed' | 'hunk' | 'file' | 'context';

export function classifyDiffLine(line: string, inHunk: boolean): DiffLineKind {
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('diff --git ') || (!inHunk && /^(?:--- |\+\+\+ )/.test(line))) return 'file';
  if (line.startsWith('+')) return 'added';
  if (line.startsWith('-')) return 'removed';
  return 'context';
}

export function deliveryDiffLines(diff: string) {
  let inHunk = false;
  return diff.replace(/\n$/, '').split('\n').map((line) => {
    const kind = classifyDiffLine(line, inHunk);
    if (kind === 'hunk') inHunk = true;
    if (kind === 'file') inHunk = false;
    return { line, kind };
  });
}

export function deliveryAdjustmentDraft(previous: string): string {
  const prefix = 'Ajustes pedidos após revisão da entrega:\n- ';
  return previous.startsWith(prefix) ? previous : `${prefix}${previous}`.slice(0, 20000);
}

export const deliveryStrategyLabels: Record<DeliveryStrategy, string> = {
  merge: 'Merge completo (--no-ff)',
  squash: 'Squash em 1 commit',
};

export const MAX_COMMIT_MESSAGE = 500;

/** Corpo de `POST /api/delivery/merge`: mensagem em branco é omitida para o servidor usar `CodeCraft: aplicar <ramo>`. */
export function deliveryMergeBody(input: { threadId: string; strategy: DeliveryStrategy; cleanupWorktree: boolean; commitMessage: string }): DeliveryMergeRequest {
  const commitMessage = input.commitMessage.trim().slice(0, MAX_COMMIT_MESSAGE).trim();
  return {
    threadId: input.threadId, strategy: input.strategy, cleanupWorktree: input.cleanupWorktree,
    ...(commitMessage && { commitMessage }),
  };
}

/** Link `vscode://file/...` da pasta do ramo isolado, ou `null` quando a entrega não tem worktree (ou o caminho não é seguro). */
export function deliveryWorktreeHref(worktreePath: string | null | undefined): string | null {
  return worktreePath ? vscodeFolderHref(worktreePath) : null;
}

/** Complemento do texto de confirmação: o que o Git fará com a estratégia e a limpeza escolhidas. */
export function mergeStrategyNote(strategy: DeliveryStrategy, cleanupWorktree: boolean): string {
  const how = strategy === 'squash' ? 'Todas as alterações serão reunidas em 1 commit.' : 'Será criado um commit de merge, preservando o histórico do ramo.';
  return cleanupWorktree ? `${how} Depois, a pasta e o ramo isolados serão removidos.` : `${how} A pasta e o ramo isolados serão mantidos.`;
}

export const DIFF_TRUNCATED_NOTICE = 'Diff cortado em 200 KB: os arquivos finais podem estar incompletos ou ausentes. Veja o restante no VS Code ou no próprio ramo.';
export const SUPERSEDED_NOTICE = 'Falha antiga, superada por uma execução mais recente da mesma verificação.';

// ---- Visualizador de diff (nível IDE) ----

export type DiffLineType = 'add' | 'del' | 'context' | 'header' | 'note';

export interface DiffLine {
  type: DiffLineType;
  /** Número da linha no arquivo antigo (`null` em adições, cabeçalhos e avisos). */
  oldNo: number | null;
  /** Número da linha no arquivo novo (`null` em remoções, cabeçalhos e avisos). */
  newNo: number | null;
  /** Texto bruto da linha, com o marcador `+`, `-` ou espaço no início. */
  text: string;
}

export interface DiffHunk { header: string; lines: DiffLine[] }

export interface DiffFile {
  path: string;
  /** Caminho anterior quando o arquivo foi renomeado. */
  oldPath: string | null;
  renamed: boolean;
  binary: boolean;
  isNew: boolean;
  isDeleted: boolean;
  added: number;
  removed: number;
  hunks: DiffHunk[];
  /** Recolhido por padrão (lockfiles). */
  collapsed: boolean;
}

const LOCKFILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']);

export function isLockfile(path: string): boolean {
  return LOCKFILES.has(path.slice(path.lastIndexOf('/') + 1));
}

/** Desfaz o aspas-e-escapes que o Git usa em caminhos com caracteres especiais (`"a/caf\303\251"`). */
function unquoteGitPath(raw: string): string {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  const body = raw.slice(1, -1);
  const escapes: Record<string, number> = { n: 10, t: 9, r: 13, b: 8, f: 12, a: 7, v: 11, '\\': 92, '"': 34 };
  for (let index = 0; index < body.length; index++) {
    const char = body[index];
    if (char !== '\\') { bytes.push(...encoder.encode(char)); continue; }
    const octal = /^[0-7]{1,3}/.exec(body.slice(index + 1));
    if (octal) { bytes.push(parseInt(octal[0], 8) & 255); index += octal[0].length; continue; }
    const next = body[index + 1];
    if (next !== undefined && next in escapes) { bytes.push(escapes[next]); index++; } else bytes.push(92);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

const stripPrefix = (path: string, prefix: 'a/' | 'b/') => path.startsWith(prefix) ? path.slice(2) : path;

/** Lê "a/x b/y" do cabeçalho `diff --git`; com espaços nos nomes só o par de metades iguais é inequívoco. */
function parseGitHeader(rest: string): { oldPath: string; newPath: string } | null {
  const quoted = /^("(?:[^"\\]|\\.)*") (.+)$/.exec(rest);
  if (quoted) return { oldPath: stripPrefix(unquoteGitPath(quoted[1]), 'a/'), newPath: stripPrefix(unquoteGitPath(quoted[2]), 'b/') };
  const secondQuoted = rest.indexOf(' "b/');
  if (secondQuoted > 0) return { oldPath: stripPrefix(rest.slice(0, secondQuoted), 'a/'), newPath: stripPrefix(unquoteGitPath(rest.slice(secondQuoted + 1)), 'b/') };
  if (!rest.startsWith('a/')) return null;
  const body = rest.slice(2);
  const half = (body.length - 3) / 2;
  if (Number.isInteger(half) && half > 0 && body.slice(half, half + 3) === ' b/' && body.slice(0, half) === body.slice(half + 3)) {
    return { oldPath: body.slice(0, half), newPath: body.slice(0, half) };
  }
  const split = body.indexOf(' b/');
  return split > 0 ? { oldPath: body.slice(0, split), newPath: body.slice(split + 3) } : null;
}

const filePath = (raw: string, prefix: 'a/' | 'b/') => stripPrefix(unquoteGitPath(raw.replace(/\t.*$/, '')), prefix);

/**
 * Divide o diff unificado do Git em arquivos, trechos (hunks) e linhas numeradas.
 * Nunca lança: um diff cortado no meio (limite de 200 KB) devolve o que foi lido, e o último arquivo fica como está.
 */
export function parseUnifiedDiff(diffText: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  const lines = diffText.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();

  for (const raw of lines) {
    const line: string = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      const header = parseGitHeader(line.slice('diff --git '.length));
      const path = header?.newPath ?? stripPrefix(unquoteGitPath(line.slice('diff --git '.length)), 'a/');
      file = { path, oldPath: null, renamed: false, binary: false, isNew: false, isDeleted: false,
        added: 0, removed: 0, hunks: [], collapsed: isLockfile(path) };
      if (header && header.oldPath !== header.newPath) { file.oldPath = header.oldPath; file.renamed = true; }
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (line.startsWith('@@')) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      oldNo = match ? Number(match[1]) : 0;
      newNo = match ? Number(match[2]) : 0;
      hunk = { header: line, lines: [{ type: 'header', oldNo: null, newNo: null, text: line }] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) {
      // Cabeçalho estendido do arquivo (antes do primeiro trecho).
      if (line.startsWith('rename from ')) { file.oldPath = unquoteGitPath(line.slice(12)); file.renamed = true; }
      else if (line.startsWith('rename to ')) { file.path = unquoteGitPath(line.slice(10)); file.collapsed = isLockfile(file.path); }
      else if (line.startsWith('new file mode')) file.isNew = true;
      else if (line.startsWith('deleted file mode')) file.isDeleted = true;
      else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) file.binary = true;
      else if (line.startsWith('--- ')) {
        const target = line.slice(4);
        if (target.startsWith('/dev/null')) file.isNew = true;
      } else if (line.startsWith('+++ ')) {
        const target = line.slice(4);
        if (target.startsWith('/dev/null')) file.isDeleted = true;
        else if (!file.renamed) { file.path = filePath(target, 'b/'); file.collapsed = isLockfile(file.path); }
      }
      continue;
    }
    const first = line[0];
    if (first === '+') { hunk.lines.push({ type: 'add', oldNo: null, newNo: newNo++, text: line }); file.added++; }
    else if (first === '-') { hunk.lines.push({ type: 'del', oldNo: oldNo++, newNo: null, text: line }); file.removed++; }
    else if (first === '\\') hunk.lines.push({ type: 'note', oldNo: null, newNo: null, text: line });
    else hunk.lines.push({ type: 'context', oldNo: oldNo++, newNo: newNo++, text: line });
  }
  return files;
}

const normalize = (text: string) => text.trim().toLowerCase();

/** Filtra por parte do caminho, sem diferenciar maiúsculas; consulta vazia devolve tudo. */
export function filterFilesByName<T extends { path: string }>(files: readonly T[], query: string): T[] {
  const needle = normalize(query);
  return needle ? files.filter(({ path }) => path.toLowerCase().includes(needle)) : [...files];
}

/** Consultas curtas demais destacariam o diff inteiro e custariam caro; o destaque começa com 2 caracteres. */
export const MIN_SEARCH_LENGTH = 2;
export const validDiffSearch = (query: string): string => query.trim().length >= MIN_SEARCH_LENGTH ? normalize(query) : '';

/** Quantas linhas do arquivo contêm o texto (sem diferenciar maiúsculas); cabeçalhos de trecho não contam. */
export function countFileMatches(file: DiffFile, query: string): number {
  const needle = validDiffSearch(query);
  if (!needle) return 0;
  let count = 0;
  for (const { lines } of file.hunks) for (const { type, text } of lines) if (type !== 'header' && text.toLowerCase().includes(needle)) count++;
  return count;
}

/** Ocorrências por caminho (só arquivos com ao menos uma) e total de linhas encontradas. */
export function searchDiff(files: readonly DiffFile[], query: string): { total: number; byPath: Map<string, number> } {
  const byPath = new Map<string, number>();
  let total = 0;
  for (const file of files) {
    const count = countFileMatches(file, query);
    if (count > 0) { byPath.set(file.path, count); total += count; }
  }
  return { total, byPath };
}

/** Divide o texto em pedaços para destacar cada ocorrência (sem diferenciar maiúsculas); sem consulta válida devolve um pedaço só. */
export function splitHighlight(text: string, query: string): { text: string; match: boolean }[] {
  const needle = validDiffSearch(query);
  if (!needle) return [{ text, match: false }];
  const lower = text.toLowerCase();
  // toLowerCase pode mudar o comprimento (ex.: "İ"); nesse caso o destaque seria deslocado, então não destaca.
  if (lower.length !== text.length) return [{ text, match: false }];
  const parts: { text: string; match: boolean }[] = [];
  let cursor = 0;
  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, cursor)) {
    if (at > cursor) parts.push({ text: text.slice(cursor, at), match: false });
    parts.push({ text: text.slice(at, at + needle.length), match: true });
    cursor = at + needle.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
  return parts.length ? parts : [{ text, match: false }];
}

export interface ReviewEntry {
  path: string;
  added: number;
  removed: number;
  untracked: boolean;
  sensitive: boolean;
  isImage: boolean;
  /** Diff do arquivo; `null` em arquivos novos não rastreados, binários fora do diff ou cortados pelo limite. */
  diff: DiffFile | null;
  collapsed: boolean;
}

/** Une a lista de arquivos do boletim ao diff lido: a lista manda nos números, o diff nas linhas. Arquivos só do diff vão ao fim. */
export function buildReviewEntries(files: readonly DeliveryFileView[], diffFiles: readonly DiffFile[]): ReviewEntry[] {
  const byPath = new Map(diffFiles.map(file => [file.path, file]));
  const used = new Set<string>();
  const entries: ReviewEntry[] = files.map(({ path, added, removed, untracked, sensitive, isImage }) => {
    const diff = byPath.get(path) ?? null;
    if (diff) used.add(path);
    return { path, added, removed, untracked: untracked === true, sensitive, isImage, diff, collapsed: diff?.collapsed ?? isLockfile(path) };
  });
  for (const diff of diffFiles) {
    if (!used.has(diff.path)) {
      entries.push({ path: diff.path, added: diff.added, removed: diff.removed, untracked: false, sensitive: false, isImage: false, diff, collapsed: diff.collapsed });
    }
  }
  return entries;
}
