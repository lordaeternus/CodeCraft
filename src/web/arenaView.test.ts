import { describe, expect, it } from 'vitest';
import type { ArenaCompetitor, ArenaMatch, ModelOption } from '../shared/types';
import {
  activeArenaCount, ARENA_GOAL_MAX, ARENA_TITLE_MAX, arenaBadge, arenaMapData, arenaMetricRows, arenaPresets, arenaProgressText, arenaStartBody,
  arenaStatusLabels, canCancelArena, canPickWinner, catalogModels, cleanupLine, competitorClock, competitorElapsedMs, competitorStatusLabels,
  emptySelection, isLiveCompetitor, pickWinnerBlockedReason, sortArenas, summarizeReport, validateArenaForm, winnerOptions, winnerRequest,
  type ArenaFormDraft,
} from './arenaView';
import { demoModels } from './demo';

const claude: ModelOption = { provider: 'claudeAgent', model: 'claude-opus', label: 'Claude Opus', reasoning: {
  id: 'effort', default: 'medium', options: [{ id: 'medium', label: 'Médio' }, { id: 'high', label: 'Alto' }],
} };
const gemini: ModelOption = { provider: 'antigravity', model: 'gemini-pro', label: 'Gemini Pro' };
const codex: ModelOption = { provider: 'codex', model: 'gpt-codex', label: 'Codex' };
const pi: ModelOption = { provider: 'pi', model: 'pi-1', label: 'Pi' };

function competitor(slot: ArenaCompetitor['slot'], patch: Partial<ArenaCompetitor> = {}): ArenaCompetitor {
  return {
    slot, label: `Modelo ${slot}`, provider: 'claudeAgent', model: 'claude-opus', threadId: `thread-${slot}`, branch: `arena/duelo-${slot.toLowerCase()}`,
    worktreePath: `C:/tmp/${slot}`, status: 'concluido', startedAt: '2026-01-01T00:00:00.000Z', completedAt: '2026-01-01T00:05:00.000Z', durationMs: 300_000,
    summary: 'Resumo', changedFiles: 3, addedLines: 10, removedLines: 2, trust: 'verde', tokensUsed: 120_000, lastError: null, ...patch,
  };
}

function arena(patch: Partial<ArenaMatch> = {}): ArenaMatch {
  return {
    id: 'a1', projectId: 'p1', projectTitle: 'Projeto', title: 'Duelo', goal: 'Objetivo', baseRef: 'HEAD', status: 'pronta_comparacao', winnerSlot: null,
    competitors: [competitor('A'), competitor('B')], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:05:00.000Z', ...patch,
  };
}

describe('presets', () => {
  it('oferece "Claude vs Gemini" quando os dois existem no catálogo', () => {
    const presets = arenaPresets({ favorites: [claude, gemini], all: [] });
    expect(presets[0]).toMatchObject({ id: 'claude-vs-gemini', label: 'Claude vs Gemini' });
    expect(presets[0].selections).toEqual([
      { provider: 'claudeAgent', model: 'claude-opus', reasoning: 'medium' },
      { provider: 'antigravity', model: 'gemini-pro', reasoning: '' },
    ]);
  });

  it('não oferece "Claude vs Gemini" sem um dos modelos', () => {
    expect(arenaPresets({ favorites: [claude, codex], all: [] }).some(({ id }) => id === 'claude-vs-gemini')).toBe(false);
    expect(arenaPresets({ favorites: [gemini], all: [pi] })).toEqual([]);
    expect(arenaPresets({ favorites: [], all: [] })).toEqual([]);
  });

  it('acha Claude e Gemini mesmo fora dos favoritos, mas prefere os favoritos', () => {
    const otherGemini: ModelOption = { provider: 'antigravity', model: 'gemini-flash', label: 'Gemini Flash' };
    const outside = arenaPresets({ favorites: [codex], all: [claude, gemini] });
    expect(outside.find(({ id }) => id === 'claude-vs-gemini')?.selections.map(({ model }) => model)).toEqual(['claude-opus', 'gemini-pro']);
    const preferred = arenaPresets({ favorites: [otherGemini, claude], all: [gemini] });
    expect(preferred.find(({ id }) => id === 'claude-vs-gemini')?.selections[1].model).toBe('gemini-flash');
  });

  it('combina os favoritos em duplas e em um trio, sem repetir a mesma combinação', () => {
    const presets = arenaPresets({ favorites: [claude, gemini, codex], all: [] });
    const labels = presets.map(({ label }) => label);
    expect(labels).toEqual(['Claude vs Gemini', 'Claude Opus vs Codex', 'Gemini Pro vs Codex', 'Claude Opus vs Gemini Pro vs Codex']);
    expect(new Set(presets.map(({ selections }) => selections.map(item => item.model).sort().join('|'))).size).toBe(presets.length);
  });

  it('só traz presets com modelos que existem no catálogo', () => {
    const catalog = { favorites: [claude, gemini, codex], all: [pi] };
    const known = new Set(catalogModels(catalog).map(({ provider, model }) => `${provider}/${model}`));
    for (const preset of arenaPresets(catalog)) {
      expect(preset.selections.length).toBeGreaterThanOrEqual(2);
      for (const { provider, model } of preset.selections) expect(known.has(`${provider}/${model}`)).toBe(true);
    }
  });

  it('funciona com o catálogo da demonstração', () => {
    expect(arenaPresets(demoModels).map(({ id }) => id)).toContain('claude-vs-gemini');
  });
});

