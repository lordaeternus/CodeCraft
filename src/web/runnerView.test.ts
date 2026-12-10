import { describe, expect, it } from 'vitest';
import type { RunnerProcessView, RunnerVerifyResult, WorldState } from '../shared/types';
import {
  appendLogLines, appendToDraft, applyRunnerLogs, applyRunnerProcess, buildErrorBlock, canEmbedPreview, chooseErrorTarget, clampRunnerHeight,
  combineVerifyWithTrust, defaultRunId, emptyRunnerState, errorActionLabel, formatDuration, isErrorLine, localPreviewHref, localPreviewUrls, mergeResync,
  MAX_RUNNER_LINES, MAX_RUNNER_PROCESSES, openChatThreads, parseRunnerHeight, processDuration, processStatusLabel, processTabLabel, relevantLogLines,
  replaceRunnerLog, runnerHeightPreset, runnerPillState, runningProjectIds, runningScripts, safeFence, scriptDisabledReason, sortRunnerProcesses, stripAnsi,
  verificationProgress, verifyStepLabel,
} from './runnerView';

const NOW = Date.parse('2026-12-06T12:00:00.000Z');
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function proc(over: Partial<RunnerProcessView> = {}): RunnerProcessView {
  return {
    runId: 'r1', projectId: 'p1', projectTitle: 'CodeCraft', cwd: 'C:/ProjetosExemplo/CodeCraft', branch: 'main', threadId: null,
    scriptId: 'npm:dev', scriptName: 'dev', status: 'running', exitCode: null, startedAt: iso(-60_000), endedAt: null, previewUrls: [], lineCount: 0, ...over,
  };
}
const lines = (count: number, prefix = 'linha') => Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`);

describe('estado ao vivo da Forja', () => {
  it('um evento runner cria o processo e depois só atualiza o status', () => {
    let state = applyRunnerProcess(emptyRunnerState, proc());
    expect(Object.keys(state.processes)).toEqual(['r1']);
    state = applyRunnerProcess(state, proc({ status: 'failed', exitCode: 1, endedAt: iso(-1000) }));
    expect(Object.keys(state.processes)).toEqual(['r1']);
    expect(state.processes.r1).toMatchObject({ status: 'failed', exitCode: 1 });
  });

  it('não altera o estado anterior (imutável)', () => {
    const ended = applyRunnerProcess(applyRunnerProcess(emptyRunnerState, proc()), proc({ status: 'exited', exitCode: 0 }));
    expect(applyRunnerProcess(ended, proc()).processes.r1.status).toBe('exited');
    const before = applyRunnerProcess(emptyRunnerState, proc());
    applyRunnerProcess(before, proc({ runId: 'r2' }));
    applyRunnerLogs(before, [{ runId: 'r1', line: 'x' }]);
    expect(Object.keys(before.processes)).toEqual(['r1']);
    expect(before.logs).toEqual({});
  });

  it('um lote de log soma as linhas por processo, na ordem', () => {
    let state = applyRunnerProcess(applyRunnerProcess(emptyRunnerState, proc()), proc({ runId: 'r2' }));
    state = applyRunnerLogs(state, [{ runId: 'r1', line: 'a' }, { runId: 'r2', line: 'x' }, { runId: 'r1', line: 'b' }]);
    expect(state.logs.r1.lines).toEqual(['a', 'b']);
    expect(state.logs.r2.lines).toEqual(['x']);
  });

  it('ignora linhas de processos desconhecidos e devolve o mesmo estado', () => {
    const state = applyRunnerProcess(emptyRunnerState, proc());
    expect(applyRunnerLogs(state, [{ runId: 'fantasma', line: 'a' }])).toBe(state);
    expect(applyRunnerLogs(state, [])).toBe(state);
  });

  it('o teto é de 1000 linhas por processo: as mais antigas saem e o contador de descartadas sobe', () => {
    let state = applyRunnerProcess(emptyRunnerState, proc());
    state = applyRunnerLogs(state, lines(MAX_RUNNER_LINES - 1).map(line => ({ runId: 'r1', line })));
    state = applyRunnerLogs(state, [{ runId: 'r1', line: 'penúltima' }, { runId: 'r1', line: 'nova 1' }, { runId: 'r1', line: 'nova 2' }]);
    const log = state.logs.r1;
    expect(log.lines).toHaveLength(MAX_RUNNER_LINES);
    expect(log.lines.at(-1)).toBe('nova 2');
    expect(log.lines[0]).toBe('linha 3');
    expect(log.dropped).toBe(2);
  });

  it('um lote maior que o teto fica só com as últimas 1000', () => {
    const log = appendLogLines(undefined, lines(1500));
    expect(log.lines).toHaveLength(1000);
    expect(log.lines[0]).toBe('linha 501');
    expect(log.dropped).toBe(500);
  });

  it('o histórico carregado substitui o log e marca como carregado', () => {
    const state = applyRunnerLogs(applyRunnerProcess(emptyRunnerState, proc()), [{ runId: 'r1', line: 'solta' }]);
    const next = replaceRunnerLog(state, 'r1', lines(1200));
    expect(next.logs.r1.lines).toHaveLength(1000);
    expect(next.logs.r1.loaded).toBe(true);
    expect(next.logs.r1.dropped).toBe(0);
  });

  it('esquece os processos terminados mais antigos acima do limite, nunca os que rodam nem o novo', () => {
    let state = emptyRunnerState;
    for (let index = 0; index < MAX_RUNNER_PROCESSES; index++) {
      state = applyRunnerProcess(state, proc({ runId: `old-${index}`, status: index === 0 ? 'running' : 'exited', startedAt: iso(-3_600_000 + index * 1000) }));
    }
    state = applyRunnerLogs(state, [{ runId: 'old-1', line: 'x' }]);
    state = applyRunnerProcess(state, proc({ runId: 'novo', startedAt: iso(0) }));
    expect(Object.keys(state.processes)).toHaveLength(MAX_RUNNER_PROCESSES);
    expect(state.processes['old-0']).toBeDefined();
    expect(state.processes.novo).toBeDefined();
    expect(state.processes['old-1']).toBeUndefined();
    expect(state.logs['old-1']).toBeUndefined();
  });

  it('abas: o que roda vem primeiro; dentro do grupo, o mais novo antes', () => {
    const sorted = sortRunnerProcesses([
      proc({ runId: 'a', status: 'exited', startedAt: iso(-1000) }), proc({ runId: 'b', status: 'running', startedAt: iso(-5000) }),
      proc({ runId: 'c', status: 'failed', startedAt: iso(-100) }), proc({ runId: 'd', status: 'running', startedAt: iso(-2000) }),
    ]);
    expect(sorted.map(item => item.runId)).toEqual(['d', 'b', 'c', 'a']);
    expect(defaultRunId([proc({ runId: 'a', status: 'exited' }), proc({ runId: 'b', startedAt: iso(-9000) })])).toBe('b');
    expect(defaultRunId([])).toBeNull();
  });

  it('projetos com script rodando e o processo de cada script', () => {
    const list = [proc({ runId: 'a', projectId: 'z' }), proc({ runId: 'b', projectId: 'a', status: 'exited' }), proc({ runId: 'c', projectId: 'a' }), proc({ runId: 'd', projectId: 'a', scriptName: 'dev', startedAt: iso(-10) })];
    expect(runningProjectIds(list)).toEqual(['a', 'z']);
    const scripts = runningScripts(list, 'a');
    expect([...scripts.keys()]).toEqual(['dev']);
    expect(scripts.get('dev')?.runId).toBe('d');
  });
});

describe('mergeResync', () => {
  it('descarta o começo recebido que já estava no histórico', () => {
    expect(mergeResync(['a', 'b', 'c'], ['b', 'c', 'd', 'e'])).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
  it('sem sobreposição, soma tudo; sem recebidas, devolve o histórico', () => {
    expect(mergeResync(['a', 'b'], ['x', 'y'])).toEqual(['a', 'b', 'x', 'y']);
    expect(mergeResync(['a', 'b'], [])).toEqual(['a', 'b']);
    expect(mergeResync([], ['x'])).toEqual(['x']);
  });
});

describe('rótulos e duração', () => {
  it('abas com o ícone do estado', () => {
    expect(processTabLabel(proc())).toBe('🟢 dev · CodeCraft');
    expect(processTabLabel(proc({ status: 'exited', exitCode: 0, scriptName: 'test', projectTitle: 'loja-demo' }))).toBe('✓ test · loja-demo');
    expect(processTabLabel(proc({ status: 'failed', exitCode: 1, scriptName: 'build', projectTitle: 'X' }))).toBe('✗ build · X');
    expect(processTabLabel(proc({ status: 'stopped' }))).toBe('■ dev · CodeCraft');
  });

  it('estado na barra do processo, com o código de saída', () => {
    expect(processStatusLabel(proc())).toBe('🟢 Rodando');
    expect(processStatusLabel(proc({ status: 'exited', exitCode: 0 }))).toBe('✓ Terminou (código 0)');
    expect(processStatusLabel(proc({ status: 'failed', exitCode: 2 }))).toBe('✗ Falhou (código 2)');
    expect(processStatusLabel(proc({ status: 'failed', exitCode: null }))).toBe('✗ Falhou');
    expect(processStatusLabel(proc({ status: 'stopped' }))).toBe('■ parado');
  });

  it('duração legível', () => {
    expect(formatDuration(0)).toBe('0 s');
    expect(formatDuration(42_900)).toBe('42 s');
    expect(formatDuration(185_000)).toBe('3 min 05 s');
    expect(formatDuration(3_720_000)).toBe('1 h 02 min');
    expect(formatDuration(-5)).toBe('0 s');
    expect(formatDuration(Number.NaN)).toBe('0 s');
  });

  it('a duração corre até agora enquanto roda e para no fim quando terminou', () => {
    expect(processDuration(proc({ startedAt: iso(-65_000) }), NOW)).toBe('1 min 05 s');
    expect(processDuration(proc({ status: 'exited', startedAt: iso(-65_000), endedAt: iso(-35_000) }), NOW)).toBe('30 s');
  });
});

describe('pílula ▶ Console', () => {
  it('sem processos fica parada', () => {
    expect(runnerPillState([], NOW)).toMatchObject({ running: 0, failedRecently: 0, tone: 'idle', label: { full: '▶ Console (0)', short: '▶ 0' } });
  });

  it('conta os que rodam e fica verde', () => {
    const pill = runnerPillState([proc(), proc({ runId: 'b' }), proc({ runId: 'c', status: 'exited', exitCode: 0, endedAt: iso(-1000) })], NOW);
    expect(pill).toMatchObject({ running: 2, tone: 'running', label: { full: '▶ Console (2)' } });
  });

  it('falha recente deixa vermelho (vence o verde) e expira depois de 10 minutos', () => {
    const failed = proc({ runId: 'f', status: 'failed', exitCode: 1, endedAt: iso(-9 * 60_000) });
    expect(runnerPillState([proc(), failed], NOW)).toMatchObject({ running: 1, failedRecently: 1, tone: 'failed' });
    expect(runnerPillState([proc(), { ...failed, endedAt: iso(-11 * 60_000) }], NOW)).toMatchObject({ failedRecently: 0, tone: 'running' });
  });

  it('parado por você ou terminado com sucesso não conta como falha', () => {
    expect(runnerPillState([proc({ status: 'stopped', endedAt: iso(-1000) }), proc({ runId: 'b', status: 'exited', exitCode: 0, endedAt: iso(-1000) })], NOW).tone).toBe('idle');
  });
});

describe('bloco "Enviar erro para a IA"', () => {
  const failed = proc({ status: 'failed', exitCode: 1, scriptName: 'test', projectTitle: 'loja-demo', branch: 'fix/login', endedAt: iso(-1000) });

  it('traz comando, projeto, ramo, código de saída e o log em cerca de código', () => {
    const block = buildErrorBlock(failed, ['> vitest run', 'FAIL src/a.test.ts', 'AssertionError: expected 1 to be 2']);
    expect(block).toContain('`npm run test`');
    expect(block).toContain('Projeto: loja-demo · ramo: fix/login');
    expect(block).toContain('código de saída 1');
    expect(block).toContain('```text\n> vitest run\nFAIL src/a.test.ts\nAssertionError: expected 1 to be 2\n```');
    expect(block).toContain('Últimas 3 linhas relevantes');
    expect(block).toContain('Encontre a causa');
  });

  it('sem erro de verdade, o texto vira "trecho" e não promete correção', () => {
    const block = buildErrorBlock(proc(), ['pronto']);
    expect(block).toContain('Trecho do log do script `npm run dev` (ainda rodando)');
    expect(block).not.toContain('Encontre a causa');
    expect(errorActionLabel(proc())).toBe('🩺 Enviar trecho para a IA');
    expect(errorActionLabel(failed)).toBe('🩺 Enviar erro para a IA');
  });

  it('com mais de 80 linhas, leva só 80 do fim', () => {
    const excerpt = relevantLogLines(lines(300));
    expect(excerpt).toHaveLength(80);
    expect(excerpt[0]).toBe('linha 221');
    expect(excerpt.at(-1)).toBe('linha 300');
  });

  it('prioriza linhas de erro e pilha antigas, mantendo o fim inteiro, e nunca passa de 80', () => {
    const log = [...lines(100), 'TypeError: x is not a function', '    at run (src/a.ts:1:1)', ...lines(150, 'ruído')];
    const excerpt = relevantLogLines(log);
    expect(excerpt.length).toBeLessThanOrEqual(80);
    expect(excerpt).toContain('TypeError: x is not a function');
    expect(excerpt).toContain('    at run (src/a.ts:1:1)');
    expect(excerpt).toContain('[… linhas omitidas …]');
    expect(excerpt.at(-1)).toBe('ruído 150');
    expect(excerpt.indexOf('TypeError: x is not a function')).toBeLessThan(excerpt.indexOf('[… linhas omitidas …]'));
  });

  it('com poucas linhas de erro antigas, o espaço que sobra volta para o fim do log', () => {
    const excerpt = relevantLogLines([...lines(5, 'erro antigo error'), ...lines(300, 'ruído')]);
    expect(excerpt).toHaveLength(80);
    expect(excerpt.slice(0, 5).every(line => line.includes('error'))).toBe(true);
    expect(excerpt.at(-1)).toBe('ruído 300');
  });

  it('a cerca fica maior que qualquer sequência de crases do log', () => {
    expect(safeFence('sem crases')).toBe('```');
    expect(safeFence('uma ``` no meio')).toBe('````');
    expect(safeFence('cinco ````` aqui')).toBe('``````');
    const block = buildErrorBlock(failed, ['Erro:', '```js', 'const a = 1;', '```', 'fim']);
    expect(block).toContain('````text\nErro:\n```js\nconst a = 1;\n```\nfim\n````');
    expect(block.split('\n').filter(line => line === '````')).toHaveLength(1);
  });

  it('tira cores ANSI, corta linhas gigantes e limita o bloco', () => {
    expect(stripAnsi('\u001b[31mErro\u001b[0m ok \u001b]0;título\u0007fim')).toBe('Erro ok fim');
    const excerpt = relevantLogLines(['x'.repeat(2000)]);
    expect(excerpt[0]).toHaveLength(400);
    expect(excerpt[0].endsWith('…')).toBe(true);
    expect(buildErrorBlock(failed, Array.from({ length: 80 }, () => 'y'.repeat(399))).length).toBeLessThan(14_000);
  });

  it('reconhece linhas de erro e de pilha', () => {
    for (const line of ['npm ERR! code ELIFECYCLE', 'src/a.ts(3,5): error TS2322: tipo', '    at foo (src/a.ts:3:5)', ' FAIL  src/a.test.ts', '× falhou', 'Erro: não achou', 'ENOENT: no such file']) {
      expect(isErrorLine(line), line).toBe(true);
    }
    for (const line of ['compilando…', '✓ 12 testes passaram', 'listening on 5173']) expect(isErrorLine(line), line).toBe(false);
  });

  it('o rascunho recebe o bloco no fim, separado por linha em branco, e recusa o que não cabe', () => {
    expect(appendToDraft('', 'bloco')).toBe('bloco');
    expect(appendToDraft('   \n', 'bloco')).toBe('bloco');
    expect(appendToDraft('antes  \n', 'bloco')).toBe('antes\n\nbloco');
    expect(appendToDraft('x'.repeat(19_990), 'bloco bloco')).toBeNull();
  });
});

