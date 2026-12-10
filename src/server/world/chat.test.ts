import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import shell from '../../../docs/fixtures/shell.sample.json';
import chat from '../../../docs/fixtures/thread-chat.sample.json';
import detail from '../../../docs/fixtures/thread-detail.sample.json';
import question from '../../../docs/fixtures/thread-question.sample.json';
import type { T3Projection, T3Shell, T3TurnItem } from '../t3/api';
import { buildChat, extractChangedFiles, extractSubagents, extractTodos, manaOf, parseThreadHistory, pendingQuestions, rootThreadId } from './chat';

const questionTurns = (question.projection as T3Projection).turnItems;
const chatTurns = (chat.projection as T3Projection).turnItems;
const detailTurns = (detail.projection as T3Projection).turnItems;

it('renders the open question fixture with its options and no duplicate tool row', () => {
  const items = buildChat(questionTurns).items;
  expect(items.filter(item => item.kind !== 'pensamento')).toMatchObject([
    { kind: 'voce', running: false },
    { kind: 'ferramenta', text: 'Rodando comando: Preparing workspace', running: false },
    { kind: 'pergunta', text: 'Qual cor?', running: true },
  ]);
  expect(pendingQuestions(questionTurns)).toEqual([{
    id: 'Qual cor?', header: 'Cor', question: 'Qual cor?', multi: false,
    options: [
      { label: 'Azul', value: 'Azul', description: 'Escolher a cor azul' },
      { label: 'Verde', value: 'Verde', description: 'Escolher a cor verde' },
    ],
  }]);
});

it('renders the completed chat fixture with its answer, failed tool and interruption', () => {
  const items = buildChat(chatTurns).items;
  expect(items).toHaveLength(22);
  expect(items.filter(item => item.kind === 'pensamento')).toHaveLength(7);
  const kinds = items.map(item => item.kind);
  expect(kinds.filter(kind => kind === 'voce')).toHaveLength(4);
  expect(kinds.filter(kind => kind === 'ferramenta')).toHaveLength(5);
  expect(kinds.filter(kind => kind === 'ia')).toHaveLength(4);
  expect(kinds.filter(kind => kind === 'aviso')).toHaveLength(1);
  expect(items.filter(item => item.kind === 'pergunta')).toMatchObject([{ text: 'Qual cor?\nResposta: Azul' }]);
  expect(items).toContainEqual(expect.objectContaining({ kind: 'ferramenta', text: 'Rodando comando: Start-Sleep -Seconds 180 (falhou)', failed: true, toolActivity: 'comando' }));
  expect(items.at(-1)).toMatchObject({ kind: 'aviso', text: 'Interrompido.' });
  expect(items.some(item => item.running)).toBe(false);
  expect(pendingQuestions(chatTurns)).toEqual([]);
});

it('renders 30 detail items with only the final test command still running', () => {
  const items = buildChat(detailTurns).items;
  expect(items).toHaveLength(30);
  expect(items.filter(item => item.kind === 'pensamento')).toHaveLength(9);
  expect(items.filter(item => item.kind === 'ia')).toHaveLength(3);
  expect(items.filter(item => item.kind === 'ferramenta')).toHaveLength(18);
  expect(items.filter(item => item.running)).toEqual([items.at(-1)]);
  expect(items.at(-1)).toMatchObject({ kind: 'ferramenta', text: 'Testando: npm run test -- login' });
});

it('resolves a child, its root, and an unknown id from the shell fixture', () => {
  const { threads } = shell as T3Shell;
  const root = '00000000-0000-4000-8000-000000000001';
  expect(rootThreadId('thread:subagent:abc0000000000001', threads)).toBe(root);
  expect(rootThreadId(root, threads)).toBe(root);
  expect(rootThreadId('unknown', threads)).toBe('unknown');
});

const turn = (type: string, ordinal: number, extras: object = {}): T3TurnItem => ({
  id: `item-${ordinal}`, type, ordinal, status: 'running', ...extras,
});

it('supports free-text questions without options', () => {
  const turns = [turn('user_input_request', 1, { questions: [{ id: 'ask', question: 'Qual nome?' }] })];
  expect(pendingQuestions(turns)).toEqual([{ id: 'ask', question: 'Qual nome?', header: '', multi: false, options: [] }]);
});

it('uses the declared root even when the immediate parent is absent', () => {
  const [base] = (shell as T3Shell).threads;
  expect(rootThreadId('child', [{ ...base, id: 'child', lineage: {
    ...base.lineage, parentThreadId: 'missing', rootThreadId: 'root',
  } }])).toBe('root');
});

