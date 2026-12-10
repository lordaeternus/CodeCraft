import { execFile, spawn } from 'node:child_process';
import { unlink } from 'node:fs/promises';
import nodePath from 'node:path';
import type { DeliveryCategory, DeliveryCheckView, DeliveryFileView, DeliveryImagePairView, DeliveryReportView, HeroState } from '../shared/types';
import { samePath } from './folders';
import { safeGitRef } from './security';
import type { T3Projection, T3Thread, T3TurnItem } from './t3/api';
import { extractChangedFiles } from './world/chat';
import { heroStateOf } from './world/heroes';

/** `input` (opcional) vai para o stdin do Git; sem ele o stdin é fechado. Texto livre do usuário só entra por aqui, nunca em argumento. */
export type RunGit = (cwd: string, args: string[], input?: string) => Promise<{ code: number; stdout: string; stderr: string }>;
export const runGit: RunGit = (cwd, args, input) => new Promise(resolve => {
  const child = execFile('git', args, { cwd, windowsHide: true, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
  });
  child.stdin?.on('error', () => {});
  child.stdin?.end(input);
});

export interface GitDiffResult { ok: boolean; text: string; truncated: boolean }
export type RunGitDiff = (cwd: string, args: string[], limitBytes: number) => Promise<GitDiffResult>;

/** Recorta no máximo `limitBytes` bytes sem partir um caractere UTF-8 ao meio (o buffer pode ter bytes além do limite). */
export function utf8Prefix(bytes: Buffer, limitBytes: number): string {
  if (bytes.length <= limitBytes) return bytes.toString('utf8');
  let end = limitBytes;
  // Se o primeiro byte descartado é de continuação, o caractere está partido: recua até o byte inicial dele.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  // Caso extremo (limite menor que o 1º caractere): prefere o caractere partido a um diff vazio.
  return (end > 0 ? bytes.subarray(0, end) : bytes.subarray(0, limitBytes)).toString('utf8');
}

/**
 * Executa um processo acumulando no máximo `limitBytes + 1` bytes do stdout; ao exceder, mata o filho e devolve o texto cortado
 * com `truncated: true`. Sem `shell`, com stdin fechado e com tempo limite.
 */
export function spawnLimited(command: string, args: string[], cwd: string, limitBytes: number, timeoutMs = 30_000): Promise<GitDiffResult> {
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    let total = 0;
    let exceeded = false;
    let timedOut = false;
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const bytes = Buffer.concat(chunks);
      const truncated = exceeded || bytes.length > limitBytes;
      resolve({ ok: !timedOut && (truncated || code === 0), text: utf8Prefix(bytes, limitBytes), truncated });
    };
    const child = spawn(command, args, { cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'] });
    // Encerra sem depender do 'close': um neto que herde o pipe no Windows poderia segurá-lo aberto para sempre.
    const stop = (code: number | null) => {
      child.stdout.destroy();
      child.kill();
      finish(code);
    };
    const timer = setTimeout(() => { timedOut = true; stop(null); }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      if (exceeded || settled) return;
      const room = limitBytes + 1 - total;
      chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      total += Math.min(chunk.length, room);
      if (total > limitBytes) { exceeded = true; stop(null); }
    });
    child.on('error', () => { chunks.length = 0; finish(1); });
    child.on('close', code => finish(code));
  });
}

export const runGitDiffLimited: RunGitDiff = (cwd, args, limitBytes) => spawnLimited('git', args, cwd, limitBytes);

export function classifyFile(filePath: string): Pick<DeliveryFileView, 'category' | 'sensitive' | 'isImage'> {
  const rules: [RegExp, DeliveryCategory][] = [
    [/\.(test|spec)\./i, 'testes'], [/\.md$/i, 'documentacao'],
    [/\.(css|html|tsx|jsx)$|(^|[\\/])(web|public)[\\/]/i, 'visual'],
    [/migration|\.sql$|schema/i, 'dados'], [/\.env|package(?:-lock)?\.json|auth|security|config/i, 'seguranca'],
    [/(^|[\\/])(server|api)[\\/]|\.(ts|js|py)$/i, 'servidor'],
  ];
  return {
    category: rules.find(([pattern]) => pattern.test(filePath))?.[1] ?? 'outros',
    sensitive: /(^|[\\/])(\.env|package\.json|package-lock\.json|.*secret.*|.*auth.*|.*security.*|.*migration.*|.*\.sql$)/i.test(filePath),
    isImage: /\.(png|jpe?g|webp|gif)$/i.test(filePath),
  };
}

