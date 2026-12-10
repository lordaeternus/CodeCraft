import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import shellFixture from '../../docs/fixtures/shell.sample.json';
import detailFixture from '../../docs/fixtures/thread-detail.sample.json';
import questionFixture from '../../docs/fixtures/thread-question.sample.json';
import type { ArenaMatch, CampaignRun, SquadRecipe } from '../shared/types';
import { ArenaError } from './arena';
import type { RunGit, RunGitDiff } from './delivery';
import type { RunGh } from './github';
import { createServer, deliveryImageMime, type ServerDeps } from './http';
import type { OpenFolder } from './openFolder';
import type { Poller } from './poller';
import { createRunner, type Runner } from './runner';
import { CampaignError } from './squads/engine';
import { isProjection, type T3Shell } from './t3/api';
import type { CommandCatalog } from './t3/models';
import { buildWorld } from './world/build';
import type { GuarnicaoConfig } from './world/projects';

const host = '127.0.0.1:4317';
const token = 'fake-csrf-token';
const rootId = '00000000-0000-4000-8000-000000000001';
const childId = 'thread:subagent:abc0000000000001';
const nativeId = 'thread:subagent:abc0000000000017';
const projectId = shellFixture.threads[0].projectId;
const detail = (fixture: typeof detailFixture | typeof questionFixture) => {
  if (!isProjection(fixture)) throw new Error('Fixture de detalhe inválido.');
  return { ...fixture.projection, hasMoreHistory: fixture.hasMoreHistory };
};

let server: http.Server;
let shell: T3Shell;
let config: GuarnicaoConfig;
let poller: Poller;
let runner: Runner;
/** Processo falso do executor da Forja: nenhum teste de HTTP roda script de verdade. */
interface RunnerFakeChild extends EventEmitter {
  pid: number; exitCode: null; signalCode: null; kill: () => boolean;
  stdout: EventEmitter & { destroy: () => void }; stderr: EventEmitter & { destroy: () => void };
}
let runnerChildren: RunnerFakeChild[];
const runnerSpawn = vi.fn();
function fakeRunnerChild(): RunnerFakeChild {
  const child: RunnerFakeChild = Object.assign(new EventEmitter(), {
    pid: 5000 + runnerChildren.length, exitCode: null, signalCode: null as null, kill: () => true,
    stdout: Object.assign(new EventEmitter(), { destroy: () => {} }), stderr: Object.assign(new EventEmitter(), { destroy: () => {} }),
  });
  runnerChildren.push(child);
  return child;
}
const runT3 = vi.fn<NonNullable<ReturnType<ServerDeps['getRunT3']>>>();
const getRunT3 = vi.fn<ServerDeps['getRunT3']>();
const refresh = vi.fn<Poller['refresh']>().mockResolvedValue(undefined);
const sendCommand = vi.fn<ServerDeps['sendCommand']>();
const uploadAttachment = vi.fn<NonNullable<ServerDeps['uploadAttachment']>>();
const sendWithAttachments = vi.fn<NonNullable<ServerDeps['sendWithAttachments']>>();
const attachment = { type: 'image', id: 'anexo-1', name: 'edição.png', mimeType: 'image/png', sizeBytes: 3 } as const;
const fetchDetail = vi.fn<ServerDeps['fetchDetail']>();
const fetchModels = vi.fn<ServerDeps['fetchModels']>();
const fetchCommands = vi.fn<ServerDeps['fetchCommands']>();
const fetchRawConfig = vi.fn<NonNullable<ServerDeps['fetchRawConfig']>>();
const runGit = vi.fn<RunGit>();
const runGitDiff = vi.fn<RunGitDiff>();
const runGh = vi.fn<RunGh>();
const openFolder = vi.fn<OpenFolder>();
const gitOutput = (stdout = '', code = 0) => ({ code, stdout, stderr: '' });
const favorite = { provider: 'claudeAgent', model: 'claude-opus-5-5' };
const otherFavorite = { provider: 'pi', model: 'other-model' };
const modelDetails = {
  label: 'Claude Opus 5.5', reasoning: { id: 'effort', options: [{ id: 'high', label: 'High' }], default: 'high' },
};
const catalog = new Map([[favorite.provider, new Map([[favorite.model, modelDetails], ['not-a-favorite', modelDetails]])]]);
let home: string;
let settings: string;
const start = vi.fn();
const stop = vi.fn();
const unsubscribe = vi.fn();
const save = vi.fn((next: GuarnicaoConfig) => { config = next; });

beforeEach(async () => {
  vi.clearAllMocks();
  runT3.mockReset().mockResolvedValue({ code: 0, stdout: '', stderr: '' });
  getRunT3.mockReset().mockReturnValue(runT3);
  sendCommand.mockReset().mockResolvedValue({ ok: true });
  uploadAttachment.mockReset().mockResolvedValue({ ok: true, attachment });
  sendWithAttachments.mockReset().mockResolvedValue({ ok: true });
  fetchDetail.mockReset().mockResolvedValue({ ok: true, data: detail(detailFixture) });
  shell = structuredClone(shellFixture);
  config = { rootFolder: process.cwd(), obsidianVaultPath: '', hidden: [], slots: { [projectId]: 2 } };
  const world = buildWorld({
    shell, config, details: new Map([[rootId, detail(detailFixture)]]),
    environmentId: 'env:test%', now: new Date('2026-12-04T21:00:00Z'),
  });
  poller = {
    getShell: () => shell, getWorld: () => world, onChange: () => unsubscribe,
    tick: async () => {}, refresh, start, stop,
  };
  runnerChildren = [];
  runnerSpawn.mockReset().mockImplementation(() => fakeRunnerChild() as unknown as ChildProcess);
  runner = createRunner({
    spawnProcess: runnerSpawn, platform: 'linux',
    killTree: (child) => { (child as unknown as EventEmitter).emit('close', null, null); },
  });
  fetchModels.mockReset().mockResolvedValue(null);
  fetchCommands.mockReset().mockResolvedValue(null);
  fetchRawConfig.mockReset().mockResolvedValue(null);
  runGit.mockReset().mockResolvedValue(gitOutput('', 1));
  runGitDiff.mockReset().mockResolvedValue({ ok: false, text: '', truncated: false });
  runGh.mockReset().mockResolvedValue({ code: 1, stdout: '', stderr: '', missing: true });
  openFolder.mockReset().mockResolvedValue({ ok: true });
  home = mkdtempSync(path.join(os.tmpdir(), 'guarnicao-test-'));
  mkdirSync(path.join(home, 'userdata'));
  settings = path.join(home, 'userdata', 'settings.json');
  writeFileSync(settings, JSON.stringify({ favorites: [otherFavorite, favorite] }));
  writeFileSync(path.join(home, 'index.html'), '<h1>Guarnição</h1>');
  await listen();
});

async function listen(campaignEngine?: ServerDeps['campaignEngine'], sentinels?: ServerDeps['sentinels'], attachmentIdleMs?: number, hasBackgroundWork?: () => boolean,
  arenaEngine?: ServerDeps['arenaEngine']) {
  server = createServer({
    poller, getRunT3, sendCommand, fetchDetail, fetchModels, fetchCommands, fetchRawConfig, runGit, runGitDiff, runGh, openFolder, home, csrfToken: token,
    configStore: { load: () => config, save }, staticDir: home, campaignEngine, arenaEngine, sentinels, uploadAttachment, sendWithAttachments, attachmentIdleMs,
    hasBackgroundWork, runner,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
}

async function close() {
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

afterEach(async () => {
  await close();
  rmSync(home, { recursive: true, force: true });
});

function open(path: string, body?: string, authorized = true): Promise<IncomingMessage> {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Servidor de teste não está escutando.');
  const headers: http.OutgoingHttpHeaders = { Host: host };
  if (body !== undefined) {
    headers.Origin = `http://${host}`;
    headers['Content-Type'] = 'application/json';
    if (authorized) headers['x-guarnicao-token'] = token;
  }
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: address.port, path, method: body === undefined ? 'GET' : 'POST', headers, agent: false }, resolve);
    req.on('error', reject);
    req.end(body);
  });
}

async function request(path: string, body?: string, authorized = true) {
  const res = await open(path, body, authorized);
  let text = '';
  res.setEncoding('utf8');
  for await (const chunk of res) text += chunk;
  return { status: res.statusCode, data: JSON.parse(text) as unknown };
}

const post = (path: string, body: object, authorized = true) => request(path, JSON.stringify(body), authorized);

describe('rotas de anexos', () => {
  const bytes = Buffer.from([0, 128, 255]);
  async function upload(overrides: http.OutgoingHttpHeaders = {}, threadId = rootId, finishBody = false) {
    const { port } = server.address() as { port: number };
    const headers: http.OutgoingHttpHeaders = {
      Host: host, Origin: `http://${host}`, 'x-guarnicao-token': token,
      'x-guarnicao-name': encodeURIComponent(attachment.name), 'x-guarnicao-mime': attachment.mimeType,
      'Content-Length': bytes.length, ...overrides,
    };
    for (const name of Object.keys(headers)) if (headers[name] === undefined) delete headers[name];
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: `/api/attachments?threadId=${threadId}`,
        method: 'POST', headers, agent: false }, resolve);
      req.on('error', reject);
      // O servidor precisa conseguir rejeitar um tamanho excessivo sem esperar pelos bytes.
      if (finishBody) {
        req.end(bytes, () => req.socket!.end());
      } else if (typeof headers['Content-Length'] === 'number' && headers['Content-Length'] > bytes.length) {
        req.flushHeaders();
      } else req.end(bytes);
    });
    let text = '';
    res.setEncoding('utf8');
    for await (const chunk of res) text += chunk;
    return { status: res.statusCode, data: finishBody && !text ? null : JSON.parse(text) as unknown };
  }

  it('checa CSRF antes do tamanho; recusa tamanho ausente ou excessivo sem chamar o upload', async () => {
    expect((await upload({ 'x-guarnicao-token': undefined, 'Content-Length': 50 * 1024 ** 2 + 1 })).status).toBe(403);
    expect((await upload({ 'Content-Length': 50 * 1024 ** 2 + 1, 'x-guarnicao-mime': 'application/octet-stream' })).status).toBe(413);
    expect((await upload({ 'Content-Length': undefined, 'Transfer-Encoding': 'chunked' })).status).toBe(411);
    expect(uploadAttachment).not.toHaveBeenCalled();
  });

  it('recusa nome mal codificado e conversa desconhecida', async () => {
    expect((await upload({ 'x-guarnicao-name': '%ZZ' })).status).toBe(400);
    expect((await upload({}, 'desconhecida')).status).toBe(400);
    expect(uploadAttachment).not.toHaveBeenCalled();
  });

  it.each(['..', '%2e%2e'])('recusa nomes que decodificam para apenas pontos: %s', async name => {
    expect((await upload({ 'x-guarnicao-name': name })).status).toBe(400);
    expect(uploadAttachment).not.toHaveBeenCalled();
  });

  it('recusa uma imagem acima de 10 MiB sem aguardar o corpo', async () => {
    expect(await upload({ 'Content-Length': 10 * 1024 ** 2 + 1 })).toEqual({
      status: 413, data: { ok: false, error: 'A imagem passou de 10 MiB.' },
    });
    expect(uploadAttachment).not.toHaveBeenCalled();
  });

  it('recusa um corpo encerrado antes do tamanho anunciado', async () => {
    expect((await upload({ 'Content-Length': bytes.length + 1 }, rootId, true)).status).toBe(400);
    expect(uploadAttachment).not.toHaveBeenCalled();
  });

  it('encerra o envio parado com 408 e libera a vaga', async () => {
    await close();
    await listen(undefined, undefined, 50);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await upload({ 'Content-Length': bytes.length + 1 })).toEqual({
        status: 408, data: { ok: false, error: 'O envio do anexo ficou parado. Tente de novo.' },
      });
    }
    expect(uploadAttachment).not.toHaveBeenCalled();
    expect((await upload()).status).toBe(200);
  });

  it('recusa um terceiro envio até que um dos dois termine', async () => {
    let release!: () => void;
    const gate = new Promise<Awaited<ReturnType<typeof uploadAttachment>>>(resolve => {
      release = () => resolve({ ok: true, attachment });
    });
    uploadAttachment.mockReturnValue(gate);
    const first = Promise.all([upload(), upload()]);
    try {
      await vi.waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(2));
      expect(await upload()).toEqual({
        status: 429, data: { ok: false, error: 'Muitos anexos sendo enviados ao mesmo tempo. Aguarde um instante.' },
      });
      expect(uploadAttachment).toHaveBeenCalledTimes(2);
    } finally {
      release();
      await first;
    }
    expect((await first).map(response => response.status)).toEqual([200, 200]);
    expect((await upload()).status).toBe(200);
  });

  it('recebe bytes brutos e devolve só a referência', async () => {
    expect(await upload()).toEqual({ status: 200, data: { ok: true, attachment } });
    expect(uploadAttachment).toHaveBeenCalledWith({ name: attachment.name, mimeType: attachment.mimeType, sizeBytes: 3 }, bytes);
  });

  it('despacha mensagem sem texto quando há anexo e mantém o CLI sem anexos', async () => {
    expect((await post('/api/message', { threadId: rootId, attachments: [attachment] })).status).toBe(200);
    expect(sendWithAttachments).toHaveBeenCalledWith(rootId, '', [attachment]);
    expect(runT3).not.toHaveBeenCalled();
    expect((await post('/api/message', { threadId: rootId, text: ' Olá ', attachments: [] })).status).toBe(200);
    expect(runT3).toHaveBeenCalledWith(['thread', 'send', rootId, '-', '--json'], 'Olá');
    expect(sendWithAttachments).toHaveBeenCalledTimes(1);
  });

  it('revalida os campos, o limite e a presença de texto ou anexos', async () => {
    for (const attachments of [undefined, null, {}, Array(9).fill(attachment)]) {
      expect((await post('/api/message', { threadId: rootId, attachments })).status).toBe(400);
    }
    for (const patch of [{ type: 'file' }, { id: ' ' }, { id: 'a'.repeat(201) }, { name: 'a/b' }, { mimeType: 'x' }, { sizeBytes: 0 }]) {
      expect((await post('/api/message', { threadId: rootId, text: 'Olá', attachments: [{ ...attachment, ...patch }] })).status).toBe(400);
    }
    expect(runT3).not.toHaveBeenCalled();
    expect(sendWithAttachments).not.toHaveBeenCalled();
  });
});

describe('rotas de sentinelas', () => {
  const routes = '/api/sentinels';
  const snapshot = { globalEnabled: false, sentinels: [], briefing: [], unreadAlerts: 0 };
  const input = { projectId, name: 'Guarda de Saúde', prompt: 'Verifique a saúde.', kind: 'saude_codigo',
    schedule: { type: 'diario', timeOfDay: '08:00', weekdays: [1, 5] } };
  const actions = [
    ['toggle-global', { enabled: true }, { enabled: 'sim' }],
    ['save', input, { ...input, name: '' }],
    ['delete', { id: 's' }, { id: '' }],
    ['run', { id: 's' }, { id: 's', missed: true }],
    ['mark-seen', {}, []],
  ] as const;

  it('retorna 503 sem serviço e continua exigindo CSRF nos POSTs', async () => {
    expect((await request(routes)).status).toBe(503);
    for (const [route, body] of actions) {
      expect((await post(`${routes}/${route}`, body)).status).toBe(503);
      expect((await post(`${routes}/${route}`, body, false)).status).toBe(403);
    }
  });

  it('valida os POSTs e encaminha somente ações válidas ao agendador', async () => {
    const sentinels = { snapshot: vi.fn(() => snapshot), toggleGlobal: vi.fn(), save: vi.fn(), delete: vi.fn(),
      runNow: vi.fn(), runMissed: vi.fn(), markSeen: vi.fn(), start: vi.fn(), stop: vi.fn() };
    await close();
    await listen(undefined, sentinels);
    expect(await request(routes)).toEqual({ status: 200, data: snapshot });
    for (const [route, body, invalid] of actions) {
      expect((await post(`${routes}/${route}`, body, false)).status).toBe(403);
      expect((await post(`${routes}/${route}`, invalid)).status).toBe(400);
      expect(await post(`${routes}/${route}`, body)).toEqual({ status: 200, data: { ok: true } });
    }
    expect((await post(`${routes}/run`, { missed: true })).status).toBe(200);
    expect(sentinels.toggleGlobal).toHaveBeenCalledExactlyOnceWith(true);
    expect(sentinels.delete).toHaveBeenCalledExactlyOnceWith('s');
    expect(sentinels.runNow).toHaveBeenCalledExactlyOnceWith('s');
    expect(sentinels.runMissed).toHaveBeenCalledTimes(1);
    expect(sentinels.markSeen).toHaveBeenCalledTimes(1);
    for (const invalid of [
      { projectId: 'ausente' }, { name: 'x'.repeat(81) }, { prompt: 'x'.repeat(20_001) }, { prompt: '  ' },
      { kind: 'outro' }, { provider: '-pi', model: 'x' }, { provider: 'pi', model: 'x'.repeat(121) }, { reasoning: 10 },
      ...[{ timeOfDay: '24:00' }, { timeOfDay: '08:60' }, { weekdays: [1, 1] }, { weekdays: [1.2] }, { weekdays: [7] }]
        .map(patch => ({ schedule: { ...input.schedule, ...patch } })),
      ...[0, 169, 1.5].map(everyHours => ({ schedule: { type: 'intervalo', everyHours } })),
    ]) expect((await post(`${routes}/save`, { ...input, ...invalid })).status).toBe(400);
    shell.projects.find(project => project.id === projectId)!.archivedAt = '2026-12-05T00:00:00Z';
    expect((await post(`${routes}/save`, input)).status).toBe(400);
    expect(sentinels.save).toHaveBeenCalledExactlyOnceWith({ ...input, id: undefined, enabled: true, readOnlyGuard: true,
      provider: '', model: '', reasoning: '' });
  });

  it('Y13: aceita isolatedWorktree booleano, repassa só quando ligado e rejeita outros tipos', async () => {
    const sentinels = { snapshot: vi.fn(() => snapshot), toggleGlobal: vi.fn(), save: vi.fn(), delete: vi.fn(),
      runNow: vi.fn(), runMissed: vi.fn(), markSeen: vi.fn(), start: vi.fn(), stop: vi.fn() };
    await close();
    await listen(undefined, sentinels);
    for (const invalid of ['sim', 1, null]) expect((await post(`${routes}/save`, { ...input, isolatedWorktree: invalid })).status).toBe(400);
    expect(sentinels.save).not.toHaveBeenCalled();
    expect((await post(`${routes}/save`, { ...input, isolatedWorktree: true })).status).toBe(200);
    expect(sentinels.save).toHaveBeenLastCalledWith(expect.objectContaining({ isolatedWorktree: true }));
    expect((await post(`${routes}/save`, { ...input, isolatedWorktree: false })).status).toBe(200);
    expect(sentinels.save.mock.calls[1][0]).not.toHaveProperty('isolatedWorktree');
  });
});

