import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import type { CampaignRun } from '../../shared/types';
import { createPoller } from '../poller';
import { safeGitRef } from '../security';
import type { T3Projection, T3Response, T3Shell, T3Thread } from '../t3/api';
import type { T3Result } from '../t3/cli';
import type { T3Command } from '../t3/commands';
import type { RunGit } from '../delivery';
import { collectDiffSummary, createCampaignEngine, DIFF_SUMMARY_LIMIT, formatStructuredReview, makeBranchName, parseReviewVerdict, parseStructuredReview, renderStagePrompt, threadStartArgs } from './engine';
import { BUILTIN_RECIPES } from '../../shared/presets';
import type { SquadState } from './store';

const project = { id: 'projeto', title: 'Projeto', workspaceRoot: 'C:/projeto', archivedAt: null };
const worktreePath = 'C:/isolado';
let time: number;
let shell: T3Shell;
function stamp() { return new Date(time).toISOString(); }
function thread(id: string, patch: Partial<T3Thread> = {}): T3Thread {
  return {
    id, projectId: project.id, title: id, providerInstanceId: 'pi', modelSelection: null,
    lineage: { parentThreadId: null, relationshipToParent: null }, status: 'completed', pendingRuntimeRequest: null,
    hasActionableProposedPlan: false, lastErrorClass: null, latestRunStartedAt: null, latestRunCompletedAt: stamp(),
    settledAt: null, createdAt: stamp(), updatedAt: stamp(), ...patch,
  };
}
function projection(text: string): T3Projection {
  return { messages: [], subagents: [], providerTurns: [], turnItems: [
    { id: 'resposta', ordinal: 3, type: 'assistant_message', status: 'completed', text },
    { id: 'antiga', ordinal: 1, type: 'assistant_message', status: 'completed', text: 'Resposta antiga' },
    { id: 'arquivo', ordinal: 2, type: 'file_change', status: 'completed', fileName: 'src/novo.ts' },
  ] };
}
function setup(options: { runGit?: RunGit; dataDir?: string } = {}) {
  let state: SquadState = { recipes: BUILTIN_RECIPES, campaigns: [] };
  let serial = 0;
  const store = { load: () => structuredClone(state), save: vi.fn((next: SquadState) => { state = structuredClone(next); }) };
  const runT3 = vi.fn(async (args: string[], _stdin?: string): Promise<T3Result> => ({
    code: 0, stdout: args[1] === 'start' ? JSON.stringify({ threadId: `t${++serial}` }) : '{}', stderr: '',
  }));
  const fetchDetail = vi.fn(async (_id: string): Promise<T3Response<T3Projection>> => ({ ok: true, data: projection('Resumo') }));
  const sendCommand = vi.fn(async (_command: T3Command) => ({ ok: true }));
  const refresh = vi.fn<() => Promise<void>>(async () => {});
  const engine = createCampaignEngine({ store, getRunT3: () => runT3, fetchDetail, sendCommand, refresh, ...options,
    now: () => new Date(time), getShell: () => shell,
    fetchModels: async () => new Map([['pi', new Map([['teste', { label: 'Teste', reasoning: {
      id: 'thought_level', default: null, options: [{ id: 'alto', label: 'Alto' }],
    } }]])]]),
  });
  const campaign = () => engine.list().campaigns[0];
  const start = (recipeId = 'entrega-completa', title = 'Ação') => engine.startCampaign({
    projectId: project.id, recipeId, title, goal: 'Faça {{ramo}} com segurança',
  });
  async function finish(id: string, text = 'Resumo', patch: Partial<T3Thread> = {}) {
    time += 1000;
    fetchDetail.mockResolvedValueOnce({ ok: true, data: projection(text) });
    shell = { ...shell, threads: [thread(id, patch)] };
    await engine.onShellUpdate(shell);
  }
  async function reachReview() {
    const c = await start('caca-bug');
    await finish('t1', 'Implementação pronta', { branch: c.branch, worktreePath });
    return c;
  }
  return { engine, campaign, start, finish, reachReview, runT3, fetchDetail, sendCommand, refresh, store };
}

beforeEach(() => {
  time = Date.parse('2026-12-05T12:00:00.000Z');
  shell = { schemaVersion: 2, projects: [project], threads: [] };
});

it('aguarda aprovação do plano e inicia implementação isolada e revisão no projeto', async () => {
  const { start, finish, engine, campaign, runT3 } = setup();
  const initial = await start();
  expect(initial.runs[0]).toMatchObject({ threadId: 't1', startedAt: stamp() });
  expect(runT3).toHaveBeenNthCalledWith(1, ['thread', 'start', project.id, '-', '--json', '--title', 'Ação — Planejamento'],
    expect.stringContaining(initial.goal));
  await finish('t1', 'Plano pronto');
  expect(campaign().status).toBe('aguardando_aprovacao');
  expect(runT3).toHaveBeenCalledTimes(1);
  const next = await engine.advanceCampaign(initial.id, '-nota privada');
  expect(next.branch).toBe(makeBranchName('Ação', initial.id));
  expect(runT3).toHaveBeenNthCalledWith(2, ['thread', 'start', project.id, '-', '--json', '--title', 'Ação — Implementação',
    '--worktree', 'HEAD', '--branch', next.branch], expect.stringContaining('Plano pronto\n\nObservações do comandante:\n-nota privada'));
  await finish('t2', 'Resumo do código', { branch: next.branch, worktreePath });
  expect(campaign()).toMatchObject({ currentStageIndex: 2, worktreePath, status: 'rodando' });
  const [args, prompt] = runT3.mock.calls[2];
  expect(args).not.toContain('--worktree');
  expect(args).not.toContain('--branch');
  for (const text of [worktreePath, next.branch!, 'src/novo.ts', 'Resumo do código', 'somente leitura', initial.goal]) {
    expect(prompt).toContain(text);
  }
});

it('manda correção para o implementador, ignora conclusão antiga e cria outro revisor', async () => {
  const { reachReview, finish, engine, campaign, runT3, fetchDetail } = setup();
  const initial = await reachReview();
  await finish('t2', 'Corrija a consulta.\nVEREDITO: AJUSTES_NECESSARIOS', { branch: 'ramo-do-projeto' });
  const startedAt = stamp();
  expect(campaign()).toMatchObject({ currentStageIndex: 0, reviewRound: 1, branch: initial.branch });
  expect(campaign().runs[0].startedAt).toBe(startedAt);
  expect(runT3).toHaveBeenNthCalledWith(3, ['thread', 'send', 't1', '-', '--json'], expect.stringContaining('Corrija a consulta.'));
  const stale = { ...shell, threads: [thread('t1', { latestRunCompletedAt: startedAt })] };
  await engine.onShellUpdate(stale);
  expect(runT3).toHaveBeenCalledTimes(3);
  expect(fetchDetail).toHaveBeenCalledTimes(2);
  await finish('t1', 'Código ajustado');
  expect(runT3.mock.calls[3][0].slice(0, 5)).toEqual(['thread', 'start', project.id, '-', '--json']);
  expect(campaign().runs[1].threadId).toBe('t3');
  expect(campaign().runs[1].startedAt).toBe(stamp());
  await finish('t3', `${'a'.repeat(5000)}\nVEREDITO: APROVADO`);
  expect(campaign().status).toBe('aguardando_entrega');
  expect(campaign().runs[1].verdict).toBe('aprovado');
  expect(campaign().runs[1].outputSummary).toHaveLength(4000);
});