describe('para onde vai o erro', () => {
  const failed = proc({ status: 'failed', scriptName: 'build' });

  it('processo ligado a uma conversa: injeta no chat dela', () => {
    expect(chooseErrorTarget({ ...failed, threadId: 't9' }, [{ id: 'outra', projectId: 'p1' }])).toEqual({ kind: 'chat', threadId: 't9' });
  });

  it('sem conversa própria, usa uma aberta do mesmo projeto (a principal antes da fixada ao lado)', () => {
    expect(chooseErrorTarget(failed, [{ id: 'x', projectId: 'p2' }, { id: 'a', projectId: 'p1' }, { id: 'b', projectId: 'p1' }])).toEqual({ kind: 'chat', threadId: 'a' });
  });

  it('sem conversa nenhuma do projeto, abre a Nova missão com o título pronto', () => {
    expect(chooseErrorTarget(failed, [{ id: 'x', projectId: 'p2' }, { id: 'y', projectId: null }])).toEqual({ kind: 'mission', projectId: 'p1', draftTitle: 'Corrigir erro em build' });
    expect(chooseErrorTarget(failed, [])).toMatchObject({ kind: 'mission' });
    expect(chooseErrorTarget({ ...failed, scriptName: 'a'.repeat(300) }, []).kind === 'mission' && chooseErrorTarget({ ...failed, scriptName: 'a'.repeat(300) }, [])).toMatchObject({ draftTitle: expect.stringMatching(/^.{120}$/) });
  });

  it('descobre as conversas abertas e o projeto delas, ignorando as que não aceitam mensagem', () => {
    const world = {
      allHeroes: [{ id: 'h1', projectId: 'p1', canMessage: true }, { id: 'sub', projectId: 'p1', canMessage: false }],
      projects: [{ id: 'p2', threads: [{ id: 't2' }] }, { id: 'p3', threads: [] }],
    } as unknown as Pick<WorldState, 'projects' | 'allHeroes'>;
    expect(openChatThreads({ selectionId: 'h1', splitThreadId: 't2', world })).toEqual([{ id: 'h1', projectId: 'p1' }, { id: 't2', projectId: 'p2' }]);
    expect(openChatThreads({ selectionId: 'sub', splitThreadId: 'fora', world })).toEqual([{ id: 'fora', projectId: null }]);
    expect(openChatThreads({ selectionId: null, splitThreadId: null, world })).toEqual([]);
  });
});