it('renders readable plans and only nonblank reasoning', () => {
  const turns = [turn('proposed_plan', 1, { items: [{ title: 'Revisar' }, null, { step: 'Testar' }] }),
    turn('proposed_plan', 2, { todos: false, content: 'Novo plano' }), turn('proposed_plan', 3, { steps: [false] }),
    turn('reasoning', 4, { text: '   ' }), turn('reasoning', 5, { text: 'Comparando opções' })];
  expect(buildChat(turns).items).toEqual([
    { id: 'item-1', kind: 'plano', text: 'Revisar\nTestar', running: false },
    { id: 'item-2', kind: 'plano', text: 'Novo plano', running: false },
    { id: 'item-3', kind: 'plano', text: 'A IA propôs um plano para sua aprovação.', running: false },
    { id: 'item-5', kind: 'pensamento', text: 'Comparando opções', running: true },
  ]);
});

it.each(['items', 'todos', 'steps'])('reads the latest checklist via %s and skips malformed entries', key => {
  const list = [null, {}, { text: '' }, { content: 'Um', status: 'in-progress' },
    { title: 'Dois', done: true }, { step: 'Três', completed: true }, { text: 'Quatro', status: 'completed' }, 'Cinco'];
  const latest = turn('dynamic_tool', 3, { toolName: 'TodoWrite', input: { [key]: list } });
  const old = turn('todo_list', 1, { items: ['Antiga'] });
  expect(extractTodos([latest, old, turn('dynamic_tool', 4, { toolName: 'Read' })])).toEqual([
    { text: 'Um', done: false, active: true }, { text: 'Dois', done: true, active: false },
    { text: 'Três', done: true, active: false }, { text: 'Quatro', done: true, active: false }, { text: 'Cinco', done: false, active: false },
  ]);
  expect(extractTodos([old])).toEqual([{ text: 'Antiga', done: false, active: false }]);
  expect(extractTodos([old, turn('dynamic_tool', 5, { toolName: 'update_steps', input: { [key]: {} } })])).toEqual([]);
});

it('lists active subagents first and marks only known child threads as openable', () => {
  const [thread] = (shell as T3Shell).threads;
  const native = { id: 'native', origin: 'provider_native' as const, childThreadId: null,
    title: 'Nativo', model: null, status: 'completed', progress: null, startedAt: null };
  const owned = { ...native, id: 'owned', origin: 'app_owned' as const, childThreadId: thread.id, status: 'running', model: 'm', progress: 'Lendo' };
  const projection = { subagents: [native, owned, { ...native, id: 'missing', childThreadId: 'absent' }], providerTurns: [], messages: [], turnItems: [] };
  expect(extractSubagents(projection, [thread])).toMatchObject([
    { id: thread.id, canOpen: true, model: 'm', progress: 'Lendo' },
    { id: 'native', canOpen: false, model: '', progress: '' }, { id: 'absent', canOpen: false },
  ]);
  expect(projection.subagents[0]).toBe(native);
});

it('uses the highest ordinal with positive maxTokens without changing the projection', () => {
  const providerTurns = [
    { ordinal: 3, tokenUsage: { usedTokens: 23, maxTokens: 100 } }, { ordinal: 8 },
    { ordinal: 6, tokenUsage: { usedTokens: 0, maxTokens: 0 } }, { ordinal: 1, tokenUsage: { usedTokens: 10, maxTokens: 50 } },
  ];
  const projection = { providerTurns, turnItems: [], subagents: [], messages: [] };
  expect(manaOf(projection)).toEqual({ used: 23, max: 100 });
  expect(manaOf({ ...projection, providerTurns: providerTurns.slice(1, 3) })).toBeNull();
  expect(providerTurns.map(turn => turn.ordinal)).toEqual([3, 8, 6, 1]);
});

it('keeps only the latest 150 items, truncates long text, and marks streaming replies', () => {
  const turns: T3TurnItem[] = Array.from({ length: 151 }, (_, i) => ({
    id: `item-${i}`, ordinal: i, type: 'assistant_message', text: i === 150 ? 'a'.repeat(20001) : 'a', status: 'completed', streaming: i === 150,
  })).reverse();
  const items = buildChat(turns).items;
  expect(items).toHaveLength(150);
  expect(items[0].id).toBe('item-1');
  expect(items.at(-1)).toMatchObject({ id: 'item-150', running: true, text: 'a'.repeat(20000) });
  expect(turns[0].id).toBe('item-150');
});

const editTurn = (item: Partial<T3TurnItem> & { id: string }, ordinal = 1): T3TurnItem => ({ type: 'file_change', status: 'completed', ordinal, ...item });

it('conta file_change com fileName como arquivo alterado', () => {
  expect(extractChangedFiles([editTurn({ id: 'a', fileName: 'src/a.ts' })])).toEqual([{ path: 'src/a.ts', changes: 1 }]);
});

