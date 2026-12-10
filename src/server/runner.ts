import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { ProjectScriptSpec, RunnerPackageManager, RunnerProcessView, RunnerVerifyResult } from '../shared/types';
import { isInside, samePath } from './folders';
import type { T3Shell } from './t3/api';

/** Erro de uso do executor: o `status` HTTP já vem decidido (400, 404, 409, 500 ou 503). */
export class RunnerError extends Error {
  status: 400 | 404 | 409 | 500 | 503;
  constructor(status: RunnerError['status'], message: string) {
    super(message);
    this.name = 'RunnerError';
    this.status = status;
  }
}

export const MAX_SCRIPTS = 40;
const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;
const MAX_PREVIEW_CHARS = 200;
/** Teto de uma linha de log, em caracteres (a marca "…" conta dentro do teto). */
export const MAX_LINE_CHARS = 4096;
const MAX_PREVIEW_URLS = 4;
const SCRIPT_NAME = /^[A-Za-z0-9:._-]+$/;
const PREVIEW_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{2,5}(?:\/[^\s"'<>)]*)?/gi;
/** Ordem da verificação real de uma missão. */
export const VERIFY_SCRIPTS = ['typecheck', 'test', 'build', 'lint'] as const;

/** Nome de script aceito pelo executor: só caracteres seguros, sem começar com "-" (viraria opção do npm). */
export function isValidScriptName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 100 && SCRIPT_NAME.test(name)
    && !name.startsWith('-') && name !== '__proto__';
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Remove sequências ANSI (cores, cursor, links OSC) e caracteres de controle de uma linha. */
export function stripAnsi(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\u001B[@-Z\\-_]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
}

export function classifyScriptKind(name: string): ProjectScriptSpec['kind'] {
  const base = name.toLowerCase().split(':', 1)[0];
  if (base === 'dev' || base === 'start' || base === 'serve') return 'dev';
  if (base === 'test') return 'test';
  if (base === 'build') return 'build';
  if (base === 'typecheck' || base === 'type-check' || base === 'tsc') return 'typecheck';
  if (base === 'lint') return 'lint';
  return 'other';
}

function preview(command: string): string {
  const clean = command.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();
  return clean.length > MAX_PREVIEW_CHARS ? `${clean.slice(0, MAX_PREVIEW_CHARS - 1)}…` : clean;
}

/** `target` está dentro de `base` (ou é a própria pasta), também em sistemas sensíveis à caixa. */
function contains(base: string, target: string): boolean {
  if (samePath(base, target)) return true;
  if (!isInside(base, target)) return false;
  const relative = path.relative(base, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function detectPackageManager(dir: string): Promise<RunnerPackageManager> {
  const has = (file: string) => access(path.join(dir, file)).then(() => true, () => false);
  if (await has('pnpm-lock.yaml')) return 'pnpm';
  if (await has('yarn.lock')) return 'yarn';
  if (await has('bun.lock') || await has('bun.lockb')) return 'bun';
  return 'npm';
}

export interface DiscoveredScripts {
  scripts: ProjectScriptSpec[];
  packageManager: RunnerPackageManager;
  /** Pasta já resolvida por `realpath` (ou a recebida, se ela não existe mais). */
  cwd: string;
  warning?: string;
}

interface T3ScriptInput { id?: string; name?: string; command?: string }

/** Lê `package.json` de dentro da pasta (realpath + contenção + teto de tamanho). JSON inválido nunca vira exceção. */
async function readPackageScripts(cwd: string): Promise<{ real: string; entries: [string, string][]; warning?: string }> {
  const real = await realpath(cwd).catch(() => null);
  if (!real) return { real: cwd, entries: [], warning: 'A pasta não existe mais.' };
  const file = await realpath(path.join(real, 'package.json')).catch(() => null);
  if (!file) return { real, entries: [], warning: 'Esta pasta não tem package.json.' };
  if (!contains(real, file) || samePath(real, file)) {
    return { real, entries: [], warning: 'O package.json aponta para fora da pasta e foi ignorado.' };
  }
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return { real, entries: [], warning: 'O package.json não é um arquivo comum.' };
  if (info.size > MAX_PACKAGE_JSON_BYTES) return { real, entries: [], warning: 'O package.json passou de 1 MiB e foi ignorado.' };
  let parsed: unknown;
  try { parsed = JSON.parse(await readFile(file, 'utf8')); }
  catch { return { real, entries: [], warning: 'O package.json não é um JSON válido.' }; }
  const scripts = isRecord(parsed) ? parsed.scripts : undefined;
  if (!isRecord(scripts)) return { real, entries: [] };
  const entries = Object.entries(scripts).filter((entry): entry is [string, string] =>
    isValidScriptName(entry[0]) && typeof entry[1] === 'string');
  return { real, entries };
}

/**
 * Lista os scripts de uma pasta: os do package.json (executáveis) e os do T3 Code (só informativos).
 * Nunca lança por causa do conteúdo do package.json; no máximo devolve a lista vazia com um aviso.
 */
export async function discoverProjectScripts(cwd: string, t3Scripts: readonly T3ScriptInput[] = []): Promise<DiscoveredScripts> {
  const { real, entries, warning } = await readPackageScripts(cwd);
  const scripts: ProjectScriptSpec[] = entries.slice(0, MAX_SCRIPTS).map(([name, command]) => ({
    id: `npm:${name}`, name, commandPreview: preview(command), kind: classifyScriptKind(name), source: 'package.json',
  }));
  const seen = new Set<string>();
  for (const item of t3Scripts) {
    if (scripts.length >= MAX_SCRIPTS) break;
    const { id, name, command } = item;
    if (typeof id !== 'string' || !id || id.length > 100 || typeof name !== 'string' || !name.trim() || seen.has(id)) continue;
    seen.add(id);
    scripts.push({
      id: `t3:${id}`, name: preview(name).slice(0, 100), commandPreview: preview(typeof command === 'string' ? command : ''),
      kind: classifyScriptKind(name.trim()), source: 't3',
    });
  }
  return { scripts, packageManager: await detectPackageManager(real), cwd: real, ...(warning && { warning }) };
}

export interface RunnerTarget {
  projectId: string;
  projectTitle: string;
  /** Pasta já verificada com `realpath`. */
  cwd: string;
  branch: string | null;
  threadId: string | null;
  t3Scripts: readonly T3ScriptInput[];
}

export type ResolvedTarget = { ok: true; target: RunnerTarget } | { ok: false; status: 400 | 404; error: string };

/**
 * Decide, no servidor, onde rodar: a raiz do projeto ou o ramo isolado (worktree) de uma conversa DESTE projeto.
 * O cliente só informa `projectId` e `threadId`; o caminho nunca vem dele.
 */
export async function resolveRunnerTarget(
  shell: Pick<T3Shell, 'projects' | 'threads'> | null, projectId: unknown, threadId?: unknown,
): Promise<ResolvedTarget> {
  const project = typeof projectId === 'string' && projectId
    ? shell?.projects.find(item => item.id === projectId && item.archivedAt === null) : undefined;
  if (!project?.workspaceRoot) return { ok: false, status: 404, error: 'Projeto não encontrado.' };
  const thread = threadId === undefined || threadId === null ? null
    : typeof threadId === 'string' && threadId ? shell?.threads.find(item => item.id === threadId) ?? undefined : undefined;
  if (threadId !== undefined && threadId !== null && !thread) return { ok: false, status: 400, error: 'Conversa não encontrada.' };
  if (thread && thread.projectId !== project.id) return { ok: false, status: 400, error: 'Essa conversa não pertence ao projeto.' };
  if (thread && !thread.worktreePath) {
    return { ok: false, status: 400, error: 'Essa conversa não tem ramo isolado (worktree): não há pasta própria para rodar scripts.' };
  }
  const requested = thread?.worktreePath || project.workspaceRoot;
  const worktrees = (shell?.threads ?? []).flatMap(item => item.projectId === project.id && item.worktreePath ? [item.worktreePath] : []);
  const [real, ...known] = await Promise.all([requested, project.workspaceRoot, ...worktrees].map(item => realpath(item).catch(() => null)));
  const missing = thread ? 'A pasta do ramo isolado não existe mais.' : 'A pasta do projeto não existe mais.';
  if (!real || !(await stat(real).catch(() => null))?.isDirectory()) return { ok: false, status: thread ? 400 : 404, error: missing };
  // Só a raiz do projeto ou o ramo isolado de uma conversa DESTE projeto; nada fora disso.
  if (!known.some(base => base !== null && contains(base, real))) {
    return { ok: false, status: 400, error: 'Essa pasta não pertence ao projeto.' };
  }
  return {
    ok: true,
    target: {
      projectId: project.id, projectTitle: project.title, cwd: real, branch: thread?.branch ?? null,
      threadId: thread?.id ?? null, t3Scripts: project.scripts ?? [],
    },
  };
}

export interface NpmLaunch { command: string; args: string[]; detached: boolean }

/**
 * Monta o comando `npm run <script>` sem shell. No Windows roda o `npm-cli.js` com o próprio Node
 * (sem `cmd.exe`, logo sem injeção); se ele não existir, devolve null — nunca há plano B com shell.
 */
export function buildNpmLaunch(
  scriptName: string,
  env: { platform: NodeJS.Platform; execPath: string; fileExists: (file: string) => boolean },
): NpmLaunch | null {
  if (env.platform === 'win32') {
    const npmCli = path.win32.join(path.win32.dirname(env.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    return env.fileExists(npmCli) ? { command: env.execPath, args: [npmCli, 'run', scriptName], detached: false } : null;
  }
  return { command: 'npm', args: ['run', scriptName], detached: true };
}

type ExecFileLike = (file: string, args: readonly string[], options: { windowsHide: boolean }, callback: (error: Error | null) => void) => unknown;

export interface KillDeps {
  platform?: NodeJS.Platform;
  execFile?: ExecFileLike;
  killGroup?: (pid: number, signal: NodeJS.Signals) => void;
}

/** Encerra o processo e todos os descendentes: `taskkill /T /F` no Windows, grupo de processos (-pid) no POSIX. */
export function killProcessTree(
  child: Pick<ChildProcess, 'pid' | 'kill' | 'exitCode' | 'signalCode'>, deps: KillDeps = {},
): Promise<void> {
  const { platform = process.platform, killGroup = (pid, signal) => { process.kill(-pid, signal); } } = deps;
  const run: ExecFileLike = deps.execFile ?? ((file, args, options, callback) => execFile(file, args, options, error => callback(error)));
  const fallback = () => { try { child.kill(); } catch { /* o processo já saiu */ } };
  return new Promise<void>((resolve) => {
    const pid = child.pid;
    if (!pid) { fallback(); resolve(); return; }
    if (platform === 'win32') {
      try {
        run('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, (error) => {
          if (error) fallback();
          resolve();
        });
      } catch { fallback(); resolve(); }
      return;
    }
    try { killGroup(pid, 'SIGTERM'); } catch { fallback(); }
    // Quem ignorar o SIGTERM leva SIGKILL depois de uma pausa.
    setTimeout(() => {
      if (child.exitCode != null || child.signalCode != null) return;
      try { killGroup(pid, 'SIGKILL'); } catch { /* o grupo já acabou */ }
    }, 3000).unref();
    resolve();
  });
}

export type SpawnProcess = (command: string, args: string[], options: SpawnOptions) => ChildProcess;
export type KillTree = (child: ChildProcess) => void | Promise<void>;

export type RunnerEvent =
  | { type: 'runner'; process: RunnerProcessView }
  | { type: 'log'; runId: string; line: string };

export interface RunnerOptions {
  spawnProcess?: SpawnProcess;
  killTree?: KillTree;
  now?: () => Date;
  /** Quantos processos podem rodar ao mesmo tempo. */
  maxProcesses?: number;
  /** Linhas guardadas por processo (as mais recentes). */
  maxLines?: number;
  /** Quantos processos já encerrados continuam na lista para consultar os logs. */
  maxFinished?: number;
  /** Quanto esperar o processo sumir depois de pedir para parar. */
  stopTimeoutMs?: number;
  /** Tempo máximo de cada script dentro de `verify`. */
  verifyTimeoutMs?: number;
  platform?: NodeJS.Platform;
  execPath?: string;
  fileExists?: (file: string) => boolean;
}

interface StreamState { decoder: StringDecoder; partial: string; skipping: boolean }

interface Entry {
  view: RunnerProcessView;
  lines: string[];
  child: ChildProcess | null;
  streams: { out: StreamState; err: StreamState };
  stopRequested: boolean;
  graceTimer: NodeJS.Timeout | null;
  done: Promise<void>;
  resolveDone: () => void;
}

const newStream = (): StreamState => ({ decoder: new StringDecoder('utf8'), partial: '', skipping: false });

export function createRunner(options: RunnerOptions = {}) {
  const {
    spawnProcess = (command, args, spawnOptions) => spawn(command, args, spawnOptions),
    now = () => new Date(), maxProcesses = 6, maxLines = 1000, maxFinished = 30,
    stopTimeoutMs = 5000, verifyTimeoutMs = 10 * 60_000,
    platform = process.platform, execPath = process.execPath, fileExists = existsSync,
  } = options;
  const killTree: KillTree = options.killTree ?? (child => killProcessTree(child));
  const entries = new Map<string, Entry>();
  const listeners = new Set<(event: RunnerEvent) => void>();
  const verifying = new Set<string>();
  let stopGeneration = 0;

  const snapshot = (entry: Entry): RunnerProcessView => ({ ...entry.view, previewUrls: [...entry.view.previewUrls] });
  const emit = (event: RunnerEvent) => {
    for (const listener of [...listeners]) {
      try { listener(event); } catch { /* um ouvinte com defeito não derruba o executor */ }
    }
  };
  const runningCount = () => Array.from(entries.values()).filter(entry => entry.view.status === 'running').length;

  function pushLine(entry: Entry, line: string): void {
    entry.lines.push(line);
    if (entry.lines.length > maxLines) entry.lines.splice(0, entry.lines.length - maxLines);
    entry.view.lineCount++;
    let urlsChanged = false;
    for (const match of line.matchAll(PREVIEW_URL)) {
      const url = match[0].replace(/[.,;:!?]+$/, '');
      if (entry.view.previewUrls.length >= MAX_PREVIEW_URLS || entry.view.previewUrls.includes(url)) continue;
      entry.view.previewUrls.push(url);
      urlsChanged = true;
    }
    emit({ type: 'log', runId: entry.view.runId, line });
    if (urlsChanged) emit({ type: 'runner', process: snapshot(entry) });
  }

  /** Uma linha completa: pega o último "\r" (barras de progresso), tira ANSI e aplica o teto de 4 KB. */
  function cleanLine(raw: string): string {
    let text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const carriage = text.lastIndexOf('\r');
    if (carriage >= 0) text = text.slice(carriage + 1);
    text = stripAnsi(text);
    return text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS - 1)}…` : text;
  }

  function feed(entry: Entry, stream: StreamState, text: string): void {
    const parts = (stream.partial + text).split('\n');
    const tail = parts.pop() ?? '';
    for (const raw of parts) {
      if (stream.skipping) { stream.skipping = false; continue; }
      pushLine(entry, cleanLine(raw));
    }
    if (stream.skipping) { stream.partial = ''; return; }
    if (tail.length > MAX_LINE_CHARS) {
      // Linha gigante sem quebra: guarda o começo e descarta o resto dela até a próxima quebra.
      pushLine(entry, cleanLine(tail));
      stream.skipping = true;
      stream.partial = '';
    } else stream.partial = tail;
  }

  function flush(entry: Entry, stream: StreamState): void {
    feed(entry, stream, stream.decoder.end());
    if (stream.partial && !stream.skipping) pushLine(entry, cleanLine(stream.partial));
    stream.partial = '';
    stream.skipping = false;
  }

  function prune(): void {
    // Ordem de TÉRMINO (não de início): um `dev` longo que acabou agora é o mais recente, não o primeiro a sair.
    const finished = Array.from(entries.values()).filter(entry => entry.view.status !== 'running')
      .sort((a, b) => (a.view.endedAt ?? '').localeCompare(b.view.endedAt ?? ''));
    for (const entry of finished.slice(0, Math.max(0, finished.length - maxFinished))) entries.delete(entry.view.runId);
  }

  function finish(entry: Entry, code: number | null, abandonStreams = false): void {
    if (entry.view.status !== 'running') return;
    if (entry.graceTimer) clearTimeout(entry.graceTimer);
    entry.graceTimer = null;
    if (abandonStreams) {
      try { entry.child?.stdout?.destroy(); entry.child?.stderr?.destroy(); } catch { /* best effort */ }
    }
    flush(entry, entry.streams.out);
    flush(entry, entry.streams.err);
    entry.view.status = entry.stopRequested ? 'stopped' : code === 0 ? 'exited' : 'failed';
    entry.view.exitCode = code;
    entry.view.endedAt = now().toISOString();
    emit({ type: 'runner', process: snapshot(entry) });
    entry.resolveDone();
    prune();
  }

  /** Cria e dispara o processo. Em qualquer falha de preparo, lança um `RunnerError` sem ter criado nada. */
  async function startScript(target: RunnerTarget, scriptName: unknown): Promise<RunnerProcessView> {
    if (!isValidScriptName(scriptName)) {
      if (typeof scriptName === 'string' && scriptName.startsWith('t3:')) throw t3OnlyError();
      throw new RunnerError(400, 'Nome de script inválido.');
    }
    // O package.json é lido de novo aqui: só roda o que está declarado agora, como chave própria de "scripts".
    const generation = stopGeneration;
    const { scripts } = await discoverProjectScripts(target.cwd, []);
    // Um stopAll (desligamento) durante a leitura não pode deixar nascer um processo que ninguém vai parar.
    if (generation !== stopGeneration) throw new RunnerError(409, 'Os scripts estão sendo encerrados agora. Tente de novo em instantes.');
    if (!scripts.some(script => script.source === 'package.json' && script.name === scriptName)) {
      if (scriptName.startsWith('t3:')) throw t3OnlyError();
      throw new RunnerError(400, `O script "${scriptName}" não está declarado no package.json deste projeto.`);
    }
    const launch = buildNpmLaunch(scriptName, { platform, execPath, fileExists });
    if (!launch) {
      throw new RunnerError(503, 'Não encontrei o npm instalado junto do Node.js. O CodeCraft só executa scripts por ele, sem shell.');
    }
    if (runningCount() >= maxProcesses) {
      throw new RunnerError(409, `Já há ${maxProcesses} scripts rodando ao mesmo tempo. Pare um deles antes de iniciar outro.`);
    }
    let resolveDone = () => {};
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    const entry: Entry = {
      view: {
        runId: randomUUID(), projectId: target.projectId, projectTitle: target.projectTitle, cwd: target.cwd,
        branch: target.branch, threadId: target.threadId, scriptId: `npm:${scriptName}`, scriptName,
        status: 'running', exitCode: null, startedAt: now().toISOString(), endedAt: null, previewUrls: [], lineCount: 0,
      },
      lines: [], child: null, streams: { out: newStream(), err: newStream() },
      stopRequested: false, graceTimer: null, done, resolveDone,
    };
    let child: ChildProcess;
    try {
      child = spawnProcess(launch.command, launch.args, {
        cwd: target.cwd, shell: false, windowsHide: true, detached: launch.detached, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      throw new RunnerError(500, 'Não consegui iniciar o script.');
    }
    entry.child = child;
    entries.set(entry.view.runId, entry);
    // Depois do registro encerrado (pausa de 1 s ou parada forçada), dados tardios são ignorados.
    const read = (stream: StreamState) => (chunk: Buffer | string) => {
      if (entry.view.status !== 'running') return;
      feed(entry, stream, typeof chunk === 'string' ? chunk : stream.decoder.write(chunk));
    };
    child.stdout?.on('data', read(entry.streams.out));
    child.stderr?.on('data', read(entry.streams.err));
    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});
    child.on('error', (cause: Error) => {
      if (entry.view.status !== 'running') return;
      pushLine(entry, `Não consegui iniciar o script: ${stripAnsi(cause.message).slice(0, 300)}`);
      // Só encerra o registro se o processo nunca nasceu; um erro ao matar ou enviar não o encerra.
      if (child.pid === undefined) finish(entry, null);
    });
    // "exit" vem antes de "close"; netos que herdaram os canais podem atrasar o "close", então há uma pausa curta.
    child.on('exit', (code: number | null) => {
      if (entry.view.status !== 'running' || entry.graceTimer) return;
      entry.graceTimer = setTimeout(() => finish(entry, code, true), 1000);
      entry.graceTimer.unref();
    });
    child.on('close', (code: number | null) => finish(entry, code));
    emit({ type: 'runner', process: snapshot(entry) });
    return snapshot(entry);
  }

  const t3OnlyError = () => new RunnerError(400,
    'Scripts do T3 Code aparecem só para consulta. O CodeCraft executa apenas scripts declarados no package.json do projeto.');

  async function stopProcess(runId: string): Promise<RunnerProcessView> {
    const entry = entries.get(runId);
    if (!entry) throw new RunnerError(404, 'Esse processo não existe mais.');
    if (entry.view.status !== 'running') return snapshot(entry);
    entry.stopRequested = true;
    if (entry.child) {
      try { await killTree(entry.child); } catch { /* o tempo limite abaixo cobre uma falha ao matar */ }
    }
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), stopTimeoutMs); timer.unref(); });
    const outcome = await Promise.race([entry.done.then(() => 'done' as const), timedOut]);
    clearTimeout(timer);
    if (outcome === 'timeout') finish(entry, null, true);
    return snapshot(entry);
  }

  async function stopAll(): Promise<void> {
    stopGeneration++;
    const running = Array.from(entries.values()).filter(entry => entry.view.status === 'running');
    await Promise.allSettled(running.map(entry => stopProcess(entry.view.runId)));
  }

  /**
   * Verificação real de uma missão: roda em sequência, no worktree dela, os scripts existentes entre
   * typecheck, test, build e lint, esperando cada um terminar (no máximo `verifyTimeoutMs` por script).
   * Continua mesmo se um falhar, para o relatório sair completo.
   */
  async function verify(target: RunnerTarget): Promise<RunnerVerifyResult> {
    const { scripts } = await discoverProjectScripts(target.cwd, []);
    const names = VERIFY_SCRIPTS.filter(name => scripts.some(script => script.name === name));
    if (!names.length) {
      throw new RunnerError(400, 'Nenhum dos scripts typecheck, test, build ou lint está declarado no package.json desta pasta.');
    }
    const key = path.resolve(target.cwd).toLowerCase();
    if (verifying.has(key)) throw new RunnerError(409, 'Já há uma verificação rodando nesta pasta.');
    verifying.add(key);
    const generation = stopGeneration;
    const runIds: string[] = [];
    const results: RunnerVerifyResult['results'] = [];
    try {
      for (const scriptName of names) {
        if (generation !== stopGeneration) break;
        let view: RunnerProcessView;
        try { view = await startScript(target, scriptName); }
        catch (cause) {
          // Sem nenhuma etapa iniciada o erro vai para quem pediu; no meio do caminho vira uma falha do relatório.
          if (!runIds.length || !(cause instanceof RunnerError)) throw cause;
          results.push({ scriptName, runId: null, status: 'failed', exitCode: null });
          continue;
        }
        runIds.push(view.runId);
        const entry = entries.get(view.runId);
        let timer: NodeJS.Timeout | undefined;
        const timedOut = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), verifyTimeoutMs); timer.unref(); });
        const outcome = entry ? await Promise.race([entry.done.then(() => 'done' as const), timedOut]) : 'done';
        clearTimeout(timer);
        if (outcome === 'timeout' && entry) {
          pushLine(entry, '[CodeCraft] Tempo máximo da verificação excedido; o processo foi encerrado.');
          await stopProcess(view.runId);
        }
        const final = entry ? snapshot(entry) : view;
        results.push({ scriptName, runId: view.runId, status: final.status, exitCode: final.exitCode });
      }
    } finally {
      verifying.delete(key);
    }
    return { ok: results.length === names.length && results.every(result => result.status === 'exited'), runIds, results };
  }

  return {
    startScript,
    stopProcess,
    stopAll,
    verify,
    /** Processos do mais novo para o mais antigo. */
    list: (): RunnerProcessView[] => Array.from(entries.values()).reverse().map(snapshot),
    logs(runId: string): { process: RunnerProcessView; lines: string[] } | null {
      const entry = entries.get(runId);
      return entry ? { process: snapshot(entry), lines: [...entry.lines] } : null;
    },
    subscribe(listener: (event: RunnerEvent) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type Runner = ReturnType<typeof createRunner>;