export function extractVerificationChecks(turnItems: T3TurnItem[]): DeliveryCheckView[] {
  const rules: [RegExp, string][] = [
    [/typecheck|tsc\b/i, 'Verificação de tipos'], [/vitest|jest|pytest|npm test|pnpm test/i, 'Testes'],
    [/vite build|npm run build|pnpm build/i, 'Compilação (build)'], [/lint|eslint/i, 'Lint'],
  ];
  const checks = new Map<string, DeliveryCheckView & { ordinal: number }>();
  for (const item of [...turnItems].sort((a, b) => a.ordinal - b.ordinal)) {
    if (item.type !== 'command_execution' && item.type !== 'dynamic_tool') continue;
    const input = item.input as { command?: unknown; CommandLine?: unknown } | null | undefined;
    const command = (typeof item.input === 'string' ? item.input : [input?.command, input?.CommandLine]
      .find((value): value is string => typeof value === 'string' && value.trim() !== ''))?.trim();
    if (!command) continue;
    const label = rules.find(([pattern]) => pattern.test(command))?.[1];
    if (!label) continue;
    const exitFailed = typeof item.exitCode === 'number' && item.exitCode !== 0;
    const status: DeliveryCheckView['status'] | null = exitFailed || ['failed', 'cancelled', 'interrupted'].includes(item.status) ? 'falhou'
      : ['running', 'pending', 'waiting'].includes(item.status) ? 'rodando'
        : item.status === 'completed' ? 'passou' : null;
    // `idle` (e qualquer estado desconhecido) não prova nada: não vira verde nem vermelho.
    if (!status) continue;
    checks.set(command, { label, command, status, ordinal: item.ordinal });
  }
  const all = [...checks.values()];
  return all.map(({ ordinal, ...check }) => {
    // A última execução da categoria vale: uma falha antiga já superada por um sucesso mais novo continua no histórico, mas não pesa.
    const latest = all.filter(other => other.label === check.label).reduce((a, b) => (b.ordinal > a.ordinal ? b : a));
    return check.status === 'falhou' && latest.status === 'passou' && latest.ordinal > ordinal ? { ...check, superseded: true } : check;
  });
}

export function evaluateTrust({ checks, files, threadState, uncommittedCount, hasFailedTools }: {
  checks: readonly DeliveryCheckView[]; files: readonly DeliveryFileView[]; threadState: HeroState; uncommittedCount: number; hasFailedTools: boolean;
}): Pick<DeliveryReportView, 'trust' | 'trustHeadline' | 'trustReasons'> {
  const trustReasons: string[] = [];
  const failed = checks.filter(check => check.status === 'falhou' && !check.superseded);
  const red = threadState === 'falhou' || failed.length > 0;
  if (threadState === 'falhou') trustReasons.push('A missão falhou.');
  for (const check of failed) trustReasons.push(`${check.label}: falhou (${check.command}).`);
  // Falha antiga superada por outra execução da categoria: não é vermelho, mas a execução nova pode ter sido só parcial.
  for (const check of checks.filter(check => check.status === 'falhou' && check.superseded)) {
    trustReasons.push(`${check.label}: uma execução anterior falhou (${check.command}); confirme que a mais recente cobre tudo.`);
  }
  if (!checks.length) trustReasons.push('Nenhuma verificação foi encontrada.');
  if (checks.some(check => check.status === 'rodando')) trustReasons.push('Ainda há verificações em andamento.');
  for (const file of files.filter(file => file.sensitive)) trustReasons.push(`Mexeu em arquivo sensível (${file.path}).`);
  if (uncommittedCount > 0) trustReasons.push(uncommittedCount === 1 ? 'Há 1 arquivo sem commit no ramo.' : `Há ${uncommittedCount} arquivos sem commit no ramo.`);
  if (hasFailedTools) trustReasons.push('Houve falha em uma ferramenta durante a missão.');
  if (red) return { trust: 'vermelho', trustHeadline: 'Problemas encontrados', trustReasons };
  if (trustReasons.length) return { trust: 'amarelo', trustHeadline: 'Atenção recomendada', trustReasons };
  return { trust: 'verde', trustHeadline: 'Pronto para aceitar', trustReasons: ['Todas as verificações executadas passaram.'] };
}