describe('validateArenaForm', () => {
  const models = [claude, gemini, codex];
  const projects = ['p1', 'p2'];
  const valid: ArenaFormDraft = {
    projectId: 'p1', title: 'Refatorar', goal: 'Faça isto', baseRef: 'HEAD',
    competitors: [{ provider: 'claudeAgent', model: 'claude-opus', reasoning: 'high' }, { provider: 'antigravity', model: 'gemini-pro', reasoning: '' }],
  };
  const check = (patch: Partial<ArenaFormDraft>) => validateArenaForm({ ...valid, ...patch }, models, projects);

  it('aceita um duelo completo, com 2 ou 3 competidores', () => {
    expect(check({}).ok).toBe(true);
    expect(check({ competitors: [...valid.competitors, { provider: 'codex', model: 'gpt-codex', reasoning: '' }] }).ok).toBe(true);
  });

  it('exige um projeto existente', () => {
    expect(check({ projectId: '' }).errors.project).toBeTruthy();
    expect(check({ projectId: 'outro' }).errors.project).toBeTruthy();
  });

  it('título: obrigatório, até 120, sem controle nem hífen no início (como no servidor)', () => {
    expect(check({ title: '   ' }).errors.title).toBeTruthy();
    expect(check({ title: 'a'.repeat(ARENA_TITLE_MAX) }).errors.title).toBeUndefined();
    expect(check({ title: 'a'.repeat(ARENA_TITLE_MAX + 1) }).errors.title).toBeTruthy();
    expect(check({ title: '-flag' }).errors.title).toBeTruthy();
    expect(check({ title: 'linha\noutra' }).errors.title).toBeTruthy();
    expect(check({ title: '  ok  ' }).errors.title).toBeUndefined();
  });

  it('objetivo: obrigatório e até 20.000 caracteres', () => {
    expect(check({ goal: '  \n ' }).errors.goal).toBeTruthy();
    expect(check({ goal: 'x'.repeat(ARENA_GOAL_MAX) }).errors.goal).toBeUndefined();
    expect(check({ goal: 'x'.repeat(ARENA_GOAL_MAX + 1) }).errors.goal).toBeTruthy();
  });

  it('base Git: obrigatória, até 120 e uma ref simples e segura', () => {
    expect(check({ baseRef: '' }).errors.baseRef).toBeTruthy();
    for (const ok of ['HEAD', 'main', 'origin/main', 'feat/x-1.2', 'v1.0@abc']) expect(check({ baseRef: ok }).errors.baseRef).toBeUndefined();
    for (const bad of ['-x', 'a..b', 'a b', 'a;b', '/main', 'a$b', 'x'.repeat(121)]) expect(check({ baseRef: bad }).errors.baseRef).toBeTruthy();
  });

  it('exige de 2 a 3 competidores com modelo do catálogo', () => {
    expect(check({ competitors: [valid.competitors[0]] }).errors.competitors).toBeTruthy();
    expect(check({ competitors: [...valid.competitors, ...valid.competitors] }).errors.competitors).toBeTruthy();
    const empty = check({ competitors: [valid.competitors[0], emptySelection()] });
    expect(empty.ok).toBe(false);
    expect(empty.errors.competitorErrors).toEqual([undefined, 'Escolha um modelo.']);
    expect(check({ competitors: [valid.competitors[0], { provider: 'x', model: 'inexistente', reasoning: '' }] }).errors.competitorErrors[1]).toBeTruthy();
  });

  it('raciocínio precisa existir no modelo escolhido', () => {
    expect(check({ competitors: [{ ...valid.competitors[0], reasoning: 'ultra' }, valid.competitors[1]] }).errors.competitorErrors[0]).toBeTruthy();
    expect(check({ competitors: [valid.competitors[0], { ...valid.competitors[1], reasoning: 'high' }] }).errors.competitorErrors[1]).toBeTruthy();
    expect(check({ competitors: [{ ...valid.competitors[0], reasoning: '' }, valid.competitors[1]] }).ok).toBe(true);
  });

  it('monta o corpo do POST sem espaços sobrando e sem raciocínio vazio', () => {
    expect(arenaStartBody({ ...valid, title: '  Refatorar  ', goal: ' Faça isto \n', baseRef: ' HEAD ' })).toEqual({
      projectId: 'p1', title: 'Refatorar', goal: 'Faça isto', baseRef: 'HEAD',
      competitors: [{ provider: 'claudeAgent', model: 'claude-opus', reasoning: 'high' }, { provider: 'antigravity', model: 'gemini-pro' }],
    });
  });
});