const squadRecipe: SquadRecipe = {
  id: 'receita', name: 'Auditoria', description: '', builtIn: false,
  stages: [{ id: 'leitura', name: 'Leitura', role: 'batedor', provider: '', model: '', reasoning: '',
    promptTemplate: '{{objetivo}}', gateBeforeNext: 'manual', worktreeMode: 'none' }],
};
const campaign: CampaignRun = {
  id: 'campanha', projectId, projectTitle: 'Projeto de teste', recipeId: squadRecipe.id, recipeName: squadRecipe.name,
  goal: 'Escreva um resumo.', title: 'Auditoria', worktreeBase: 'HEAD', branch: null, worktreePath: null,
  status: 'aguardando_aprovacao', currentStageIndex: 0, reviewRound: 0, maxReviewRounds: 0, lastError: null,
  stages: squadRecipe.stages, runs: [], createdAt: '2026-12-04T21:00:00Z', updatedAt: '2026-12-04T21:00:00Z',
};
const startInput = {
  projectId, recipeId: squadRecipe.id, goal: campaign.goal, title: campaign.title, worktreeBase: 'HEAD',
  stageOverrides: [{ stageIndex: 0, ...favorite, reasoning: 'high', gateBeforeNext: 'auto' }],
};
const gateInput = { campaignId: campaign.id, note: 'Confira o resumo.' };
const idInput = { campaignId: campaign.id };
const squadPosts = [
  { path: '/api/squads/recipes', method: 'saveRecipe', body: { action: 'save', recipe: squadRecipe },
    invalid: { action: 'save', recipe: { ...squadRecipe, name: '' } }, args: [squadRecipe], result: { recipe: squadRecipe } },
  { path: '/api/squads/recipes', method: 'deleteRecipe', body: { action: 'delete', id: squadRecipe.id },
    invalid: { action: 'delete', id: '' }, args: [squadRecipe.id], result: {} },
  { path: '/api/campaigns/start', method: 'startCampaign', body: startInput,
    invalid: { ...startInput, projectId: 'ausente' }, args: [startInput], result: { campaign } },
  { path: '/api/campaigns/advance', method: 'advanceCampaign', body: gateInput,
    invalid: { ...gateInput, note: true }, args: [campaign.id, gateInput.note], result: { campaign } },
  { path: '/api/campaigns/revise', method: 'reviseCampaign', body: gateInput,
    invalid: { ...gateInput, note: '  ' }, args: [campaign.id, gateInput.note], result: { campaign } },
  { path: '/api/campaigns/retry', method: 'retryCampaign', body: idInput,
    invalid: { campaignId: 1 }, args: [campaign.id], result: { campaign } },
  { path: '/api/campaigns/cancel', method: 'cancelCampaign', body: idInput,
    invalid: {}, args: [campaign.id], result: { campaign } },
] as const;

it('lista esquadrões vazios sem motor', async () => {
  expect(await request('/api/squads')).toEqual({ status: 200, data: { ok: true, recipes: [], campaigns: [] } });
});

it.each(squadPosts)('$method responde 503 sem motor', async ({ path, body }) => {
  expect(await post(path, body)).toEqual({ status: 503, data: { ok: false, error: 'Os esquadrões não estão disponíveis.' } });
});