it('reenvia os mesmos achados ao implementador depois de uma falha, sem trocar de worktree', async () => {
  const { reachReview, finish, engine, campaign, runT3, fetchDetail } = setup();
  const initial = await reachReview();
  const findings = 'Corrija a consulta.\nVEREDITO: AJUSTES_NECESSARIOS';
  const args = ['thread', 'send', 't1', '-', '--json'];
  runT3.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'Falha simulada' });
  await finish('t2', findings);
  const text = runT3.mock.calls[2][1];
  expect(text).toContain(findings);
  expect(runT3).toHaveBeenNthCalledWith(3, args, text);
  expect(campaign()).toMatchObject({
    status: 'pausada_erro', currentStageIndex: 0, reviewRound: 1, branch: initial.branch, worktreePath,
    pendingMessage: { stageIndex: 0, text },
  });

  time += 1000;
  await engine.retryCampaign(initial.id);
  expect(runT3).toHaveBeenCalledTimes(4);
  expect(runT3).toHaveBeenNthCalledWith(4, args, text);
  expect(campaign()).toMatchObject({ status: 'rodando', reviewRound: 1, branch: initial.branch, worktreePath });
  expect(campaign().pendingMessage).toBeFalsy();
  expect(campaign().runs[0]).toMatchObject({ threadId: 't1', startedAt: stamp() });
  await engine.onShellUpdate({ ...shell, threads: [thread('t1')] });
  expect(fetchDetail).toHaveBeenCalledTimes(2);

  await finish('t1', 'Código ajustado');
  expect(runT3.mock.calls[4][0].slice(0, 5)).toEqual(['thread', 'start', project.id, '-', '--json']);
  expect(campaign().runs[1].threadId).toBe('t3');
  await finish('t3', 'VEREDITO: APROVADO');
  expect(campaign().status).toBe('aguardando_entrega');
});

it('reenvia a observação de revisão manual para a conversa original após uma falha', async () => {
  const { start, finish, engine, campaign, runT3 } = setup();
  const c = await start();
  await finish('t1');
  const text = '  Revise a conclusão.  ';
  runT3.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'Falha simulada' });
  await engine.reviseCampaign(c.id, text);
  expect(campaign()).toMatchObject({ status: 'pausada_erro', pendingMessage: { stageIndex: 0, text } });
  await engine.retryCampaign(c.id);
  expect(runT3).toHaveBeenCalledTimes(3);
  expect(runT3).toHaveBeenLastCalledWith(['thread', 'send', 't1', '-', '--json'], text);
  expect(campaign().status).toBe('rodando');
  expect(campaign().pendingMessage).toBeFalsy();
});

it('limita a revisão a duas correções e, esgotadas as rodadas, nunca aprova sozinho (C1)', async () => {
  const { reachReview, finish, campaign, runT3 } = setup();
  await reachReview();
  for (const reviewer of ['t2', 't3']) {
    await finish(reviewer, 'VEREDITO: REPROVADO');
    await finish('t1');
  }
  await finish('t4', 'VEREDITO: AJUSTES_NECESSARIOS');
  expect(campaign()).toMatchObject({ reviewRound: 2, status: 'aguardando_aprovacao', lastError: expect.stringContaining('Limite de rodadas de revisão atingido') });
  expect(campaign().runs[1].verdict).toBe('ajustes');
  expect(runT3.mock.calls.filter(([args]) => args[1] === 'send')).toHaveLength(2);
});

it('aceita revisão manual, pausa no veredito incerto e permite avançar até concluir', async () => {
  const { reachReview, finish, engine, campaign, runT3 } = setup();
  const c = await reachReview();
  await finish('t2', 'Talvez tenha ficado bom.');
  expect(campaign()).toMatchObject({ status: 'aguardando_aprovacao', lastError: expect.stringContaining('veredito claro') });
  await engine.reviseCampaign(c.id, 'Confira de novo.');
  expect(runT3).toHaveBeenLastCalledWith(['thread', 'send', 't2', '-', '--json'], 'Confira de novo.');
  expect(campaign().runs[1].startedAt).toBe(stamp());
  await finish('t2', 'Ainda não sei.');
  await engine.advanceCampaign(c.id);
  expect(campaign().status).toBe('aguardando_entrega');
});

it.each(['failed', 'interrupted', 'cancelled', 'rolled_back'])('só conta %s ocorrido depois do envio e permite tentar novamente', async status => {
  const { start, finish, engine, campaign, runT3 } = setup();
  const c = await start();
  await finish('t1');
  const old = stamp();
  time += 1000;
  await engine.reviseCampaign(c.id, 'Ajuste o plano.');
  for (const latestRunCompletedAt of [null, old, stamp()]) {
    await engine.onShellUpdate({ ...shell, threads: [thread('t1', { status, latestRunCompletedAt })] });
    expect(campaign().status).toBe('rodando');
  }
  await finish('t1', '', { status });
  expect(campaign()).toMatchObject({ status: 'pausada_erro', lastError: expect.stringContaining('falhou') });
  await engine.retryCampaign(c.id);
  expect(campaign().runs[0]).toMatchObject({ status: 'rodando', threadId: 't2', startedAt: stamp() });
  expect(runT3).toHaveBeenCalledTimes(3);
});

it('detecta pergunta pendente e cancela a conversa ativa por comando', async () => {
  const { start, engine, campaign, sendCommand } = setup();
  const c = await start();
  shell = { ...shell, threads: [thread('t1', { status: 'waiting', pendingRuntimeRequest: { id: 'p', kind: 'pergunta' } })] };
  await engine.onShellUpdate(shell);
  expect(campaign().status).toBe('esperando_voce');
  await engine.cancelCampaign(c.id);
  expect(sendCommand).toHaveBeenCalledWith({ type: 'thread.stop', threadId: 't1', reason: expect.any(String) });
  expect(campaign().status).toBe('cancelada');
});

it('ao cancelar logo depois de enviar, não confunde o retrato antigo com uma conversa inativa', async () => {
  const { start, finish, engine, sendCommand, campaign } = setup();
  const c = await start();
  await finish('t1');
  time += 1000;
  await engine.reviseCampaign(c.id, 'Revise o plano.');
  await engine.cancelCampaign(c.id);
  expect(sendCommand).toHaveBeenCalledWith(expect.objectContaining({ type: 'thread.stop', threadId: 't1' }));
  expect(campaign().status).toBe('cancelada');
});

it('bloqueia outro hook e ação manual enquanto uma campanha é processada', async () => {
  const { start, engine, campaign, fetchDetail, runT3 } = setup();
  const c = await start('auditoria-leitura');
  let release!: () => void;
  fetchDetail.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { release = resolve; });
    return { ok: true, data: projection('Pesquisa') };
  });
  time += 1000;
  shell = { ...shell, threads: [thread('t1')] };
  const first = engine.onShellUpdate(shell);
  await engine.onShellUpdate(shell);
  await expect(engine.advanceCampaign(c.id)).rejects.toThrow('ação em andamento');
  release();
  await first;
  expect(fetchDetail).toHaveBeenCalledOnce();
  expect(runT3).toHaveBeenCalledTimes(2);
  expect(campaign().runs[1].threadId).toBe('t2');
});