describe('cronômetro', () => {
  const now = Date.parse('2026-01-01T00:10:00.000Z');

  it('usa durationMs quando o competidor já terminou', () => {
    expect(competitorElapsedMs(competitor('A', { durationMs: 258_000 }), now)).toBe(258_000);
    expect(competitorClock(competitor('A', { durationMs: 258_000 }), now)).toBe('4 min 18 s');
  });

  it('enquanto roda, conta de agora − startedAt', () => {
    const running = competitor('A', { status: 'rodando', durationMs: null, completedAt: null });
    expect(isLiveCompetitor(running)).toBe(true);
    expect(competitorElapsedMs(running, now)).toBe(600_000);
    expect(competitorClock(running, now)).toBe('10 min 00 s');
    expect(competitorElapsedMs(running, Date.parse('2025-12-31T00:00:00.000Z'))).toBe(0);
  });

  it('sem início o tempo é "—"', () => {
    const waiting = competitor('A', { status: 'pendente', startedAt: null, durationMs: null, completedAt: null });
    expect(isLiveCompetitor(waiting)).toBe(false);
    expect(competitorElapsedMs(waiting, now)).toBeNull();
    expect(competitorClock(waiting, now)).toBe('—');
  });

  it('quem falhou sem durationMs usa completedAt − startedAt e para de contar', () => {
    const failed = competitor('A', { status: 'falhou', durationMs: null, completedAt: '2026-01-01T00:01:30.000Z' });
    expect(isLiveCompetitor(failed)).toBe(false);
    expect(competitorElapsedMs(failed, now)).toBe(90_000);
    expect(competitorElapsedMs(competitor('A', { status: 'falhou', durationMs: null, completedAt: null }), now)).toBeNull();
  });
});