it('conta ferramenta de edição com file_path e ignora ferramenta de leitura', () => {
  const files = extractChangedFiles([
    editTurn({ id: 'e', type: 'dynamic_tool', toolName: 'Edit', input: { file_path: 'C:\\x\\a.ts' } }),
    editTurn({ id: 'r', type: 'dynamic_tool', toolName: 'Read', input: { file_path: 'C:\\x\\b.ts' } }, 2),
  ]);
  expect(files).toEqual([{ path: 'C:\\x\\a.ts', changes: 1 }]);
});

it('soma alterações do mesmo arquivo, ignora falhas e ordena do mais alterado', () => {
  const files = extractChangedFiles([
    editTurn({ id: '1', fileName: 'src/a.ts' }, 1),
    editTurn({ id: '2', fileName: 'src/b.ts' }, 2),
    editTurn({ id: '3', fileName: 'src/b.ts' }, 3),
    editTurn({ id: '4', fileName: 'src/c.ts', status: 'failed' }, 4),
  ]);
  expect(files).toEqual([{ path: 'src/b.ts', changes: 2 }, { path: 'src/a.ts', changes: 1 }]);
});

it('normaliza o caminho do Windows com barra inicial e ignora arquivos internos fora do repositório', () => {
  const bs = String.fromCharCode(92);
  const scratchWindows = ['C:', 'Users', 'User', '.t3', 'userdata', 'scratch', 'b.ts'].join(bs);
  const turns = [
    editTurn({ id: '1', fileName: '/C:/repo/src/a.ts' }, 1),
    editTurn({ id: '2', fileName: 'C:/repo/src/a.ts' }, 2),
    editTurn({ id: '3', fileName: '/C:/Users/Example/.t3/userdata/scratch/a.ts' }, 3),
    editTurn({ id: '4', fileName: scratchWindows }, 4),
    editTurn({ id: '5', fileName: path.join(os.tmpdir(), 'rascunho.ts') }, 5),
    editTurn({ id: '6', fileName: 'src/relativo.ts' }, 6),
  ];
  expect(extractChangedFiles(turns, 'C:/repo')).toEqual([
    { path: 'C:/repo/src/a.ts', changes: 2 }, { path: 'src/relativo.ts', changes: 1 },
  ]);
  // Sem a raiz do projeto, só o caminho é normalizado.
  expect(extractChangedFiles(turns.slice(0, 3)).map(file => file.path)).toEqual([
    'C:/repo/src/a.ts', 'C:/Users/Example/.t3/userdata/scratch/a.ts',
  ]);
});

it('mantém um arquivo dentro da raiz do projeto mesmo que ela fique na pasta temporária', () => {
  const root = path.join(os.tmpdir(), 'projeto-teste');
  const file = path.join(root, 'src', 'a.ts');
  expect(extractChangedFiles([editTurn({ id: 'a', fileName: file })], root)).toEqual([{ path: file, changes: 1 }]);
});

it('usa turnTokenUsage quando tokenUsage não existe e calcula o acerto de cache', () => {
  const turnTokenUsage = {
    inputTokens: 1000, cachedInputTokens: 900, outputTokens: 50, reasoningOutputTokens: 5,
    promptCacheExpiresAt: '2026-12-04T21:51:51.172Z',
  };
  const projection = { providerTurns: [{ ordinal: 1, tokenUsage: undefined, turnTokenUsage }], turnItems: [], subagents: [], messages: [] };
  expect(manaOf(projection)).toEqual({
    used: 1050, max: 0, inputTokens: 1000, cachedInputTokens: 900, outputTokens: 50, reasoningOutputTokens: 5,
    cacheHitPercent: 90, promptCacheExpiresAt: '2026-12-04T21:51:51.172Z',
  });
});

it('prefere tokenUsage e devolve a telemetria completa com o limite conhecido', () => {
  const projection = { providerTurns: [{
    ordinal: 2,
    tokenUsage: { usedTokens: 200, maxTokens: 1000, inputTokens: 150, cachedInputTokens: 30, outputTokens: 50 },
    turnTokenUsage: { inputTokens: 1, outputTokens: 1 },
  }], turnItems: [], subagents: [], messages: [] };
  expect(manaOf(projection)).toEqual({ used: 200, max: 1000, inputTokens: 150, cachedInputTokens: 30, outputTokens: 50, cacheHitPercent: 20 });
});

it('não calcula acerto de cache sem tokens de entrada nem passa de 100%', () => {
  const mana = (turnTokenUsage: object) => manaOf({ providerTurns: [{ ordinal: 1, turnTokenUsage }], turnItems: [], subagents: [], messages: [] });
  expect(mana({ usedTokens: 10, cachedInputTokens: 5 })).toEqual({ used: 10, max: 0, cachedInputTokens: 5 });
  expect(mana({ inputTokens: 100, cachedInputTokens: 500 })?.cacheHitPercent).toBe(100);
  expect(mana({ usedTokens: 0, maxTokens: 0 })).toBeNull();
});