it('omite título inválido e respeita o identificador de raciocínio do catálogo', async () => {
  const { engine, runT3 } = setup();
  await engine.startCampaign({ projectId: project.id, recipeId: 'auditoria-leitura', title: '-malicioso\n', goal: 'Sigilo',
    stageOverrides: [{ stageIndex: 0, provider: 'pi', model: 'teste', reasoning: 'alto' }] });
  expect(runT3).toHaveBeenCalledWith(['thread', 'start', project.id, '-', '--json', '--generate-title', '--provider', 'pi',
    '--model', 'teste', '--option', 'thought_level=alto'], expect.stringContaining('Sigilo'));
});

it.each([
  { stageIndex: 0, provider: 'pi', model: '', reasoning: '', message: 'Escolha um provedor e um modelo válidos para a etapa.' },
  { stageIndex: 2, provider: 'pi', model: 'teste', reasoning: 'indisponível', message: 'Nível de raciocínio não disponível para a etapa.' },
])('rejeita a seleção inválida na etapa $stageIndex sem executar nem salvar', async ({ message, ...override }) => {
  const { engine, runT3, store } = setup();
  const result = engine.startCampaign({ projectId: project.id, recipeId: 'entrega-completa', goal: 'Auditar',
    stageOverrides: [override] });
  await expect(result).rejects.toThrow(message);
  expect((await result.catch((error: Error) => error)).constructor.name).toBe('CampaignError');
  expect(runT3).not.toHaveBeenCalled();
  expect(store.save).not.toHaveBeenCalled();
  expect(engine.list().campaigns).toEqual([]);
});

it('mantém receitas padrão e congela a receita da campanha iniciada', async () => {
  const { engine } = setup();
  expect(() => engine.deleteRecipe('entrega-completa')).toThrow(/não podem ser apagadas/);
  expect(() => engine.saveRecipe(BUILTIN_RECIPES[0])).toThrow(/não podem ser substituídas/);
  const draft = { ...BUILTIN_RECIPES[0], id: 'minha-receita', builtIn: false };
  engine.saveRecipe(draft);
  await engine.startCampaign({ projectId: project.id, recipeId: draft.id, goal: 'Auditar' });
  engine.deleteRecipe(draft.id);
  expect(engine.list().campaigns[0].stages).toEqual(draft.stages);
});

it('publica o erro do motor e não reentra no hook ao pedir refresh', async () => {
  const { start, campaign, engine, fetchDetail, runT3, refresh } = setup();
  await start('auditoria-leitura');
  time += 1000;
  shell = { ...shell, threads: [thread('t1')] };
  fetchDetail.mockRejectedValueOnce(new Error('Falha simulada'));
  const onShell = vi.fn(async (next: T3Shell) => {
    await poller.refresh(true);
    await engine.onShellUpdate(next);
    throw new Error('Falha fora de uma campanha');
  });
  const poller = createPoller({
    onShell, getCampaigns: () => engine.list().campaigns, now: () => new Date(time),
    readRuntime: () => ({ origin: 'http://localhost', environmentId: null }),
    getToken: async () => ({ token: 'dublê', expiresAt: stamp(), sessionId: 'sessão' }), reissueToken: async () => null,
    fetchShell: async () => ({ ok: true, data: shell }), fetchThreadDetail: fetchDetail,
    loadConfig: () => ({ rootFolder: '', hidden: [], slots: {}, factions: {} }), saveConfig: () => {},
  });
  await poller.tick();
  expect(campaign()).toMatchObject({ status: 'pausada_erro', lastError: expect.stringContaining('Não foi possível') });
  expect(poller.getWorld().campaigns).toEqual([campaign()]);
  expect(poller.getWorld().t3.status).toBe('ok');
  expect(onShell).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledOnce();
  expect(runT3).toHaveBeenCalledOnce();
  time += 3000;
  await poller.tick();
  expect(onShell).toHaveBeenCalledTimes(2);
});

it('interpreta o último veredito reconhecido e gera referências Git seguras', () => {
  expect(parseReviewVerdict('veredito: aprovado\nVeReDiTo: reprovado')).toBe('ajustes');
  expect(parseReviewVerdict('VEREDITO: APROVADO_NAO')).toBe('incerto');
  for (const [title, id] of [['Filtro Data', 'a1b2'], ['😃', '..'], ['../-\r\nÁ/' + 'Z'.repeat(200), '-HEAD']]) {
    expect(safeGitRef(makeBranchName(title, id))).toBe(true);
  }
  expect(makeBranchName('Filtro Data', 'a1b2')).toBe('esquadrao/filtro-data-a1b2');
});

it('não interpreta novamente marcadores trazidos pelo usuário', () => {
  const c = {
    goal: '{{ramo}}', branch: 'outro', stages: [{ promptTemplate: '{{objetivo}} → {{ramo}}' }], runs: [],
  } as unknown as CampaignRun;
  expect(renderStagePrompt(c, 0)).toBe('{{ramo}} → outro');
});

it.each([
  ['**VEREDITO:** APROVADO', 'aprovado'], ['`VEREDITO: APROVADO`', 'aprovado'], ['_VEREDITO: REPROVADO_', 'ajustes'],
  ['**VEREDITO: AJUSTES NECESSÁRIOS**', 'ajustes'], ['VEREDITO: ajustes necessarios', 'ajustes'],
  ['VEREDITO: AJUSTES_NECESSARIOS', 'ajustes'], ['Achados.\n\n**Veredito:** Aprovado\n', 'aprovado'],
  ['{"verdict": "approve"}', 'aprovado'], ['{"verdict":"changes_requested","notes":"x"}', 'ajustes'],
  ['Tudo certo.\n```json\n{"verdict": "approve"}\n```', 'aprovado'], ['Resumo longo.\n{"verdict": "changes_requested"}', 'ajustes'],
  ['{"verdict": "talvez"}', 'incerto'], ['{"outro": true}', 'incerto'], ['Sem veredito.', 'incerto'],
] as const)('H9: interpreta o veredito de %j como %s', (text, expected) => {
  expect(parseReviewVerdict(text)).toBe(expected);
});

it('H9: a revisão com veredito em Markdown ou JSON conduz a campanha', async () => {
  const { reachReview, finish, campaign, runT3 } = setup();
  await reachReview();
  await finish('t2', 'Tudo certo.\n**VEREDITO:** APROVADO');
  expect(campaign()).toMatchObject({ status: 'aguardando_entrega', reviewRound: 0 });
  expect(campaign().runs[1].verdict).toBe('aprovado');

  const second = setup();
  await second.reachReview();
  await second.finish('t2', '{"verdict": "changes_requested"}');
  expect(second.campaign()).toMatchObject({ status: 'rodando', reviewRound: 1, currentStageIndex: 0 });
  expect(second.runT3).toHaveBeenLastCalledWith(['thread', 'send', 't1', '-', '--json'], expect.stringContaining('Corrija os problemas'));
  expect(runT3).toHaveBeenCalledTimes(2);
});