describe('rótulos em português', () => {
  it('traduz os estados do duelo e dos competidores', () => {
    expect(arenaStatusLabels).toEqual({ rodando: 'Em andamento', pronta_comparacao: 'Pronto para comparar', encerrada: 'Encerrado', cancelada: 'Cancelado' });
    expect(competitorStatusLabels).toEqual({
      pendente: 'Na fila', rodando: 'Trabalhando', esperando_voce: 'Precisa de você', concluido: 'Concluído', falhou: 'Falhou', descartado: 'Descartado', vencedor: 'Vencedor',
    });
  });

  it('mostra o progresso do duelo no singular e no plural', () => {
    const progress = (...statuses: ArenaCompetitor['status'][]) => arenaProgressText({ competitors: statuses.map((status, index) => competitor(index === 0 ? 'A' : 'B', { status })) });
    expect(progress('rodando', 'rodando')).toBe('0/2 terminaram');
    expect(progress('concluido', 'rodando')).toBe('1/2 terminou');
    expect(progress('concluido', 'falhou')).toBe('2/2 terminaram');
  });

  it('formata o resultado da limpeza por competidor', () => {
    expect(cleanupLine({ slot: 'B', ok: true, message: 'Ramo removido.' })).toBe('✓ Competidor B: Ramo removido.');
    expect(cleanupLine({ slot: 'C', ok: false, message: 'Pasta em uso.' })).toBe('✗ Competidor C: Pasta em uso.');
  });
});

describe('lista de duelos', () => {
  it('põe os ativos primeiro e, dentro do grupo, o mais recente', () => {
    const list = sortArenas([
      arena({ id: 'velho', status: 'encerrada', updatedAt: '2026-01-05T00:00:00.000Z' }),
      arena({ id: 'ativo-antigo', status: 'rodando', updatedAt: '2026-01-01T00:00:00.000Z' }),
      arena({ id: 'ativo-novo', status: 'pronta_comparacao', updatedAt: '2026-01-02T00:00:00.000Z' }),
      arena({ id: 'cancelado', status: 'cancelada', updatedAt: '2026-01-06T00:00:00.000Z' }),
    ]);
    expect(list.map(({ id }) => id)).toEqual(['ativo-novo', 'ativo-antigo', 'cancelado', 'velho']);
  });

  it('conta só os duelos ativos', () => {
    expect(activeArenaCount([arena(), arena({ status: 'rodando' }), arena({ status: 'encerrada' }), arena({ status: 'cancelada' })])).toBe(2);
    expect(activeArenaCount(undefined)).toBe(0);
  });
});