describe('preview local', () => {
  it.each(['http://localhost:5173/', 'http://127.0.0.1:3000', 'http://[::1]:8080/app?x=1', 'http://LOCALHOST:5173/'])('aceita %s', url => {
    expect(localPreviewHref(url)).toBe(url);
  });

  it.each([
    'https://localhost:5173/', 'http://localhost/', 'http://example.com:5173/', 'http://192.168.0.5:3000/', 'http://localhost.evil.com:5173/',
    'http://127.0.0.1.nip.io:3000/', 'javascript:alert(1)', 'file:///C:/Windows/win.ini', 'vscode://file/C:/x', 'data:text/html,<b>x</b>',
    'http://user:senha@localhost:5173/', 'http://localhost:5173/ x', '', 'não é url',
  ])('recusa %s', url => {
    expect(localPreviewHref(url)).toBeNull();
  });

  it('recusa null e undefined, e a lista sai filtrada e sem repetição', () => {
    expect(localPreviewHref(null)).toBeNull();
    expect(localPreviewHref(undefined)).toBeNull();
    expect(localPreviewUrls(['http://localhost:5173/', 'http://x.com:1/', 'http://localhost:5173/', 'javascript:1', 'http://127.0.0.1:3000/'])).toEqual(['http://localhost:5173/', 'http://127.0.0.1:3000/']);
  });

  it('nunca embute a própria página do CodeCraft (mesma porta), em qualquer nome de host local', () => {
    expect(canEmbedPreview('http://localhost:4317/', '4317')).toBe(false);
    expect(canEmbedPreview('http://127.0.0.1:4317/', '4317')).toBe(false);
    expect(canEmbedPreview('http://[::1]:4317/', '4317')).toBe(false);
    expect(canEmbedPreview('http://localhost:5173/', '4317')).toBe(true);
    expect(canEmbedPreview('http://example.com:5173/', '4317')).toBe(false);
    expect(canEmbedPreview('http://localhost:5173/', '')).toBe(true);
  });
});