it('C1: com rodadas esgotadas e ajustes pendentes, só o comandante libera a entrega', async () => {
  const { reachReview, finish, engine, campaign, runT3 } = setup();
  const c = await reachReview();
  for (const reviewer of ['t2', 't3']) {
    await finish(reviewer, '**VEREDITO:** AJUSTES NECESSÁRIOS');
    await finish('t1');
  }
  await finish('t4', 'VEREDITO: AJUSTES_NECESSARIOS');
  expect(campaign().status).toBe('aguardando_aprovacao');
  expect(campaign().status).not.toBe('aguardando_entrega');
  const calls = runT3.mock.calls.length;
  await engine.onShellUpdate(shell);
  expect(runT3).toHaveBeenCalledTimes(calls);
  expect(campaign().status).toBe('aguardando_aprovacao');
  await engine.advanceCampaign(c.id);
  expect(campaign().status).toBe('aguardando_entrega');
  expect(campaign().lastError).toBeNull();
});

it('C4: falha transitória ao ler a resposta mantém a etapa e tenta de novo no próximo ciclo', async () => {
  const { engine, campaign, runT3, fetchDetail } = setup();
  const c = await engine.startCampaign({ projectId: project.id, recipeId: 'caca-bug', title: 'Ação', goal: 'Corrigir' });
  fetchDetail.mockResolvedValueOnce({ ok: false, failure: 'offline', message: '' });
  time += 1000;
  shell = { ...shell, threads: [thread('t1', { branch: c.branch, worktreePath })] };
  await engine.onShellUpdate(shell);
  expect(campaign()).toMatchObject({ status: 'rodando', currentStageIndex: 0, lastError: null,
    pendingFinalize: { stageIndex: 0, threadId: 't1', completedAt: stamp() } });
  expect(campaign().runs[0].status).toBe('rodando');
  await engine.onShellUpdate(shell);
  expect(campaign()).toMatchObject({ currentStageIndex: 1, pendingFinalize: null, worktreePath });
  expect(runT3.mock.calls.filter(([args]) => args[1] === 'start')).toHaveLength(2);
});

it.each([
  ['offline', 'ok:false', (fetchDetail: ReturnType<typeof setup>['fetchDetail']) =>
    fetchDetail.mockResolvedValue({ ok: false, failure: 'offline', message: '' })],
  ['other', 'ok:false', (fetchDetail: ReturnType<typeof setup>['fetchDetail']) =>
    fetchDetail.mockResolvedValue({ ok: false, failure: 'other', message: '' })],
  ['exceção', 'rejeição', (fetchDetail: ReturnType<typeof setup>['fetchDetail']) =>
    fetchDetail.mockRejectedValue(new Error('Falha simulada'))],
])('C4: leitura que continua falhando (%s) pausa a campanha e "Tentar de novo" reaproveita conversa e worktree', async (_name, _kind, breakFetch) => {
  const { engine, campaign, runT3, fetchDetail } = setup();
  const c = await engine.startCampaign({ projectId: project.id, recipeId: 'caca-bug', title: 'Ação', goal: 'Corrigir' });
  breakFetch(fetchDetail);
  time += 1000;
  shell = { ...shell, threads: [thread('t1', { branch: c.branch, worktreePath })] };
  for (let cycle = 0; cycle < 3 && campaign().status === 'rodando'; cycle++) await engine.onShellUpdate(shell);
  expect(campaign()).toMatchObject({ status: 'pausada_erro', currentStageIndex: 0, branch: c.branch, worktreePath,
    pendingFinalize: { stageIndex: 0, threadId: 't1', completedAt: stamp() } });
  expect(runT3).toHaveBeenCalledTimes(1);

  fetchDetail.mockReset().mockResolvedValue({ ok: true, data: projection('Implementação pronta') });
  await engine.retryCampaign(c.id);
  expect(campaign().runs[0]).toMatchObject({ threadId: 't1', status: 'concluida', outputSummary: 'Implementação pronta' });
  expect(campaign()).toMatchObject({ status: 'rodando', currentStageIndex: 1, branch: c.branch, worktreePath, pendingFinalize: null });
  const starts = runT3.mock.calls.filter(([args]) => args[1] === 'start');
  expect(starts).toHaveLength(2);
  expect(starts[1][0]).not.toContain('--worktree');
  expect(starts[1][0]).not.toContain('--branch');
});

it('C4: uma falha na releitura mantém a etapa pausada sem criar outra conversa', async () => {
  const { engine, campaign, runT3, fetchDetail } = setup();
  const c = await engine.startCampaign({ projectId: project.id, recipeId: 'auditoria-leitura', title: 'Ação', goal: 'Auditar' });
  fetchDetail.mockResolvedValue({ ok: false, failure: 'offline', message: '' });
  time += 1000;
  shell = { ...shell, threads: [thread('t1')] };
  for (let cycle = 0; cycle < 3; cycle++) await engine.onShellUpdate(shell);
  expect(campaign().status).toBe('pausada_erro');
  await engine.retryCampaign(c.id);
  expect(campaign()).toMatchObject({ status: 'pausada_erro', lastError: expect.stringContaining('Tentar de novo'),
    pendingFinalize: { threadId: 't1' } });
  expect(runT3).toHaveBeenCalledTimes(1);
});

it('C4: conversa inexistente ao reler descarta a leitura pendente e a nova tentativa recria a etapa', async () => {
  const { engine, campaign, runT3, fetchDetail } = setup();
  const c = await engine.startCampaign({ projectId: project.id, recipeId: 'auditoria-leitura', title: 'Ação', goal: 'Auditar' });
  fetchDetail.mockResolvedValueOnce({ ok: false, failure: 'not_found', message: '' });
  time += 1000;
  shell = { ...shell, threads: [thread('t1')] };
  await engine.onShellUpdate(shell);
  expect(campaign()).toMatchObject({ status: 'pausada_erro', lastError: 'A conversa da etapa não existe mais no T3 Code.', pendingFinalize: null });
  await engine.retryCampaign(c.id);
  expect(campaign().runs[0].threadId).toBe('t2');
  expect(runT3).toHaveBeenCalledTimes(2);
});

it('M6: grava a campanha antes de chamar o T3 Code, na abertura e no envio', async () => {
  const { engine, start, finish, runT3 } = setup();
  let opening: CampaignRun | undefined;
  runT3.mockImplementationOnce(async () => {
    opening = engine.list().campaigns[0];
    return { code: 0, stdout: JSON.stringify({ threadId: 't1' }), stderr: '' };
  });
  await start();
  expect(opening).toMatchObject({ status: 'rodando' });
  expect(opening!.runs[0]).toMatchObject({ threadId: null, startedAt: stamp() });
  await finish('t1');
  let sending: CampaignRun | undefined;
  runT3.mockImplementationOnce(async () => {
    sending = engine.list().campaigns[0];
    return { code: 0, stdout: '{}', stderr: '' };
  });
  await engine.reviseCampaign(opening!.id, 'Revise o plano.');
  expect(sending).toMatchObject({ status: 'rodando', pendingMessage: { stageIndex: 0, text: 'Revise o plano.' } });
  expect(engine.list().campaigns[0].pendingMessage).toBeFalsy();
});