describe('métricas comparativas', () => {
  const rowOf = (rows: ReturnType<typeof arenaMetricRows>, id: string) => rows.find(row => row.id === id)!;
  const flags = (rows: ReturnType<typeof arenaMetricRows>, id: string) => rowOf(rows, id).cells.map(({ best }) => best);

  it('traz as linhas pedidas, na ordem', () => {
    expect(arenaMetricRows([competitor('A'), competitor('B')]).map(({ label }) => label))
      .toEqual(['Arquivos', '+ / − linhas', 'Verificações', 'Tempo', 'Contexto/Tokens', 'Semáforo']);
  });

  it('destaca o menor tempo e o melhor semáforo', () => {
    const rows = arenaMetricRows([
      competitor('A', { durationMs: 258_000, trust: 'verde' }),
      competitor('B', { durationMs: 372_000, trust: 'amarelo' }),
    ]);
    expect(flags(rows, 'time')).toEqual([true, false]);
    expect(rowOf(rows, 'time').cells.map(({ text }) => text)).toEqual(['4 min 18 s', '6 min 12 s']);
    expect(flags(rows, 'trust')).toEqual([true, false]);
    expect(rowOf(rows, 'trust').cells.map(({ text }) => text)).toEqual(['Verde', 'Amarelo']);
  });

  it('destaca quem passou em mais verificações (a partir dos boletins)', () => {
    const rows = arenaMetricRows([competitor('A'), competitor('B')], {
      A: { trust: 'verde', checksPassed: 3, checksTotal: 3 }, B: { trust: 'verde', checksPassed: 1, checksTotal: 2 },
    });
    expect(rowOf(rows, 'checks').cells.map(({ text }) => text)).toEqual(['3/3 passaram', '1/2 passaram']);
    expect(flags(rows, 'checks')).toEqual([true, false]);
  });

  it('o semáforo do boletim (com a verificação real) vale mais que o do duelo', () => {
    const rows = arenaMetricRows([competitor('A', { trust: 'verde' }), competitor('B', { trust: 'verde' })], {
      A: { trust: 'vermelho', checksPassed: 0, checksTotal: 1 },
    });
    expect(rowOf(rows, 'trust').cells.map(({ text }) => text)).toEqual(['Vermelho', 'Verde']);
    expect(flags(rows, 'trust')).toEqual([false, true]);
  });

  it('empate e valor sem par não destacam ninguém', () => {
    const tie = arenaMetricRows([competitor('A', { durationMs: 100_000 }), competitor('B', { durationMs: 100_000 })]);
    expect(flags(tie, 'time')).toEqual([false, false]);
    expect(flags(tie, 'trust')).toEqual([false, false]);
    const lonely = arenaMetricRows([competitor('A'), competitor('B', { status: 'rodando', durationMs: null, completedAt: null })]);
    expect(flags(lonely, 'time')).toEqual([false, false]);
    expect(rowOf(lonely, 'time').cells.map(({ text }) => text)).toEqual(['5 min 00 s', '—']);
  });

  it('em duelo de 3, empatados no melhor continuam ambos destacados', () => {
    const rows = arenaMetricRows([competitor('A', { durationMs: 60_000 }), competitor('B', { durationMs: 60_000 }), competitor('C', { durationMs: 90_000 })]);
    expect(flags(rows, 'time')).toEqual([true, true, false]);
  });

  it('arquivos, linhas e tokens são só informativos (sem destaque)', () => {
    const rows = arenaMetricRows([competitor('A', { changedFiles: 1, tokensUsed: 5_000 }), competitor('B', { changedFiles: 9, tokensUsed: 900_000 })]);
    for (const id of ['files', 'lines', 'tokens']) expect(flags(rows, id)).toEqual([false, false]);
    expect(rowOf(rows, 'lines').cells[0].text).toBe('+10 / −2');
    expect(rowOf(rows, 'tokens').cells.map(({ text }) => text)).toEqual(['5k', '900k']);
  });

  it('as métricas só aparecem quando o competidor termina', () => {
    const rows = arenaMetricRows([competitor('A', { status: 'rodando', durationMs: null, completedAt: null, changedFiles: 4, trust: 'verde' }), competitor('B')]);
    expect(rowOf(rows, 'files').cells.map(({ text }) => text)).toEqual(['—', '3']);
    expect(rowOf(rows, 'trust').cells.map(({ text }) => text)).toEqual(['—', 'Verde']);
  });

  it('nunca declara um vencedor sozinha', () => {
    const rows = arenaMetricRows([competitor('A', { durationMs: 1 }), competitor('B', { durationMs: 2 })]);
    expect(JSON.stringify(rows)).not.toMatch(/vencedor/i);
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(['cells', 'id', 'label']);
  });

  it('resume o boletim ignorando falhas antigas já superadas', () => {
    expect(summarizeReport({ trust: 'amarelo', checks: [
      { label: 'Testes', command: 'npm test', status: 'falhou', superseded: true },
      { label: 'Testes', command: 'npx vitest run', status: 'passou' },
      { label: 'Build', command: 'npm run build', status: 'falhou' },
    ] })).toEqual({ trust: 'amarelo', checksPassed: 1, checksTotal: 2 });
  });
});