describe('verificação real x semáforo', () => {
  const base = { trust: 'verde' as const, headline: 'Pronto para aceitar', reasons: ['Todas as verificações executadas passaram.'] };
  const result = (results: RunnerVerifyResult['results']): RunnerVerifyResult => ({ ok: results.every(item => item.status === 'exited'), runIds: results.flatMap(item => item.runId ?? []), results });
  const step = (scriptName: string, status: RunnerProcessView['status'], exitCode: number | null) => ({ scriptName, runId: `run-${scriptName}`, status, exitCode });

  it('sem verificação, o semáforo fica como veio', () => {
    expect(combineVerifyWithTrust(base, null)).toBe(base);
  });

  it('qualquer script que falhou deixa vermelho, com o motivo na frente', () => {
    const next = combineVerifyWithTrust(base, result([step('typecheck', 'exited', 0), step('test', 'failed', 1), step('build', 'failed', null)]));
    expect(next.trust).toBe('vermelho');
    expect(next.headline).toBe('A verificação real falhou: test, build');
    expect(next.reasons).toEqual(['✗ A verificação real de test falhou (código 1).', '✗ A verificação real de build falhou.', 'Todas as verificações executadas passaram.']);
  });

  it('script interrompido também deixa vermelho', () => {
    const next = combineVerifyWithTrust(base, result([step('test', 'stopped', null)]));
    expect(next).toMatchObject({ trust: 'vermelho', headline: 'A verificação real falhou: test' });
    expect(next.reasons[0]).toBe('✗ A verificação real de test foi interrompida.');
  });

  it('vermelho do boletim continua vermelho mesmo se a verificação real passou', () => {
    const red = { trust: 'vermelho' as const, headline: 'Há falhas', reasons: ['Testes falharam antes.'] };
    const next = combineVerifyWithTrust(red, result([step('test', 'exited', 0)]));
    expect(next).toEqual({ trust: 'vermelho', headline: 'Há falhas', reasons: ['✓ Verificação real passou: test.', 'Testes falharam antes.'] });
  });

  it('todos passaram: o verde ganha o destaque "Verificação real passou"', () => {
    const next = combineVerifyWithTrust(base, result([step('typecheck', 'exited', 0), step('build', 'exited', 0)]));
    expect(next).toEqual({ trust: 'verde', headline: 'Verificação real passou', reasons: ['✓ Verificação real passou: typecheck, build.', 'Todas as verificações executadas passaram.'] });
  });

  it('amarelo continua amarelo (a verificação só acrescenta a razão)', () => {
    const yellow = { trust: 'amarelo' as const, headline: 'Atenção', reasons: ['Sem testes.'] };
    expect(combineVerifyWithTrust(yellow, result([step('build', 'exited', 0)]))).toMatchObject({ trust: 'amarelo', headline: 'Atenção' });
  });

  it('sem scripts de verificação, avisa e não muda o nível; em andamento só muda o título', () => {
    expect(combineVerifyWithTrust(base, result([]))).toMatchObject({ trust: 'verde', headline: 'Pronto para aceitar', reasons: [expect.stringContaining('não encontrou scripts'), 'Todas as verificações executadas passaram.'] });
    expect(combineVerifyWithTrust(base, result([step('test', 'running', null)]))).toMatchObject({ trust: 'verde', headline: 'Verificação real em andamento' });
  });

  it('o andamento ao vivo vem dos processos da missão, na ordem fixa, sem pegar execuções antigas', () => {
    const since = NOW;
    const list = [
      proc({ runId: 'old', threadId: 't1', scriptName: 'test', status: 'failed', startedAt: iso(-600_000) }),
      proc({ runId: 'b', threadId: 't1', scriptName: 'build', status: 'running', startedAt: iso(2000) }),
      proc({ runId: 't', threadId: 't1', scriptName: 'test', status: 'exited', exitCode: 0, startedAt: iso(1000) }),
      proc({ runId: 'tc', threadId: 't1', scriptName: 'typecheck', status: 'failed', exitCode: 2, startedAt: iso(500) }),
      proc({ runId: 'dev', threadId: 't1', scriptName: 'dev', startedAt: iso(500) }),
      proc({ runId: 'outra', threadId: 't2', scriptName: 'lint', startedAt: iso(500) }),
    ];
    const steps = verificationProgress(list, { threadId: 't1', since });
    expect(steps.map(item => item.scriptName)).toEqual(['typecheck', 'test', 'build']);
    expect(steps.map(item => item.runId)).toEqual(['tc', 't', 'b']);
    expect(steps.map(verifyStepLabel)).toEqual(['✗ typecheck falhou (código 2)', '✓ test passou', '◉ build rodando…']);
    // Etapa que nem iniciou (runId nulo) continua visível na lista, com o motivo.
    expect(verifyStepLabel({ scriptName: 'build', runId: null, status: 'failed', exitCode: null })).toBe('✗ build não conseguiu iniciar');
  });
});