it('M6: após uma queda no meio do envio ou da abertura, a campanha pausa e "Tentar de novo" retoma', async () => {
  const { engine, start, finish, store, runT3, campaign } = setup();
  let opening: CampaignRun | undefined;
  runT3.mockImplementationOnce(async () => {
    opening = engine.list().campaigns[0];
    return { code: 0, stdout: JSON.stringify({ threadId: 't1' }), stderr: '' };
  });
  await start();
  // Simula o servidor reiniciando com a abertura gravada, mas sem conversa confirmada.
  store.save({ recipes: BUILTIN_RECIPES, campaigns: [opening!] });
  await engine.onShellUpdate(shell);
  expect(campaign()).toMatchObject({ status: 'pausada_erro', lastError: expect.stringContaining('abertura desta etapa') });
  await engine.retryCampaign(opening!.id);
  const reopened = campaign().runs[0].threadId!;
  expect(reopened).toBeTruthy();
  expect(campaign().status).toBe('rodando');

  await finish(reopened, 'Pesquisa');
  let sending: CampaignRun | undefined;
  runT3.mockImplementationOnce(async () => {
    sending = engine.list().campaigns[0];
    return { code: 0, stdout: '{}', stderr: '' };
  });
  const current = campaign();
  await engine.reviseCampaign(current.id, 'Mais detalhes.');
  store.save({ recipes: BUILTIN_RECIPES, campaigns: [sending!] });
  await engine.onShellUpdate(shell);
  expect(campaign()).toMatchObject({ status: 'pausada_erro', pendingMessage: { text: 'Mais detalhes.' },
    lastError: expect.stringContaining('envio da mensagem') });
  const sendsBefore = runT3.mock.calls.filter(([args]) => args[1] === 'send').length;
  await engine.retryCampaign(current.id);
  expect(runT3.mock.calls.filter(([args]) => args[1] === 'send')).toHaveLength(sendsBefore + 1);
  expect(campaign().status).toBe('rodando');
});

it('H6: conversa que falhou sem data de conclusão encerra a etapa, mas ignora falha antiga', async () => {
  const { engine, start, campaign } = setup();
  const c = await start();
  const failed = (patch: Partial<T3Thread>) => ({ ...shell, threads: [thread('t1', { status: 'failed', latestRunCompletedAt: null, ...patch })] });
  await engine.onShellUpdate(failed({ updatedAt: stamp() }));
  expect(campaign().status).toBe('rodando');
  time += 1000;
  await engine.onShellUpdate(failed({ updatedAt: new Date(time - 5000).toISOString() }));
  expect(campaign().status).toBe('rodando');
  await engine.onShellUpdate(failed({ updatedAt: stamp() }));
  expect(campaign()).toMatchObject({ status: 'pausada_erro', lastError: expect.stringContaining('falhou') });
  expect(campaign().runs[0].status).toBe('falhou');
  expect(c.id).toBe(campaign().id);
});

it.each([
  ['concluída', 'completed', 'Pesquisa', 'rodando'],
  ['falha', 'failed', undefined, 'pausada_erro'],
  ['ainda rodando', 'running', undefined, 'rodando'],
])('H6: conversa fora de shell.threads é lida pelo detalhe (%s)', async (_name, status, text, expected) => {
  const { engine, start, campaign, fetchDetail, runT3 } = setup();
  await start('auditoria-leitura');
  time += 1000;
  fetchDetail.mockResolvedValueOnce({ ok: true, data: { ...projection(text ?? 'x'), thread: { status, latestRunCompletedAt: stamp() } } });
  await engine.onShellUpdate({ ...shell, threads: [] });
  expect(fetchDetail).toHaveBeenCalledExactlyOnceWith('t1');
  expect(campaign().status).toBe(expected);
  if (status === 'completed') {
    expect(campaign()).toMatchObject({ currentStageIndex: 1 });
    expect(campaign().runs[0]).toMatchObject({ status: 'concluida', outputSummary: 'Pesquisa' });
    expect(runT3).toHaveBeenCalledTimes(2);
  }
  if (status === 'failed') expect(campaign().runs[0].status).toBe('falhou');
});

it('H6: conversa que sumiu e não existe mais falha com mensagem clara; falha transitória só espera', async () => {
  const { engine, start, campaign, fetchDetail } = setup();
  const c = await start();
  time += 1000;
  fetchDetail.mockResolvedValueOnce({ ok: false, failure: 'offline', message: '' });
  await engine.onShellUpdate({ ...shell, threads: [] });
  expect(campaign().status).toBe('rodando');
  fetchDetail.mockResolvedValueOnce({ ok: false, failure: 'not_found', message: '' });
  await engine.onShellUpdate({ ...shell, threads: [] });
  expect(campaign()).toMatchObject({ status: 'pausada_erro', lastError: 'A conversa da etapa não existe mais no T3 Code.' });
  expect(c.id).toBe(campaign().id);
});

it('M4: o resumo da etapa combina o plano do último turno, a última resposta e, na falta dela, as mensagens', async () => {
  const { engine, start, campaign, fetchDetail } = setup();
  const c = await start();
  const base = { subagents: [], providerTurns: [] };
  time += 1000;
  fetchDetail.mockResolvedValueOnce({ ok: true, data: { ...base, messages: [], turnItems: [
    { id: 'p0', ordinal: 1, type: 'proposed_plan', status: 'completed', text: 'Plano antigo' },
    { id: 'u', ordinal: 2, type: 'user_message', status: 'completed', text: 'Ajuste' },
    { id: 'p1', ordinal: 4, type: 'proposed_plan', status: 'completed', text: 'Passo 1\nPasso 2' },
    { id: 'a', ordinal: 5, type: 'assistant_message', status: 'completed', text: 'Aguardo a sua aprovação.' },
  ] } });
  shell = { ...shell, threads: [thread('t1')] };
  await engine.onShellUpdate(shell);
  expect(campaign().runs[0].outputSummary).toBe('Plano proposto:\nPasso 1\nPasso 2\n\nAguardo a sua aprovação.');
  expect(campaign().runs[0].outputSummary).not.toContain('antigo');

  await engine.reviseCampaign(c.id, 'Detalhe mais.');
  time += 1000;
  fetchDetail.mockResolvedValueOnce({ ok: true, data: { ...base, turnItems: [], messages: [
    { role: 'user', text: 'Detalhe mais.', createdAt: stamp() }, { role: 'assistant', text: 'Resposta das mensagens', createdAt: stamp() },
  ] } });
  shell = { ...shell, threads: [thread('t1')] };
  await engine.onShellUpdate(shell);
  expect(campaign().runs[0].outputSummary).toBe('Resposta das mensagens');
});

it.each([
  ['recusa o comando', (sendCommand: ReturnType<typeof setup>['sendCommand']) => sendCommand.mockResolvedValueOnce({ ok: false })],
  ['T3 Code fora do ar', (sendCommand: ReturnType<typeof setup>['sendCommand']) => sendCommand.mockRejectedValueOnce(new Error('offline'))],
])('M5: cancela a campanha mesmo quando o T3 Code %s, com aviso e etapa encerrada', async (_name, breakStop) => {
  const { engine, start, campaign, sendCommand } = setup();
  const c = await start();
  breakStop(sendCommand);
  await engine.cancelCampaign(c.id);
  expect(sendCommand).toHaveBeenCalledOnce();
  expect(campaign()).toMatchObject({ status: 'cancelada', lastError: expect.stringContaining('não confirmou a interrupção'),
    pendingMessage: null, pendingFinalize: null });
  expect(campaign().runs[0].status).toBe('falhou');
});