export function pairImages(files: DeliveryFileView[]): DeliveryImagePairView[] {
  // Índice em minúsculas (Windows ignora a caixa), guardando sempre o caminho original.
  const images = new Map(files.filter(file => file.isImage).map(file => [file.path.toLowerCase(), file.path]));
  const pairs = new Map<string, DeliveryImagePairView>();
  for (const [key, file] of images) {
    const match = /^(.*)-(depois|after)(\.[^.]+)$/i.exec(file);
    if (!match) continue;
    const [, prefix, suffix, extension] = match;
    const beforeKey = `${prefix}-${suffix.toLowerCase() === 'depois' ? 'antes' : 'before'}${extension}`.toLowerCase();
    const beforeFile = images.get(beforeKey);
    if (beforeFile !== undefined) {
      pairs.set(key, { label: prefix.split(/[\\/]/).at(-1)!, beforeFile, afterFile: file });
      images.delete(beforeKey);
    }
  }
  return [...images].map(([key, file]) => pairs.get(key) ?? { label: file.split(/[\\/]/).at(-1)!, beforeFile: null, afterFile: file });
}

const validBranch = (branch: string | null | undefined): branch is string =>
  typeof branch === 'string' && safeGitRef(branch) && !['main', 'master', 'head'].includes(branch.toLowerCase());
const separateWorktree = (projectPath: string, worktreePath: string | null | undefined): worktreePath is string =>
  Boolean(projectPath && worktreePath && !samePath(projectPath, worktreePath));
const makeFile = (path: string, added = 0, removed = 0): DeliveryFileView => ({ path, added, removed, ...classifyFile(path) });
const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
const refArgs = ['rev-parse', '--abbrev-ref', 'HEAD'];
const diffLimit = 200 * 1024;
/** Teto de arquivos novos listados no boletim (a contagem de pendências continua exata). */
const MAX_UNTRACKED_FILES = 500;
const DEFAULT_BRANCH_NAMES = ['main', 'master'];
const detachedReason = 'O projeto principal está sem ramo (HEAD destacado). Volte para um ramo antes de aceitar.';

/** Lê `git status --porcelain -z`: entradas `XY caminho` separadas por NUL; renomeações e cópias trazem o caminho antigo logo depois. */
export function parsePorcelainZ(porcelain: string): { xy: string; path: string }[] {
  const parts = porcelain.split('\0');
  const entries: { xy: string; path: string }[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (part.length < 4) continue;
    const xy = part.slice(0, 2);
    entries.push({ xy, path: part.slice(3) });
    if ('RC'.includes(xy[0]) || 'RC'.includes(xy[1])) index++;
  }
  return entries;
}

/** Candidatos a base de comparação: o ramo de destino real (se houver ramo) e depois `main` e `master`, sem repetir nem aceitar ref inválida. */
function mergeBaseCandidates(targetBranch: string | null): string[] {
  return [...new Set([...(targetBranch && targetBranch !== 'HEAD' ? [targetBranch] : []), ...DEFAULT_BRANCH_NAMES])].filter(safeGitRef);
}

