import { statSync } from 'node:fs';
import path from 'node:path';
import { arenasNeedBackground, campaignsNeedBackground, createHasBackgroundWork, sentinelsNeedBackground } from './background';
import { createArenaEngine, fileArenaStore } from './arena';
import { fileConfigStore } from './config';
import { createConfigFetcher } from './configCache';
import { runGit } from './delivery';
import { createServer, type ServerDeps } from './http';
import { createPoller, type Poller } from './poller';
import { createRunner } from './runner';
import { createCsrfToken, PORT } from './security';
import { createSentinelScheduler } from './sentinels/scheduler';
import { fileSentinelStore } from './sentinels/store';
import { createCampaignEngine } from './squads/engine';
import { fileSquadStore } from './squads/store';
import { fetchShell, fetchThreadDetail } from './t3/api';
import { dispatchMessageWithAttachments, uploadAttachment } from './t3/attachments';
import { createDynamicRunT3, t3Home } from './t3/cli';
import { dispatchCommand, requestRpc, type T3Command } from './t3/commands';
import { fetchServerConfig, parseCommandCatalog, parseModelCatalog } from './t3/models';
import { readT3Runtime } from './t3/runtime';
import { createTokenManager, fileTokenStore } from './t3/token';

const home = t3Home();
const getRunT3 = createDynamicRunT3(home);
const root = path.resolve(import.meta.dirname, '../..');
const configStore = fileConfigStore(path.join(root, 'data', 'config.json'));
const tokenStore = fileTokenStore(path.join(root, 'data', 't3-token.json'));
const now = () => new Date();
const readRuntime = () => readT3Runtime(home);
const { getValid: getToken, refresh: reissueToken } = createTokenManager(getRunT3, tokenStore, now);

async function withToken<T extends { ok: true } | { ok: false; failure: string }>(
  operation: (origin: string, token: string) => Promise<T>, offlineMessage: string,
) {
  const runtime = readRuntime();
  if (!runtime) return { ok: false, failure: 'offline', message: offlineMessage } as const;
  const denied = { ok: false, failure: 'unauthorized', message: '' } as const;
  const token = await getToken();
  if (!token) return denied;
  const result = await operation(runtime.origin, token.token);
  if (result.ok || result.failure !== 'unauthorized') return result;
  // Informa qual token falhou: se outro chamador já o renovou, reaproveita o novo sem emitir (nem revogar) mais um.
  const fresh = await reissueToken(token.token);
  return fresh ? operation(runtime.origin, fresh.token) : denied;
}

const sendCommand = (command: T3Command) => withToken(
  (origin, token) => dispatchCommand(origin, token, command), 'O T3 Code está fechado.',
);
const upload: NonNullable<ServerDeps['uploadAttachment']> = (meta, bytes) => withToken(
  (origin, token) => uploadAttachment({ origin, token, meta, bytes, requestRpc, fetcher: fetch }), 'O T3 Code está fechado.',
);
const sendWithAttachments: NonNullable<ServerDeps['sendWithAttachments']> = (threadId, text, attachments) => withToken(
  (origin, token) => dispatchMessageWithAttachments({ origin, token, threadId, text, attachments, requestRpc }), 'O T3 Code está fechado.',
);
const fetchDetail = (threadId: string) => withToken((origin, token) => fetchThreadDetail(origin, token, threadId), '');
const fetchConfig = createConfigFetcher({
  readRuntime, fetchRemote: () => withToken(fetchServerConfig, ''), now: () => Date.now(),
});
const fetchModels = async () => {
  const value = await fetchConfig();
  return value === null ? null : parseModelCatalog(value);
};
const fetchCommands = async () => {
  const value = await fetchConfig();
  return value === null ? null : parseCommandCatalog(value);
};
const dataDir = path.join(root, 'data');
const campaignEngine = createCampaignEngine({
  store: fileSquadStore(path.join(root, 'data', 'squads.json')), getRunT3, fetchDetail, sendCommand, now, fetchModels, runGit, dataDir,
  getShell: () => poller.getShell(), refresh: forceShell => poller.refresh(forceShell),
});
const arenaEngine = createArenaEngine({
  store: fileArenaStore(path.join(root, 'data', 'arenas.json')), getRunT3, fetchDetail, sendCommand, now, fetchModels, runGit,
  getShell: () => poller.getShell(), refresh: forceShell => poller.refresh(forceShell),
  markDeliverySettled: (target, outcome) => campaignEngine.markDeliverySettled(target, outcome),
});
const sentinels = createSentinelScheduler({
  store: fileSentinelStore(path.join(root, 'data', 'sentinels.json')), getRunT3, fetchDetail, fetchModels, now, runGit,
  getShell: () => poller.getShell(), isOnline: () => poller.getWorld().t3.status === 'ok',
  getCampaigns: () => poller.getWorld().campaigns ?? [],
});
// Fontes de trabalho que mantêm o poller ligado sem abas abertas. Novas fontes entram nesta lista.
const hasBackgroundWork = createHasBackgroundWork([
  () => campaignsNeedBackground(campaignEngine.list().campaigns),
  () => arenasNeedBackground(arenaEngine.list()),
  () => sentinelsNeedBackground(sentinels.snapshot()),
]);
const poller: Poller = createPoller({
  readRuntime, getToken, reissueToken, fetchShell, fetchThreadDetail,
  loadConfig: configStore.load, saveConfig: configStore.save, now,
  onShell: async shell => {
    await Promise.allSettled([campaignEngine.onShellUpdate(shell), arenaEngine.onShellUpdate(shell), sentinels.onShellUpdate(shell)]);
  },
  getCampaigns: () => campaignEngine.list().campaigns,
  getArenas: () => arenaEngine.list(),
});
// Scripts da Forja (dev servers, testes, build) rodam como filhos deste servidor e morrem junto com ele.
const runner = createRunner();
const dist = path.join(root, 'dist');
const staticDir = statSync(dist, { throwIfNoEntry: false })?.isDirectory() ? dist : null;
const server = createServer({
  poller, getRunT3, sendCommand, fetchDetail, fetchModels, fetchCommands, fetchRawConfig: fetchConfig, campaignEngine, arenaEngine, sentinels,
  home, configStore, csrfToken: createCsrfToken(), staticDir, uploadAttachment: upload, sendWithAttachments, hasBackgroundWork, runner,
});
server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.log(`O CodeCraft já está aberto em http://127.0.0.1:${PORT}`);
  process.exitCode = 0;
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`CodeCraft no ar: http://127.0.0.1:${PORT}`);
  // Campanhas, duelos da Arena e sentinelas pendentes voltam a andar mesmo sem nenhuma aba aberta.
  if (hasBackgroundWork()) {
    poller.start();
    sentinels.start();
  }
});

let shuttingDown = false;
function shutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  poller.stop();
  sentinels.stop();
  // Encerra a árvore de cada script antes de sair, para não deixar dev servers órfãos.
  const stopped = runner.stopAll().catch(() => {});
  server.close(() => void stopped.then(() => process.exit(0)));
  server.closeAllConnections();
  // Rede de segurança: se algo segurar o encerramento, sai mesmo assim.
  setTimeout(() => process.exit(0), 3000).unref();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