describe('rotas de esquadrões com motor dublê', () => {
  const state = { recipes: [squadRecipe], campaigns: [campaign] };
  type Engine = NonNullable<ServerDeps['campaignEngine']>;
  const engine = {
    list: vi.fn<Engine['list']>(), saveRecipe: vi.fn<Engine['saveRecipe']>(), deleteRecipe: vi.fn<Engine['deleteRecipe']>(),
    startCampaign: vi.fn<Engine['startCampaign']>(), advanceCampaign: vi.fn<Engine['advanceCampaign']>(),
    reviseCampaign: vi.fn<Engine['reviseCampaign']>(), retryCampaign: vi.fn<Engine['retryCampaign']>(),
    cancelCampaign: vi.fn<Engine['cancelCampaign']>(), onShellUpdate: vi.fn<Engine['onShellUpdate']>(),
    markDeliverySettled: vi.fn<Engine['markDeliverySettled']>(),
  };
  beforeEach(async () => {
    engine.list.mockReset().mockReturnValue(state);
    engine.saveRecipe.mockReset().mockReturnValue(squadRecipe);
    engine.deleteRecipe.mockReset();
    engine.startCampaign.mockReset().mockResolvedValue(campaign);
    engine.advanceCampaign.mockReset().mockResolvedValue(campaign);
    engine.reviseCampaign.mockReset().mockResolvedValue(campaign);
    engine.retryCampaign.mockReset().mockResolvedValue(campaign);
    engine.cancelCampaign.mockReset().mockResolvedValue(campaign);
    engine.markDeliverySettled.mockReset().mockReturnValue(1);
    await close();
    await listen(engine);
  });

  it('lista receitas e campanhas do motor', async () => {
    expect(await request('/api/squads')).toEqual({ status: 200, data: { ok: true, ...state } });
  });

  it.each(squadPosts)('$method valida o corpo e o CSRF antes de chamar o motor', async ({ path, method, body, invalid, args, result }) => {
    expect((await post(path, body, false)).status).toBe(403);
    expect((await post(path, invalid)).status).toBe(400);
    expect(engine[method]).not.toHaveBeenCalled();
    expect(await post(path, body)).toEqual({ status: 200, data: { ok: true, ...result } });
    expect(engine[method]).toHaveBeenCalledExactlyOnceWith(...args);
    expect(runT3).not.toHaveBeenCalled();
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('valida limites e estrutura da receita', async () => {
    const first = squadRecipe.stages[0];
    const reviewer = { ...first, role: 'revisor', reviewLoop: { targetStageIndex: 0, maxRounds: 6 } };
    for (const invalid of [
      { name: 'x'.repeat(81) }, { stages: [] }, { stages: Array(7).fill(first) }, { stages: [null] },
      { stages: [first, reviewer] }, { stages: [first, { ...reviewer, reviewLoop: { targetStageIndex: 0, maxRounds: 1.5 } }] },
      // M16: provedor/modelo/raciocínio seguros para a CLI e prompt limitado a 20.000 caracteres.
      ...[{ provider: '-x' }, { model: 'linha\nseguinte' }, { reasoning: ' alto' }, { model: 'm'.repeat(121) }, { promptTemplate: 'x'.repeat(20_001) }]
        .map(fields => ({ stages: [{ ...first, ...fields }] })),
    ]) {
      expect((await post('/api/squads/recipes', { action: 'save', recipe: { ...squadRecipe, ...invalid } })).status).toBe(400);
    }
    expect(engine.saveRecipe).not.toHaveBeenCalled();
  });

  it('valida os campos da abertura e aceita omitir os opcionais', async () => {
    for (const invalid of [
      { recipeId: '' }, { goal: ' ' }, { goal: 'x'.repeat(20_001) }, { title: ' --opção' }, { title: 'linha\nseguinte' },
      { worktreeBase: '../main' }, { stageOverrides: {} }, { stageOverrides: [null] },
      ...[{ stageIndex: 1.5 }, { stageIndex: -1 }, { provider: 0 }, { model: null }, { reasoning: true }, { gateBeforeNext: true },
        { provider: '-x' }, { model: 'a\nb' }, { reasoning: ' alto ' }, { model: 'm'.repeat(121) }]
        .map(fields => ({ stageOverrides: [{ stageIndex: 0, ...fields }] })),
    ]) {
      expect((await post('/api/campaigns/start', { ...startInput, ...invalid })).status).toBe(400);
    }
    expect(engine.startCampaign).not.toHaveBeenCalled();
    const { projectId, recipeId } = startInput;
    const input = { projectId, recipeId, goal: 'x'.repeat(20_000) };
    expect((await post('/api/campaigns/start', input)).status).toBe(200);
    expect(engine.startCampaign).toHaveBeenCalledExactlyOnceWith(input);
    expect((await post('/api/campaigns/advance', idInput)).status).toBe(200);
    expect(engine.advanceCampaign).toHaveBeenCalledExactlyOnceWith(campaign.id, undefined);
  });

  it('expõe só a mensagem de CampaignError e mantém erros inesperados genéricos', async () => {
    const message = 'Esta ação não está disponível no estado atual da campanha.';
    const unexpected = { status: 500, data: { ok: false, error: 'O CodeCraft não conseguiu concluir a solicitação.' } };
    engine.deleteRecipe.mockImplementationOnce(() => { throw new CampaignError(message); });
    engine.startCampaign.mockRejectedValueOnce(new CampaignError(message)).mockRejectedValueOnce(new Error('detalhes internos'));
    expect(await post('/api/squads/recipes', { action: 'delete', id: squadRecipe.id })).toEqual({ status: 400, data: { ok: false, error: message } });
    expect(await post('/api/campaigns/start', startInput)).toEqual({ status: 400, data: { ok: false, error: message } });
    expect(await post('/api/campaigns/start', startInput)).toEqual(unexpected);
    engine.list.mockImplementationOnce(() => { throw new Error('detalhes internos'); });
    expect(await request('/api/squads')).toEqual(unexpected);
  });
});

const arena: ArenaMatch = {
  id: 'duelo', projectId, projectTitle: 'Projeto de teste', title: 'Duelo de modelos', goal: 'Faça a tela de login.', baseRef: 'main',
  status: 'pronta_comparacao', winnerSlot: null, competitors: [], createdAt: '2026-12-06T12:00:00Z', updatedAt: '2026-12-06T12:00:00Z',
};
const arenaStart = {
  projectId, title: ' Duelo de modelos ', goal: arena.goal, baseRef: 'main',
  competitors: [{ ...favorite, reasoning: 'high' }, { provider: 'pi', model: 'other-model' }],
};
const arenaPick = { arenaId: arena.id, slot: 'B', action: 'squash', cleanupLosers: true } as const;
const arenaPosts = [
  { path: '/api/arenas/start', method: 'startArena', body: arenaStart,
    invalid: { ...arenaStart, projectId: 'ausente' },
    args: [{ ...arenaStart, title: 'Duelo de modelos', competitors: [{ ...favorite, reasoning: 'high' }, { provider: 'pi', model: 'other-model' }] }],
    result: { arena } },
  { path: '/api/arenas/pick-winner', method: 'pickWinner', body: arenaPick, invalid: { ...arenaPick, slot: 'D' },
    args: [arenaPick], result: { arena, message: 'Ok.', cleanup: [] } },
  { path: '/api/arenas/cancel', method: 'cancelArena', body: { arenaId: arena.id, cleanupWorktrees: true }, invalid: {},
    args: [arena.id, true], result: { arena, warnings: [], cleanup: [] } },
] as const;

it('lista duelos vazios sem motor da Arena', async () => {
  expect(await request('/api/arenas')).toEqual({ status: 200, data: { ok: true, arenas: [] } });
});

it.each(arenaPosts)('$path responde 503 sem motor da Arena, depois do CSRF', async ({ path, body }) => {
  expect((await post(path, body, false)).status).toBe(403);
  expect(await post(path, body)).toEqual({ status: 503, data: { ok: false, error: 'O Modo Arena não está disponível.' } });
});

describe('rotas da Arena com motor dublê', () => {
  type Engine = NonNullable<ServerDeps['arenaEngine']>;
  const engine = {
    list: vi.fn<Engine['list']>(), startArena: vi.fn<Engine['startArena']>(), pickWinner: vi.fn<Engine['pickWinner']>(),
    cancelArena: vi.fn<Engine['cancelArena']>(), onShellUpdate: vi.fn<Engine['onShellUpdate']>(),
  };
  const results = {
    startArena: arena, pickWinner: { arena, message: 'Ok.', cleanup: [] }, cancelArena: { arena, warnings: [], cleanup: [] },
  };
  beforeEach(async () => {
    engine.list.mockReset().mockReturnValue([arena]);
    engine.startArena.mockReset().mockResolvedValue(results.startArena);
    engine.pickWinner.mockReset().mockResolvedValue(results.pickWinner);
    engine.cancelArena.mockReset().mockResolvedValue(results.cancelArena);
    await close();
    await listen(undefined, undefined, undefined, undefined, engine as Engine);
  });

  it('lista os duelos do motor', async () => {
    expect(await request('/api/arenas')).toEqual({ status: 200, data: { ok: true, arenas: [arena] } });
  });

  it.each(arenaPosts)('$method valida o corpo e o CSRF antes de chamar o motor', async ({ path, method, body, invalid, args, result }) => {
    expect((await post(path, body, false)).status).toBe(403);
    expect((await post(path, invalid)).status).toBe(400);
    expect(engine[method]).not.toHaveBeenCalled();
    expect(await post(path, body)).toEqual({ status: 200, data: { ok: true, ...result } });
    expect(engine[method]).toHaveBeenCalledExactlyOnceWith(...args);
    expect(runT3).not.toHaveBeenCalled();
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('valida cada campo da abertura do duelo antes de qualquer processo', async () => {
    const [first, second] = arenaStart.competitors;
    const badCompetitors = [
      [], [first], [first, second, first, second], [first, null], [first, 'pi'], [first, { ...second, model: '' }],
      [first, { ...second, provider: '' }], [first, { ...second, provider: '-x' }], [first, { ...second, model: 'a\nb' }],
      [first, { ...second, model: 'm'.repeat(121) }], [first, { ...second, reasoning: ' alto' }], [first, { ...second, reasoning: 1 }],
      [first, { model: second.model }],
    ];
    for (const invalid of [
      { projectId: '' }, { projectId: 7 }, { projectId: '-x' }, { title: undefined }, { title: '   ' }, { title: '-x' }, { title: 'a\nb' },
      { title: 'x'.repeat(121) }, { title: 7 }, { goal: '  ' }, { goal: 'x'.repeat(20_001) }, { goal: 7 },
      { baseRef: '' }, { baseRef: '../main' }, { baseRef: '--force' }, { baseRef: 'x'.repeat(121) }, { baseRef: 5 }, { baseRef: undefined },
      { competitors: undefined }, { competitors: {} },
      ...badCompetitors.map(competitors => ({ competitors })),
    ]) {
      expect((await post('/api/arenas/start', { ...arenaStart, ...invalid })).status, JSON.stringify(invalid)).toBe(400);
    }
    expect(engine.startArena).not.toHaveBeenCalled();
    const limit = { ...arenaStart, title: 'x'.repeat(120), goal: 'x'.repeat(20_000), competitors: [first, second, { provider: 'pi', model: 'terceiro' }] };
    expect((await post('/api/arenas/start', limit)).status).toBe(200);
    expect(engine.startArena).toHaveBeenCalledExactlyOnceWith(limit);
    // Raciocínio vazio equivale a "sem raciocínio" e não é repassado.
    engine.startArena.mockClear();
    await post('/api/arenas/start', { ...arenaStart, competitors: [{ ...second, reasoning: '' }, second] });
    expect(engine.startArena.mock.calls[0][0].competitors).toEqual([second, second]);
  });

  it('valida a eleição do vencedor e o cancelamento, com padrões seguros', async () => {
    for (const invalid of [{ arenaId: '' }, { arenaId: 3 }, { slot: 'a' }, { slot: 'D' }, { slot: undefined }, { action: 'rebase' },
      { action: undefined }, { cleanupLosers: 'sim' }, { cleanupLosers: 1 }]) {
      expect((await post('/api/arenas/pick-winner', { ...arenaPick, ...invalid })).status, JSON.stringify(invalid)).toBe(400);
    }
    for (const invalid of [{ arenaId: '' }, { cleanupWorktrees: 'sim' }, { cleanupWorktrees: 0 }]) {
      expect((await post('/api/arenas/cancel', { arenaId: arena.id, ...invalid })).status, JSON.stringify(invalid)).toBe(400);
    }
    expect(engine.pickWinner).not.toHaveBeenCalled();
    expect(engine.cancelArena).not.toHaveBeenCalled();
    for (const action of ['merge', 'squash', 'pr_only', 'keep_branch']) {
      expect((await post('/api/arenas/pick-winner', { arenaId: arena.id, slot: 'A', action })).status).toBe(200);
    }
    expect(engine.pickWinner).toHaveBeenLastCalledWith({ arenaId: arena.id, slot: 'A', action: 'keep_branch', cleanupLosers: false });
    expect((await post('/api/arenas/cancel', { arenaId: arena.id })).status).toBe(200);
    expect(engine.cancelArena).toHaveBeenCalledExactlyOnceWith(arena.id, false);
  });

  it('traduz os erros do duelo: 404 inexistente, 409 estado inválido (com conflitos) e 502 quando nenhum competidor abre', async () => {
    engine.pickWinner.mockRejectedValueOnce(new ArenaError('Duelo não encontrado.', 404))
      .mockRejectedValueOnce(new ArenaError('Só dá para eleger o vencedor quando todos os competidores terminaram.', 409))
      .mockRejectedValueOnce(new ArenaError('Houve conflito ao juntar o ramo.', 409, ['src/a.ts']));
    expect(await post('/api/arenas/pick-winner', arenaPick)).toEqual({ status: 404, data: { ok: false, error: 'Duelo não encontrado.' } });
    expect(await post('/api/arenas/pick-winner', arenaPick)).toEqual({
      status: 409, data: { ok: false, error: 'Só dá para eleger o vencedor quando todos os competidores terminaram.' } });
    expect(await post('/api/arenas/pick-winner', arenaPick)).toEqual({
      status: 409, data: { ok: false, error: 'Houve conflito ao juntar o ramo.', conflicts: ['src/a.ts'] } });
    engine.cancelArena.mockRejectedValueOnce(new ArenaError('Duelo não encontrado.', 404)).mockRejectedValueOnce(new Error('detalhes internos'));
    expect((await post('/api/arenas/cancel', { arenaId: 'nada' })).status).toBe(404);
    expect(await post('/api/arenas/cancel', { arenaId: 'nada' })).toEqual({
      status: 500, data: { ok: false, error: 'O CodeCraft não conseguiu concluir a solicitação.' } });
    engine.startArena.mockRejectedValueOnce(new ArenaError('O modelo do competidor B não está disponível no T3 Code.', 400));
    expect(await post('/api/arenas/start', arenaStart)).toEqual({
      status: 400, data: { ok: false, error: 'O modelo do competidor B não está disponível no T3 Code.' } });
    const failed = { ...arena, status: 'cancelada' as const, competitors: [{ lastError: 'Error: recusado' }] } as unknown as ArenaMatch;
    engine.startArena.mockResolvedValueOnce(failed);
    expect(await post('/api/arenas/start', arenaStart)).toEqual({
      status: 502, data: { ok: false, error: 'Nenhum competidor foi aberto. Error: recusado', arena: failed } });
    engine.list.mockImplementationOnce(() => { throw new Error('detalhes internos'); });
    expect((await request('/api/arenas')).status).toBe(500);
  });

  it('religa o poller depois de abrir ou cancelar um duelo quando há trabalho em segundo plano', async () => {
    let busy = true;
    await close();
    await listen(undefined, undefined, undefined, () => busy, engine as Engine);
    start.mockClear();
    expect((await post('/api/arenas/start', arenaStart)).status).toBe(200);
    expect(start).toHaveBeenCalled();
    busy = false;
    stop.mockClear();
    expect((await post('/api/arenas/cancel', { arenaId: arena.id })).status).toBe(200);
    expect(stop).toHaveBeenCalled();
  });
});

function deliveryFixture() {
  const projectPath = path.join(home, 'projeto');
  const worktreePath = path.join(home, 'ramo');
  const branch = 'feat/entrega';
  mkdirSync(projectPath);
  mkdirSync(worktreePath);
  shell.projects.find(project => project.id === projectId)!.workspaceRoot = projectPath;
  Object.assign(shell.threads.find(thread => thread.id === rootId)!, { worktreePath, branch, status: 'completed', settledAt: null });
  return { projectPath, worktreePath, branch };
}

it('GET /api/delivery compara com a base e inclui o ramo de destino do merge', async () => {
  const { projectPath, worktreePath, branch } = deliveryFixture();
  const base = 'a'.repeat(40);
  runGit.mockImplementation(async (cwd, args) => {
    if (args[0] === 'rev-parse') return gitOutput(cwd === projectPath ? 'integracao\n' : `${branch}\n`);
    if (args[0] === 'merge-base') return gitOutput(args[2] === 'master' ? base : '', args[2] === 'master' ? 0 : 1);
    if (args[0] === 'status') return gitOutput(' M src/entrega.ts\0?? docs/novo.md\0');
    if (args.includes('--numstat')) return gitOutput('12\t3\tsrc/entrega.ts\0');
    return gitOutput('abc0123|Melhora a entrega|2026-01-01');
  });
  runGitDiff.mockResolvedValue({ ok: true, text: 'diff --git a/src/entrega.ts b/src/entrega.ts\n', truncated: true });
  expect(await request(`/api/delivery?id=${rootId}`)).toMatchObject({ status: 200, data: {
    threadId: rootId, projectId, branch, targetBranch: 'integracao', isWorktree: true, canMerge: true, canDiscard: true,
    totalAdded: 12, totalRemoved: 3, uncommittedCount: 2,
    files: [{ path: 'src/entrega.ts', category: 'servidor' }, { path: 'docs/novo.md', untracked: true }],
    commits: [{ hash: 'abc0123', subject: 'Melhora a entrega' }],
    diffText: 'diff --git a/src/entrega.ts b/src/entrega.ts\n', diffTruncated: true,
  } });
  expect(runGit).toHaveBeenCalledWith(worktreePath, expect.arrayContaining(['diff', '--numstat', base]));
  expect(runGit).toHaveBeenCalledWith(worktreePath, ['status', '--porcelain', '-z', '-uall']);
  expect(runGit).toHaveBeenCalledWith(projectPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
  expect(runGitDiff).toHaveBeenCalledExactlyOnceWith(worktreePath, ['diff', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', base, '--'], 200 * 1024);
});

it('GET /api/delivery degrada graciosamente quando o Git falha', async () => {
  deliveryFixture();
  expect(await request(`/api/delivery?id=${rootId}`)).toMatchObject({ status: 200, data: {
    threadId: rootId, canMerge: false, canDiscard: false, targetBranch: null, diffText: '',
  } });
});

it('GET /api/delivery/image serve imagem do ramo e recusa travessia e caminhos absolutos', async () => {
  const { worktreePath, projectPath } = deliveryFixture();
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  writeFileSync(path.join(worktreePath, 'captura.png'), image);
  writeFileSync(path.join(projectPath, 'externa.png'), image);
  const url = (file: string) => `/api/delivery/image?id=${rootId}&file=${encodeURIComponent(file)}`;
  const res = await open(url('captura.png'));
  const chunks: Buffer[] = [];
  for await (const chunk of res) chunks.push(chunk);
  expect(res.statusCode).toBe(200);
  expect(res.headers['content-type']).toBe('image/png');
  expect(Buffer.concat(chunks)).toEqual(image);
  for (const file of ['../projeto/externa.png', '..\\projeto\\externa.png', path.join(projectPath, 'externa.png'), 'C:\\externa.png']) {
    expect((await request(url(file))).status).toBe(400);
  }
  expect(runGit).not.toHaveBeenCalled();
});

it('GET /api/delivery/image lê arquivos maiores que um bloco (laço até o EOF) e recusa acima de 10 MB', async () => {
  const { worktreePath } = deliveryFixture();
  const grande = Buffer.alloc(700 * 1024, 7);
  writeFileSync(path.join(worktreePath, 'grande.png'), grande);
  const url = (file: string) => `/api/delivery/image?id=${rootId}&file=${encodeURIComponent(file)}`;
  const res = await open(url('grande.png'));
  const chunks: Buffer[] = [];
  for await (const chunk of res) chunks.push(chunk);
  expect(res.statusCode).toBe(200);
  expect(Buffer.concat(chunks).equals(grande)).toBe(true);
  writeFileSync(path.join(worktreePath, 'enorme.png'), Buffer.alloc(10 * 1024 * 1024 + 1));
  expect((await request(url('enorme.png'))).status).toBe(413);
});

it('GET /api/delivery/image deriva o tipo da extensão do arquivo real servido (M12)', async ctx => {
  const { worktreePath } = deliveryFixture();
  expect(['a.PNG', 'a.jpg', 'a.JPEG', 'a.webp', 'a.gif'].map(deliveryImageMime))
    .toEqual(['image/png', 'image/jpeg', 'image/jpeg', 'image/webp', 'image/gif']);
  expect(deliveryImageMime('a.svg')).toBeUndefined();
  writeFileSync(path.join(worktreePath, 'real.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
  try { symlinkSync(path.join(worktreePath, 'real.jpg'), path.join(worktreePath, 'foto.png'), 'file'); }
  catch { return ctx.skip(); } // criar symlink exige privilégio no Windows
  const res = await open(`/api/delivery/image?id=${rootId}&file=foto.png`);
  res.resume();
  expect(res.statusCode).toBe(200);
  expect(res.headers['content-type']).toBe('image/jpeg');
});

/** Git de mentira para o fluxo de entrega: ramos corretos no rev-parse e sucesso no resto, com ajustes por teste. */
function mergeGit(projectPath: string, branch: string, special: (cwd: string, args: string[]) => ReturnType<typeof gitOutput> | undefined = () => undefined) {
  runGit.mockImplementation(async (cwd, args) => special(cwd, args)
    ?? (args[0] === 'rev-parse' && args[1] === '--abbrev-ref' ? gitOutput(cwd === projectPath ? 'main\n' : `${branch}\n`) : gitOutput()));
}

it.each(['merge', 'discard'] as const)('POST /api/delivery/%s exige CSRF antes de chamar Git', async action => {
  const { projectPath, worktreePath, branch } = deliveryFixture();
  const url = `/api/delivery/${action}`;
  const body = { threadId: rootId, dismiss: true };
  expect((await post(url, body, false)).status).toBe(403);
  expect(runGit).not.toHaveBeenCalled();
  expect(sendCommand).not.toHaveBeenCalled();
  mergeGit(projectPath, branch);
  expect(await post(url, body)).toMatchObject({ status: 200, data: { ok: true } });
  expect(runGit.mock.calls).toEqual([
    [worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']],
    ...(action === 'discard'
      ? [[projectPath, ['worktree', 'remove', '--force', worktreePath]], [projectPath, ['branch', '-D', branch]]]
      : [[worktreePath, ['status', '--porcelain']], [projectPath, ['status', '--porcelain']], [projectPath, ['rev-parse', '--abbrev-ref', 'HEAD']],
        [projectPath, ['merge', '--no-ff', '--no-commit', branch]], [projectPath, ['commit', '-F', '-'], `CodeCraft: aplicar ${branch}\n`]]),
  ]);
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({ type: 'thread.settle', threadId: rootId });
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
});

it.each(['merge', 'discard'] as const)('POST /api/delivery/%s recusa se o ramo atual divergir da missão', async action => {
  const { worktreePath } = deliveryFixture();
  runGit.mockResolvedValueOnce(gitOutput('feat/outro\n'));
  expect(await post(`/api/delivery/${action}`, { threadId: rootId, dismiss: true })).toMatchObject({
    status: 409, data: { error: 'Não consegui confirmar o ramo isolado. Abra o boletim de novo antes de continuar.' },
  });
  expect(runGit).toHaveBeenCalledExactlyOnceWith(worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']);
  expect(sendCommand).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it.each([['merge', 'merged'], ['discard', 'discarded']] as const)(
  'POST /api/delivery/%s fecha as campanhas aguardando entrega (%s) só depois do Git concluir', async (action, outcome) => {
    const { projectPath, branch } = deliveryFixture();
    const settle = vi.fn<NonNullable<ServerDeps['campaignEngine']>['markDeliverySettled']>().mockReturnValue(1);
    await close();
    await listen({ markDeliverySettled: settle, list: () => ({ recipes: [], campaigns: [] }) } as unknown as ServerDeps['campaignEngine']);
    runGit.mockResolvedValueOnce(gitOutput('feat/outro\n'));
    expect((await post(`/api/delivery/${action}`, { threadId: rootId })).status).toBe(409);
    expect(settle).not.toHaveBeenCalled();
    mergeGit(projectPath, branch);
    expect((await post(`/api/delivery/${action}`, { threadId: rootId })).status).toBe(200);
    expect(settle).toHaveBeenCalledExactlyOnceWith({ threadId: rootId, branch }, outcome);
  });

describe('POST /api/delivery/merge: estratégia, limpeza e mensagem', () => {
  it('aplica com squash, limpeza e mensagem do usuário só pelo stdin', async () => {
    const { projectPath, worktreePath, branch } = deliveryFixture();
    mergeGit(projectPath, branch);
    expect(await post('/api/delivery/merge', { threadId: rootId, strategy: 'squash', cleanupWorktree: true, commitMessage: '  Painel novo  ' }))
      .toEqual({ status: 200, data: { ok: true, message: expect.any(String), cleanedUp: true } });
    expect(runGit.mock.calls.slice(4)).toEqual([
      [projectPath, ['merge', '--squash', branch]], [projectPath, ['commit', '-F', '-'], 'Painel novo\n'],
      [projectPath, ['worktree', 'remove', '--force', worktreePath]], [projectPath, ['branch', '-D', branch]],
    ]);
    expect(JSON.stringify(runGit.mock.calls.map(([, args]) => args))).not.toContain('Painel');
  });

  it('o padrão do servidor é merge normal sem limpeza', async () => {
    const { projectPath, branch } = deliveryFixture();
    mergeGit(projectPath, branch);
    expect(await post('/api/delivery/merge', { threadId: rootId })).toMatchObject({ status: 200, data: { cleanedUp: false } });
    expect(runGit.mock.calls.some(([, args]) => args[0] === 'worktree' || args[0] === 'branch')).toBe(false);
  });

  it('devolve o aviso não fatal quando a limpeza falha', async () => {
    const { projectPath, branch } = deliveryFixture();
    mergeGit(projectPath, branch, (_cwd, args) => args[0] === 'worktree' ? gitOutput('', 1) : undefined);
    expect(await post('/api/delivery/merge', { threadId: rootId, cleanupWorktree: true })).toMatchObject({
      status: 200, data: { ok: true, cleanedUp: false, warning: expect.stringContaining('não consegui remover a pasta') },
    });
  });

  it.each([
    ['estratégia desconhecida', { strategy: 'rebase' }], ['estratégia não textual', { strategy: 1 }], ['estratégia nula', { strategy: null }],
    ['limpeza textual', { cleanupWorktree: 'sim' }], ['limpeza nula', { cleanupWorktree: null }],
    ['mensagem vazia', { commitMessage: '' }], ['mensagem em branco', { commitMessage: '   ' }], ['mensagem longa demais', { commitMessage: 'x'.repeat(501) }],
    ['mensagem não textual', { commitMessage: 123 }], ['mensagem nula', { commitMessage: null }], ['mensagem com NUL', { commitMessage: 'a\0b' }],
  ])('recusa com 400 antes de chamar o Git: %s', async (_nome, extra) => {
    deliveryFixture();
    expect(await post('/api/delivery/merge', { threadId: rootId, ...extra })).toMatchObject({ status: 400, data: { ok: false, error: expect.any(String) } });
    expect(runGit).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('aceita mensagem de exatamente 500 caracteres', async () => {
    const { projectPath, branch } = deliveryFixture();
    mergeGit(projectPath, branch);
    expect((await post('/api/delivery/merge', { threadId: rootId, commitMessage: 'x'.repeat(500) })).status).toBe(200);
  });

  it('responde 409 com a lista de conflitos, desfaz o merge e não fecha campanhas', async () => {
    const { projectPath, branch } = deliveryFixture();
    const settle = vi.fn<NonNullable<ServerDeps['campaignEngine']>['markDeliverySettled']>().mockReturnValue(1);
    await close();
    await listen({ markDeliverySettled: settle, list: () => ({ recipes: [], campaigns: [] }) } as unknown as ServerDeps['campaignEngine']);
    mergeGit(projectPath, branch, (_cwd, args) => args[0] === 'merge' && args[1] !== '--abort' ? gitOutput('', 1)
      : args[0] === 'diff' ? gitOutput('src/a.ts\0docs/b.md\0') : undefined);
    expect(await post('/api/delivery/merge', { threadId: rootId, cleanupWorktree: true })).toEqual({
      status: 409, data: { ok: false, error: expect.stringContaining('conflito'), conflicts: ['src/a.ts', 'docs/b.md'] },
    });
    expect(runGit).toHaveBeenLastCalledWith(projectPath, ['merge', '--abort']);
    expect(settle).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('recusa com 409 quando o projeto principal está em HEAD destacado', async () => {
    const { projectPath, branch } = deliveryFixture();
    mergeGit(projectPath, branch, (cwd, args) => cwd === projectPath && args[0] === 'rev-parse' ? gitOutput('HEAD\n') : undefined);
    expect(await post('/api/delivery/merge', { threadId: rootId })).toMatchObject({ status: 409, data: { error: expect.stringContaining('sem ramo') } });
    expect(runGit.mock.calls.some(([, args]) => args[0] === 'merge')).toBe(false);
  });

  it('o descarte ignora estratégia, limpeza e mensagem do corpo', async () => {
    const { projectPath, branch } = deliveryFixture();
    mergeGit(projectPath, branch);
    expect((await post('/api/delivery/discard', { threadId: rootId, strategy: 'rebase', commitMessage: '' })).status).toBe(200);
  });
});

it('GET /api/boot returns the action token', async () => {
  expect(await request('/api/boot')).toEqual({ status: 200, data: { token } });
});

it('rejects messages without a token or a known thread', async () => {
  expect((await post('/api/message', { threadId: rootId, text: 'oi' }, false)).status).toBe(403);
  expect((await post('/api/message', { threadId: 'unknown', text: 'oi' })).status).toBe(400);
  expect(runT3).not.toHaveBeenCalled();
});

it('sends a trimmed message via stdin', async () => {
  expect(await post('/api/message', { threadId: rootId, text: '  Olá!  ' })).toEqual({ status: 200, data: { ok: true } });
  expect(runT3).toHaveBeenCalledExactlyOnceWith(['thread', 'send', rootId, '-', '--json'], 'Olá!');
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
});

it('enriches only matching favorites in their original order', async () => {
  fetchModels.mockResolvedValueOnce(catalog);
  const favorites = [{ ...otherFavorite, label: 'other-model (pi)' }, { ...favorite, ...modelDetails }];
  expect(await request('/api/models')).toEqual({ status: 200, data: { options: favorites, favorites,
    all: [{ ...favorite, ...modelDetails }, { ...favorite, ...modelDetails, model: 'not-a-favorite' }],
  } });
});

it('returns the original favorites if the model catalog is unavailable', async () => {
  const favorites = [{ ...otherFavorite, label: 'other-model (pi)' }, { ...favorite, label: 'claude-opus-5-5 (claudeAgent)' }];
  expect(await request('/api/models')).toEqual({ status: 200, data: { options: favorites, favorites, all: [] } });
});

it('forwards a valid reasoning level using the catalog descriptor', async () => {
  fetchModels.mockResolvedValueOnce(catalog);
  expect((await post('/api/missions', { projectId, text: 'Missão', ...favorite, reasoning: 'high' })).status).toBe(200);
  expect(runT3).toHaveBeenCalledExactlyOnceWith([
    'thread', 'start', projectId, '-', '--json', '--generate-title', '--provider', favorite.provider, '--model', favorite.model, '--option', 'effort=high',
  ], 'Missão');
});

it.each([
  ['unknown level', { ...favorite, reasoning: 'max' }, catalog],
  ['no descriptor', { ...otherFavorite, reasoning: 'high' }, catalog],
  ['no model pair', { reasoning: 'high' }, catalog],
  ['non-string level', { ...favorite, reasoning: 1 }, catalog],
  ['catalog unavailable', { ...favorite, reasoning: 'high' }, null],
] as const)('rejects reasoning without calling the CLI: %s', async (_name, fields, models) => {
  fetchModels.mockResolvedValueOnce(models);
  expect(await post('/api/missions', { projectId, text: 'Missão', ...fields })).toEqual({
    status: 400, data: { ok: false, error: 'Nível de raciocínio não disponível.' },
  });
  expect(runT3).not.toHaveBeenCalled();
});

it('omits the CLI option and skips the catalog for an empty level', async () => {
  expect((await post('/api/missions', { projectId, text: 'Missão', ...favorite, reasoning: '' })).status).toBe(200);
  expect(fetchModels).not.toHaveBeenCalled();
  expect(runT3).toHaveBeenCalledExactlyOnceWith([
    'thread', 'start', projectId, '-', '--json', '--generate-title', '--provider', favorite.provider, '--model', favorite.model,
  ], 'Missão');
});

it('rejects a model outside the favorites', async () => {
  expect((await post('/api/missions', { projectId, text: 'Olá!', provider: 'unknown', model: 'unknown' })).status).toBe(400);
  expect(runT3).not.toHaveBeenCalled();
});

it('returns the id from a started mission', async () => {
  runT3.mockResolvedValueOnce({ code: 0, stdout: '{"threadId":"mcp:abc","projectId":"p","runId":"r"}', stderr: '' });
  expect(await post('/api/missions', { projectId, text: ' Missão ' })).toEqual({ status: 200, data: { ok: true, threadId: 'mcp:abc' } });
  expect(runT3).toHaveBeenCalledExactlyOnceWith(['thread', 'start', projectId, '-', '--json', '--generate-title'], 'Missão');
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
});

it('passes validated mission metadata as CLI options and the mission text only on stdin', async () => {
  const fields = { title: ' Ajustar login ', worktreeBase: 'origin/main', branchName: 'fix/login' };
  expect((await post('/api/missions', { projectId, text: 'Missão', ...fields })).status).toBe(200);
  expect(runT3).toHaveBeenCalledExactlyOnceWith(['thread', 'start', projectId, '-', '--json',
    '--title', 'Ajustar login', '--worktree', 'origin/main', '--branch', 'fix/login'], 'Missão');
});

it.each([[undefined, ['--generate-title']], [false, []], [true, ['--generate-title']]] as const)(
  'handles empty title (autoTitle=%s)', async (autoTitle, flags) => {
    const body = { projectId, text: 'Missão', title: '  ', autoTitle };
    expect((await post('/api/missions', body)).status).toBe(200);
    expect(runT3).toHaveBeenCalledExactlyOnceWith(['thread', 'start', projectId, '-', '--json', ...flags], 'Missão');
  },
);

it.each([
  { worktreeBase: 'HEAD', branchName: '../x' }, { worktreeBase: 'HEAD', branchName: 'a;b' },
  { branchName: 'fix/login' }, { worktreeBase: 'a;b' }, { title: 'x'.repeat(121) },
  { title: '--provider' }, { title: 'linha 1\nlinha 2' }, { worktreeBase: '--help' }, { worktreeBase: 'main..HEAD' },
  { worktreeBase: '' }, { worktreeBase: 'HEAD', branchName: '--force' }, { worktreeBase: 'HEAD', branchName: '-x' },
])('rejects invalid mission metadata: %o', async fields => {
  expect((await post('/api/missions', { projectId, text: 'Missão', ...fields })).status).toBe(400);
  expect(runT3).not.toHaveBeenCalled();
});

it('accepts a non-favorite model only from the real catalog, even with no favorites', async () => {
  writeFileSync(settings, '{}');
  fetchModels.mockResolvedValue(catalog);
  expect((await request('/api/models')).data).toMatchObject({ favorites: [], all: expect.arrayContaining([
    expect.objectContaining({ model: 'not-a-favorite' }),
  ]) });
  expect((await post('/api/missions', { projectId, text: 'Missão', provider: favorite.provider, model: 'not-a-favorite' })).status).toBe(200);
  expect(runT3).toHaveBeenCalledExactlyOnceWith(['thread', 'start', projectId, '-', '--json', '--generate-title',
    '--provider', favorite.provider, '--model', 'not-a-favorite'], 'Missão');
});

it('renames a known project after trimming the title and refreshes the shell', async () => {
  expect(await post('/api/projects/rename', { projectId, title: '  Novo nome  ' })).toEqual({ status: 200, data: { ok: true } });
  expect(runT3).toHaveBeenCalledExactlyOnceWith(['project', 'rename', projectId, 'Novo nome']);
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
});

it.each([[projectId, '  '], ['unknown', 'Novo nome'], [projectId, 'x'.repeat(81)], [projectId, '--help'],
  [projectId, '-h'], [projectId, 'Novo\nnome'], [projectId, 'Novo\rnome']])('rejects invalid project rename', async (id, title) => {
  expect((await post('/api/projects/rename', { projectId: id, title })).status).toBe(400);
  expect(runT3).not.toHaveBeenCalled();
});

const workflow = { id: 'wf-1', title: 'Revisar entrega', status: 'running', detail: 'Etapa 2' };
it.each([
  [JSON.stringify({ items: [workflow, {}, null] }), [workflow]],
  ['ID  STATUS  TITLE  DETAIL\nwf-1  running  Revisar entrega  Etapa 2', [workflow]],
  ['', []], ['No workflows found.', []], ['[malformed', []],
])('reads workflow lists safely: %s', async (stdout, items) => {
  runT3.mockResolvedValueOnce({ code: 0, stdout, stderr: '' });
  expect(await request('/api/workflows')).toEqual({ status: 200, data: { ok: true, items, available: true } });
  expect(runT3).toHaveBeenCalledExactlyOnceWith(['workflow', 'list'], undefined, 5000);
});

it('degrades gracefully when workflow listing is unavailable', async () => {
  const unavailable = { status: 200, data: { ok: true, items: [], available: false } };
  runT3.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'CLI unavailable' });
  expect(await request('/api/workflows')).toEqual(unavailable);
  runT3.mockRejectedValueOnce(new Error('CLI failed'));
  expect(await request('/api/workflows')).toEqual(unavailable);
  getRunT3.mockReturnValueOnce(null);
  expect(await request('/api/workflows')).toEqual(unavailable);
});

it('rejects a folder outside the root', async () => {
  expect((await post('/api/projects/add', { path: os.tmpdir() })).status).toBe(400);
  expect(runT3).not.toHaveBeenCalled();
});

it('adds a folder inside the suggested root before any root is saved', async () => {
  config.rootFolder = '';
  shell.projects = [{ id: projectId, title: 'Projeto', workspaceRoot: path.join(process.cwd(), 'src'), archivedAt: null }];
  const folder = path.join(process.cwd(), 'scripts');
  expect((await post('/api/projects/add', { path: folder })).status).toBe(200);
  expect(runT3).toHaveBeenCalledExactlyOnceWith(['project', 'add', folder]);
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
});

it('rejects malformed or oversized bodies', async () => {
  expect((await request('/api/message', '{')).status).toBe(400);
  expect((await post('/api/message', { threadId: rootId, text: 'x'.repeat(256 * 1024) })).status).toBe(413);
  expect(runT3).not.toHaveBeenCalled();
});

it('streams the current world and only polls while clients are connected', async () => {
  const first = await open('/api/events');
  const second = await open('/api/events');
  expect(first.headers['content-type']).toBe('text/event-stream');
  const received = await once(first, 'data');
  expect(String(received[0])).toBe(`event: world\ndata: ${JSON.stringify(poller.getWorld())}\n\n`);
  expect(start).toHaveBeenCalledTimes(1);
  first.destroy();
  await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));
  expect(stop).not.toHaveBeenCalled();
  second.destroy();
  await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
  expect(unsubscribe).toHaveBeenCalledTimes(2);
});

it('stops the root of a child thread', async () => {
  expect(await post('/api/stop', { threadId: childId })).toEqual({ status: 200, data: { ok: true } });
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({ type: 'thread.stop', threadId: rootId, reason: 'Parado pelo CodeCraft' });
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
});

it('rejects stops without a known id or a token', async () => {
  expect((await post('/api/stop', { threadId: 'unknown' })).status).toBe(400);
  expect((await post('/api/stop', { threadId: childId }, false)).status).toBe(403);
  expect(sendCommand).not.toHaveBeenCalled();
});

it('rejects answering a missing pending question', async () => {
  expect(await post('/api/answer', { threadId: rootId, answers: { 'Qual cor?': 'Azul' } })).toEqual({
    status: 409, data: { ok: false, error: 'Essa pergunta já foi respondida.' },
  });
  expect(sendCommand).not.toHaveBeenCalled();
});

it('uses the pending request id from the shell to answer', async () => {
  shell.threads[0].pendingRuntimeRequest = { id: 'req-1', kind: 'user_input' };
  const answers = { 'Qual cor?': 'Azul' };
  expect(await post('/api/answer', { threadId: rootId, requestId: 'ignored', answers })).toEqual({ status: 200, data: { ok: true } });
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({ type: 'runtime-request.respond', threadId: rootId, requestId: 'req-1', answers });
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
});

it.each([[['Azul']], [{}], [{ 'Qual cor?': 1 }]])('rejects invalid answers: %j', async (answers) => {
  shell.threads[0].pendingRuntimeRequest = { id: 'req-1', kind: 'user_input' };
  expect((await post('/api/answer', { threadId: rootId, answers })).status).toBe(400);
  expect(sendCommand).not.toHaveBeenCalled();
});

it('dismisses a completed root', async () => {
  shell.threads[0].status = 'completed';
  expect(await post('/api/dismiss', { threadId: rootId })).toEqual({ status: 200, data: { ok: true } });
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({ type: 'thread.settle', threadId: rootId });
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
});

it('rejects dismissal of a running root and a child', async () => {
  expect((await post('/api/dismiss', { threadId: rootId })).status).toBe(409);
  expect((await post('/api/dismiss', { threadId: childId })).status).toBe(409);
  expect(sendCommand).not.toHaveBeenCalled();
});

function useClaudeThread() {
  shell.threads[0].providerInstanceId = 'claudeAgent';
  shell.threads[0].modelSelection = { instanceId: 'claudeAgent', model: 'outro' };
  fetchModels.mockResolvedValue(catalog);
}

it('switches the model of a conversation, keeping the provider and setting the reasoning level', async () => {
  useClaudeThread();
  expect(await post('/api/model', { threadId: rootId, model: favorite.model, reasoning: 'high' })).toEqual({ status: 200, data: { ok: true } });
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({
    type: 'thread.model-selection.set', threadId: rootId,
    modelSelection: { instanceId: 'claudeAgent', model: favorite.model, options: [{ id: 'effort', value: 'high' }] },
  });
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
});

it('clears the reasoning level when the model default is chosen, keeping the other options', async () => {
  useClaudeThread();
  shell.threads[0].modelSelection = { instanceId: 'claudeAgent', model: favorite.model, options: [{ id: 'effort', value: 'high' }, { id: 'fastMode', value: true }] };
  expect((await post('/api/model', { threadId: rootId, model: favorite.model, reasoning: '' })).status).toBe(200);
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({
    type: 'thread.model-selection.set', threadId: rootId,
    modelSelection: { instanceId: 'claudeAgent', model: favorite.model, options: [{ id: 'fastMode', value: true }] },
  });
});

it('switches a conversation to a model of another provider, dropping the old options', async () => {
  useClaudeThread();
  shell.threads[0].modelSelection = { instanceId: 'claudeAgent', model: favorite.model, options: [{ id: 'effort', value: 'high' }] };
  fetchModels.mockResolvedValue(new Map([...catalog, ['pi', new Map([[favorite.model, { label: 'Mesmo slug no Pi' }]])]]));
  expect((await post('/api/model', { threadId: rootId, provider: 'pi', model: favorite.model })).status).toBe(200);
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({
    type: 'thread.model-selection.set', threadId: rootId, modelSelection: { instanceId: 'pi', model: favorite.model, options: [] },
  });
});

it('rejects a model outside the catalog of the conversation provider', async () => {
  useClaudeThread();
  expect((await post('/api/model', { threadId: rootId, model: 'fora-do-catalogo' })).status).toBe(400);
  expect(sendCommand).not.toHaveBeenCalled();
});

it('rejects a reasoning level the model does not offer', async () => {
  useClaudeThread();
  expect((await post('/api/model', { threadId: rootId, model: favorite.model, reasoning: 'inexistente' })).status).toBe(400);
  expect(sendCommand).not.toHaveBeenCalled();
});

it('rejects a model switch for an unknown thread', async () => {
  useClaudeThread();
  expect((await post('/api/model', { threadId: 'unknown', model: favorite.model })).status).toBe(400);
  expect(sendCommand).not.toHaveBeenCalled();
});

const slashCommands = [{ name: 'compact', description: 'Resume a conversa', hint: '', kind: 'comando' as const }];
const localCommands = [{ name: 'local', description: '', hint: '', kind: 'comando' as const }];

it('lists no slash commands for an unknown conversation', async () => {
  expect(await request('/api/commands?id=unknown')).toEqual({ status: 200, data: { items: [] } });
});

it('lists the slash commands of the conversation provider', async () => {
  const entry = { commands: slashCommands, snapshots: [{ cwd: 'C:\\Outra', commands: localCommands }] };
  fetchCommands.mockResolvedValue(new Map([['claudeAgent', entry]]) satisfies CommandCatalog);
  expect(await request(`/api/commands?id=${rootId}`)).toEqual({ status: 200, data: { items: slashCommands } });
});

it('prefers the snapshot of the project folder for the slash commands', async () => {
  const entry = { commands: slashCommands, snapshots: [{ cwd: 'C:\\ProjetosExemplo\\guarnicao', commands: localCommands }] };
  fetchCommands.mockResolvedValue(new Map([['claudeAgent', entry]]) satisfies CommandCatalog);
  expect(await request(`/api/commands?id=${rootId}`)).toEqual({ status: 200, data: { items: localCommands } });
});

it('maps command rejection to 502 with the original message', async () => {
  sendCommand.mockResolvedValueOnce({ ok: false, failure: 'rejected', message: 'X' });
  expect(await post('/api/stop', { threadId: rootId })).toEqual({ status: 502, data: { ok: false, error: 'X' } });
});

it('returns the thread conversation view', async () => {
  const { status, data } = await request(`/api/thread?id=${rootId}`);
  expect(status).toBe(200);
  expect(data).toMatchObject({
    id: rootId, link: `t3code://threads/env%3Atest%25/${rootId}`, stopTargetId: rootId,
    canDismiss: false, questions: [], mana: { used: 224948 },
  });
  expect(data).toHaveProperty('items.length', 30);
  expect(typeof (data as { provider: unknown }).provider).toBe('string');
  expect(fetchDetail).toHaveBeenCalledExactlyOnceWith(rootId);
});

it.each([true, false])('includes questions only with a pending user_input (%s)', async (pending) => {
  fetchDetail.mockResolvedValueOnce({ ok: true, data: detail(questionFixture) });
  shell.threads[0].pendingRuntimeRequest = pending ? { id: 'req-1', kind: 'user_input' } : null;
  const { status, data } = await request(`/api/thread?id=${rootId}`);
  expect(status).toBe(200);
  expect(data).toHaveProperty('questions.length', pending ? 1 : 0);
});

it('returns a native helper view without fetching a thread', async () => {
  const { status, data } = await request(`/api/thread?id=${encodeURIComponent(nativeId)}`);
  expect(status).toBe(200);
  expect(data).toMatchObject({
    id: nativeId, link: `t3code://threads/env%3Atest%25/${rootId}`, stopTargetId: rootId,
    canMessage: false, canDismiss: false, questions: [], items: [], mana: null,
  });
  expect(fetchDetail).not.toHaveBeenCalled();
});

it('opens a newly created mission from its detail before it is in the shell', async () => {
  const id = 'new-thread';
  runT3.mockResolvedValueOnce({ code: 0, stdout: JSON.stringify({ threadId: id }), stderr: '' });
  await post('/api/missions', { projectId, text: 'Missão' });
  fetchDetail.mockResolvedValueOnce({ ok: true, data: {
    ...detail(detailFixture), thread: { id, projectId, title: 'Missão nova', status: 'queued' },
  } });
  expect(await request(`/api/thread?id=${id}`)).toMatchObject({ status: 200, data: {
    id, projectId, title: 'Missão nova', state: 'trabalhando', canMessage: true, stopTargetId: id,
    needsApproval: false, canDismiss: false, items: expect.arrayContaining([expect.any(Object)]),
  } });
  expect(fetchDetail).toHaveBeenCalledExactlyOnceWith(id);
});

it('returns 404 for an unknown conversation with no valid detail', async () => {
  fetchDetail.mockResolvedValueOnce({ ok: false, failure: 'not_found', message: '' })
    .mockResolvedValueOnce({ ok: true, data: { ...detail(detailFixture), thread: { id: 'desconhecido' } } });
  const response = { status: 404, data: { ok: false, error: 'Conversa não encontrada.' } };
  expect(await request('/api/thread?id=desconhecido')).toEqual(response);
  expect(await request('/api/thread?id=desconhecido')).toEqual(response);
  expect(fetchDetail).toHaveBeenNthCalledWith(1, 'desconhecido');
});

it('combina a configuração com as conversas ativas em GET /api/energy', async () => {
  shell.threads = [{ ...shell.threads[0], providerInstanceId: 'pi', modelSelection: null, status: 'running', usageLimitResetAt: null }];
  fetchRawConfig.mockResolvedValueOnce({ providers: [{ instanceId: 'pi', displayName: 'Pi', enabled: true, status: 'ready' }] });
  expect(await request('/api/energy')).toEqual({ status: 200, data: {
    providers: [{
      provider: 'pi', displayName: 'Pi', status: 'pronto', planLabel: '', checkedAt: null, windows: [],
      resetCredits: 0, activeThreads: 1, limitResetAt: null, hasMeter: false, highestPercent: null,
      note: 'Ativo (sem medidor de cota no T3 Code).',
    }],
    recommendedAlternative: null,
  } });
  expect(fetchRawConfig).toHaveBeenCalledOnce();
});

it('shows the suggested root folder without saving it', async () => {
  config.rootFolder = '';
  config.colors = { [projectId]: 'Blue' };
  const rootFolder = process.cwd();
  shell.projects = [{ id: projectId, title: 'Projeto', workspaceRoot: path.join(rootFolder, 'src'), archivedAt: null }];
  const view = await request('/api/config');
  expect(view).toMatchObject({ status: 200, data: { rootFolder, folders: expect.arrayContaining([
    { name: 'src', path: path.join(rootFolder, 'src'), projectId, visible: true, slot: 2 },
  ]), otherProjects: [], slots: { [projectId]: 2 }, colors: { [projectId]: 'Blue' } } });
  expect(save).not.toHaveBeenCalled();
  expect(config.rootFolder).toBe('');
});

it('rejects a missing root folder without saving', async () => {
  const rootFolder = path.join(os.tmpdir(), `guarnicao-${randomUUID()}`);
  expect(await post('/api/config', { rootFolder, hidden: [] })).toEqual({
    status: 400, data: { ok: false, error: 'Essa pasta não existe.' },
  });
  expect(save).not.toHaveBeenCalled();
});

it('rejects hidden project ids that are not strings', async () => {
  expect((await post('/api/config', { rootFolder: process.cwd(), hidden: [1] })).status).toBe(400);
  expect(save).not.toHaveBeenCalled();
});

it('preserves slots and colors when omitted', async () => {
  const rootFolder = path.join(process.cwd(), 'src');
  const hidden = [projectId];
  config.colors = { [projectId]: 'Black' };
  expect(await post('/api/config', { rootFolder, hidden })).toMatchObject({ status: 200, data: { rootFolder } });
  expect(save).toHaveBeenCalledExactlyOnceWith({ rootFolder, obsidianVaultPath: '', hidden, slots: { [projectId]: 2 }, colors: config.colors });
  expect(config.colors).toEqual({ [projectId]: 'Black' });
  expect(refresh).toHaveBeenCalledExactlyOnceWith(false);
});

it.each([-1, 13, 0.5, '4'])('rejects slot %s without saving', async (slot) => {
  expect(await post('/api/config', { rootFolder: home, hidden: [], slots: { [projectId]: slot } })).toMatchObject({ status: 400 });
  expect(save).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it.each(['Green', 'blue', null])('rejects faction color %s', async (color) => {
  expect(await post('/api/config', { rootFolder: home, hidden: [], colors: { [projectId]: color } })).toMatchObject({ status: 400 });
  expect(save).not.toHaveBeenCalled();
});

it('rejects shared slots for visible projects but allows a hidden project to share one', async () => {
  shell.projects = [projectId, 'other'].map(id => ({ id, title: id, workspaceRoot: path.join(home, id), archivedAt: null }));
  const slots = { [projectId]: 12, other: 12 };
  const colors = { [projectId]: 'Yellow' };
  const body = { rootFolder: home, slots, colors };
  expect(await post('/api/config', { ...body, hidden: [] })).toMatchObject({ status: 400 });
  expect(save).not.toHaveBeenCalled();
  const response = await post('/api/config', { ...body, hidden: ['other'] });
  expect(response).toMatchObject({ status: 200, data: { slots, colors, otherProjects: [
    { projectId, visible: true, slot: 12 }, { projectId: 'other', visible: false, slot: null },
  ] } });
  expect(await request('/api/config')).toEqual(response);
});

it('valida, salva e desliga o cofre em /api/config', async () => {
  const body = { rootFolder: home, hidden: [] };
  for (const obsidianVaultPath of [path.join(home, 'ausente'), path.join(home, 'index.html'), 12, null]) {
    expect((await post('/api/config', { ...body, obsidianVaultPath })).status).toBe(400);
  }
  expect(save).not.toHaveBeenCalled();
  for (const obsidianVaultPath of [home, '']) {
    expect(await post('/api/config', { ...body, obsidianVaultPath })).toMatchObject({ status: 200, data: { obsidianVaultPath } });
    expect(config.obsidianVaultPath).toBe(obsidianVaultPath);
    expect(await request('/api/config')).toMatchObject({ status: 200, data: { obsidianVaultPath } });
  }
});

it('lê o cofre e só altera pendência e Diário com CSRF válido', async () => {
  const route = `/api/obsidian/project?projectId=${encodeURIComponent(projectId)}`;
  const folder = path.join(home, '01_Projetos', 'Projeto');
  const memory = path.join(folder, 'Projeto - Memória.md');
  const diary = path.join(folder, 'Projeto - Diário.md');
  const originalMemory = '## O projeto\nIntegração.\n## Pendências\n- [ ] Revisar\n';
  const originalDiary = '# Projeto — Diário\n\n## 2026-01-01 — Primeiro registro\n- Preservar.\n';
  mkdirSync(folder, { recursive: true });
  writeFileSync(memory, originalMemory);
  writeFileSync(diary, originalDiary);
  shell.projects = [{ id: projectId, title: 'Projeto', workspaceRoot: path.join(home, 'Projeto'), archivedAt: null }];
  const todo = { projectId, lineIndex: 3, text: 'Revisar', done: true };
  const entry = { projectId, title: 'Revisão', summary: 'Teste concluído.' };
  expect(await request(route)).toMatchObject({ status: 200, data: { available: false, reason: expect.stringContaining('desligado') } });
  config.obsidianVaultPath = home;
  expect(await request(route)).toMatchObject({ status: 200, data: { available: true, hasDiary: true, summary: 'Integração.',
    todos: [{ lineIndex: 3, text: 'Revisar', done: false }], diary: [{ heading: '2026-01-01 — Primeiro registro', bullets: ['Preservar.'] }],
  } });
  expect((await request('/api/obsidian/project?projectId=ausente')).status).toBe(404);
  expect((await post('/api/obsidian/todo', todo, false)).status).toBe(403);
  expect((await post('/api/obsidian/diary', entry, false)).status).toBe(403);
  expect((await post('/api/obsidian/todo', { ...todo, lineIndex: -1 })).status).toBe(400);
  expect((await post('/api/obsidian/todo', { ...todo, text: 'Texto antigo' })).status).toBe(409);
  expect((await post('/api/obsidian/diary', { ...entry, summary: '' })).status).toBe(400);
  expect(readFileSync(memory, 'utf8')).toBe(originalMemory);
  expect(readFileSync(diary, 'utf8')).toBe(originalDiary);
  expect(await post('/api/obsidian/todo', todo)).toMatchObject({ status: 200, data: { todos: [{ lineIndex: 3, text: 'Revisar', done: true }] } });
  const updated = await post('/api/obsidian/diary', entry);
  expect(updated).toMatchObject({ status: 200, data: { diary: [
    { heading: expect.stringMatching(/ — Revisão$/), bullets: ['Teste concluído.'] },
    { heading: '2026-01-01 — Primeiro registro', bullets: ['Preservar.'] },
  ] } });
  expect(await request(route)).toEqual(updated);
  expect(runT3).not.toHaveBeenCalled();
});

it('informa `configured` e `found` no /api/obsidian/project para a UI decidir sobre a sub-aba', async () => {
  const route = `/api/obsidian/project?projectId=${encodeURIComponent(projectId)}`;
  shell.projects = [{ id: projectId, title: 'Projeto', workspaceRoot: path.join(home, 'Projeto'), archivedAt: null }];
  expect(await request(route)).toMatchObject({ status: 200, data: { configured: false, found: false, available: false } });
  config.obsidianVaultPath = path.join(home, 'sem-cofre');
  expect(await request(route)).toMatchObject({ status: 200, data: { configured: false, found: false } });
  config.obsidianVaultPath = home;
  expect(await request(route)).toMatchObject({ status: 200, data: { configured: true, found: false, available: false } });
  const folder = path.join(home, '01_Projetos', 'Projeto');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'Projeto - Memória.md'), '## O projeto\nAchado.\n');
  expect(await request(route)).toMatchObject({ status: 200, data: { configured: true, found: true, available: true, summary: 'Achado.' } });
});

describe('docs e tarefas do repositório', () => {
  let repoDir: string;
  const docsRoute = (id = projectId) => `/api/docs/project?projectId=${encodeURIComponent(id)}`;
  const fileRoute = (file: string, id = projectId) => `/api/docs/file?projectId=${encodeURIComponent(id)}&file=${encodeURIComponent(file)}`;
  const toggle = { projectId, file: 'TODO.md', line: 2, text: 'Revisar o diff', done: true };

  beforeEach(() => {
    repoDir = path.join(home, 'Projeto');
    mkdirSync(path.join(repoDir, 'docs'), { recursive: true });
    writeFileSync(path.join(repoDir, 'README.md'), '# Projeto\nTexto.\n');
    writeFileSync(path.join(repoDir, 'TODO.md'), '# Tarefas\r\n- [ ] Revisar o diff\r\n- [x] Rodar os testes\r\n');
    writeFileSync(path.join(repoDir, 'docs', 'guia.md'), '## Guia\n- [ ] Escrever\n');
    writeFileSync(path.join(home, 'segredo.md'), 'fora do projeto');
    shell.projects = [{ id: projectId, title: 'Projeto', workspaceRoot: repoDir, archivedAt: null }];
  });

  it('lista os documentos e as tarefas do projeto (a pasta vem do shell do T3, nunca do cliente)', async () => {
    expect(await request(docsRoute())).toMatchObject({ status: 200, data: {
      available: true,
      docs: [{ file: 'README.md', title: 'Projeto' }, { file: 'TODO.md', title: 'Tarefas', todosOpen: 1, todosDone: 1 }, { file: 'docs/guia.md', title: 'Guia' }],
      todos: [{ file: 'TODO.md', lineNumber: 2, text: 'Revisar o diff', done: false }, { file: 'TODO.md', lineNumber: 3, text: 'Rodar os testes', done: true },
        { file: 'docs/guia.md', lineNumber: 2, text: 'Escrever', done: false }],
    } });
    expect((await request(docsRoute('ausente'))).status).toBe(404);
    expect((await request('/api/docs/project')).status).toBe(404);
    shell.projects[0].archivedAt = '2026-01-01T00:00:00.000Z';
    expect((await request(docsRoute())).status).toBe(404);
  });

  it('lê o Markdown de um documento permitido e bloqueia travessia, caminho absoluto e arquivos fora da lista', async () => {
    expect(await request(fileRoute('README.md'))).toEqual({ status: 200, data: { file: 'README.md', markdown: '# Projeto\nTexto.\n', sizeBytes: 17 } });
    expect(await request(fileRoute('docs/guia.md'))).toMatchObject({ status: 200, data: { file: 'docs/guia.md' } });
    for (const file of ['../segredo.md', 'docs/../../segredo.md', '..%2Fsegredo.md', path.join(home, 'segredo.md'), '/etc/passwd.md', 'docs\\..\\..\\segredo.md', 'package.json', 'README.txt', 'LEIAME.md', 'docs/sub/x.md', '']) {
      const reply = await request(fileRoute(file));
      expect(reply.status, file).toBe(400);
      expect(JSON.stringify(reply.data)).not.toContain('fora do projeto');
    }
    expect((await request(`/api/docs/file?projectId=${encodeURIComponent(projectId)}`)).status).toBe(400);
    expect((await request(fileRoute('ROADMAP.md'))).status).toBe(404);
    expect((await request(fileRoute('README.md', 'ausente'))).status).toBe(404);
  });

  it('não lê nem lista um doc cuja pasta docs/ é um link para fora do projeto', async () => {
    rmSync(path.join(repoDir, 'docs'), { recursive: true });
    mkdirSync(path.join(home, 'externa'));
    writeFileSync(path.join(home, 'externa', 'x.md'), '# X\n- [ ] Fora\n');
    try { symlinkSync(path.join(home, 'externa'), path.join(repoDir, 'docs'), 'junction'); } catch { return; /* o sistema negou o link */ }
    expect((await request(docsRoute())).data).toMatchObject({ docs: [{ file: 'README.md' }, { file: 'TODO.md' }] });
    expect((await request(fileRoute('docs/x.md'))).status).toBe(403);
    expect((await post('/api/docs/todo/toggle', { ...toggle, file: 'docs/x.md', line: 2, text: 'Fora' })).status).toBe(403);
    expect(readFileSync(path.join(home, 'externa', 'x.md'), 'utf8')).toBe('# X\n- [ ] Fora\n');
  });

  it('só marca a tarefa com CSRF válido, texto exato da linha e preservando CRLF', async () => {
    const original = readFileSync(path.join(repoDir, 'TODO.md'), 'utf8');
    expect((await post('/api/docs/todo/toggle', toggle, false)).status).toBe(403);
    for (const body of [{ ...toggle, line: 0 }, { ...toggle, line: 1.5 }, { ...toggle, line: '2' }, { ...toggle, text: '' }, { ...toggle, text: 12 },
      { ...toggle, done: 'sim' }, { ...toggle, file: 12 }]) {
      expect((await post('/api/docs/todo/toggle', body)).status, JSON.stringify(body)).toBe(400);
    }
    for (const file of ['../segredo.md', path.join(home, 'segredo.md'), 'package.json', 'ROADMAP.md']) {
      expect((await post('/api/docs/todo/toggle', { ...toggle, file })).status, file).toBe(file === 'ROADMAP.md' ? 404 : 400);
    }
    expect((await post('/api/docs/todo/toggle', { ...toggle, projectId: 'ausente' })).status).toBe(404);
    expect(await post('/api/docs/todo/toggle', { ...toggle, text: 'Texto antigo' })).toMatchObject({ status: 409, data: { ok: false, error: expect.stringContaining('mudou') } });
    expect((await post('/api/docs/todo/toggle', { ...toggle, line: 1, text: 'Tarefas' })).status).toBe(409);
    expect(readFileSync(path.join(repoDir, 'TODO.md'), 'utf8')).toBe(original);
    expect(readFileSync(path.join(home, 'segredo.md'), 'utf8')).toBe('fora do projeto');
    expect(await post('/api/docs/todo/toggle', toggle)).toMatchObject({ status: 200, data: {
      available: true, todos: [{ file: 'TODO.md', lineNumber: 2, text: 'Revisar o diff', done: true }, { lineNumber: 3, done: true }, { file: 'docs/guia.md', done: false }],
    } });
    expect(readFileSync(path.join(repoDir, 'TODO.md'), 'utf8')).toBe('# Tarefas\r\n- [x] Revisar o diff\r\n- [x] Rodar os testes\r\n');
    expect(runT3).not.toHaveBeenCalled();
  });
});

it.each(['/assets/x.png', '/assets/x', '/favicon.ico', '/missing.xyz', '/bundle.js.map', '/font.woff2'])(
  'returns a real 404 instead of index.html for %s', async (route) => {
    expect(await request(route)).toEqual({ status: 404, data: { ok: false, error: 'Arquivo não encontrado.' } });
  },
);

it.each(['/', '/missions/new'])('returns index.html for the extensionless route %s', async (route) => {
  const response = await open(route);
  expect(response.statusCode).toBe(200);
  expect(response.headers['content-type']).toContain('text/html');
  let text = '';
  for await (const chunk of response) text += chunk;
  expect(text).toBe('<h1>Guarnição</h1>');
});

it('returns only useful CLI stderr and does not refresh after a failed action', async () => {
  runT3.mockResolvedValueOnce({ code: 1, stdout: '', stderr:
    'Debugger listening on ws://127.0.0.1:9230\nElectron warning\n    at exemplo.js:1:1\nMissão indisponível.\n' });
  expect(await post('/api/message', { threadId: rootId, text: 'Olá!' })).toEqual({
    status: 502, data: { ok: false, error: 'Missão indisponível.' },
  });
  expect(refresh).not.toHaveBeenCalled();
});

describe('trabalho em segundo plano', () => {
  const sentinelMocks = () => ({ snapshot: vi.fn(), toggleGlobal: vi.fn(), save: vi.fn(), delete: vi.fn(),
    runNow: vi.fn(), runMissed: vi.fn(), markSeen: vi.fn(), start: vi.fn(), stop: vi.fn() });

  it('mantém o poller e as sentinelas ligados sem nenhuma aba quando há trabalho em segundo plano', async () => {
    let busy = true;
    const sentinels = sentinelMocks();
    await close();
    await listen(undefined, sentinels, undefined, () => busy);
    unsubscribe.mockClear();
    const first = await open('/api/events');
    await once(first, 'data');
    expect(start).toHaveBeenCalledTimes(1);
    expect(sentinels.start).toHaveBeenCalledTimes(1);
    first.destroy();
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));
    expect(stop).not.toHaveBeenCalled();
    expect(sentinels.stop).not.toHaveBeenCalled();
    busy = false;
    const second = await open('/api/events');
    await once(second, 'data');
    second.destroy();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(sentinels.stop).toHaveBeenCalledTimes(1);
  });

  it('sem trabalho em segundo plano, a última aba fechada desliga o poller', async () => {
    const sentinels = sentinelMocks();
    await close();
    await listen(undefined, sentinels, undefined, () => false);
    unsubscribe.mockClear();
    const response = await open('/api/events');
    await once(response, 'data');
    response.destroy();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(sentinels.stop).toHaveBeenCalledTimes(1);
  });

  it('iniciar campanha ou ligar sentinela por HTTP liga o poller mesmo sem aba aberta', async () => {
    const sentinels = sentinelMocks();
    const engine = { startCampaign: vi.fn().mockResolvedValue({ id: 'c1' }), list: vi.fn() } as unknown as NonNullable<ServerDeps['campaignEngine']>;
    await close();
    await listen(engine, sentinels, undefined, () => true);
    unsubscribe.mockClear();
    expect((await post('/api/sentinels/toggle-global', { enabled: true })).status).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);
    expect(sentinels.start).toHaveBeenCalledTimes(1);
    start.mockClear();
    sentinels.start.mockClear();
    const input = { projectId, recipeId: 'entrega-completa', goal: 'Auditar' };
    expect((await post('/api/campaigns/start', input)).status).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);
    expect(sentinels.start).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
  });

  it('quando a última sentinela é desligada por HTTP e não resta trabalho, o poller descansa', async () => {
    const sentinels = sentinelMocks();
    await close();
    await listen(undefined, sentinels, undefined, () => false);
    unsubscribe.mockClear();
    expect((await post('/api/sentinels/toggle-global', { enabled: false })).status).toBe(200);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });

  it('o poller para sozinho quando o trabalho termina sem nenhuma aba aberta', async () => {
    let busy = true;
    let notify: (() => void) | undefined;
    poller.onChange = (listener) => { notify = () => listener(poller.getWorld()); return unsubscribe; };
    await close();
    await listen(undefined, undefined, undefined, () => busy);
    unsubscribe.mockClear();
    notify?.();
    expect(stop).not.toHaveBeenCalled();
    busy = false;
    notify?.();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

it('ignora uma conexão de eventos já destruída sem vazar o contador de abas', async () => {
  const closing = new EventEmitter();
  const fakeRes = Object.assign(closing, { destroyed: true, writableEnded: false, writeHead: vi.fn(), write: vi.fn(), end: vi.fn(), setHeader: vi.fn() });
  const fakeReq = { headers: { host }, method: 'GET', url: '/api/events' };
  const onChange = vi.spyOn(poller, 'onChange');
  server.emit('request', fakeReq, fakeRes);
  await new Promise(resolve => setImmediate(resolve));
  expect(fakeRes.writeHead).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  closing.emit('close');
  expect(stop).not.toHaveBeenCalled();
  // Uma aba real depois dela ainda é a primeira: liga o poller uma vez e o desliga ao sair.
  const response = await open('/api/events');
  await once(response, 'data');
  expect(start).toHaveBeenCalledTimes(1);
  response.destroy();
  await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
});

it('aceita corpos de até 256 KB e recusa acima disso', async () => {
  const response = await post('/api/message', { threadId: rootId, text: 'x'.repeat(70_000) });
  expect(response.status).toBe(400);
  expect(response.data).toMatchObject({ ok: false });
  const big = await post('/api/message', { threadId: rootId, text: 'x'.repeat(256 * 1024) });
  expect(big).toEqual({ status: 413, data: { ok: false, error: 'O corpo da solicitação passou de 256 KB.' } });
});

it('não cria missão em projeto arquivado', async () => {
  shell.projects.find(project => project.id === projectId)!.archivedAt = '2026-12-05T00:00:00Z';
  expect(await post('/api/missions', { projectId, text: 'Missão' })).toEqual({
    status: 400, data: { ok: false, error: 'Projeto não encontrado.' },
  });
  expect(runT3).not.toHaveBeenCalled();
});

describe('arquivos estáticos', () => {
  it.each([
    ['/foto.webp', 'image/webp'], ['/foto.jpg', 'image/jpeg'], ['/foto.jpeg', 'image/jpeg'], ['/fonte.woff2', 'font/woff2'],
    ['/LOGO.PNG', 'image/png'], ['/Foto.WEBP', 'image/webp'], ['/Fonte.WOFF2', 'font/woff2'], ['/ICONE.SVG', 'image/svg+xml'],
  ])('serve %s como %s', async (route, type) => {
    writeFileSync(path.join(home, route.slice(1)), Buffer.from([1, 2, 3]));
    const response = await open(route);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe(type);
    response.resume();
  });

  it('Index.HTML em maiúsculas continua recebendo Cache-Control: no-cache', async () => {
    writeFileSync(path.join(home, 'PAGINA.HTML'), '<p>oi</p>');
    const response = await open('/PAGINA.HTML');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-cache');
    response.resume();
  });
});

describe('visão da conversa com os contratos reais do T3 Code', () => {
  const turn = (type: string, ordinal: number, extras: object = {}) => ({ id: `item-${ordinal}`, type, ordinal, status: 'completed', ...extras });
  const withTurns = (turnItems: object[], extra: object = {}) => {
    fetchDetail.mockResolvedValue({ ok: true, data: { ...detail(detailFixture), turnItems, hasMoreHistory: false, ...extra } as never });
  };

  it('devolve a telemetria de contexto enriquecida junto com mana', async () => {
    const { data } = await request(`/api/thread?id=${rootId}`);
    expect(data).toMatchObject({
      mana: { used: 224948, max: 1000000, cacheHitPercent: 100 },
      contextTelemetry: { used: 224948, max: 1000000, inputTokens: 223955, cachedInputTokens: 223431, cacheHitPercent: 100 },
    });
  });

  it('marca hasOlder quando o painel corta a conversa em 150 itens, mesmo sem histórico a mais no T3 Code', async () => {
    withTurns(Array.from({ length: 151 }, (_, i) => turn('assistant_message', i, { text: `m${i}` })));
    const { data } = await request(`/api/thread?id=${rootId}`);
    expect(data).toMatchObject({ hasOlder: true });
    expect(data).toHaveProperty('items.length', 150);
    withTurns(Array.from({ length: 3 }, (_, i) => turn('assistant_message', i, { text: `m${i}` })));
    expect(await request(`/api/thread?id=${rootId}`)).toMatchObject({ data: { hasOlder: false } });
    withTurns([turn('assistant_message', 1, { text: 'm' })], { hasMoreHistory: true });
    expect(await request(`/api/thread?id=${rootId}`)).toMatchObject({ data: { hasOlder: true } });
  });

  it('usa o id do pedido pendente para escolher a pergunta certa', async () => {
    const ask = (ordinal: number, requestId: string, question: string) =>
      turn('user_input_request', ordinal, { requestId, status: 'running', questions: [{ id: question, question, options: [] }] });
    withTurns([ask(1, 'req-a', 'Primeira?'), ask(2, 'req-b', 'Segunda?')]);
    shell.threads[0].pendingRuntimeRequest = { id: 'req-a', kind: 'user_input' };
    const { data } = await request(`/api/thread?id=${rootId}`);
    expect((data as { questions: { question: string }[] }).questions.map(item => item.question)).toEqual(['Primeira?']);
  });

  it('normaliza arquivos do Windows e ignora os internos do T3 Code usando a raiz do projeto', async () => {
    shell.projects.find(project => project.id === projectId)!.workspaceRoot = 'C:/repo';
    shell.threads[0].worktreePath = null;
    withTurns([
      turn('file_change', 1, { fileName: '/C:/repo/src/a.ts' }),
      turn('file_change', 2, { fileName: '/C:/Users/Example/.t3/userdata/scratch/x.ts' }),
    ]);
    const { data } = await request(`/api/thread?id=${rootId}`);
    expect(data).toMatchObject({ changedFiles: [{ path: 'C:/repo/src/a.ts', changes: 1 }] });
  });

  it('o provedor da conversa segue a seleção de modelo depois de um handoff', async () => {
    shell.threads[0].providerInstanceId = 'claudeAgent';
    shell.threads[0].modelSelection = { instanceId: 'antigravity', model: 'm' };
    expect(await request(`/api/thread?id=${rootId}`)).toMatchObject({ data: { provider: 'antigravity' } });
    const world = poller.getWorld().allHeroes.find(hero => hero.id === rootId);
    expect(world).toBeDefined();
  });
});

describe('GET /api/thread/history', () => {
  const history = (messages: object[]) => ({ code: 0, stdout: JSON.stringify({ thread: { id: rootId }, messages, error: null }), stderr: '' });

  it('lê as últimas 200 mensagens por padrão e mapeia para itens do painel, truncando em 20.000 caracteres', async () => {
    runT3.mockResolvedValueOnce(history([
      { role: 'user', runId: 'r1', text: 'Olá' }, { role: 'assistant', text: 'y'.repeat(25_000) }, { role: 'assistant', text: '' },
    ]));
    const { status, data } = await request(`/api/thread/history?id=${rootId}`);
    expect(status).toBe(200);
    expect(data).toMatchObject({ ok: true, total: 2, items: [
      { id: 'history-0', kind: 'voce', text: 'Olá', running: false }, { id: 'history-1', kind: 'ia', running: false },
    ] });
    expect((data as { items: { text: string }[] }).items[1].text).toHaveLength(20_000);
    expect(runT3).toHaveBeenCalledExactlyOnceWith(['thread', 'show', rootId, '--messages', '200', '--json']);
    expect(fetchDetail).not.toHaveBeenCalled();
  });

  it.each([['20'], ['500'], ['321']])('aceita messages=%s', async (messages) => {
    runT3.mockResolvedValueOnce(history([]));
    expect(await request(`/api/thread/history?id=${rootId}&messages=${messages}`)).toMatchObject({ status: 200, data: { ok: true, items: [], total: 0 } });
    expect(runT3).toHaveBeenCalledExactlyOnceWith(['thread', 'show', rootId, '--messages', messages, '--json']);
  });

  it.each([['19'], ['501'], ['0'], ['-20'], ['abc'], [''], ['12.5'], ['1e3'], ['00000300'], ['999999']])('recusa messages=%s fora de 20 a 500 sem chamar o CLI', async (messages) => {
    const { status, data } = await request(`/api/thread/history?id=${rootId}&messages=${messages}`);
    expect(status).toBe(400);
    expect(data).toEqual({ ok: false, error: 'Informe de 20 a 500 mensagens.' });
    expect(runT3).not.toHaveBeenCalled();
  });

  it('devolve o erro limpo do CLI em português quando o comando falha', async () => {
    runT3.mockResolvedValueOnce({ code: 1, stdout: '', stderr: '(node:1) DeprecationWarning: x\nA conversa foi removida.\n' });
    expect(await request(`/api/thread/history?id=${rootId}`)).toEqual({ status: 502, data: { ok: false, error: 'A conversa foi removida.' } });
    runT3.mockResolvedValueOnce({ code: 1, stdout: '', stderr: '' });
    expect(await request(`/api/thread/history?id=${rootId}`)).toEqual({
      status: 502, data: { ok: false, error: 'Não consegui carregar o histórico da conversa.' },
    });
  });

  it('recusa uma saída do CLI que não segue o contrato', async () => {
    for (const stdout of ['', 'não é json', '{"thread":{}}']) {
      runT3.mockResolvedValueOnce({ code: 0, stdout, stderr: '' });
      expect(await request(`/api/thread/history?id=${rootId}`)).toEqual({
        status: 502, data: { ok: false, error: 'O T3 Code devolveu o histórico em um formato inesperado.' },
      });
    }
  });

  it.each([['/api/thread/history'], ['/api/thread/history?messages=50'], ['/api/thread/history?id='], ['/api/thread/history?id=%0Aabc'],
    ['/api/thread/history?id=--help'], ['/api/thread/history?id=-x']])('recusa o threadId inválido em %s sem chamar o CLI', async (path) => {
    const { status, data } = await request(path);
    expect(status).toBe(400);
    expect(data).toEqual({ ok: false, error: 'Conversa inválida.' });
    expect(runT3).not.toHaveBeenCalled();
    expect(fetchDetail).not.toHaveBeenCalled();
  });

  it('aceita uma conversa fora do shell quando o detalhe existe e recusa as inexistentes', async () => {
    runT3.mockResolvedValueOnce(history([{ role: 'user', text: 'Oi' }]));
    expect(await request('/api/thread/history?id=mcp:fora-do-shell')).toMatchObject({ status: 200, data: { total: 1 } });
    expect(fetchDetail).toHaveBeenCalledExactlyOnceWith('mcp:fora-do-shell');
    expect(runT3).toHaveBeenCalledExactlyOnceWith(['thread', 'show', 'mcp:fora-do-shell', '--messages', '200', '--json']);
    runT3.mockClear();
    fetchDetail.mockResolvedValueOnce({ ok: false, failure: 'not_found', message: '' });
    expect(await request('/api/thread/history?id=mcp:nao-existe')).toEqual({ status: 404, data: { ok: false, error: 'Conversa não encontrada.' } });
    fetchDetail.mockResolvedValueOnce({ ok: false, failure: 'offline', message: '' });
    expect(await request('/api/thread/history?id=mcp:offline')).toEqual({
      status: 502, data: { ok: false, error: 'Não consegui ler a conversa no T3 Code.' },
    });
    expect(runT3).not.toHaveBeenCalled();
  });

  it('avisa quando o comando do T3 Code não foi encontrado', async () => {
    getRunT3.mockReturnValue(null);
    expect(await request(`/api/thread/history?id=${rootId}`)).toMatchObject({ status: 503, data: { ok: false } });
  });
});

describe('trabalho em segundo plano sem abas abertas', () => {
  it('desliga o poller pela checagem periódica quando o trabalho termina sem nova mudança no mapa', async () => {
    await close();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let busy = true;
      await listen(undefined, undefined, undefined, () => busy);
      stop.mockClear();
      vi.advanceTimersByTime(30_000);
      expect(stop).not.toHaveBeenCalled();
      busy = false;
      vi.advanceTimersByTime(30_000);
      expect(stop).toHaveBeenCalled();
      await close();
    } finally {
      vi.useRealTimers();
    }
    await listen();
  });
});

describe('GET /api/repo-health', () => {
  const gitAnswers = (cwd: string, args: string[]) => {
    if (cwd.endsWith('loja-online')) return gitOutput('', 128); // pasta fora de um repositório
    switch (args[0]) {
      case 'rev-parse': return gitOutput('feat/raio-x\n');
      case 'status': return gitOutput(' M a.ts\0?? b.ts\0');
      case 'rev-list': return gitOutput('1\t4\n');
      default: return gitOutput('git@github.com:owner/repo.git\n');
    }
  };

  it('devolve o raio-X dos projetos visíveis, sem 500 para pasta fora do Git', async () => {
    runGit.mockImplementation(async (cwd, args) => gitAnswers(cwd, args));
    const { status, data } = await request('/api/repo-health');
    expect(status).toBe(200);
    const { ok, items } = data as { ok: boolean; items: Record<string, Record<string, unknown>> };
    expect(ok).toBe(true);
    expect(Object.keys(items).sort()).toEqual(shell.projects.map(project => project.id).sort());
    expect(items[projectId]).toMatchObject({
      projectId, isGit: true, branch: 'feat/raio-x', detached: false, dirtyCount: 2, ahead: 4, behind: 1, githubRepo: 'owner/repo',
    });
    expect(items['00000000-0000-4000-8000-000000000017']).toMatchObject({ isGit: false, branch: null, dirtyCount: 0 });
    expect(typeof items[projectId].checkedAt).toBe('string');
  });

  it('esconde projetos ocultos ou arquivados e usa o cache entre pedidos seguidos', async () => {
    runGit.mockImplementation(async (cwd, args) => gitAnswers(cwd, args));
    config = { ...config, hidden: [projectId] };
    const archived = shell.projects.find(project => project.id === '00000000-0000-4000-8000-000000000003');
    if (archived) archived.archivedAt = '2026-12-01T00:00:00Z';
    const { data } = await request('/api/repo-health');
    const ids = Object.keys((data as { items: object }).items);
    expect(ids).not.toContain(projectId);
    expect(ids).not.toContain('00000000-0000-4000-8000-000000000003');
    const calls = runGit.mock.calls.length;
    await request('/api/repo-health');
    expect(runGit.mock.calls.length).toBe(calls);
  });
});

describe('GET /api/github/project', () => {
  const ghAnswers = async (_cwd: string, args: string[]) => {
    if (args[0] === 'repo') return { code: 0, stdout: '{"nameWithOwner":"owner/repo"}', stderr: '' };
    if (args[0] === 'pr') return { code: 0, stdout: JSON.stringify([{ number: 7, title: 'Entrega', headRefName: 'feat/x', url: 'https://github.com/owner/repo/pull/7',
      statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] }]), stderr: '' };
    return { code: 0, stdout: JSON.stringify([{ number: 3, title: 'Bug', labels: [{ name: 'bug' }], body: 'Detalhe\n\nmais', url: 'https://github.com/owner/repo/issues/3' }]), stderr: '' };
  };

  it('devolve o snapshot do projeto usando a pasta do shell, com cache e refresh=1', async () => {
    runGh.mockImplementation(ghAnswers);
    const { status, data } = await request(`/api/github/project?projectId=${projectId}`);
    expect(status).toBe(200);
    expect(data).toMatchObject({
      available: true, repo: 'owner/repo',
      prs: [{ number: 7, branch: 'feat/x', ci: 'vermelho', ciSummary: '1 check falhou' }],
      issues: [{ number: 3, labels: ['bug'], bodyPreview: 'Detalhe mais' }],
    });
    const cwd = shellFixture.projects.find(project => project.id === projectId)!.workspaceRoot;
    expect(runGh.mock.calls.every(([folder]) => folder === cwd)).toBe(true);
    expect(runGh).toHaveBeenCalledTimes(3);
    await request(`/api/github/project?projectId=${projectId}`);
    expect(runGh).toHaveBeenCalledTimes(3);
    await request(`/api/github/project?projectId=${projectId}&refresh=1`);
    expect(runGh).toHaveBeenCalledTimes(6);
  });

  it('gh indisponível vira 200 com available:false, nunca 500', async () => {
    expect(await request(`/api/github/project?projectId=${projectId}`)).toMatchObject({
      status: 200, data: { available: false, repo: null, prs: [], issues: [], reason: expect.stringContaining('opcional') },
    });
  });

  it('projeto inexistente, arquivado ou sem identificador → 404 sem chamar o gh', async () => {
    expect((await request('/api/github/project?projectId=nao-existe')).status).toBe(404);
    expect((await request('/api/github/project')).status).toBe(404);
    shell.projects.find(project => project.id === projectId)!.archivedAt = '2026-12-01T00:00:00Z';
    expect((await request(`/api/github/project?projectId=${projectId}`)).status).toBe(404);
    expect(runGh).not.toHaveBeenCalled();
  });
});

describe('POST /api/github/pr/create', () => {
  const url = '/api/github/pr/create';
  const prUrl = 'https://github.com/owner/repo/pull/12';

  function prGit(projectPath: string, branch: string, special: (cwd: string, args: string[]) => ReturnType<typeof gitOutput> | undefined = () => undefined) {
    mergeGit(projectPath, branch, special);
    runGh.mockResolvedValue({ code: 0, stdout: `${prUrl}\n`, stderr: '' });
  }

  it('sem o token CSRF devolve 403 e não chama git nem gh', async () => {
    deliveryFixture();
    expect((await post(url, { threadId: rootId, title: 'Entrega' }, false)).status).toBe(403);
    expect(runGit).not.toHaveBeenCalled();
    expect(runGh).not.toHaveBeenCalled();
  });

  it.each([
    ['sem título', { title: '' }], ['título só com espaços', { title: '   ' }], ['título longo', { title: 'x'.repeat(121) }],
    ['título com hífen', { title: '--web' }], ['título com quebra de linha', { title: 'a\nb' }], ['título não texto', { title: 42 }],
    ['corpo grande', { title: 'ok', body: 'x'.repeat(20_001) }], ['corpo não texto', { title: 'ok', body: {} }], ['rascunho não booleano', { title: 'ok', draft: 'sim' }],
  ])('entrada inválida (%s) → 400 sem chamar git nem gh', async (_name, extra) => {
    deliveryFixture();
    const result = await post(url, { threadId: rootId, ...extra });
    expect(result).toMatchObject({ status: 400, data: { ok: false, error: expect.any(String) } });
    expect(runGit).not.toHaveBeenCalled();
    expect(runGh).not.toHaveBeenCalled();
  });

  it('conversa desconhecida → 400 e nenhum processo', async () => {
    deliveryFixture();
    for (const threadId of ['nao-existe', undefined, 7]) {
      expect((await post(url, { threadId, title: 'Entrega' })).status).toBe(400);
    }
    expect(runGit).not.toHaveBeenCalled();
    expect(runGh).not.toHaveBeenCalled();
  });

  it('sucesso: push, gh pr create com o corpo pelo stdin e devolve a URL; o cache do projeto é invalidado', async () => {
    const { projectPath, worktreePath, branch } = deliveryFixture();
    prGit(projectPath, branch);
    runGh.mockImplementation(async (_cwd, args) => (args[0] === 'pr' && args[1] === 'create'
      ? { code: 0, stdout: `Criando...\n${prUrl}\n`, stderr: '' } : { code: 1, stdout: '', stderr: '', missing: true }));
    await request(`/api/github/project?projectId=${projectId}`);
    const before = runGh.mock.calls.length;
    const result = await post(url, { threadId: rootId, title: '  Minha entrega  ', body: 'Resumo\n- a.ts', draft: true, projectId: 'ignorado', branch: 'main', worktreePath: '/etc' });
    expect(result).toEqual({ status: 200, data: { ok: true, url: prUrl } });
    expect(runGit.mock.calls).toEqual([
      [projectPath, ['rev-parse', '--abbrev-ref', 'HEAD']],
      [worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']],
      [worktreePath, ['status', '--porcelain']],
      [worktreePath, ['push', '-u', 'origin', branch]],
    ]);
    expect(runGh.mock.calls[before]).toEqual([worktreePath,
      ['pr', 'create', '--head', branch, '--base', 'main', '--title', 'Minha entrega', '--body-file', '-', '--draft'], 'Resumo\n- a.ts']);
    await request(`/api/github/project?projectId=${projectId}`);
    // 1 chamada do `pr create` + 3 consultas novas (o cache foi descartado depois de criar o PR).
    expect(runGh.mock.calls).toHaveLength(before + 1 + 3);
  });

  it('corpo e rascunho são opcionais', async () => {
    const { projectPath, branch } = deliveryFixture();
    prGit(projectPath, branch);
    expect((await post(url, { threadId: rootId, title: 'Só título' })).status).toBe(200);
    expect(runGh.mock.calls[0][1]).not.toContain('--draft');
    expect(runGh.mock.calls[0][2]).toBe('');
  });

  it('falha no push → 409 com a mensagem e sem chamar o gh', async () => {
    const { projectPath, branch } = deliveryFixture();
    prGit(projectPath, branch, (_cwd, args) => (args[0] === 'push' ? gitOutput('', 1) : undefined));
    expect(await post(url, { threadId: rootId, title: 'Entrega' })).toMatchObject({ status: 409, data: { ok: false, error: expect.stringContaining('git push') } });
    expect(runGh).not.toHaveBeenCalled();
  });

  it('falha do gh → 409 com a mensagem', async () => {
    const { projectPath, branch } = deliveryFixture();
    prGit(projectPath, branch);
    runGh.mockResolvedValue({ code: 1, stdout: '', stderr: 'GraphQL: forbidden', missing: false });
    expect(await post(url, { threadId: rootId, title: 'Entrega' })).toMatchObject({ status: 409, data: { ok: false, error: expect.stringContaining('forbidden') } });
  });

  it('ramo isolado sujo, sem worktree ou com ramo divergente → 409 sem push', async () => {
    const { projectPath, branch } = deliveryFixture();
    prGit(projectPath, branch, (_cwd, args) => (args[0] === 'status' ? gitOutput(' M a.ts\n') : undefined));
    expect(await post(url, { threadId: rootId, title: 'Entrega' })).toMatchObject({ status: 409, data: { error: expect.stringContaining('sem commit') } });
    prGit(projectPath, 'feat/outro');
    expect((await post(url, { threadId: rootId, title: 'Entrega' })).status).toBe(409);
    shell.threads.find(thread => thread.id === rootId)!.worktreePath = null;
    expect((await post(url, { threadId: rootId, title: 'Entrega' })).status).toBe(409);
    expect(runGit.mock.calls.some(([, args]) => args[0] === 'push')).toBe(false);
    expect(runGh).not.toHaveBeenCalled();
  });

  it('projeto principal em HEAD destacado ou ilegível → 409 sem push', async () => {
    const { projectPath, branch } = deliveryFixture();
    prGit(projectPath, branch, (cwd, args) => (args[0] === 'rev-parse' && cwd === projectPath ? gitOutput('HEAD\n') : undefined));
    expect((await post(url, { threadId: rootId, title: 'Entrega' })).status).toBe(409);
    runGit.mockResolvedValue(gitOutput('', 1));
    expect((await post(url, { threadId: rootId, title: 'Entrega' })).status).toBe(409);
    expect(runGit.mock.calls.some(([, args]) => args[0] === 'push')).toBe(false);
    expect(runGh).not.toHaveBeenCalled();
  });
});

describe('POST /api/projects/open-folder', () => {
  const otherProjectId = '00000000-0000-4000-8000-000000000003';
  let base: string;
  let projectDir: string;
  let otherDir: string;
  let worktreeDir: string;
  let foreignWorktree: string;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-')));
    projectDir = path.join(base, 'projeto');
    otherDir = path.join(base, 'outro');
    worktreeDir = path.join(base, 'worktrees', 'meu-ramo');
    foreignWorktree = path.join(base, 'worktrees', 'ramo-alheio');
    for (const dir of [projectDir, otherDir, worktreeDir, foreignWorktree]) mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(projectDir, 'arquivo.txt'), 'não é pasta');
    shell.projects.find(project => project.id === projectId)!.workspaceRoot = projectDir;
    shell.projects.find(project => project.id === otherProjectId)!.workspaceRoot = otherDir;
    const mine = shell.threads.find(thread => thread.projectId === projectId)!;
    mine.worktreePath = worktreeDir;
    shell.threads.find(thread => thread.projectId === otherProjectId)!.worktreePath = foreignWorktree;
  });

  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('abre a raiz do projeto conhecido', async () => {
    expect(await post('/api/projects/open-folder', { projectId })).toEqual({ status: 200, data: { ok: true } });
    expect(openFolder).toHaveBeenCalledExactlyOnceWith(projectDir);
  });

  it('abre o ramo isolado de uma conversa do mesmo projeto e subpastas da raiz', async () => {
    expect((await post('/api/projects/open-folder', { projectId, worktreePath: worktreeDir })).status).toBe(200);
    expect((await post('/api/projects/open-folder', { projectId, worktreePath: projectDir })).status).toBe(200);
    expect(openFolder.mock.calls.map(([folder]) => folder)).toEqual([worktreeDir, projectDir]);
  });

  it('sem o token CSRF devolve 403 e não abre nada', async () => {
    expect((await post('/api/projects/open-folder', { projectId }, false)).status).toBe(403);
    expect(openFolder).not.toHaveBeenCalled();
  });

  it('rejeita projeto desconhecido, arquivado ou sem identificador', async () => {
    for (const body of [{ projectId: 'nao-existe' }, {}, { projectId: 42 }]) {
      expect((await post('/api/projects/open-folder', body)).status).toBe(404);
    }
    shell.projects.find(project => project.id === projectId)!.archivedAt = '2026-12-01T00:00:00Z';
    expect((await post('/api/projects/open-folder', { projectId })).status).toBe(404);
    expect(openFolder).not.toHaveBeenCalled();
  });

  it('rejeita caminho fora do projeto e fora dos ramos isolados conhecidos', async () => {
    for (const worktreePath of [base, otherDir, os.tmpdir(), path.join(projectDir, '..', 'outro'), path.parse(os.tmpdir()).root, '.', 'src']) {
      expect((await post('/api/projects/open-folder', { projectId, worktreePath })).status, worktreePath).toBe(400);
    }
    expect((await post('/api/projects/open-folder', { projectId, worktreePath: 7 })).status).toBe(400);
    expect(openFolder).not.toHaveBeenCalled();
  });

  it('rejeita o ramo isolado de uma conversa de OUTRO projeto', async () => {
    expect((await post('/api/projects/open-folder', { projectId, worktreePath: foreignWorktree })).status).toBe(400);
    expect((await post('/api/projects/open-folder', { projectId: otherProjectId, worktreePath: worktreeDir })).status).toBe(400);
    expect(openFolder).not.toHaveBeenCalled();
  });

  it('rejeita arquivo e pasta que não existe mais', async () => {
    const file = path.join(projectDir, 'arquivo.txt');
    expect((await post('/api/projects/open-folder', { projectId, worktreePath: file })).status).toBe(404);
    expect((await post('/api/projects/open-folder', { projectId, worktreePath: path.join(projectDir, 'sumiu') })).status).toBe(404);
    rmSync(projectDir, { recursive: true, force: true });
    expect((await post('/api/projects/open-folder', { projectId })).status).toBe(404);
    expect(openFolder).not.toHaveBeenCalled();
  });

  it('falha do abridor vira erro 500 em português', async () => {
    openFolder.mockResolvedValue({ ok: false, error: 'Não consegui abrir a pasta no gerenciador de arquivos.' });
    expect(await post('/api/projects/open-folder', { projectId })).toEqual({
      status: 500, data: { ok: false, error: 'Não consegui abrir a pasta no gerenciador de arquivos.' },
    });
  });
});

describe('rotas /api/runner/*', () => {
  const otherProjectId = '00000000-0000-4000-8000-000000000003';
  let base: string;
  let projectDir: string;
  let worktreeDir: string;
  let foreignWorktree: string;
  let mineId: string;
  let noWorktreeId: string;
  let foreignThreadId: string;
  const writePackage = (dir: string, scripts: Record<string, string>) =>
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'ficticio', scripts }));

  beforeEach(() => {
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-')));
    projectDir = path.join(base, 'projeto');
    worktreeDir = path.join(base, 'worktrees', 'meu-ramo');
    foreignWorktree = path.join(base, 'worktrees', 'ramo-alheio');
    for (const dir of [projectDir, worktreeDir, foreignWorktree]) mkdirSync(dir, { recursive: true });
    writePackage(projectDir, { dev: 'vite', test: 'vitest run' });
    writePackage(worktreeDir, { typecheck: 'tsc --noEmit', test: 'vitest run', start: 'node .' });
    writePackage(foreignWorktree, { alheio: 'node -v' });
    const project = shell.projects.find(item => item.id === projectId)!;
    project.workspaceRoot = projectDir;
    project.scripts = [{ id: 'preparar', name: 'Preparar', command: 'npm ci', icon: 'play' }];
    shell.projects.find(item => item.id === otherProjectId)!.workspaceRoot = path.join(base, 'outro');
    const mine = shell.threads.find(thread => thread.projectId === projectId)!;
    mine.worktreePath = worktreeDir;
    mine.branch = 'feat/forja';
    mineId = mine.id;
    const noWorktree = shell.threads.find(thread => thread.projectId === projectId && thread.id !== mineId)!;
    noWorktree.worktreePath = null;
    noWorktreeId = noWorktree.id;
    const foreign = shell.threads.find(thread => thread.projectId === otherProjectId)!;
    foreign.worktreePath = foreignWorktree;
    foreignThreadId = foreign.id;
  });

  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const output = (index: number, text: string) => runnerChildren[index].stdout.emit('data', Buffer.from(text));
  const finish = (index: number, code = 0) => runnerChildren[index].emit('close', code, null);
  type Reply = { status: number | undefined; data: Record<string, any> };
  const call = async (path: string, body?: object, authorized = true): Promise<Reply> =>
    (body === undefined ? request(path) : post(path, body, authorized)) as Promise<Reply>;

  describe('GET /api/runner/scripts', () => {
    it('lista os scripts do package.json da raiz do projeto, mais os do T3 Code só para consulta', async () => {
      const { status, data } = await call(`/api/runner/scripts?projectId=${projectId}`);
      expect(status).toBe(200);
      expect(data).toMatchObject({ ok: true, packageManager: 'npm', cwd: projectDir });
      expect(data.warning).toBeUndefined();
      expect(data.scripts.map((script: { id: string; source: string }) => [script.id, script.source])).toEqual([
        ['npm:dev', 'package.json'], ['npm:test', 'package.json'], ['t3:preparar', 't3'],
      ]);
    });

    it('com threadId lê o package.json do ramo isolado daquela conversa', async () => {
      const { status, data } = await call(`/api/runner/scripts?projectId=${projectId}&threadId=${mineId}`);
      expect(status).toBe(200);
      expect(data.cwd).toBe(worktreeDir);
      expect(data.scripts.map((script: { name: string }) => script.name)).toEqual(['typecheck', 'test', 'start', 'Preparar']);
    });

    it('projeto inexistente, arquivado ou ausente → 404; conversa de outro projeto ou sem worktree → 400', async () => {
      for (const query of ['projectId=nao-existe', '', `threadId=${mineId}`]) {
        expect((await call(`/api/runner/scripts?${query}`)).status, query).toBe(404);
      }
      expect((await call(`/api/runner/scripts?projectId=${projectId}&threadId=${foreignThreadId}`)).status).toBe(400);
      expect((await call(`/api/runner/scripts?projectId=${projectId}&threadId=${noWorktreeId}`)).status).toBe(400);
      expect((await call(`/api/runner/scripts?projectId=${projectId}&threadId=nao-existe`)).status).toBe(400);
      shell.projects.find(project => project.id === projectId)!.archivedAt = '2026-12-01T00:00:00Z';
      expect((await call(`/api/runner/scripts?projectId=${projectId}`)).status).toBe(404);
    });

    it('package.json inválido devolve lista vazia com aviso, nunca 500', async () => {
      writeFileSync(path.join(projectDir, 'package.json'), '{ quebrado');
      const { status, data } = await call(`/api/runner/scripts?projectId=${projectId}`);
      expect(status).toBe(200);
      expect(data).toMatchObject({ ok: true, warning: 'O package.json não é um JSON válido.' });
      expect(data.scripts.map((script: { source: string }) => script.source)).toEqual(['t3']);
    });
  });

  describe('POST /api/runner/start', () => {
    it('sem o token CSRF devolve 403 e não cria processo', async () => {
      expect((await call('/api/runner/start', { projectId, scriptName: 'dev' }, false)).status).toBe(403);
      expect(runnerSpawn).not.toHaveBeenCalled();
    });

    it('inicia o script declarado na raiz do projeto e aparece na lista', async () => {
      const { status, data } = await call('/api/runner/start', { projectId, scriptName: 'dev' });
      expect(status).toBe(200);
      expect(data).toMatchObject({ ok: true, process: { projectId, scriptName: 'dev', scriptId: 'npm:dev', status: 'running', cwd: projectDir, threadId: null } });
      expect(runnerSpawn).toHaveBeenCalledExactlyOnceWith('npm', ['run', 'dev'], expect.objectContaining({ cwd: projectDir, shell: false }));
      expect((await call('/api/runner/list')).data.processes).toEqual([data.process]);
    });

    it('com threadId roda no ramo isolado e leva ramo e conversa na visão', async () => {
      const { status, data } = await call('/api/runner/start', { projectId, scriptName: 'typecheck', threadId: mineId });
      expect(status).toBe(200);
      expect(data.process).toMatchObject({ cwd: worktreeDir, branch: 'feat/forja', threadId: mineId });
      expect(runnerSpawn.mock.calls[0][2]).toMatchObject({ cwd: worktreeDir });
    });

    it('rejeita projeto desconhecido (404), conversa de outro projeto ou sem worktree (400)', async () => {
      expect((await call('/api/runner/start', { projectId: 'nao-existe', scriptName: 'dev' })).status).toBe(404);
      expect((await call('/api/runner/start', { scriptName: 'dev' })).status).toBe(404);
      expect((await call('/api/runner/start', { projectId, scriptName: 'dev', threadId: foreignThreadId })).status).toBe(400);
      expect((await call('/api/runner/start', { projectId, scriptName: 'dev', threadId: noWorktreeId })).status).toBe(400);
      expect((await call('/api/runner/start', { projectId: otherProjectId, scriptName: 'alheio', threadId: mineId })).status).toBe(400);
      expect(runnerSpawn).not.toHaveBeenCalled();
    });

    it('rejeita script inválido, não declarado, herdado, com injeção e do T3 Code (400)', async () => {
      const names: unknown[] = ['naoexiste', '__proto__', 'toString', 'dev && calc', '-x', '', 7, null, 't3:preparar', 'Preparar'];
      for (const scriptName of names) {
        const { status, data } = await call('/api/runner/start', { projectId, scriptName });
        expect(status, String(scriptName)).toBe(400);
        expect(data.ok).toBe(false);
      }
      expect((await call('/api/runner/start', { projectId })).status).toBe(400);
      const t3 = await call('/api/runner/start', { projectId, scriptName: 't3:preparar' });
      expect(t3.data.error).toContain('T3 Code');
      expect(runnerSpawn).not.toHaveBeenCalled();
    });

    it('o 7º processo ao mesmo tempo recebe 409', async () => {
      for (let index = 0; index < 6; index++) expect((await call('/api/runner/start', { projectId, scriptName: 'dev' })).status).toBe(200);
      const { status, data } = await call('/api/runner/start', { projectId, scriptName: 'dev' });
      expect(status).toBe(409);
      expect(data.error).toContain('6 scripts');
      expect(runnerSpawn).toHaveBeenCalledTimes(6);
    });

    it('o cliente não consegue escolher a pasta: caminhos extras no corpo são ignorados', async () => {
      const { status } = await call('/api/runner/start', { projectId, scriptName: 'dev', cwd: foreignWorktree, worktreePath: foreignWorktree, command: 'calc' });
      expect(status).toBe(200);
      expect(runnerSpawn.mock.calls[0][2]).toMatchObject({ cwd: projectDir });
    });
  });

  describe('list, logs e stop', () => {
    it('logs devolve o processo e as linhas; processo desconhecido → 404', async () => {
      const { data } = await call('/api/runner/start', { projectId, scriptName: 'dev' });
      output(0, '\u001B[32mvite\u001B[0m pronto em http://localhost:5173/\nsegunda');
      const logs = await call(`/api/runner/logs?runId=${data.process.runId}`);
      expect(logs.status).toBe(200);
      expect(logs.data).toMatchObject({ ok: true, lines: ['vite pronto em http://localhost:5173/'],
        process: { runId: data.process.runId, lineCount: 1, previewUrls: ['http://localhost:5173/'] } });
      expect((await call('/api/runner/logs?runId=nao-existe')).status).toBe(404);
      expect((await call('/api/runner/logs')).status).toBe(404);
    });

    it('stop sem token → 403; sem runId → 400; desconhecido → 404; válido encerra o processo', async () => {
      const { data } = await call('/api/runner/start', { projectId, scriptName: 'dev' });
      expect((await call('/api/runner/stop', { runId: data.process.runId }, false)).status).toBe(403);
      expect((await call('/api/runner/list')).data.processes[0].status).toBe('running');
      expect((await call('/api/runner/stop', {})).status).toBe(400);
      expect((await call('/api/runner/stop', { runId: 7 })).status).toBe(400);
      expect((await call('/api/runner/stop', { runId: 'nao-existe' })).status).toBe(404);
      expect(await call('/api/runner/stop', { runId: data.process.runId })).toEqual({ status: 200, data: { ok: true } });
      expect((await call('/api/runner/list')).data.processes[0]).toMatchObject({ status: 'stopped', runId: data.process.runId });
    });
  });

  describe('POST /api/runner/verify', () => {
    it('sem o token CSRF devolve 403', async () => {
      expect((await call('/api/runner/verify', { threadId: mineId }, false)).status).toBe(403);
      expect(runnerSpawn).not.toHaveBeenCalled();
    });

    it('conversa desconhecida ou ausente, ou sem ramo isolado → 400', async () => {
      for (const body of [{ threadId: 'nao-existe' }, {}, { threadId: 7 }, { threadId: noWorktreeId }]) {
        expect((await call('/api/runner/verify', body)).status, JSON.stringify(body)).toBe(400);
      }
      expect(runnerSpawn).not.toHaveBeenCalled();
    });

    it('roda em sequência no worktree da missão e devolve os runIds e o resultado de cada etapa', async () => {
      const pending = call('/api/runner/verify', { threadId: mineId });
      await vi.waitFor(() => expect(runnerSpawn).toHaveBeenCalledTimes(1));
      expect(runnerSpawn.mock.calls[0].slice(0, 2)).toEqual(['npm', ['run', 'typecheck']]);
      expect(runnerSpawn.mock.calls[0][2]).toMatchObject({ cwd: worktreeDir });
      finish(0, 0);
      await vi.waitFor(() => expect(runnerSpawn).toHaveBeenCalledTimes(2));
      expect(runnerSpawn.mock.calls[1][1]).toEqual(['run', 'test']);
      finish(1, 1);
      const { status, data } = await pending;
      expect(status).toBe(200);
      expect(runnerSpawn).toHaveBeenCalledTimes(2);
      expect(data.ok).toBe(false);
      expect(data.runIds).toHaveLength(2);
      expect(data.results.map((item: { scriptName: string; status: string; exitCode: number }) => [item.scriptName, item.status, item.exitCode]))
        .toEqual([['typecheck', 'exited', 0], ['test', 'failed', 1]]);
    });

    it('sem nenhum script de verificação no package.json → 400', async () => {
      writePackage(worktreeDir, { start: 'node .' });
      expect((await call('/api/runner/verify', { threadId: mineId })).status).toBe(400);
    });
  });

  describe('GET /api/runner/stream', () => {
    async function readUntil(response: IncomingMessage, done: (text: string) => boolean): Promise<string> {
      let text = '';
      response.setEncoding('utf8');
      for await (const chunk of response) {
        text += chunk;
        if (done(text)) break;
      }
      return text;
    }

    it('abre um fluxo SSE, envia eventos runner e log e libera a inscrição ao fechar', async () => {
      const realSubscribe = runner.subscribe.bind(runner);
      let release: (() => void) | undefined;
      let released = 0;
      vi.spyOn(runner, 'subscribe').mockImplementation((listener) => {
        const unsubscribe = realSubscribe(listener);
        release = () => { released++; unsubscribe(); };
        return release;
      });
      const response = await open('/api/runner/stream');
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('text/event-stream');
      expect(response.headers['cache-control']).toBe('no-cache');
      await vi.waitFor(() => expect(release).toBeDefined());
      const { data } = await call('/api/runner/start', { projectId, scriptName: 'dev' });
      output(0, 'olá do servidor\n');
      const text = await readUntil(response, received => received.includes('event: log'));
      expect(text).toContain(`event: runner\ndata: ${JSON.stringify(data.process)}`);
      expect(text).toContain(`event: log\ndata: ${JSON.stringify({ runId: data.process.runId, line: 'olá do servidor' })}`);
      response.destroy();
      await vi.waitFor(() => expect(released).toBe(1));
    });

    it('quem conecta depois recebe primeiro o estado atual dos processos', async () => {
      const { data } = await call('/api/runner/start', { projectId, scriptName: 'dev' });
      finish(0, 0);
      const response = await open('/api/runner/stream');
      const text = await readUntil(response, received => received.includes('event: runner'));
      response.destroy();
      const payload = text.split('event: runner\ndata: ')[1].split('\n')[0];
      expect(JSON.parse(payload)).toMatchObject({ runId: data.process.runId, status: 'exited', exitCode: 0 });
    });

    it('cliente que para de ler não acumula logs sem limite: as linhas excedentes são puladas', async () => {
      await call('/api/runner/start', { projectId, scriptName: 'dev' });
      const response = await open('/api/runner/stream');
      response.pause();
      const line = 'x'.repeat(4000) + '\n';
      // ~40 MB de log enquanto o cliente não lê nada.
      for (let round = 0; round < 10; round++) {
        output(0, line.repeat(1000));
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      let received = 0;
      response.on('data', (chunk: Buffer) => { received += chunk.length; });
      response.resume();
      await new Promise(resolve => setTimeout(resolve, 500));
      response.destroy();
      // Só chega o que coube no buffer do sistema + o teto de 1 MiB pendente no servidor, não os 40 MB.
      expect(received).toBeGreaterThan(0);
      expect(received).toBeLessThan(12 * 1024 * 1024);
    }, 15_000);

    it('o fluxo de scripts não conta como aba aberta: não liga nem desliga o poller', async () => {
      const response = await open('/api/runner/stream');
      await once(response, 'data');
      response.destroy();
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(start).not.toHaveBeenCalled();
      expect(stop).not.toHaveBeenCalled();
    });

    it('manda um ping de heartbeat a cada 15 s', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      try {
        const response = await open('/api/runner/stream');
        await once(response, 'data');
        const next = once(response, 'data');
        await vi.advanceTimersByTimeAsync(15_000);
        expect(String((await next)[0])).toBe(': ping\n\n');
        response.destroy();
      } finally { vi.useRealTimers(); }
    });
  });
});