it('M5: cancelar com confirmação do T3 Code limpa o erro e uma campanha pausada também pode ser cancelada', async () => {
  const { engine, start, campaign, runT3 } = setup();
  const c = await start();
  runT3.mockResolvedValueOnce({ code: 1, stdout: '', stderr: '' });
  await engine.cancelCampaign(c.id);
  expect(campaign()).toMatchObject({ status: 'cancelada', lastError: null });
  const second = setup();
  const paused = await second.start();
  second.runT3.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'Falha' });
  await second.finish('t1');
  await second.engine.reviseCampaign(paused.id, 'Revise.');
  expect(second.campaign().status).toBe('pausada_erro');
  await second.engine.cancelCampaign(paused.id);
  expect(second.campaign()).toMatchObject({ status: 'cancelada', pendingMessage: null });
});

it('H7: fechar a entrega conclui (mesclada) ou cancela (descartada) a campanha em aguardando_entrega', async () => {
  const merged = setup();
  const c = await merged.reachReview();
  await merged.finish('t2', 'VEREDITO: APROVADO');
  expect(merged.campaign().status).toBe('aguardando_entrega');
  expect(merged.engine.markDeliverySettled({ threadId: 'outra' }, 'merged')).toBe(0);
  expect(merged.engine.markDeliverySettled({ branch: 'outro-ramo' }, 'merged')).toBe(0);
  expect(merged.engine.markDeliverySettled({}, 'merged')).toBe(0);
  expect(merged.campaign().status).toBe('aguardando_entrega');
  time += 1000;
  expect(merged.engine.markDeliverySettled({ threadId: 't1', branch: null }, 'merged')).toBe(1);
  expect(merged.campaign()).toMatchObject({ status: 'concluida', lastError: null, updatedAt: stamp() });
  expect(merged.engine.markDeliverySettled({ threadId: 't1' }, 'discarded')).toBe(0);
  expect(merged.campaign().status).toBe('concluida');
  expect(c.id).toBe(merged.campaign().id);

  const discarded = setup();
  const d = await discarded.reachReview();
  await discarded.finish('t2', 'VEREDITO: APROVADO');
  expect(discarded.engine.markDeliverySettled({ branch: d.branch }, 'discarded')).toBe(1);
  expect(discarded.campaign().status).toBe('cancelada');
});

it('M16: o título da campanha é sempre aparado', async () => {
  const { engine } = setup();
  const titled = await engine.startCampaign({ projectId: project.id, recipeId: 'auditoria-leitura', title: '  Meu título  ', goal: 'Auditar' });
  expect(titled.title).toBe('Meu título');
  const untitled = await engine.startCampaign({ projectId: project.id, recipeId: 'auditoria-leitura', title: '   ', goal: '  Primeira linha  \nSegunda' });
  expect(untitled.title).toBe('Primeira linha');
});

// ---- Y13: handoff com diff real, veredito estruturado (--output-schema) e fallback ----

const tempDirs: string[] = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-y13-'));
  tempDirs.push(dir);
  return dir;
};
afterAll(() => { for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true }); });

const fakeGit = (diff = ' src/a.ts | 2 +-\n 1 file changed\n', status = ' M src/b.ts\n') =>
  vi.fn<RunGit>(async (_cwd, args) => ({ code: 0, stdout: args[0] === 'diff' ? diff : status, stderr: '' }));
const startReview = async (ctx: ReturnType<typeof setup>, worktreeBase?: string) => {
  const c = await ctx.engine.startCampaign({ projectId: project.id, recipeId: 'caca-bug', title: 'Ação', goal: 'Corrigir', worktreeBase });
  await ctx.finish('t1', 'Implementação pronta', { branch: c.branch, worktreePath });
  return c;
};

it('Y13: injeta o resumo real do diff no prompt do revisor, com a base da campanha', async () => {
  const runGit = fakeGit();
  const ctx = setup({ runGit });
  await startReview(ctx, 'main');
  expect(runGit.mock.calls).toEqual([[worktreePath, ['diff', '--stat', '--no-color', 'main..HEAD', '--']], [worktreePath, ['status', '--short']]]);
  const [args, prompt] = ctx.runT3.mock.calls[1];
  expect(args).not.toContain('--worktree');
  expect(prompt).toContain('git diff --stat main..HEAD');
  expect(prompt).toContain(' src/a.ts | 2 +-');
  expect(prompt).toContain('M src/b.ts');
  expect(prompt).not.toContain('{{diff_resumo}}');
});

it('Y13: sem base útil (HEAD), o diff usa git status --short e git diff --stat HEAD', async () => {
  const runGit = fakeGit();
  const ctx = setup({ runGit });
  await startReview(ctx);
  // O rev-parse do projeto não devolveu um commit: sem ponto de partida, cai no diff contra HEAD.
  expect(runGit.mock.calls).toEqual([[project.workspaceRoot, ['rev-parse', 'HEAD']], [worktreePath, ['status', '--short']], [worktreePath, ['diff', '--stat', '--no-color', 'HEAD', '--']]]);
  expect(ctx.runT3.mock.calls[1][1]).toContain('git diff --stat HEAD');
  expect(await collectDiffSummary(runGit, worktreePath, '--upload-pack=x')).toContain('git diff --stat HEAD');
  expect(runGit.mock.calls.flat(2).some(value => typeof value === 'string' && value.includes('--upload-pack'))).toBe(false);
});

it('Y13: com a base HEAD, compara a partir do commit do projeto para incluir o que já foi commitado no worktree', async () => {
  const commit = 'c'.repeat(40);
  const runGit = vi.fn<RunGit>(async (_cwd, args) => ({ code: 0, stdout: args[0] === 'rev-parse' ? `${commit}\n` : args[0] === 'diff' ? ' src/a.ts | 2 +-\n' : ' M src/b.ts\n', stderr: '' }));
  expect(await collectDiffSummary(runGit, worktreePath, 'HEAD', 'C:/projeto')).toContain(`git diff --stat ${commit}...HEAD`);
  expect(runGit.mock.calls).toEqual([['C:/projeto', ['rev-parse', 'HEAD']], [worktreePath, ['diff', '--stat', '--no-color', `${commit}...HEAD`, '--']], [worktreePath, ['status', '--short']]]);
  // Base explícita não consulta o projeto; rev-parse ilegível cai no diff contra HEAD.
  runGit.mockClear();
  await collectDiffSummary(runGit, worktreePath, 'main', 'C:/projeto');
  expect(runGit.mock.calls.some(([cwd]) => cwd === 'C:/projeto')).toBe(false);
  expect(await collectDiffSummary(fakeGit(), worktreePath, undefined, 'C:/projeto')).toContain('git diff --stat HEAD');
});

it.each([
  ['o Git falha', (runGit: ReturnType<typeof fakeGit>) => runGit.mockResolvedValue({ code: 128, stdout: '', stderr: 'fatal' })],
  ['o Git lança erro', (runGit: ReturnType<typeof fakeGit>) => runGit.mockRejectedValue(new Error('git ausente'))],
])('Y13: quando %s, o revisor recebe um aviso curto e a etapa não cai', async (_name, breakGit) => {
  const runGit = fakeGit();
  breakGit(runGit);
  const ctx = setup({ runGit });
  await startReview(ctx, 'main');
  expect(ctx.runT3.mock.calls[1][1]).toContain('(não foi possível ler o diff)');
  expect(ctx.campaign()).toMatchObject({ status: 'rodando', currentStageIndex: 1, lastError: null });
  expect(ctx.campaign().runs[1].threadId).toBe('t2');
});