export async function inspectDelivery({ thread, projection, projectPath, projectTitle, runGit, runDiff = runGitDiffLimited }: {
  thread: T3Thread; projection: T3Projection; projectPath: string; projectTitle: string; runGit: RunGit; runDiff?: RunGitDiff;
}): Promise<DeliveryReportView> {
  const cwd = thread.worktreePath || projectPath;
  const isWorktree = separateWorktree(projectPath, thread.worktreePath);
  const [status, head, target] = await Promise.all([
    runGit(cwd, ['status', '--porcelain', '-z', '-uall']), runGit(cwd, refArgs),
    isWorktree ? runGit(projectPath, refArgs) : undefined,
  ]);
  const branch = head.code === 0 ? head.stdout.trim() || null : thread.branch ?? null;
  const destination = target ?? head;
  const targetBranch = destination.code === 0 ? destination.stdout.trim() || null : null;
  let base = 'HEAD';
  if (status.code === 0 && head.code === 0 && isWorktree && validBranch(branch)) {
    for (const candidate of mergeBaseCandidates(targetBranch)) {
      const result = await runGit(cwd, ['merge-base', 'HEAD', candidate]);
      const hash = result.stdout.trim();
      if (result.code === 0 && /^[a-f\d]{40,64}$/i.test(hash)) { base = hash; break; }
    }
  }
  let files = extractChangedFiles(projection.turnItems).map(({ path }) => makeFile(path));
  let diffText = '';
  let diffTruncated = false;
  let gitAvailable = false;
  let commits: DeliveryReportView['commits'] = [];
  const dirty = status.code === 0 ? parsePorcelainZ(status.stdout) : [];
  const uncommittedCount = dirty.length;
  if (status.code === 0 && head.code === 0) {
    const [stats, diff, log] = await Promise.all([
      runGit(cwd, ['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', base, '--']),
      runDiff(cwd, ['diff', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', base, '--'], diffLimit),
      runGit(cwd, ['log', '-n', '8', '--pretty=format:%h|%s|%ci', ...(base === 'HEAD' ? [] : [`${base}..HEAD`])]),
    ]);
    gitAvailable = stats.code === 0;
    if (gitAvailable) files = stats.stdout.split('\0').filter(Boolean).map(entry => {
      const [added, removed, ...parts] = entry.split('\t');
      return makeFile(parts.join('\t'), Number(added) || 0, Number(removed) || 0);
    });
    // Arquivos novos não rastreados não aparecem no `git diff`: entram pelo `git status`, sem linhas contadas e sem diff.
    const known = new Set(files.map(file => file.path));
    for (const { path } of dirty.filter(entry => entry.xy === '??').slice(0, MAX_UNTRACKED_FILES)) {
      if (known.has(path)) continue;
      known.add(path);
      files.push({ ...makeFile(path), untracked: true });
    }
    if (diff.ok) {
      diffText = diff.text;
      diffTruncated = diff.truncated;
    }
    if (log.code === 0) commits = lines(log.stdout).map(line => {
      const [hash, ...parts] = line.split('|');
      const date = parts.pop() ?? '';
      return { hash, subject: parts.join('|'), date };
    });
  }
  const { turnItems, messages } = projection;
  const checks = extractVerificationChecks(turnItems);
  const state = heroStateOf(thread);
  const hasFailedTools = turnItems.some(item => item.status === 'failed' &&
    ['command_execution', 'dynamic_tool', 'file_change', 'file_search', 'web_search', 'subagent'].includes(item.type));
  const aiSummary = [...turnItems].sort((a, b) => b.ordinal - a.ordinal)
    .find(item => item.type === 'assistant_message' && item.text?.trim())?.text
    ?? [...messages].reverse().find(message => message.role === 'assistant')?.text ?? '';
  const categoryCounts: DeliveryReportView['categoryCounts'] = {
    visual: 0, servidor: 0, dados: 0, seguranca: 0, testes: 0, documentacao: 0, outros: 0,
  };
  let totalAdded = 0, totalRemoved = 0;
  for (const file of files) {
    categoryCounts[file.category]++;
    totalAdded += file.added;
    totalRemoved += file.removed;
  }
  const discardBlockedReason = !isWorktree ? 'A missão não tem um ramo isolado.'
    : !gitAvailable || !targetBranch ? 'Não consegui verificar o Git da missão e do projeto principal.'
    : !validBranch(branch) ? 'Esse ramo não pode ser aplicado ou descartado.' : null;
  // Aplicar o ramo em HEAD destacado deixaria o commit sem dono; descartar não depende do ramo de destino.
  const blockedReason = discardBlockedReason ?? (targetBranch === 'HEAD' ? detachedReason : null);
  return {
    threadId: thread.id, projectId: thread.projectId, projectTitle, title: thread.title, state, isWorktree, branch, targetBranch,
    worktreePath: isWorktree ? thread.worktreePath : null,
    canMerge: blockedReason === null, canDiscard: discardBlockedReason === null, mergeBlockedReason: blockedReason,
    ...evaluateTrust({ checks, files, threadState: state, uncommittedCount, hasFailedTools }),
    aiSummary: aiSummary.trim().slice(0, 3000), totalAdded, totalRemoved, files, categoryCounts,
    checks, images: pairImages(files), commits, diffText, diffTruncated, uncommittedCount,
  };
}

export type MergeStrategy = 'merge' | 'squash';
export type WorktreeAction = { projectPath: string; worktreePath?: string | null; branch?: string | null; runGit: RunGit };
export type MergeOptions = { strategy?: MergeStrategy; cleanupWorktree?: boolean; commitMessage?: string };
export type ActionResult =
  | { ok: true; message: string; cleanedUp?: boolean; warning?: string }
  | { ok: false; error: string; conflicts?: string[] };

/** Ramo de destino do boletim de entrega: o ramo atual do projeto principal (null se o Git falhar; "HEAD" se estiver destacado). */
export async function resolveTargetBranch(projectPath: string, runGit: RunGit): Promise<string | null> {
  const head = await runGit(projectPath, refArgs).catch(() => null);
  return head && head.code === 0 ? head.stdout.trim() || null : null;
}

export async function withVerifiedWorktree({ projectPath, worktreePath, branch, runGit }: WorktreeAction,
  action: (worktreePath: string, branch: string) => Promise<ActionResult>): Promise<ActionResult> {
  if (!separateWorktree(projectPath, worktreePath)) return { ok: false, error: 'A missão não tem um ramo isolado.' };
  if (!validBranch(branch)) return { ok: false, error: 'Esse ramo não pode ser aplicado ou descartado.' };
  const head = await runGit(worktreePath, refArgs).catch(() => null);
  if (!head || head.code !== 0 || head.stdout.trim() !== branch) {
    return { ok: false, error: 'Não consegui confirmar o ramo isolado. Abra o boletim de novo antes de continuar.' };
  }
  return action(worktreePath, branch);
}

/**
 * Desfaz o que o merge deixou no projeto principal, mas só se houver mesmo algo a desfazer:
 * merge normal → MERGE_HEAD presente; squash (não cria MERGE_HEAD) → só quando o squash de fato aplicou
 * alterações (`applied`: squash concluído mas commit falhou, ou conflitos registrados). Um squash recusado
 * pelo Git não mexeu em nada; se mesmo assim houver alterações pendentes, elas podem ser do usuário e NÃO
 * são descartadas — devolve false para o usuário conferir. Devolve false quando o estado não pôde ser confirmado nem desfeito.
 */
async function undoMergeState(runGit: RunGit, projectPath: string, squash: boolean, applied: boolean): Promise<boolean> {
  if (!squash) {
    const mergeHead = await runGit(projectPath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
    return mergeHead.code !== 0 || (await runGit(projectPath, ['merge', '--abort'])).code === 0;
  }
  if (!applied) {
    const status = await runGit(projectPath, ['status', '--porcelain']);
    return status.code === 0 && !status.stdout.trim();
  }
  if ((await runGit(projectPath, ['reset', '--merge'])).code !== 0) return false;
  // `reset --merge` não apaga a mensagem preparada pelo squash; sem isso ela reapareceria no próximo commit manual.
  const squashMsg = await runGit(projectPath, ['rev-parse', '--git-path', 'SQUASH_MSG']);
  if (squashMsg.code === 0 && squashMsg.stdout.trim()) {
    await unlink(nodePath.resolve(projectPath, squashMsg.stdout.trim())).catch(() => {});
  }
  return true;
}

/** Uma operação de Git por projeto principal de cada vez: duas abas aceitando ao mesmo tempo não podem desfazer o merge uma da outra. */
const projectLocks = new Map<string, Promise<unknown>>();
function withProjectLock<T>(projectPath: string, task: () => Promise<T>): Promise<T> {
  const key = nodePath.resolve(projectPath).toLowerCase();
  const previous = projectLocks.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.catch(() => {});
  projectLocks.set(key, tail);
  void tail.then(() => { if (projectLocks.get(key) === tail) projectLocks.delete(key); });
  return run;
}

async function cleanupAfterMerge({ projectPath, worktreePath, branch, projectBranch, squash, runGit }: {
  projectPath: string; worktreePath: string; branch: string; projectBranch: string; squash: boolean; runGit: RunGit;
}): Promise<string | null> {
  // Nunca apaga main/master/HEAD nem o ramo em que o projeto principal está.
  if (!validBranch(branch) || branch === projectBranch) return 'O ramo foi aplicado, mas não foi apagado porque é o ramo atual do projeto principal.';
  const failed = { code: 1, stdout: '', stderr: '' };
  const remove = await runGit(projectPath, ['worktree', 'remove', '--force', worktreePath]).catch(() => failed);
  if (remove.code !== 0) return 'O ramo foi aplicado, mas não consegui remover a pasta isolada. Você pode limpá-la depois.';
  const deleted = await runGit(projectPath, ['branch', squash ? '-D' : '-d', branch]).catch(() => failed);
  if (deleted.code !== 0) return 'O ramo foi aplicado e a pasta isolada foi removida, mas não consegui apagar o ramo.';
  return null;
}

export function mergeWorktree(options: WorktreeAction & MergeOptions): Promise<ActionResult> {
  return withProjectLock(options.projectPath, () => withVerifiedWorktree(options, async (worktreePath, branch) => {
    const { projectPath, runGit, strategy = 'merge', cleanupWorktree = false } = options;
    const squash = strategy === 'squash';
    const message = options.commitMessage?.trim() || `CodeCraft: aplicar ${branch}`;
    const worktree = await runGit(worktreePath, ['status', '--porcelain']);
    if (worktree.code !== 0) return { ok: false, error: 'Não consegui verificar o ramo isolado.' };
    if (worktree.stdout.trim()) return { ok: false, error: 'O ramo isolado ainda tem alterações sem commit. Peça para a IA fazer o commit primeiro.' };
    const project = await runGit(projectPath, ['status', '--porcelain']);
    if (project.code !== 0) return { ok: false, error: 'Não consegui verificar o projeto principal.' };
    if (project.stdout.trim()) return { ok: false, error: 'O projeto principal tem alterações pendentes sem commit. Salve ou limpe antes de aceitar o ramo.' };
    const target = await runGit(projectPath, refArgs);
    if (target.code !== 0) return { ok: false, error: 'Não consegui verificar o ramo do projeto principal.' };
    const projectBranch = target.stdout.trim();
    if (!projectBranch || projectBranch === 'HEAD') return { ok: false, error: detachedReason };

    const merge = await runGit(projectPath, squash ? ['merge', '--squash', branch] : ['merge', '--no-ff', '--no-commit', branch]);
    if (merge.code !== 0) {
      // Os conflitos precisam ser lidos ANTES de desfazer o merge, que apaga esse estado.
      const listed = await runGit(projectPath, ['diff', '--name-only', '-z', '--diff-filter=U']);
      const conflicts = listed.code === 0 ? listed.stdout.split('\0').filter(Boolean) : [];
      const undone = await undoMergeState(runGit, projectPath, squash, conflicts.length > 0);
      const reason = conflicts.length ? 'Houve conflito ao juntar o ramo.' : 'Não foi possível juntar o ramo.';
      return { ok: false, conflicts, error: undone ? `${reason} O projeto principal não foi alterado.`
        : 'Não foi possível juntar o ramo nem confirmar o cancelamento. Confira o projeto principal antes de tentar de novo.' };
    }
    // O texto do usuário vai pelo stdin (`-F -`), nunca como argumento da linha de comando.
    const commit = await runGit(projectPath, ['commit', '-F', '-'], `${message}\n`);
    if (commit.code !== 0) {
      const undone = await undoMergeState(runGit, projectPath, squash, true);
      return { ok: false, conflicts: [], error: undone
        ? 'Não consegui criar o commit da junção (pode não haver alterações novas ou um gancho do Git recusou). O projeto principal não foi alterado.'
        : 'Não consegui criar o commit da junção nem confirmar o cancelamento. Confira o projeto principal antes de tentar de novo.' };
    }
    const done = 'Ramo aplicado ao projeto principal com sucesso.';
    if (!cleanupWorktree) return { ok: true, message: done, cleanedUp: false };
    const warning = await cleanupAfterMerge({ projectPath, worktreePath, branch, projectBranch, squash, runGit });
    return warning ? { ok: true, message: done, cleanedUp: false, warning } : { ok: true, message: done, cleanedUp: true };
  }));
}

export function discardWorktree(options: WorktreeAction): Promise<ActionResult> {
  return withProjectLock(options.projectPath, () => withVerifiedWorktree(options, async (worktreePath, branch) => {
    const { projectPath, runGit } = options;
    const remove = await runGit(projectPath, ['worktree', 'remove', '--force', worktreePath]);
    if (remove.code !== 0) return { ok: false, error: 'Não consegui remover a pasta do ramo isolado.' };
    const deleteBranch = await runGit(projectPath, ['branch', '-D', branch]);
    if (deleteBranch.code !== 0) return { ok: false, error: 'A pasta isolada foi removida, mas não consegui apagar o ramo.' };
    return { ok: true, message: 'Ramo isolado descartado com sucesso.' };
  }));
}