describe('eleger o vencedor', () => {
  it('só habilita com o duelo pronto e o competidor concluído', () => {
    const ready = arena();
    expect(canPickWinner(ready, competitor('A'))).toBe(true);
    for (const status of ['pendente', 'rodando', 'esperando_voce', 'falhou', 'descartado', 'vencedor'] as const) {
      expect(canPickWinner(ready, competitor('A', { status }))).toBe(false);
    }
    for (const status of ['rodando', 'encerrada', 'cancelada'] as const) expect(canPickWinner(arena({ status }), competitor('A'))).toBe(false);
  });

  it('explica por que o botão está desligado', () => {
    expect(pickWinnerBlockedReason(arena(), competitor('A'))).toBeNull();
    expect(pickWinnerBlockedReason(arena({ status: 'rodando' }), competitor('A'))).toMatch(/terminarem/);
    expect(pickWinnerBlockedReason(arena({ status: 'encerrada' }), competitor('A'))).toMatch(/encerrado/);
    expect(pickWinnerBlockedReason(arena({ status: 'cancelada' }), competitor('A'))).toMatch(/cancelado/);
    expect(pickWinnerBlockedReason(arena(), competitor('A', { status: 'falhou' }))).toMatch(/falhou/);
    expect(pickWinnerBlockedReason(arena(), competitor('A', { status: 'rodando' }))).toMatch(/concluído/);
  });

  it('só dá para cancelar duelo ativo', () => {
    expect(canCancelArena(arena({ status: 'rodando' }))).toBe(true);
    expect(canCancelArena(arena({ status: 'pronta_comparacao' }))).toBe(true);
    expect(canCancelArena(arena({ status: 'encerrada' }))).toBe(false);
    expect(canCancelArena(arena({ status: 'cancelada' }))).toBe(false);
  });

  it('as 3 opções viram { action, cleanupLosers } do servidor', () => {
    expect(winnerRequest('a1', 'B', 'squash')).toEqual({ arenaId: 'a1', slot: 'B', action: 'squash', cleanupLosers: true });
    expect(winnerRequest('a1', 'A', 'merge')).toEqual({ arenaId: 'a1', slot: 'A', action: 'merge', cleanupLosers: true });
    expect(winnerRequest('a1', 'C', 'keep_branch')).toEqual({ arenaId: 'a1', slot: 'C', action: 'keep_branch', cleanupLosers: true });
  });

  it('as opções têm os textos pedidos, no singular (2 competidores) e no plural (3)', () => {
    expect(winnerOptions.map(({ id }) => id)).toEqual(['squash', 'merge', 'keep_branch']);
    expect(winnerOptions.map(option => option.label(1))).toEqual([
      'Squash & Aplicar + Limpar perdedor', 'Merge + Limpar perdedor', 'Manter ramo para abrir PR + Limpar perdedor',
    ]);
    expect(winnerOptions[0].label(2)).toBe('Squash & Aplicar + Limpar perdedores');
  });
});

describe('dados para o mapa', () => {
  const visible = new Set(['thread-A', 'thread-B', 'thread-C']);

  it('dá o selo 🥊 A/B/C e uma linha entre os dois competidores', () => {
    const data = arenaMapData([arena()], visible);
    expect([...data.badges]).toEqual([['thread-A', '🥊 A'], ['thread-B', '🥊 B']]);
    expect(data.pairs).toEqual([['thread-A', 'thread-B']]);
    expect(arenaBadge('C')).toBe('🥊 C');
  });

  it('em duelo de 3 liga todos entre si (triângulo)', () => {
    const data = arenaMapData([arena({ competitors: [competitor('C'), competitor('A'), competitor('B')] })], visible);
    expect([...data.badges.values()]).toEqual(['🥊 A', '🥊 B', '🥊 C']);
    expect(data.pairs).toEqual([['thread-A', 'thread-B'], ['thread-A', 'thread-C'], ['thread-B', 'thread-C']]);
  });

  it('ignora duelos que não estão ativos', () => {
    for (const status of ['encerrada', 'cancelada'] as const) {
      expect(arenaMapData([arena({ status })], visible)).toEqual({ badges: new Map(), pairs: [] });
    }
    expect(arenaMapData([arena({ status: 'rodando' })], visible).pairs).toHaveLength(1);
  });

  it('ignora competidores sem herói no mapa ou sem conversa, e não liga um herói sozinho', () => {
    const half = arenaMapData([arena()], new Set(['thread-A']));
    expect([...half.badges]).toEqual([['thread-A', '🥊 A']]);
    expect(half.pairs).toEqual([]);
    const noThread = arenaMapData([arena({ competitors: [competitor('A'), competitor('B', { threadId: null })] })], visible);
    expect([...noThread.badges.keys()]).toEqual(['thread-A']);
    expect(noThread.pairs).toEqual([]);
    expect(arenaMapData([], visible)).toEqual({ badges: new Map(), pairs: [] });
  });

  it('separa os pares de duelos diferentes', () => {
    const other = arena({ id: 'a2', competitors: [competitor('A', { threadId: 'x1' }), competitor('B', { threadId: 'x2' })] });
    const data = arenaMapData([arena(), other], new Set(['thread-A', 'thread-B', 'x1', 'x2']));
    expect(data.pairs).toEqual([['thread-A', 'thread-B'], ['x1', 'x2']]);
  });
});