it('Y13: corta o resumo do diff em 6 KB sem partir caracteres e explica a falta de worktree', async () => {
  const big = `${' ação | 1 +\n'.repeat(2000)}`;
  const text = await collectDiffSummary(fakeGit(big), worktreePath, 'main');
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(DIFF_SUMMARY_LIMIT);
  expect(Buffer.byteLength(text)).toBeGreaterThan(DIFF_SUMMARY_LIMIT - 200);
  expect(text).toContain('cortado em 6 KB');
  expect(text).not.toContain('\uFFFD');
  const small = await collectDiffSummary(fakeGit('', ''), worktreePath, 'main');
  expect(small).toContain('(nenhuma)');
  expect(small).not.toContain('cortado');
  const runGit = fakeGit();
  expect(await collectDiffSummary(runGit, null, 'main')).toContain('não tem pasta isolada');
  expect(await collectDiffSummary(undefined, worktreePath, 'main')).toBe('(não foi possível ler o diff)');
  expect(runGit).not.toHaveBeenCalled();
  const c = { goal: 'x', branch: 'b', stages: [{ promptTemplate: 'Diff:\n{{diff_resumo}}' }], runs: [] } as unknown as CampaignRun;
  expect(renderStagePrompt(c, 0)).toBe('Diff:\n');
  expect(renderStagePrompt(c, 0, undefined, { diffSummary: '{{ramo}} no diff' })).toBe('Diff:\n{{ramo}} no diff');
});

it('Y13: só consulta o Git quando o prompt da etapa usa {{diff_resumo}}', async () => {
  const runGit = fakeGit();
  const ctx = setup({ runGit });
  const c = await ctx.start('caca-bug');
  await ctx.finish('t1', 'Pronto', { branch: c.branch, worktreePath });
  expect(runGit).toHaveBeenCalledTimes(3);
  const plain = setup({ runGit: fakeGit() });
  plain.engine.saveRecipe({ id: 'sem-diff', name: 'Sem diff', description: '', builtIn: false, stages: [
    { ...BUILTIN_RECIPES[1].stages[0], promptTemplate: '{{objetivo}}' },
    { ...BUILTIN_RECIPES[1].stages[1], worktreeMode: 'reuse_prev', promptTemplate: 'Revise {{objetivo}}', reviewLoop: { targetStageIndex: 0, maxRounds: 1 } },
  ] });
  const second = await plain.engine.startCampaign({ projectId: project.id, recipeId: 'sem-diff', title: 'Ação', goal: 'Meta' });
  await plain.finish('t1', 'Pronto', { branch: second.branch, worktreePath });
  expect(plain.runT3).toHaveBeenCalledTimes(2);
});

it('Y13: threadStartArgs acrescenta --output-schema depois das demais flags e só quando informado', () => {
  const base = { title: 'T', worktreeBase: 'HEAD', branchName: 'ramo', selection: { provider: 'pi', model: 'm', option: 'a=b' } };
  const plain = threadStartArgs('p', base);
  expect(plain).not.toContain('--output-schema');
  expect(threadStartArgs('p', { ...base, outputSchemaPath: '/abs/schema.json' })).toEqual([...plain, '--output-schema', '/abs/schema.json']);
});

it('Y13: a etapa com reviewLoop passa --output-schema (arquivo gerado em data/schemas) e as demais não', async () => {
  const dataDir = tempDir();
  const ctx = setup({ dataDir, runGit: fakeGit() });
  await startReview(ctx, 'main');
  const schemaFile = path.resolve(dataDir, 'schemas', 'review-verdict.json');
  const [implementerArgs] = ctx.runT3.mock.calls[0];
  const [reviewerArgs, reviewerPrompt] = ctx.runT3.mock.calls[1];
  expect(implementerArgs).not.toContain('--output-schema');
  expect(reviewerArgs.slice(-2)).toEqual(['--output-schema', schemaFile]);
  expect(path.isAbsolute(schemaFile)).toBe(true);
  expect(JSON.parse(fs.readFileSync(schemaFile, 'utf8'))).toMatchObject({ required: ['verdict', 'summary', 'findings'] });
  expect(reviewerPrompt).toContain('Responda somente com o JSON do veredito');
  expect(reviewerPrompt).not.toContain('Na última linha, escreva VEREDITO');
  expect(reviewerPrompt).not.toContain(schemaFile);
});

it('Y13: sem pasta de dados a revisão segue só com o veredito em texto', async () => {
  const ctx = setup({ runGit: fakeGit() });
  await startReview(ctx, 'main');
  const [args, prompt] = ctx.runT3.mock.calls[1];
  expect(args).not.toContain('--output-schema');
  expect(prompt).toContain('Na última linha, escreva VEREDITO: APROVADO ou VEREDITO: AJUSTES_NECESSARIOS.');
});

it.each([
  'error: unknown flag: --output-schema', 'Structured output is not supported for this provider', 'schema não suportado pelo provedor',
])('Y13: se o CLI recusar a flag (%s), repete uma vez sem o esquema e com o veredito em texto', async stderr => {
  const ctx = setup({ dataDir: tempDir(), runGit: fakeGit() });
  ctx.runT3.mockImplementation(async (args: string[]) => args.includes('--output-schema')
    ? { code: 2, stdout: '', stderr }
    : { code: 0, stdout: args[1] === 'start' ? JSON.stringify({ threadId: `t${ctx.runT3.mock.calls.length}` }) : '{}', stderr: '' });
  await startReview(ctx, 'main');
  const starts = ctx.runT3.mock.calls.filter(([args]) => args[1] === 'start');
  expect(starts).toHaveLength(3);
  const [rejected, retried] = [starts[1], starts[2]];
  expect(rejected[0]).toContain('--output-schema');
  expect(retried[0]).not.toContain('--output-schema');
  expect(retried[0]).toEqual(rejected[0].slice(0, -2));
  expect(retried[1]).toContain('Na última linha, escreva VEREDITO');
  expect(retried[1]).toContain(' src/a.ts | 2 +-');
  expect(ctx.campaign()).toMatchObject({ status: 'rodando', currentStageIndex: 1, lastError: null });
  expect(ctx.campaign().runs[1].threadId).toBe(`t${ctx.runT3.mock.calls.length}`);
  // O motor lembra a recusa e não tenta o esquema de novo na próxima abertura de revisão.
  await ctx.finish(ctx.campaign().runs[1].threadId!, 'Corrija.\nVEREDITO: AJUSTES_NECESSARIOS');
  await ctx.finish('t1', 'Código ajustado');
  const next = ctx.runT3.mock.calls.filter(([args]) => args[1] === 'start').at(-1)!;
  expect(next[0]).not.toContain('--output-schema');
  expect(ctx.runT3.mock.calls.filter(([args]) => args.includes('--output-schema'))).toHaveLength(1);
});

it.each(['Falha simulada de rede', 'Unsupported option for this provider: effort=max', 'Model not supported'])('Y13: outros erros do thread start (%s) não disparam o fallback e seguem o fluxo de erro', async stderr => {
  const ctx = setup({ dataDir: tempDir(), runGit: fakeGit() });
  const c = await ctx.engine.startCampaign({ projectId: project.id, recipeId: 'caca-bug', title: 'Ação', goal: 'Corrigir' });
  ctx.runT3.mockResolvedValueOnce({ code: 1, stdout: '', stderr });
  await ctx.finish('t1', 'Pronto', { branch: c.branch, worktreePath });
  expect(ctx.runT3).toHaveBeenCalledTimes(2);
  expect(ctx.runT3.mock.calls[1][0]).toContain('--output-schema');
  expect(ctx.campaign()).toMatchObject({ status: 'pausada_erro', lastError: expect.stringContaining('não aceitou a ação') });
});

