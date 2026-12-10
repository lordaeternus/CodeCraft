import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface T3CliPaths { exe: string; script: string; cmdPath: string; home: string }
export interface T3Result { code: number; stdout: string; stderr: string; truncated?: boolean }
export type RunT3 = (args: string[], stdinText?: string, timeoutMs?: number) => Promise<T3Result>;

export function t3Home(): string {
  return process.env.T3CODE_HOME ?? path.join(os.homedir(), '.t3');
}

/** Extrai o .exe e o bin.mjs da linha de execução do t3.cmd. */
export function parseT3Cmd(text: string): { exe: string; script: string } | null {
  const m = text.match(/^"([^"]+\.exe)"\s+"([^"]+bin\.mjs)"\s+%\*/m);
  return m ? { exe: m[1], script: m[2] } : null;
}

export function resolveT3Cli(home: string = t3Home()): T3CliPaths | null {
  const cmdPath = path.join(home, 'bin', 't3.cmd');
  let text: string;
  try { text = fs.readFileSync(cmdPath, 'utf8'); } catch { return null; }
  const parsed = parseT3Cmd(text);
  return parsed ? { ...parsed, cmdPath, home } : null;
}

export function createDynamicRunT3(home: string = t3Home(), timeoutMs = 30_000): () => RunT3 | null {
  const cmdPath = path.join(home, 'bin', 't3.cmd');
  let mtimeMs: number | undefined;
  let run: RunT3 | null = null;
  return () => {
    let current: number;
    try { current = fs.statSync(cmdPath).mtimeMs; } catch {
      mtimeMs = undefined;
      run = null;
      return null;
    }
    if (current !== mtimeMs) {
      const paths = resolveT3Cli(home);
      run = paths ? createRunT3(paths, timeoutMs) : null;
      mtimeMs = current;
    }
    return run;
  };
}

export function cleanCliError(stderr: string, fallback = 'O T3 Code recusou a ação.'): string {
  const useful = stderr.split(/\r?\n/).map(line => line.trim()).find(line => line
    && !/DeprecationWarning|Electron|Debugger listening|^at\s|^\(node:\d+\)|^For help, see: https:\/\/nodejs\.org\/|^Waiting for the debugger to disconnect/i.test(line));
  return useful?.slice(0, 220) ?? fallback;
}

/** Limite de bytes guardados de cada saída (stdout/stderr) do CLI. */
export const MAX_CLI_OUTPUT = 2 * 1024 * 1024;
/** Tempo de graça entre matar o CLI e abandonar os canais herdados. */
const KILL_GRACE_MS = 500;

/** Mata a árvore de processos no Windows (best-effort, sem shell). */
function killTree(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => {});
      killer.unref?.();
    } catch { /* best effort */ }
  }
  try { child.kill(); } catch { /* best effort */ }
}

/** Roda o CLI sem shell. Nunca coloque texto do usuário em args: use stdinText. */
export function createRunT3(paths: T3CliPaths, timeoutMs = 30_000): RunT3 {
  return (args, stdinText, deadline = timeoutMs) => new Promise((resolve) => {
    const child = spawn(paths.exe, [paths.script, ...args], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        T3CODE_DESKTOP_CLI_LAUNCHER: '1',
        T3CODE_CLI_PATH: paths.cmdPath,
        T3CODE_HOME: paths.home,
      },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    let graceTimer: NodeJS.Timeout | undefined;
    const append = (current: string, bytes: number, chunk: string): { text: string; bytes: number } => {
      if (bytes >= MAX_CLI_OUTPUT) { truncated = true; return { text: current, bytes }; }
      const size = Buffer.byteLength(chunk);
      if (bytes + size <= MAX_CLI_OUTPUT) return { text: current + chunk, bytes: bytes + size };
      truncated = true;
      const part = Buffer.from(chunk).subarray(0, MAX_CLI_OUTPUT - bytes).toString('utf8').replace(/�+$/, '');
      return { text: current + part, bytes: MAX_CLI_OUTPUT };
    };
    const finish = (result: T3Result): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      resolve(truncated ? { ...result, truncated: true } : result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // Handles herdados por netos podem manter os canais abertos: depois da graça, abandona-os e resolve.
      graceTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish({ code: 1, stdout, stderr: 'O T3 Code não respondeu a tempo.' });
      }, KILL_GRACE_MS);
    }, deadline);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => { ({ text: stdout, bytes: outBytes } = append(stdout, outBytes, String(d))); });
    child.stderr?.on('data', (d: string) => { ({ text: stderr, bytes: errBytes } = append(stderr, errBytes, String(d))); });
    child.on('error', (e) => finish({ code: 1, stdout, stderr: stderr + String(e) }));
    child.on('close', (code) => {
      if (timedOut) finish({ code: 1, stdout, stderr: 'O T3 Code não respondeu a tempo.' });
      else finish({ code: code ?? 1, stdout, stderr });
    });
    // Se o CLI fechar antes de ler a entrada, a escrita falha (EPIPE). Sem este ouvinte, o erro derrubaria o CodeCraft.
    child.stdin?.on('error', () => {});
    child.stdin?.end(stdinText ?? '');
  });
}
