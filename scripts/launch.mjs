import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const origin = 'http://127.0.0.1:4317';
const windows = process.platform === 'win32';

function newerSource(dir, builtAt) {
  return readdirSync(dir, { withFileTypes: true }).some(entry => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? newerSource(file, builtAt) : statSync(file).mtimeMs > builtAt;
  });
}

async function ready(timeout = 250) {
  try {
    const response = await fetch(`${origin}/api/boot`, { signal: AbortSignal.timeout(timeout) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

function openBrowser() {
  const result = spawnSync('cmd.exe', ['/d', '/s', '/c', `start "" ${origin}`], {
    windowsVerbatimArguments: true, stdio: 'inherit',
  });
  if (result.error || result.status !== 0) throw new Error('Não consegui abrir o navegador.');
}

async function launch() {
  const built = statSync(path.join(root, 'dist', 'index.html'), { throwIfNoEntry: false });
  if (!built?.isFile() || statSync(path.join(root, 'index.html')).mtimeMs > built.mtimeMs
      || newerSource(path.join(root, 'src'), built.mtimeMs)) {
    const result = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit', shell: windows });
    if (result.error || result.status !== 0) throw new Error('Não consegui compilar o CodeCraft.');
  }
  if (await ready()) return openBrowser();

  const tsx = fileURLToPath(import.meta.resolve('tsx/cli'));
  const server = spawn(process.execPath, [tsx, 'src/server/index.ts'], { cwd: root, stdio: 'inherit' });
  let spawnError;
  server.once('error', error => { spawnError = error; });
  const start = performance.now();
  const deadline = start + 15_000;
  for (let nextCheck = start; nextCheck < deadline; nextCheck += 250) {
    const remaining = deadline - performance.now();
    if (remaining < 1) break;
    if (await ready(Math.min(250, Math.floor(remaining)))) {
      server.once('exit', code => { process.exitCode = code ?? 1; });
      return openBrowser();
    }
    if (spawnError || server.exitCode !== null || server.signalCode !== null) break;
    await delay(Math.max(0, Math.min(deadline, nextCheck + 250) - performance.now()));
  }
  if (server.pid && server.exitCode === null && server.signalCode === null) server.kill();
  throw new Error('O CodeCraft não respondeu em http://127.0.0.1:4317/api/boot.');
}

launch().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