describe('scripts e altura do drawer', () => {
  it('scripts do T3 só para consulta, com a explicação; os do package.json rodam', () => {
    const base = { id: 'x', name: 'dev', commandPreview: 'vite', kind: 'dev' as const };
    expect(scriptDisabledReason({ ...base, source: 'package.json' })).toBeNull();
    expect(scriptDisabledReason({ ...base, source: 't3' })).toContain('package.json');
  });

  it('a altura fica entre 260 px e 55% da janela', () => {
    expect(clampRunnerHeight(100, 1000)).toBe(260);
    expect(clampRunnerHeight(400, 1000)).toBe(400);
    expect(clampRunnerHeight(900, 1000)).toBe(550);
    expect(clampRunnerHeight(900, 300)).toBe(260);
    expect(clampRunnerHeight(Number.NaN, 1000)).toBe(260);
    expect(runnerHeightPreset('compact', 1000)).toBe(260);
    expect(runnerHeightPreset('tall', 1000)).toBe(550);
  });

  it('a preferência salva é lida com tolerância', () => {
    expect(parseRunnerHeight('420')).toBe(420);
    expect(parseRunnerHeight('10')).toBe(260);
    expect(parseRunnerHeight('abc')).toBe(260);
    expect(parseRunnerHeight(null)).toBe(260);
    expect(parseRunnerHeight('')).toBe(260);
  });
});
