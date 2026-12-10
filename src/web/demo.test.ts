import { describe, expect, it, vi } from 'vitest';
import type { GithubProjectSnapshot, RepoHealthView, RunnerProcessView } from '../shared/types';
import { getJson } from './api';
import { demoArenaCancel, demoArenaPick, demoArenas, demoArenaStart, demoCommands, demoDelivery, demoEnergy, demoModels, demoObsidian, demoRepoDocFile, demoRepoDocs, demoRepoTodoToggle, demoSentinels, demoRunnerList, demoRunnerLogs, demoRunnerScripts, demoSquads, demoThread, demoThreadHistory, demoWorld } from './demo';
import { issueMissionDraft } from './githubView';
import { buildErrorBlock, errorActionLabel } from './runnerView';

const world = demoWorld(0);

describe('consultas da demonstração', () => {
  it('fornece dados locais para as telas sem chamar fetch', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('location', new URL('http://127.0.0.1:4317/?demo=1'));
    try {
      const fixtures = {
        '/api/energy': demoEnergy,
        '/api/obsidian/project?projectId=demo-p0': demoObsidian('demo-p0'),
        '/api/delivery?id=demo-done-0': demoDelivery('demo-done-0'),
        '/api/squads': demoSquads(),
        '/api/sentinels': demoSentinels,
        '/api/thread?id=demo-1-0': demoThread('demo-1-0'),
        '/api/thread?id=demo-2-0': demoThread('demo-2-0'),
        '/api/thread/history?id=demo-1-0&messages=500': demoThreadHistory('demo-1-0'),
        '/api/models': demoModels,
        '/api/commands': demoCommands,
      };
      for (const [url, fixture] of Object.entries(fixtures)) expect(await getJson(url)).toEqual(fixture);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('mostra uma entrega concluída com opções de aceitar e descartar, sem imagens de API', () => {
    expect(demoDelivery('demo-done-0')).toMatchObject({
      state: 'concluido', isWorktree: true, canMerge: true, canDiscard: true, targetBranch: 'main', images: [],
    });
  });
});

describe('Docs & Tarefas na demonstração', () => {
  it('lista documentos e tarefas, lê um doc e sinaliza o cofre como configurado', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('location', new URL('http://127.0.0.1:4317/?demo=1'));
    try {
      const view = await getJson<ReturnType<typeof demoRepoDocs>>('/api/docs/project?projectId=demo-p0');
      expect(view.available).toBe(true);
      expect(view.docs.map(({ file }) => file)).toEqual(['README.md', 'TODO.md', 'AGENTS.md', 'docs/PLANO.md']);
      expect(view.todos.some(({ done }) => done)).toBe(true);
      expect(view.todos.some(({ done }) => !done)).toBe(true);
      const file = await getJson<{ file: string; markdown: string }>('/api/docs/file?projectId=demo-p0&file=README.md');
      expect(file.markdown).toContain('## Como rodar');
      await expect(getJson('/api/docs/file?projectId=demo-p0&file=../x.md')).rejects.toMatchObject({ status: 404 });
      expect(await getJson<ReturnType<typeof demoRepoDocs>>('/api/docs/project?projectId=nao-existe')).toMatchObject({ available: false, docs: [], todos: [] });
      expect(demoObsidian('demo-p0')).toMatchObject({ configured: true, found: true });
      expect(demoObsidian('nao-existe')).toMatchObject({ configured: true, found: false, available: false });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('marca e desmarca uma tarefa só no estado da aba, conferindo o texto da linha', () => {
    const otherBefore = demoRepoDocs('demo-p2');
    const open = demoRepoDocs('demo-p1').todos.find(({ done }) => !done)!;
    const input = { projectId: 'demo-p1', file: open.file, line: open.lineNumber, text: open.text, done: true };
    expect(demoRepoTodoToggle({ ...input, text: 'Outro texto' })).toMatchObject({ ok: false, status: 409 });
    expect(demoRepoTodoToggle({ ...input, file: 'nao-existe.md' })).toMatchObject({ ok: false, status: 404 });
    const marked = demoRepoTodoToggle(input);
    expect(marked.ok && marked.data.todos.find(({ file, lineNumber }) => file === open.file && lineNumber === open.lineNumber)).toMatchObject({ done: true });
    expect(demoRepoDocFile('demo-p1', open.file)?.markdown).toContain(`- [x] ${open.text}`);
    const reopened = demoRepoTodoToggle({ ...input, done: false });
    expect(reopened.ok && reopened.data.todos.find(({ file, lineNumber }) => file === open.file && lineNumber === open.lineNumber)).toMatchObject({ done: false });
    // Outro projeto da demonstração não é afetado.
    expect(demoRepoDocs('demo-p2')).toEqual(otherBefore);
  });
});

describe('demoThread', () => {
  it('mostra perguntas, equipe, progresso e exemplos de Markdown no chat principal', () => {
    const chat = demoThread('demo-1-0');
    expect(chat.questions).toHaveLength(2);
    expect(chat.subagents[0]).toMatchObject({ id: 'demo-1-1', canOpen: true });
    expect(chat.todos.some(({ done }) => done)).toBe(true);
    expect(chat.items.some(({ kind, text }) => kind === 'ia' && text.includes('| Tela |') && text.includes('```bash'))).toBe(true);
    expect(chat.items.some(({ kind, running }) => kind === 'ferramenta' && running)).toBe(true);
    expect(chat).toMatchObject({ hasProposedPlan: false, branch: 'feat/primeira-entrega', pullRequests: [{ number: 42 }] });
  });

  it('oferece o histórico completo e o radar de cache na conversa principal', () => {
    const chat = demoThread('demo-1-0');
    expect(chat.hasOlder).toBe(true);
    expect(chat.contextTelemetry).toMatchObject({ cacheHitPercent: 98, cachedInputTokens: 219480 });
    const history = demoThreadHistory('demo-1-0');
    expect(history.total).toBe(history.items.length);
    expect(history.items.length).toBeGreaterThan(chat.items.filter(({ kind }) => kind === 'voce' || kind === 'ia').length);
    expect(demoThread('demo-2-0').hasOlder).toBe(false);
  });

  it('demonstra a aprovação em outra conversa sem perguntas', () => {
    const chat = demoThread('demo-2-0');
    expect(chat).toMatchObject({ hasProposedPlan: true, questions: [] });
    expect(chat.items.some(({ kind }) => kind === 'plano')).toBe(true);
  });
});

describe('demoWorld', () => {
  it('mostra as duas campanhas com projetos, receitas e conversas existentes', () => {
    const squads = demoSquads();
    expect(squads.campaigns).toEqual(world.campaigns);
    expect(squads.campaigns.map(({ projectTitle, status, currentStageIndex }) => [projectTitle, status, currentStageIndex]))
      .toEqual([['loja-demo', 'rodando', 1], ['CodeCraft', 'aguardando_aprovacao', 0]]);
    for (const campaign of squads.campaigns) {
      expect(world.projects.some(project => project.id === campaign.projectId)).toBe(true);
      expect(squads.recipes.some(recipe => recipe.id === campaign.recipeId)).toBe(true);
      for (const { threadId } of campaign.runs) if (threadId) {
        expect(world.allHeroes.some(hero => hero.id === threadId && hero.projectId === campaign.projectId)).toBe(true);
        expect(demoThread(threadId).projectId).toBe(campaign.projectId);
      }
    }
  });
  it('ocupa as nove vagas de 0 a 8 sem repetição', () => {
    expect(world.projects.map(({ slot }) => slot)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('associa todos os heróis a projetos existentes', () => {
    const projectIds = new Set(world.projects.map(({ id }) => id));
    for (const hero of world.heroes) expect(projectIds.has(hero.projectId)).toBe(true);
  });

  it('preenche o primeiro pátio com cinco tarefas na demonstração padrão', () => {
    expect(world.heroes.filter(({ projectId }) => projectId === 'demo-p0')).toHaveLength(5);
  });

  it('mostra dez tarefas simultâneas com metadados no modo stress', () => {
    const stress = demoWorld(0, true);
    const crew = stress.heroes.filter(({ projectId }) => projectId === 'demo-p0');
    expect(crew).toHaveLength(10);
    expect(new Set(crew.map(({ title }) => title)).size).toBe(10);
    expect(crew.every(({ state, title, detail, branch, mana }) => state === 'trabalhando' && title && detail && branch && mana)).toBe(true);
    expect(crew.some(({ pullRequests }) => pullRequests.length > 0)).toBe(true);
    expect(crew.some(({ parentId }) => parentId === 'demo-0-0')).toBe(true);
    expect(demoThread(crew[9].id).title).toBe(crew[9].title);
  });

  it('mostra o líder da vaga 1 esperando pelo usuário', () => {
    expect(world.heroes.find(({ id }) => id === 'demo-1-0')?.state).toBe('esperando_voce');
  });

  it('alterna o estado do implementador da vaga 3 a cada seis passos', () => {
    const stateAt = (step: number) => demoWorld(step).heroes.find(({ id }) => id === 'demo-3-0')?.state;
    expect([0, 5, 6, 11, 12].map(stateAt)).toEqual([
      'trabalhando', 'trabalhando', 'concluido', 'concluido', 'trabalhando',
    ]);
  });
});

describe('Arena na demonstração', () => {
  it('traz um duelo pronto para comparar (A verde, B amarelo) e um em andamento, com heróis no mundo', () => {
    const arenas = world.arenas ?? [];
    const ready = arenas.find(({ status }) => status === 'pronta_comparacao')!;
    expect(ready.competitors.map(({ slot, status, trust }) => [slot, status, trust])).toEqual([['A', 'concluido', 'verde'], ['B', 'concluido', 'amarelo']]);
    expect(ready.competitors.every(({ summary, changedFiles, durationMs }) => summary.length > 0 && changedFiles > 0 && durationMs !== null)).toBe(true);
    expect(arenas.filter(({ status }) => status === 'rodando')).toHaveLength(1);
    for (const { threadId } of arenas.flatMap(({ competitors }) => competitors)) {
      expect(world.allHeroes.some(hero => hero.id === threadId)).toBe(true);
      expect(world.projects.some(project => project.id === world.allHeroes.find(hero => hero.id === threadId)?.projectId)).toBe(true);
    }
  });

  it('responde às consultas de /api/arenas e dos boletins sem chamar fetch', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('location', new URL('http://127.0.0.1:4317/?demo=1'));
    try {
      expect(await getJson('/api/arenas')).toEqual({ ok: true, arenas: demoArenas() });
      const a = await getJson<ReturnType<typeof demoDelivery>>('/api/delivery?id=demo-arena-1-A');
      const b = await getJson<ReturnType<typeof demoDelivery>>('/api/delivery?id=demo-arena-1-B');
      expect([a.trust, b.trust]).toEqual(['verde', 'amarelo']);
      expect(a.diffText).not.toBe(b.diffText);
      expect(b.checks.some(({ status }) => status === 'falhou')).toBe(true);
      expect(a.aiSummary).toContain('Claude Opus');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('eleger e cancelar respondem com sucesso fictício e mudam só o estado da demonstração', () => {
    const picked = demoArenaPick({ arenaId: 'demo-arena-1', slot: 'A', action: 'squash', cleanupLosers: true });
    expect(picked.ok).toBe(true);
    if (picked.ok) {
      expect(picked.data.arena).toMatchObject({ status: 'encerrada', winnerSlot: 'A' });
      expect(picked.data.arena.competitors.map(({ status }) => status)).toEqual(['vencedor', 'descartado']);
      expect(picked.data.cleanup).toEqual([{ slot: 'B', ok: true, message: expect.any(String) }]);
    }
    expect(demoArenaPick({ arenaId: 'demo-arena-1', slot: 'A', action: 'merge', cleanupLosers: true })).toMatchObject({ ok: false, status: 409 });
    const cancelled = demoArenaCancel('demo-arena-2', true);
    expect(cancelled.ok && cancelled.data.arena.status).toBe('cancelada');
    expect(demoArenaCancel('demo-arena-2', false)).toMatchObject({ ok: false, status: 409 });
    expect(demoArenaCancel('nao-existe', false)).toMatchObject({ ok: false, status: 404 });
    const started = demoArenaStart({ projectId: 'demo-p0', title: 'Novo', goal: 'Meta', baseRef: 'HEAD',
      competitors: [{ provider: 'claudeAgent', model: 'claude-opus', reasoning: 'high' }, { provider: 'antigravity', model: 'gemini-pro' }] });
    expect(started.ok && started.data.arena).toMatchObject({ status: 'rodando', projectTitle: 'loja-demo', competitors: [{ slot: 'A' }, { slot: 'B' }] });
    expect(demoArenas()[0].title).toBe('Novo');
  });
});

describe('v5.0 completa na demonstração (Y14)', () => {
  async function demoGet<T>(path: string): Promise<T> {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('location', new URL('http://127.0.0.1:4317/?demo=1'));
    try {
      const result = await getJson<T>(path);
      expect(fetch).not.toHaveBeenCalled();
      return result;
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it('raio-X com main e feat/pix, arquivos sujos e ahead/behind', async () => {
    const { items } = await demoGet<{ ok: true; items: Record<string, RepoHealthView> }>('/api/repo-health');
    const all = Object.values(items);
    expect(all.map(({ branch }) => branch)).toEqual(expect.arrayContaining(['main', 'feat/pix']));
    const pix = all.find(({ branch }) => branch === 'feat/pix')!;
    expect(pix).toMatchObject({ isGit: true, detached: false, githubRepo: expect.any(String) });
    expect(pix.dirtyCount).toBeGreaterThan(0);
    expect(pix.ahead).toBeGreaterThan(0);
    expect(pix.behind).toBeGreaterThan(0);
    expect(all.some(({ branch, dirtyCount }) => branch === 'main' && dirtyCount > 0)).toBe(true);
    expect(world.projects.every(({ id }) => items[id])).toBe(true);
  });

  it('telemetria da conversa traz cache lido e a hora em que o cache esfria, e o histórico completo vem do demo', async () => {
    const chat = await demoGet<ReturnType<typeof demoThread>>('/api/thread?id=demo-1-0');
    expect(chat.contextTelemetry).toMatchObject({ cachedInputTokens: 219480, inputTokens: 223955, cacheHitPercent: 98 });
    const expires = Date.parse(chat.contextTelemetry?.promptCacheExpiresAt ?? '');
    expect(Number.isFinite(expires)).toBe(true);
    expect(expires).toBeGreaterThan(Date.now());
    expect(chat.hasOlder).toBe(true);
    const history = await demoGet<ReturnType<typeof demoThreadHistory>>('/api/thread/history?id=demo-1-0&messages=500');
    expect(history.items.length).toBeGreaterThan(chat.items.filter(({ kind }) => kind === 'voce' || kind === 'ia').length);
    expect(history.items[0].text).toContain('resumo de cobrança');
  });

  it('GitHub: PRs com CI verde e vermelho e três issues abertas que viram missão', async () => {
    const github = await demoGet<GithubProjectSnapshot>('/api/github/project?projectId=demo-p0');
    expect(github).toMatchObject({ available: true, repo: 'exemplo/loja-demo' });
    expect(github.prs.map(({ ci }) => ci)).toEqual(expect.arrayContaining(['verde', 'vermelho']));
    expect(github.prs.every(({ state }) => state === 'OPEN')).toBe(true);
    expect(github.issues).toHaveLength(3);
    for (const issue of github.issues) {
      expect(issueMissionDraft(issue)).toMatchObject({ draftTitle: expect.stringContaining(`#${issue.number}`), draftText: expect.stringContaining(issue.url) });
    }
  });

  it('Forja: scripts dev/test/build, dev rodando em localhost:5173 e test falho com o botão de enviar erro', async () => {
    const scripts = await demoGet<ReturnType<typeof demoRunnerScripts>>('/api/runner/scripts?projectId=demo-p0');
    expect(scripts.scripts.filter(({ source }) => source === 'package.json').map(({ name }) => name)).toEqual(expect.arrayContaining(['dev', 'test', 'build']));
    const { processes } = demoRunnerList();
    const byName = (name: string) => processes.find(process => process.projectId === 'demo-p0' && process.scriptName === name) as RunnerProcessView;
    expect(byName('dev')).toMatchObject({ status: 'running', previewUrls: ['http://localhost:5173/'] });
    expect(byName('test')).toMatchObject({ status: 'failed', exitCode: 1 });
    expect(errorActionLabel(byName('test'))).toContain('🩺');
    const lines = demoRunnerLogs(byName('test').runId)!.lines;
    expect(buildErrorBlock(byName('test'), lines)).toContain('AssertionError');
  });

  it('docs do repositório: README.md e TODO.md com caixas de seleção que alternam só na aba', () => {
    const view = demoRepoDocs('demo-p0');
    expect(view.docs.map(({ file }) => file)).toEqual(expect.arrayContaining(['README.md', 'TODO.md']));
    const todo = view.todos.filter(({ file }) => file === 'TODO.md');
    expect(todo.some(({ done }) => done)).toBe(true);
    expect(todo.filter(({ done }) => !done).length).toBeGreaterThanOrEqual(3);
    const open = todo.find(({ done }) => !done)!;
    const toggled = demoRepoTodoToggle({ projectId: 'demo-p0', file: 'TODO.md', line: open.lineNumber, text: open.text, done: true });
    expect(toggled.ok && toggled.data.todos.find(({ file, lineNumber }) => file === 'TODO.md' && lineNumber === open.lineNumber)).toMatchObject({ done: true });
    expect(demoRepoDocFile('demo-p0', 'TODO.md')?.markdown).toContain(`- [x] ${open.text}`);
    demoRepoTodoToggle({ projectId: 'demo-p0', file: 'TODO.md', line: open.lineNumber, text: open.text, done: false });
  });

  it('Arena: duelo pronto Claude vs Gemini com diffs diferentes e outro duelo rodando', async () => {
    // Os testes acima elegem e cancelam duelos no estado do módulo: este começa com módulos novos.
    vi.resetModules();
    const { demoArenas: freshArenas, demoDelivery: freshDelivery } = await import('./demo');
    const arenas = freshArenas();
    const ready = arenas.find(({ status }) => status === 'pronta_comparacao')!;
    expect(ready.competitors.map(({ provider }) => provider)).toEqual(['claudeAgent', 'antigravity']);
    expect(ready.competitors.map(({ label }) => label)).toEqual([expect.stringContaining('Claude'), expect.stringContaining('Gemini')]);
    expect(arenas.some(({ status }) => status === 'rodando')).toBe(true);
    const [a, b] = ready.competitors.map(({ threadId }) => freshDelivery(threadId ?? ''));
    expect(a.diffText).not.toBe(b.diffText);
    expect(a.diffText.length).toBeGreaterThan(0);
    expect(b.diffText.length).toBeGreaterThan(0);
    expect([a.trust, b.trust]).toEqual(['verde', 'amarelo']);
  });
});