it('ignora promptCacheExpiresAt vazio ou que não é texto e mantém o resto da telemetria', () => {
  const mana = (promptCacheExpiresAt: unknown) => manaOf({ providerTurns: [{ ordinal: 1, turnTokenUsage: {
    inputTokens: 200, cachedInputTokens: 50, promptCacheExpiresAt } }], turnItems: [], subagents: [], messages: [] } as never);
  expect(mana('')).toEqual({ used: 200, max: 0, inputTokens: 200, cachedInputTokens: 50, cacheHitPercent: 25 });
  expect(mana(12345)).not.toHaveProperty('promptCacheExpiresAt');
  expect(mana('2026-12-04T22:00:00.000Z')).toMatchObject({ cacheHitPercent: 25, promptCacheExpiresAt: '2026-12-04T22:00:00.000Z' });
});

it('prefere o turno mais recente ao calcular a telemetria de cache', () => {
  const projection = { providerTurns: [
    { ordinal: 5, turnTokenUsage: { inputTokens: 100, cachedInputTokens: 10 } },
    { ordinal: 9, turnTokenUsage: { inputTokens: 100, cachedInputTokens: 80, promptCacheExpiresAt: '2026-12-04T23:00:00.000Z' } },
    { ordinal: 7, turnTokenUsage: { inputTokens: 100, cachedInputTokens: 40 } },
  ], turnItems: [], subagents: [], messages: [] };
  expect(manaOf(projection)).toMatchObject({ cacheHitPercent: 80, promptCacheExpiresAt: '2026-12-04T23:00:00.000Z' });
});

it('converte o histórico do CLI em itens do painel, truncando cada mensagem em 20.000 caracteres', () => {
  const stdout = JSON.stringify({ thread: { id: 't' }, error: null, messages: [
    { role: 'user', runId: 'r1', text: 'Olá' },
    { role: 'assistant', text: 'x'.repeat(25_000) },
    { role: 'assistant', text: '   ' },
    { role: 'system', text: 'Contexto' },
    { role: 'user' },
  ] });
  const items = parseThreadHistory(stdout);
  expect(items?.map(({ id, kind, running }) => [id, kind, running])).toEqual([
    ['history-0', 'voce', false], ['history-1', 'ia', false], ['history-3', 'ia', false],
  ]);
  expect(items?.[1].text).toHaveLength(20_000);
  expect(parseThreadHistory('{"messages":[]}')).toEqual([]);
});

it('rejeita saída do histórico que não segue o contrato', () => {
  expect(parseThreadHistory('')).toBeNull();
  expect(parseThreadHistory('não é json')).toBeNull();
  expect(parseThreadHistory('{"thread":{}}')).toBeNull();
  expect(parseThreadHistory('{"messages":"texto"}')).toBeNull();
  expect(parseThreadHistory('null')).toBeNull();
});

it('mostra uma mensagem só com anexos como [N anexo(s)] e ignora mensagem vazia sem anexo', () => {
  const turns = [turn('user_message', 1, { attachments: [{}, {}] }), turn('user_message', 2, { attachments: [] }),
    turn('user_message', 3, {}), turn('user_message', 4, { text: 'Olhe isto', attachments: [{}] })];
  expect(buildChat(turns).items).toEqual([
    { id: 'item-1', kind: 'voce', text: '[2 anexo(s)]', running: false },
    { id: 'item-4', kind: 'voce', text: 'Olhe isto', running: false },
  ]);
});

it.each([[150, false], [151, true]])('com %i itens, truncated é %s', (count, truncated) => {
  const turns = Array.from({ length: count }, (_, i) => turn('assistant_message', i, { text: `m${i}`, status: 'completed' }));
  const chat = buildChat(turns);
  expect(chat.truncated).toBe(truncated);
  expect(chat.items).toHaveLength(150);
  expect(chat.items.at(-1)?.id).toBe(`item-${count - 1}`);
});

it('escolhe a pergunta do pedido pendente pelo requestId e, sem correspondência, a última aberta', () => {
  const ask = (ordinal: number, requestId: string, text: string, status = 'running') =>
    turn('user_input_request', ordinal, { requestId, status, questions: [{ id: text, question: text, options: [] }] });
  const turns = [ask(1, 'req-a', 'Primeira?'), ask(3, 'req-c', 'Terceira?'), ask(2, 'req-b', 'Segunda?'), ask(4, 'req-d', 'Fechada?', 'completed')];
  const first = (requestId?: string) => pendingQuestions(turns, requestId).map(question => question.question);
  expect(first('req-a')).toEqual(['Primeira?']);
  expect(first('req-b')).toEqual(['Segunda?']);
  expect(first('req-desconhecido')).toEqual(['Terceira?']);
  expect(first('req-d')).toEqual(['Terceira?']);
  expect(first()).toEqual(['Terceira?']);
});