const structured = {
  verdict: 'AJUSTES_NECESSARIOS', summary: 'Falta tratar o erro.',
  findings: [{ severity: 'alto', file: 'src/a.ts', detail: 'Sem tratamento de exceção.' }, { severity: 'baixo', file: 'src/b.ts', detail: 'Nome confuso.' }],
};

it('Y13: JSON citado na prosa não vence a linha VEREDITO escrita depois dele', () => {
  const text = 'O teste usa a fixture {"verdict": "APROVADO", "summary": "", "findings": []}, mas falta cobertura.\nVEREDITO: AJUSTES_NECESSARIOS';
  expect(parseStructuredReview(text)).toBeNull();
  expect(parseReviewVerdict(text)).toBe('ajustes');
  // JSON depois da linha textual continua valendo (o último sinal decide).
  expect(parseReviewVerdict('Rascunho: VEREDITO: APROVADO\n' + JSON.stringify(structured))).toBe('ajustes');
});

it('Y13: uma chave aberta sem par na prosa não esconde o JSON do veredito que vem depois', () => {
  expect(parseStructuredReview('Trecho: if (ok) { return\n' + JSON.stringify(structured))?.verdict).toBe('ajustes');
});

it('Y13: a recusa do esquema vale só para o projeto e provedor em que aconteceu', async () => {
  const ctx = setup({ dataDir: tempDir(), runGit: fakeGit() });
  let reject = true;
  ctx.runT3.mockImplementation(async (args: string[]) => args.includes('--output-schema') && reject
    ? { code: 2, stdout: '', stderr: 'error: unknown flag: --output-schema' }
    : { code: 0, stdout: args[1] === 'start' ? JSON.stringify({ threadId: `t${ctx.runT3.mock.calls.length}` }) : '{}', stderr: '' });
  await startReview(ctx, 'main');
  expect(ctx.runT3.mock.calls.filter(([args]) => args.includes('--output-schema'))).toHaveLength(1);
  reject = false;
  shell = { ...shell, projects: [...shell.projects, { ...project, id: 'outro', workspaceRoot: 'C:/outro' }] };
  const other = await ctx.engine.startCampaign({ projectId: 'outro', recipeId: 'caca-bug', title: 'Outro', goal: 'Corrigir' });
  const firstThread = other.runs[0].threadId!;
  await ctx.finish(firstThread, 'Pronto', { branch: other.branch, worktreePath: 'C:/outro-wt', projectId: 'outro' });
  expect(ctx.runT3.mock.calls.at(-1)![0]).toContain('--output-schema');
});

it('Y13: lê o veredito JSON estruturado puro, em bloco ```json e com texto em volta', () => {
  const json = JSON.stringify(structured);
  const review = parseStructuredReview(json);
  expect(review).toEqual({ verdict: 'ajustes', summary: 'Falta tratar o erro.', findings: [
    { severity: 'alto', file: 'src/a.ts', detail: 'Sem tratamento de exceção.' }, { severity: 'baixo', file: 'src/b.ts', detail: 'Nome confuso.' }] });
  for (const text of [json, `\`\`\`json\n${json}\n\`\`\``, `Segue a revisão:\n\`\`\`json\n${JSON.stringify(structured, null, 2)}\n\`\`\`\nFim.`,
    `Achados abaixo.\n${json}`, `{"nota":{"x":1}} ${json}`]) {
    expect(parseReviewVerdict(text)).toBe('ajustes');
    expect(parseStructuredReview(text)?.findings).toHaveLength(2);
  }
  expect(parseReviewVerdict(JSON.stringify({ verdict: 'APROVADO', summary: 'Ok.', findings: [] }))).toBe('aprovado');
  expect(parseStructuredReview('{"verdict":"aprovado","findings":[{"detail":"x","severity":"urgente"},{"file":"y"},7]}')).toEqual({
    verdict: 'aprovado', summary: '', findings: [{ severity: 'medio', file: '', detail: 'x' }] });
  expect(formatStructuredReview(review!)).toBe('Veredito: AJUSTES_NECESSARIOS\n\nFalta tratar o erro.\n\nAchados:\n'
    + '- [alto] src/a.ts: Sem tratamento de exceção.\n- [baixo] src/b.ts: Nome confuso.');
});

it('Y13: JSON inválido ou sem veredito reconhecido cai no veredito em texto tolerante', () => {
  expect(parseStructuredReview('{"verdict": "APROVADO", "findings": [')).toBeNull();
  expect(parseReviewVerdict('{"verdict": "APROVADO", "findings": [\nVEREDITO: AJUSTES_NECESSARIOS')).toBe('ajustes');
  expect(parseReviewVerdict('{"verdict": "APROVADO", "findings": [')).toBe('incerto');
  expect(parseReviewVerdict('```json\n{"verdict": "TALVEZ", "summary": "x", "findings": []}\n```\nVEREDITO: APROVADO')).toBe('aprovado');
  expect(parseReviewVerdict('{"summary": "sem veredito"}')).toBe('incerto');
  expect(parseReviewVerdict('[1, 2]')).toBe('incerto');
});

it('Y13: o veredito estruturado conduz a campanha e manda os achados legíveis ao implementador', async () => {
  const ctx = setup({ dataDir: tempDir(), runGit: fakeGit() });
  await startReview(ctx, 'main');
  await ctx.finish('t2', JSON.stringify(structured));
  expect(ctx.campaign()).toMatchObject({ status: 'rodando', reviewRound: 1, currentStageIndex: 0 });
  expect(ctx.campaign().runs[1]).toMatchObject({ verdict: 'ajustes', outputSummary: expect.stringContaining('[alto] src/a.ts: Sem tratamento de exceção.') });
  const [args, text] = ctx.runT3.mock.calls.at(-1)!;
  expect(args).toEqual(['thread', 'send', 't1', '-', '--json']);
  expect(text).toContain('Achados:\nVeredito: AJUSTES_NECESSARIOS');
  expect(text).toContain('- [baixo] src/b.ts: Nome confuso.');
  await ctx.finish('t1', 'Código ajustado');
  await ctx.finish('t3', JSON.stringify({ verdict: 'APROVADO', summary: 'Tudo certo.', findings: [] }));
  expect(ctx.campaign()).toMatchObject({ status: 'aguardando_entrega' });
  expect(ctx.campaign().runs[1]).toMatchObject({ verdict: 'aprovado', outputSummary: 'Veredito: APROVADO\n\nTudo certo.' });
});

it.each(['pr-pronto', 'refatoracao-segura'])('Y13: a receita %s pode ser copiada como personalizada e iniciada', async id => {
  const ctx = setup({ runGit: fakeGit() });
  const recipe = BUILTIN_RECIPES.find(item => item.id === id)!;
  expect(() => ctx.engine.saveRecipe({ ...recipe, id: `${id}-copia`, builtIn: false })).not.toThrow();
  const c = await ctx.engine.startCampaign({ projectId: project.id, recipeId: id, title: 'Ação', goal: 'Meta' });
  expect(c.runs).toHaveLength(3);
  expect(ctx.runT3.mock.calls[0][1]).toContain('Meta');
});
