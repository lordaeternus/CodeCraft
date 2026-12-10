import { BUILTIN_RECIPES, SENTINEL_PRESETS } from '../shared/presets';
import type { ArenaCompetitor, ArenaMatch, BriefingItem, CampaignRun, GithubIssueView, GithubPrView, GithubProjectSnapshot, ProjectScriptSpec, RepoHealthView, RunnerLogEvent, RunnerProcessView, RunnerScriptsView, RunnerVerifyResult, SentinelsSnapshot } from '../shared/types';
import type { ArenaCancelReply, ArenaPickReply, ArenaResult, ArenaStartReply, JsonPostResult, RunnerResult, RunnerStreamHandlers } from './api';
import { LEVEL_THRESHOLDS, SLOT_COLORS } from '../shared/layout';
import type { Activity, ChatItem, ConfigView, DeliveryReportView, EnergySnapshot, HeroState, HeroView, ModelOption, ObsidianProjectView, ProviderEnergyView, RepoDocFileView, RepoDocsView, RepoTodoView, Role, SlashCommandView, ThreadRow, ThreadView, WorldState } from '../shared/types';

const demoCodex: ModelOption = { provider: 'demo', model: 'omniroute/codex', label: 'Codex (OmniRoute)' };
const favorites: ModelOption[] = [{ provider: 'claudeAgent', model: 'claude-opus', label: 'Claude Opus', reasoning: {
  id: 'effort', default: 'medium', options: [{ id: 'medium', label: 'Médio' }, { id: 'high', label: 'Alto' }],
} }, { provider: 'antigravity', model: 'gemini-pro', label: 'Gemini Pro' }];
export const demoCommands = { items: [
  { name: 'compact', description: 'Resume a conversa para liberar memória.', hint: '<instruções opcionais>', kind: 'comando' },
  { name: 'esquadrao', description: 'Fluxo de entrega orquestrado.', hint: '', kind: 'skill' },
  { name: 'executar-plano', description: 'Executa um plano escrito etapa por etapa.', hint: '', kind: 'skill' },
] satisfies SlashCommandView[] };
export const demoModels = { favorites, all: [...favorites, demoCodex] };

const energyCheckedAt = Date.now();
const withoutMeter = (provider: string, displayName: string): ProviderEnergyView => ({
  provider, displayName, status: 'pronto', planLabel: '', checkedAt: null, windows: [], resetCredits: 0,
  activeThreads: 1, limitResetAt: null, hasMeter: false, highestPercent: null,
  note: 'Ativo (sem medidor de cota no T3 Code).',
});
export const demoEnergy: EnergySnapshot = {
  providers: [
    {
      provider: 'claudeAgent', displayName: 'Claude', status: 'atencao', planLabel: 'Claude Max',
      checkedAt: new Date(energyCheckedAt).toISOString(),
      windows: [
        { id: 'five_hour', kind: 'session', label: 'Sessão', usedPercent: 84, resetsAt: new Date(energyCheckedAt + 2 * 60 * 60 * 1000).toISOString() },
        { id: 'seven_day', kind: 'weekly', label: 'Semanal', usedPercent: 35, resetsAt: null },
      ],
      resetCredits: 0, activeThreads: 2, limitResetAt: null, hasMeter: true, highestPercent: 84,
      note: 'Uso alto neste período.',
    },
    withoutMeter('antigravity', 'Antigravity'),
    withoutMeter('pi', 'Pi'),
  ],
  recommendedAlternative: { provider: 'antigravity', displayName: 'Antigravity', reason: 'Disponível sem aviso de limite.' },
};

const demoTimestamp = '2026-01-01T00:00:00.000Z';
const titles = ['loja-demo', 'guia-local', 'portal-cliente', 'painel-financeiro', 'indicadores', 'ReceitasDemo', 'guia-de-marca', 'CodeCraft', 'loja-vitrine'];
export const demoConfig: ConfigView = { rootFolder: '', obsidianVaultPath: '', slots: {}, colors: {}, folders: [], otherProjects: [] };

export function demoObsidian(projectId: string): ObsidianProjectView {
  const noteName = titles[Number(/^demo-p(\d+)$/.exec(projectId)?.[1])] ?? '';
  return {
    configured: true, found: !!noteName, available: !!noteName, vaultPath: '', noteName, updatedAt: noteName ? '2026-12-05' : '', hasDiary: !!noteName,
    summary: noteName ? `Memória de demonstração do projeto ${noteName}: contexto, andamento e próximos passos.` : '',
    stateBullets: noteName ? ['Primeira entrega revisada.', 'Validação final em andamento.'] : [],
    todos: noteName ? [
      { lineIndex: 12, text: 'Revisar os critérios de aceite da próxima entrega', done: false },
      { lineIndex: 13, text: 'Conferir o fluxo no celular', done: false },
      { lineIndex: 14, text: 'Registrar o resultado dos testes', done: true },
    ] : [],
    diary: noteName ? [
      { heading: '2026-12-05 — Revisão da entrega', bullets: ['Ajustamos o fluxo após a revisão.', 'Falta conferir no celular.'] },
      { heading: '2026-12-04 — Primeira validação', bullets: ['Os testes principais passaram.'] },
    ] : [],
    ...(!noteName && { reason: 'Projeto não encontrado na demonstração.' }),
  };
}

// ---- Docs e tarefas do repositório (a demonstração não lê disco: o estado vive só nesta aba) ----

const demoDocTemplates = (name: string): [string, string[]][] => [
  ['README.md', [
    `# ${name}`, '', 'Projeto de demonstração do CodeCraft: aqui o leitor mostra o README do repositório.', '', '## Como rodar', '',
    '```bash', 'npm install', 'npm run dev', '```', '', '## Próximos passos', '',
    '- [ ] Revisar o texto de boas-vindas', '- [ ] Conferir o fluxo no celular', '- [x] Configurar o ambiente local', '',
  ]],
  ['TODO.md', [
    '# Tarefas do projeto', '', 'Lista de demonstração: marque e desmarque as caixas aqui; cada tarefa também pode virar missão ou duelo.', '',
    '## Em andamento', '',
    '- [ ] Corrigir o login via Pix', '- [ ] Emitir o recibo em PDF', '- [x] Revisar as mensagens de cobrança', '',
    '## Depois', '',
    '- [ ] Exportar o resumo do mês em PDF', '- [ ] Documentar o fluxo de reembolso', '- [x] Configurar o ambiente local', '',
  ]],
  ['AGENTS.md', [
    '# Guia para agentes', '', 'Responda em português, rode os testes antes de entregar e não mexa em arquivos gerados.', '',
    '- [ ] Documentar as convenções de commit', '',
  ]],
  ['docs/PLANO.md', [
    '# Plano da próxima entrega', '', '| Etapa | Situação |', '| --- | --- |', '| Desenho | pronto |', '| Implementação | em andamento |', '',
    '- [ ] Escrever os testes do fluxo principal', '- [x] Definir os critérios de aceite', '',
  ]],
];

const demoDocState = new Map<string, Map<string, string[]>>();
const demoTodoPattern = /^[ \t]*[-*] \[([ xX])\] (.*\S.*)$/;

function demoDocsOf(projectId: string): Map<string, string[]> | null {
  const name = titles[Number(/^demo-p(\d+)$/.exec(projectId)?.[1])];
  if (!name) return null;
  if (!demoDocState.has(projectId)) demoDocState.set(projectId, new Map(demoDocTemplates(name)));
  return demoDocState.get(projectId) ?? null;
}

export function demoRepoDocs(projectId: string): RepoDocsView {
  const docs = demoDocsOf(projectId);
  if (!docs) return { available: false, docs: [], todos: [], reason: 'Projeto não encontrado na demonstração.' };
  const view: RepoDocsView = { available: true, docs: [], todos: [] };
  for (const [file, lines] of docs) {
    const found: RepoTodoView[] = lines.flatMap((line, index) => {
      const match = demoTodoPattern.exec(line);
      return match ? [{ file, lineNumber: index + 1, text: match[2].trim(), done: match[1] !== ' ' }] : [];
    });
    const content = lines.join('\n');
    view.docs.push({
      file, title: /^#{1,2} (.+)$/m.exec(content)?.[1] ?? file, sizeBytes: new TextEncoder().encode(content).length,
      todosOpen: found.filter(({ done }) => !done).length, todosDone: found.filter(({ done }) => done).length,
    });
    view.todos.push(...found);
  }
  return view;
}

export function demoRepoDocFile(projectId: string, file: string): RepoDocFileView | null {
  const lines = demoDocsOf(projectId)?.get(file);
  if (!lines) return null;
  const markdown = lines.join('\n');
  return { file, markdown, sizeBytes: new TextEncoder().encode(markdown).length };
}

export function demoRepoTodoToggle(input: { projectId: string; file: string; line: number; text: string; done: boolean }): JsonPostResult<RepoDocsView> {
  const lines = demoDocsOf(input.projectId)?.get(input.file);
  if (!lines) return { ok: false, status: 404, error: 'Documento não encontrado.' };
  const match = demoTodoPattern.exec(lines[input.line - 1] ?? '');
  if (!match || match[2].trim() !== input.text.trim()) {
    return { ok: false, status: 409, error: 'Essa tarefa mudou no arquivo desde a última leitura. Recarregue a lista e tente de novo.' };
  }
  lines[input.line - 1] = lines[input.line - 1].replace(/\[[ xX]\]/, input.done ? '[x]' : '[ ]');
  return { ok: true, data: demoRepoDocs(input.projectId) };
}

const cycle = ['editando', 'comando', 'testando', 'lendo'] as const;
const labels = {
  pensando: 'Pensando', editando: 'Editando', comando: 'Rodando comando', testando: 'Testando',
  lendo: 'Lendo', pesquisando: 'Pesquisando', delegando: 'Delegando', nenhuma: '',
} satisfies Record<Activity, string>;

function hero(slot: number, order: number, role: Role, title: string, activity: Activity, parentId: string | null = null): HeroView {
  return {
    id: `demo-${slot}-${order}`, projectId: `demo-p${slot}`, parentId, title, role,
    provider: 'demo', model: 'Demonstração', state: 'trabalhando',
    activity, label: labels[activity], detail: '', mana: null, canMessage: true,
    reasoningLevel: '', startedAt: null, updatedAt: demoTimestamp, branch: null, isWorktree: false, pullRequests: [],
    hasProposedPlan: false, lastError: null, usageLimitResetAt: null, pinned: false, unread: false, interactionMode: 'default',
  };
}

const yard = [
  ['lider', 'Planejar a entrega', 'delegando', 'docs/entrega.md', 'main'],
  ['implementador', 'Corrigir login Pix', 'editando', 'src/login.tsx', 'fix/login-pix'],
  ['revisor', 'Revisar cobranças', 'lendo', 'src/cobranca.ts', 'fix/login-pix'],
  ['batedor', 'Pesquisar CEP', 'pesquisando', 'API de endereços', 'main'],
  ['implementador', 'Emitir recibo PDF', 'comando', 'npm run build', 'feat/recibo'],
  ['implementador', 'Ajustar cadastro', 'editando', 'src/cadastro.tsx', 'feat/cadastro'],
  ['revisor', 'Testar reembolso', 'testando', 'npm test', 'fix/reembolso'],
  ['batedor', 'Mapear os planos', 'lendo', 'docs/planos.md', 'main'],
  ['implementador', 'Enviar lembretes', 'comando', 'npm run fila', 'feat/lembretes'],
  ['revisor', 'Validar desconto', 'testando', 'npm test', 'fix/desconto'],
] as const satisfies readonly (readonly [Role, string, Activity, string, string])[];
const demoStarted = Date.now() - 180_000;
/** O Prompt Cache da conversa de demonstração fica quente por 1 h a partir da abertura da aba (valor fixo: o painel compara o JSON a cada leitura). */
const demoCacheExpiresAt = new Date(Date.now() + 60 * 60_000).toISOString();

function demoCampaigns(): CampaignRun[] {
  const recipe = BUILTIN_RECIPES[0];
  return ([0, 7] as const).map(slot => {
    const running = slot === 0;
    const currentStageIndex = running ? 1 : 0;
    const updatedAt = running ? new Date(demoStarted).toISOString() : demoTimestamp;
    return {
      id: `demo-campaign-${slot}`, projectId: `demo-p${slot}`, projectTitle: titles[slot],
      recipeId: recipe.id, recipeName: recipe.name, stages: recipe.stages,
      title: running ? 'Corrigir login Pix' : 'Melhorar a leitura das placas',
      goal: running ? 'Corrigir o fluxo de login na cobrança via Pix.' : 'Melhorar a leitura das placas no mapa sem esconder os heróis.',
      worktreeBase: 'HEAD', branch: running ? 'fix/login-pix' : null, worktreePath: null,
      currentStageIndex, status: running ? 'rodando' : 'aguardando_aprovacao',
      reviewRound: 0, maxReviewRounds: 2, lastError: null, createdAt: demoTimestamp, updatedAt,
      runs: recipe.stages.map(({ name, role }, stageIndex) => ({
        stageIndex, name, role, threadId: stageIndex <= currentStageIndex ? `demo-${slot}-${stageIndex}` : null,
        status: stageIndex === 0 ? 'concluida' : stageIndex === currentStageIndex ? 'rodando' : 'pendente',
        outputSummary: stageIndex !== 0 ? '' : running ? 'Diagnóstico concluído. O ajuste será feito no ramo isolado.'
          : 'Plano pronto: aumentar o contraste das placas e conferir a leitura no celular.',
        startedAt: stageIndex <= currentStageIndex ? demoTimestamp : null,
        completedAt: stageIndex === 0 ? updatedAt : null,
      })),
    };
  });
}

export const demoSquads = () => ({ ok: true, recipes: BUILTIN_RECIPES, campaigns: demoCampaigns() });

// ---- Arena (demonstração): dois duelos fictícios e respostas locais. Nada é criado, aplicado ou apagado de verdade. ----

const demoArenaMinute = 60_000;

const demoArenaSummaryA = [
  '## O que o Claude Opus entregou', '',
  'Refatorei o **resumo de cobrança** em três passos:', '',
  '1. `totalDoMes` agora ignora itens cancelados.',
  '2. O título da tela passou a dizer *Resumo de cobrança*.',
  '3. Documentei a regra em `docs/cobranca.md` e cobri com um teste novo.', '',
  'Rodei `npm run typecheck`, `npx vitest run` e `npm run build`: tudo passou.',
].join('\n');

const demoArenaSummaryB = [
  '## O que o Gemini Pro entregou', '',
  'Reescrevi o cálculo do total com uma função auxiliar e atualizei a tela.', '',
  '- Criei `somarValidos` e passei a usá-la em `totalDoMes`.',
  '- Troquei o laço por `reduce`.',
  '- **Pendente:** um teste antigo falhou e não consegui ajustá-lo a tempo.',
].join('\n');

function demoArenaCompetitor(slot: ArenaCompetitor['slot'], arenaNumber: number, patch: Partial<ArenaCompetitor>): ArenaCompetitor {
  const claude = slot === 'A';
  const key = slot.toLowerCase();
  return {
    slot, label: claude ? 'Claude Opus (high)' : 'Gemini Pro', provider: claude ? 'claudeAgent' : 'antigravity',
    model: claude ? 'claude-opus' : 'gemini-pro', ...(claude && { reasoning: 'high' }),
    threadId: `demo-arena-${arenaNumber}-${slot}`, branch: `arena/duelo-${arenaNumber}-${key}`, worktreePath: `C:/ProjetosExemplo/demo-arena-${arenaNumber}-${key}`,
    status: 'rodando', startedAt: null, completedAt: null, durationMs: null, summary: '', changedFiles: 0, addedLines: 0, removedLines: 0,
    trust: null, tokensUsed: null, lastError: null, ...patch,
  };
}

function demoArenaBase(): ArenaMatch[] {
  const started = demoStarted - 12 * demoArenaMinute;
  const iso = (time: number) => new Date(time).toISOString();
  return [
    {
      id: 'demo-arena-2', projectId: 'demo-p8', projectTitle: titles[8], title: 'Acelerar a página inicial',
      goal: 'Reduzir o tempo de carregamento da página inicial sem mudar o visual.', baseRef: 'HEAD', status: 'rodando', winnerSlot: null,
      competitors: [
        demoArenaCompetitor('A', 2, { startedAt: iso(demoStarted - 2 * demoArenaMinute), status: 'rodando' }),
        demoArenaCompetitor('B', 2, { startedAt: iso(demoStarted - 2 * demoArenaMinute), status: 'rodando' }),
      ],
      createdAt: iso(demoStarted - 2 * demoArenaMinute), updatedAt: iso(demoStarted),
    },
    {
      id: 'demo-arena-1', projectId: 'demo-p7', projectTitle: titles[7], title: 'Refatorar o resumo de cobrança',
      goal: 'Refatorar o cálculo do resumo de cobrança, ignorar itens cancelados e cobrir com testes.', baseRef: 'HEAD', status: 'pronta_comparacao', winnerSlot: null,
      competitors: [
        demoArenaCompetitor('A', 1, { status: 'concluido', startedAt: iso(started), completedAt: iso(started + 258_000), durationMs: 258_000,
          summary: demoArenaSummaryA, changedFiles: 6, addedLines: 10, removedLines: 3, trust: 'verde', tokensUsed: 412_000 }),
        demoArenaCompetitor('B', 1, { status: 'concluido', startedAt: iso(started), completedAt: iso(started + 372_000), durationMs: 372_000,
          summary: demoArenaSummaryB, changedFiles: 3, addedLines: 24, removedLines: 9, trust: 'amarelo', tokensUsed: 688_000 }),
      ],
      createdAt: iso(started), updatedAt: iso(started + 372_000),
    },
  ];
}

let demoArenaList: ArenaMatch[] | null = null;
const demoArenaState = (): ArenaMatch[] => demoArenaList ??= demoArenaBase();

export const demoArenas = (): ArenaMatch[] => [...demoArenaState()];

const demoArenaFail = (status: number, error: string): ArenaResult<never> => ({ ok: false, status, error, conflicts: [] });
const demoArenaReplace = (arena: ArenaMatch) => { demoArenaList = demoArenaState().map(item => item.id === arena.id ? arena : item); };

export function demoArenaStart(body: { projectId: string; title: string; goal: string; baseRef: string;
  competitors: { provider: string; model: string; reasoning?: string }[] }): ArenaResult<ArenaStartReply> {
  const slots = ['A', 'B', 'C'] as const;
  const id = `demo-arena-${demoArenaState().length + 1}`;
  const now = new Date().toISOString();
  const slot = Number(body.projectId.replace('demo-p', ''));
  const arena: ArenaMatch = {
    id, projectId: body.projectId, projectTitle: titles[slot] ?? body.projectId, title: body.title, goal: body.goal, baseRef: body.baseRef,
    status: 'rodando', winnerSlot: null, createdAt: now, updatedAt: now,
    competitors: body.competitors.slice(0, 3).map(({ provider, model, reasoning }, index) => {
      const label = demoModels.all.find(option => option.provider === provider && option.model === model)?.label ?? model;
      return demoArenaCompetitor(slots[index], demoArenaState().length + 1, { label: reasoning ? `${label} (${reasoning})` : label, provider, model,
        ...(reasoning && { reasoning }), threadId: null, branch: `arena/${id}-${slots[index].toLowerCase()}`, worktreePath: null, status: 'rodando', startedAt: now });
    }),
  };
  demoArenaList = [arena, ...demoArenaState()];
  return { ok: true, data: { ok: true, arena } };
}

export function demoArenaPick(body: { arenaId: string; slot: 'A' | 'B' | 'C'; action: 'merge' | 'squash' | 'pr_only' | 'keep_branch'; cleanupLosers: boolean }): ArenaResult<ArenaPickReply> {
  const arena = demoArenaState().find(({ id }) => id === body.arenaId);
  if (!arena) return demoArenaFail(404, 'Duelo não encontrado.');
  if (arena.status !== 'pronta_comparacao') return demoArenaFail(409, 'O duelo ainda não está pronto para a escolha do vencedor.');
  if (arena.competitors.find(({ slot }) => slot === body.slot)?.status !== 'concluido') return demoArenaFail(409, 'Só um competidor concluído pode ser eleito.');
  const updated: ArenaMatch = { ...arena, status: 'encerrada', winnerSlot: body.slot, updatedAt: new Date().toISOString(),
    competitors: arena.competitors.map(competitor => ({ ...competitor, status: competitor.slot === body.slot ? 'vencedor' : 'descartado' })) };
  demoArenaReplace(updated);
  const action = body.action === 'squash' ? 'aplicado em um único commit' : body.action === 'merge' ? 'aplicado com merge' : 'mantido para abrir um Pull Request';
  return { ok: true, data: { ok: true, arena: updated, message: `Competidor ${body.slot} eleito e ${action} (demonstração: nada foi alterado).`,
    cleanup: body.cleanupLosers ? arena.competitors.filter(({ slot }) => slot !== body.slot)
      .map(({ slot }) => ({ slot, ok: true, message: 'Ramo e pasta removidos (demonstração).' })) : [] } };
}

export function demoArenaCancel(arenaId: string, cleanupWorktrees: boolean): ArenaResult<ArenaCancelReply> {
  const arena = demoArenaState().find(({ id }) => id === arenaId);
  if (!arena) return demoArenaFail(404, 'Duelo não encontrado.');
  if (arena.status !== 'rodando' && arena.status !== 'pronta_comparacao') return demoArenaFail(409, 'O duelo já foi encerrado.');
  const updated: ArenaMatch = { ...arena, status: 'cancelada', updatedAt: new Date().toISOString(),
    competitors: arena.competitors.map(competitor => ({ ...competitor, status: 'descartado' })) };
  demoArenaReplace(updated);
  return { ok: true, data: { ok: true, arena: updated, warnings: [],
    cleanup: cleanupWorktrees ? arena.competitors.map(({ slot }) => ({ slot, ok: true, message: 'Ramo e pasta removidos (demonstração).' })) : [] } };
}

/** Heróis dos duelos fictícios no mapa: os dois do duelo comparável já concluíram; os do duelo em andamento ainda trabalham. */
function demoArenaHeroes(): HeroView[] {
  return demoArenaState().flatMap(arena => arena.competitors.flatMap((competitor): HeroView[] => competitor.threadId ? [{
    ...hero(Number(arena.projectId.replace('demo-p', '')), 80 + Number(arena.id.replace('demo-arena-', '')) * 3 + (competitor.slot === 'A' ? 0 : 1),
      'implementador', `${arena.title} · ${competitor.slot}`, competitor.status === 'rodando' || competitor.status === 'pendente' ? 'editando' : 'nenhuma'),
    id: competitor.threadId, model: competitor.provider === 'claudeAgent' ? 'Claude Opus' : 'Gemini Pro', reasoningLevel: competitor.reasoning ?? '',
    state: competitor.status === 'rodando' || competitor.status === 'pendente' ? 'trabalhando' : 'concluido',
    label: competitor.status === 'rodando' || competitor.status === 'pendente' ? labels.editando : 'Concluído',
    branch: competitor.branch, isWorktree: true, startedAt: competitor.startedAt, mana: { used: 280_000 + (competitor.tokensUsed ?? 0) / 4, max: 1_000_000 },
  }] : []));
}

export const demoSentinels: SentinelsSnapshot = {
  globalEnabled: false,
  sentinels: SENTINEL_PRESETS.slice(0, 2).map((preset, index) => ({
    ...preset, id: `demo-sentinela-${index}`, projectId: 'demo-p7', enabled: true, readOnlyGuard: true,
    provider: '', model: '', reasoning: '', lastThreadId: index === 0 ? 'demo-7-0' : null,
    lastRunAt: index === 0 ? new Date(demoStarted).toISOString() : null,
    lastStatus: index === 0 ? 'atencao' : 'nunca', missed: index === 1,
    nextRunLabel: index === 0 ? 'Amanhã, 08:00' : 'Atrasada',
    schedule: { type: 'diario', timeOfDay: '08:00', weekdays: [] },
  })),
  briefing: ([
    { source: 'sentinela', title: 'Guarda de Saúde', severity: 'atencao', threadId: null, summary: 'O build passou. **Falta conferir a exibição das placas no celular.**' },
    { source: 'esquadrao', title: 'Melhorar a leitura das placas', severity: 'ok', threadId: 'demo-7-0', summary: 'Plano concluído. A campanha espera a aprovação para seguir.' },
    { source: 'missao', title: 'Revisar o mapa', severity: 'ok', threadId: null, summary: 'Missão concluída.' },
  ] satisfies Pick<BriefingItem, 'source' | 'title' | 'severity' | 'summary' | 'threadId'>[]).map((item, index) => ({
    id: `demo-jornal-${index}`, createdAt: new Date(demoStarted - index * 60_000).toISOString(),
    projectId: 'demo-p7', projectTitle: titles[7], ...item,
  })),
  unreadAlerts: 1,
};

/** Raio-X de demonstração (um por prédio): branches main e feat/pix (e outras feat), alterações locais, ahead/behind, HEAD solto e pasta fora do Git. */
const demoRepos: Pick<RepoHealthView, 'isGit' | 'branch' | 'detached' | 'dirtyCount' | 'ahead' | 'behind'>[] = [
  { isGit: true, branch: 'main', detached: false, dirtyCount: 3, ahead: 2, behind: 0 },
  { isGit: true, branch: 'feat/primeira-entrega', detached: false, dirtyCount: 0, ahead: 1, behind: 0 },
  { isGit: true, branch: 'main', detached: false, dirtyCount: 0, ahead: 0, behind: 0 },
  { isGit: true, branch: 'main', detached: false, dirtyCount: 1, ahead: 0, behind: 2 },
  { isGit: true, branch: null, detached: true, dirtyCount: 0, ahead: 0, behind: 0 },
  { isGit: false, branch: null, detached: false, dirtyCount: 0, ahead: 0, behind: 0 },
  { isGit: true, branch: 'main', detached: false, dirtyCount: 0, ahead: 0, behind: 0 },
  { isGit: true, branch: 'feat/pix', detached: false, dirtyCount: 7, ahead: 4, behind: 1 },
  { isGit: true, branch: 'main', detached: false, dirtyCount: 0, ahead: 0, behind: 0 },
];

export function demoRepoHealth(): { ok: true; items: Record<string, RepoHealthView> } {
  const items = titles.map((title, slot): RepoHealthView => ({
    projectId: `demo-p${slot}`, ...demoRepos[slot], githubRepo: demoRepos[slot].isGit ? `demo/${title}` : null, checkedAt: demoTimestamp,
  }));
  return { ok: true, items: Object.fromEntries(items.map(item => [item.projectId, item])) };
}

/** Link fictício devolvido por `POST /api/github/pr/create` na demonstração. */
export const demoGithubPrUrl = 'https://github.com/exemplo/codecraft/pull/99';

/**
 * Aba GitHub da demonstração, sem chamar o `gh`: o 1º projeto tem PRs com CI verde, amarelo, vermelho e sem checks, mais issues;
 * o 2º tem só um PR; o 6º (fora do Git) mostra o estado "indisponível"; os demais não têm nada aberto.
 */
export function demoGithubProject(projectId: string): GithubProjectSnapshot {
  const slot = /^demo-p(\d+)$/.exec(projectId)?.[1];
  const base = { fetchedAt: demoTimestamp, prs: [] as GithubPrView[], issues: [] as GithubIssueView[] };
  if (slot === undefined || Number(slot) >= titles.length || Number(slot) === 5) {
    return { ...base, available: false, repo: null,
      reason: 'O GitHub CLI (gh) não está pronto ou esta pasta não tem um remote do GitHub. Rode "gh auth login" e confira o remote "origin".' };
  }
  const repo = `exemplo/${titles[Number(slot)]}`;
  if (slot === '0') {
    const pr = (number: number, title: string, branch: string, ci: GithubPrView['ci'], ciSummary: string, reviewDecision: string, isDraft = false): GithubPrView => ({
      number, title, state: 'OPEN', branch, url: `https://github.com/${repo}/pull/${number}`, isDraft, reviewDecision, ci, ciSummary, updatedAt: demoTimestamp,
    });
    return { ...base, available: true, repo, prs: [
      pr(41, 'Resumo de cobrança mais claro', 'feat/resumo-cobranca', 'verde', '4/4 checks passaram', 'APPROVED'),
      pr(42, 'Validação de recibos', 'feat/recibos', 'amarelo', '2 rodando', 'REVIEW_REQUIRED'),
      pr(43, 'Ajusta o cálculo do mês', 'fix/calculo-mes', 'vermelho', '1 check falhou', 'CHANGES_REQUESTED'),
      pr(44, 'Rascunho: nova tela de extrato', 'feat/extrato', 'nenhum', 'Sem checks', '', true),
    ], issues: [
      { number: 17, title: 'Itens cancelados entram no total do mês', url: `https://github.com/${repo}/issues/17`, labels: ['bug', 'cobrança'],
        bodyPreview: 'Ao cancelar um item, o total do mês continua somando o valor. Esperado: ignorar itens cancelados no resumo.', updatedAt: demoTimestamp },
      { number: 23, title: 'Exportar o resumo em PDF', url: `https://github.com/${repo}/issues/23`, labels: ['melhoria'],
        bodyPreview: 'Permitir baixar o resumo de cobrança em PDF, com o logotipo da empresa.', updatedAt: demoTimestamp },
      { number: 31, title: 'Documentar o fluxo de recibos', url: `https://github.com/${repo}/issues/31`, labels: [], bodyPreview: '', updatedAt: demoTimestamp },
    ] };
  }
  if (slot === '1') {
    return { ...base, available: true, repo, prs: [{
      number: 7, title: 'Primeira entrega', state: 'OPEN', branch: 'feat/primeira-entrega', url: `https://github.com/${repo}/pull/7`,
      isDraft: false, reviewDecision: '', ci: 'verde', ciSummary: '3/3 checks passaram', updatedAt: demoTimestamp,
    }] };
  }
  return { ...base, available: true, repo };
}

export function demoWorld(step: number, stress = false): WorldState {
  const finished = Math.floor(step / 6) % 2 === 1;
  const yardHeroes = yard.slice(0, stress ? 10 : 5).map(([role, title, base, detail, branch], order) => {
    const activity = order === 1 ? cycle[step % cycle.length] : base;
    return {
      ...hero(0, order, role, title, activity, order > 1 && order < 4 ? 'demo-0-0' : null),
      ...(!stress && order === 0 && { state: 'concluido' as const, label: 'Concluído', activity: 'nenhuma' as const }),
      detail: order === 1 && activity === 'comando' ? 'npm run build' : order === 1 && activity === 'testando' ? 'npm test' : detail,
      startedAt: new Date(demoStarted - order * 60_000).toISOString(),
      model: ['Claude Opus', demoCodex.label, 'Gemini Pro'][order % 3], reasoningLevel: 'alto',
      branch, isWorktree: branch !== 'main', mana: { used: 310_000 + order * 68_000, max: 1_000_000 },
      pullRequests: order === 1 || order === 4 ? [{ url: `https://example.com/pull/${40 + order}`,
        number: 40 + order, title, state: 'open' }] : [],
    };
  });
  const heroes: HeroView[] = stress ? yardHeroes : [
    ...yardHeroes,
    { ...hero(1, 0, 'lider', 'Definir os próximos passos', 'nenhuma'), state: 'esperando_voce', label: '! Precisa de você',
      model: 'Claude Opus', reasoningLevel: 'alto', branch: 'feat/primeira-entrega', isWorktree: true,
      startedAt: new Date(demoStarted).toISOString(), mana: { used: 870_000, max: 1_000_000 },
      pullRequests: [{ url: 'https://example.com/pull/42', number: 42, title: 'Primeira entrega', state: 'open' }],
    },
    hero(1, 1, 'batedor', 'Revisar os requisitos', 'lendo', 'demo-1-0'),
    { ...hero(2, 0, 'implementador', 'Preparar os testes', 'nenhuma'), state: 'esperando_voce',
      label: '! Precisa de você', hasProposedPlan: true },
    hero(2, 1, 'batedor', 'Pesquisar alternativas', 'pesquisando', 'demo-2-0'),
    {
      ...hero(3, 0, 'implementador', 'Ajustar o relatório', finished ? 'nenhuma' : 'editando', 'demo-root-3'),
      state: finished ? 'concluido' : 'trabalhando',
      label: finished ? 'Concluído' : labels.editando,
    },
    { ...hero(4, 0, 'lider', 'Conferir os limites', 'nenhuma'), state: 'falhou', label: 'Falhou' },
  ];
  heroes.push({ ...hero(7, 0, 'lider', 'Planejar a leitura das placas', 'nenhuma'), state: 'concluido', label: 'Concluído' });
  if (!stress) heroes.push(...demoArenaHeroes());
  const count = (list: HeroView[], state: HeroState) => list.filter((item) => item.state === state).length;
  const projects = titles.map((title, slot) => {
    const id = `demo-p${slot}`;
    const level = slot === 0 ? 4 : Math.max(1, 8 - slot);
    const projectHeroes = heroes.filter((item) => item.projectId === id);
    const threads: ThreadRow[] = projectHeroes.filter(hero => !hero.parentId).map(hero => ({
      ...hero, updatedAt: hero.startedAt ?? new Date(demoStarted).toISOString(),
      activityLabel: [hero.label, hero.detail].filter(Boolean).join(' '),
      subagentCount: projectHeroes.filter(child => child.parentId === hero.id).length,
    }));
    if (slot === 0) for (const [index, title] of ['Revisar mensagens de cobrança', 'Validar emissão de recibos'].entries()) {
      threads.push({ id: `demo-done-${index}`, title, state: 'concluido', model: 'Claude Opus',
        reasoningLevel: '', branch: index === 0 ? 'feat/resumo-cobranca' : 'main', isWorktree: index === 0, pullRequests: [], pinned: false, unread: false,
        subagentCount: 0, updatedAt: new Date(demoStarted - (15 + index * 5) * 60_000).toISOString(), activityLabel: '' });
    }
    return {
      id, title, path: `C:\\ProjetosExemplo\\${title}`, slot, level, color: SLOT_COLORS[slot],
      missions: slot === 0 ? 24 : LEVEL_THRESHOLDS[level - 1],
      running: count(projectHeroes, 'trabalhando'), needsYou: count(projectHeroes, 'esperando_voce'), failed: count(projectHeroes, 'falhou'),
      threads, overflowHeroes: 0, totalUnsettledThreads: threads.length, defaultModelLabel: 'Claude Opus',
      scripts: slot === 0 ? [{ name: 'Compilar', command: 'npm run build' }] : [],
    };
  });
  return {
    t3: { status: 'ok', message: 'Modo demonstração', environmentId: null },
    generatedAt: demoTimestamp,
    projects, heroes, allHeroes: heroes, campaigns: demoCampaigns(), arenas: demoArenas(),
    stats: { goldToday: 0, running: count(heroes, 'trabalhando'), needsYou: count(heroes, 'esperando_voce'),
      failed: count(heroes, 'falhou'), hiddenNeedsYou: 0 },
  };
}

/** Diff de exemplo do boletim: vários arquivos, um lockfile (recolhido) e um arquivo novo sem diff (veja `untracked` em `files`). */
const demoDiffText = [
  'diff --git a/src/web/resumo.tsx b/src/web/resumo.tsx', 'index 3f2a1c0..9b7d4e1 100644', '--- a/src/web/resumo.tsx', '+++ b/src/web/resumo.tsx',
  '@@ -1,4 +1,5 @@', " import { Resumo } from './tipos';", ' ', '-<h2>Cobrança</h2>', '+<h2>Resumo de cobrança</h2>', '+<p>Total do mês atualizado.</p>', " export const titulo = 'Cobrança';",
  'diff --git a/src/server/cobranca.ts b/src/server/cobranca.ts', 'index 5c1e0aa..d40b2f3 100644', '--- a/src/server/cobranca.ts', '+++ b/src/server/cobranca.ts',
  '@@ -10,6 +10,7 @@ export function totalDoMes(itens: Item[]) {', '   let total = 0;', '   for (const item of itens) {', '-    total += item.valor;', '+    if (item.cancelado) continue;', '+    total += item.valor;', '   }',
  '   return total;', ' }',
  'diff --git a/src/server/cobranca.test.ts b/src/server/cobranca.test.ts', 'index 0e4d8b1..7a93c55 100644', '--- a/src/server/cobranca.test.ts', '+++ b/src/server/cobranca.test.ts',
  "@@ -22,2 +22,5 @@ describe('totalDoMes', () => {",' });', ' ', "+it('ignora itens cancelados', () => {", '+  expect(totalDoMes([{ valor: 10, cancelado: true }, { valor: 5 }])).toBe(5);', '+});',
  'diff --git a/docs/cobranca.md b/docs/cobranca.md', 'index 91b0c32..e5f6a07 100644', '--- a/docs/cobranca.md', '+++ b/docs/cobranca.md',
  '@@ -4,2 +4,4 @@', ' ## Regras', ' ', '+Itens cancelados não entram no total do mês.', '+',
  'diff --git a/package-lock.json b/package-lock.json', 'index 2b3c4d5..6e7f8a9 100644', '--- a/package-lock.json', '+++ b/package-lock.json',
  '@@ -1021,4 +1021,4 @@', '     "node_modules/exemplo": {', '-      "version": "1.2.0",', '+      "version": "1.2.1",', '       "dev": true', '     },',
  '',
].join('\n');

export function demoDelivery(threadId: string): DeliveryReportView {
  const thread = demoThread(threadId);
  const canAct = thread.isWorktree && !!thread.branch && !['main', 'master', 'HEAD'].includes(thread.branch);
  const files: DeliveryReportView['files'] = [
    { path: 'src/web/resumo.tsx', added: 2, removed: 1, category: 'visual', sensitive: false, isImage: false },
    { path: 'src/server/cobranca.ts', added: 2, removed: 1, category: 'servidor', sensitive: false, isImage: false },
    { path: 'src/server/cobranca.test.ts', added: 3, removed: 0, category: 'testes', sensitive: false, isImage: false },
    { path: 'docs/cobranca.md', added: 2, removed: 0, category: 'documentacao', sensitive: false, isImage: false },
    { path: 'package-lock.json', added: 1, removed: 1, category: 'outros', sensitive: false, isImage: false },
    { path: 'src/server/nova-regra.ts', added: 0, removed: 0, category: 'servidor', sensitive: false, isImage: false, untracked: true },
  ];
  const report: DeliveryReportView = {
    threadId, projectId: thread.projectId ?? '', projectTitle: thread.projectTitle, title: thread.title, state: thread.state,
    isWorktree: thread.isWorktree, branch: thread.branch, targetBranch: 'main', canMerge: canAct, canDiscard: canAct,
    mergeBlockedReason: canAct ? null : 'A missão não tem um ramo isolado.',
    worktreePath: canAct ? 'C:/ProjetosExemplo/demo-cobranca-worktree' : null,
    trust: 'verde', trustHeadline: 'Pronto para aceitar', trustReasons: ['Todas as verificações executadas passaram.'],
    aiSummary: 'Atualizei o resumo de cobrança e validei a entrega com testes, verificação de tipos e compilação.',
    totalAdded: files.reduce((sum, { added }) => sum + added, 0), totalRemoved: files.reduce((sum, { removed }) => sum + removed, 0), uncommittedCount: 0,
    files,
    categoryCounts: { visual: 1, servidor: 2, testes: 1, documentacao: 1, dados: 0, seguranca: 0, outros: 1 },
    checks: [
      { label: 'Verificação de tipos', command: 'npm run typecheck', status: 'passou' },
      { label: 'Testes', command: 'npm test', status: 'falhou', superseded: true },
      { label: 'Testes', command: 'npx vitest run', status: 'passou' },
      { label: 'Compilação (build)', command: 'npm run build', status: 'passou' },
    ],
    // O demo não tem arquivos para servir em /api/delivery/image.
    images: [], commits: [{ hash: 'ae21f42', subject: 'Melhora o resumo de cobrança', date: demoTimestamp }],
    diffText: demoDiffText,
    diffTruncated: false,
  };
  return demoArenaDelivery(threadId, report);
}

/** Diff do competidor B do duelo fictício: menos arquivos, mais linhas e um teste que ainda falha. */
const demoArenaDiffB = [
  'diff --git a/src/server/cobranca.ts b/src/server/cobranca.ts', 'index 5c1e0aa..a91c3d7 100644', '--- a/src/server/cobranca.ts', '+++ b/src/server/cobranca.ts',
  '@@ -4,13 +4,24 @@ export function totalDoMes(itens: Item[]) {', ' export function totalDoMes(itens: Item[]) {', '-  let total = 0;', '-  for (const item of itens) {', '-    total += item.valor;', '-  }', '-  return total;',
  '+  return somarValidos(itens);', '+}', '+', '+function somarValidos(itens: Item[]): number {', '+  return itens.reduce((total, item) => (item.cancelado ? total : total + item.valor), 0);', ' }',
  'diff --git a/src/web/resumo.tsx b/src/web/resumo.tsx', 'index 3f2a1c0..c8d2f40 100644', '--- a/src/web/resumo.tsx', '+++ b/src/web/resumo.tsx',
  '@@ -1,4 +1,9 @@', " import { Resumo } from './tipos';", ' ', '-<h2>Cobrança</h2>', '+<h2>Resumo de cobrança</h2>', '+<p>Total do mês: {total}</p>', '+<p>Itens cancelados não entram na soma.</p>',
  'diff --git a/src/server/cobranca.test.ts b/src/server/cobranca.test.ts', 'index 0e4d8b1..1d77a02 100644', '--- a/src/server/cobranca.test.ts', '+++ b/src/server/cobranca.test.ts',
  "@@ -10,3 +10,5 @@ describe('totalDoMes', () => {", " it('soma os valores', () => {", '-  expect(totalDoMes([{ valor: 10 }])).toBe(10);', '+  expect(totalDoMes([{ valor: 10 }, { valor: 5, cancelado: true }])).toBe(10);', ' });',
  '',
].join('\n');

/** Boletim dos competidores do duelo fictício: A (verde, tudo passou) e B (amarelo, um teste falhou). Os demais boletins ficam como estão. */
function demoArenaDelivery(threadId: string, base: DeliveryReportView): DeliveryReportView {
  const arena = demoArenaState().find(({ competitors }) => competitors.some(competitor => competitor.threadId === threadId));
  const competitor = arena?.competitors.find(item => item.threadId === threadId);
  if (!arena || !competitor) return base;
  const worktreePath = competitor.worktreePath;
  if (competitor.slot === 'A') {
    return { ...base, branch: competitor.branch, worktreePath, canMerge: false, canDiscard: false, mergeBlockedReason: 'Quem decide é a Arena.', aiSummary: competitor.summary };
  }
  const files: DeliveryReportView['files'] = [
    { path: 'src/server/cobranca.ts', added: 7, removed: 5, category: 'servidor', sensitive: false, isImage: false },
    { path: 'src/web/resumo.tsx', added: 3, removed: 1, category: 'visual', sensitive: false, isImage: false },
    { path: 'src/server/cobranca.test.ts', added: 1, removed: 1, category: 'testes', sensitive: false, isImage: false },
  ];
  return { ...base, branch: competitor.branch, worktreePath, canMerge: false, canDiscard: false, mergeBlockedReason: 'Quem decide é a Arena.',
    trust: 'amarelo', trustHeadline: 'Revise antes de aceitar', trustReasons: ['Um teste falhou na última execução.'], aiSummary: competitor.summary,
    totalAdded: 11, totalRemoved: 7, files, categoryCounts: { visual: 1, servidor: 1, testes: 1, documentacao: 0, dados: 0, seguranca: 0, outros: 0 },
    checks: [
      { label: 'Verificação de tipos', command: 'npm run typecheck', status: 'passou' },
      { label: 'Testes', command: 'npx vitest run', status: 'falhou' },
    ], diffText: demoArenaDiffB, diffTruncated: false };
}

/** Histórico completo da demonstração: as mensagens atuais mais duas anteriores que o painel não mostra. */
export function demoThreadHistory(id: string): { ok: true; items: ChatItem[]; total: number } {
  const current = demoThread(id).items.filter(item => item.kind === 'voce' || item.kind === 'ia');
  const items: ChatItem[] = [
    { id: 'history-0', kind: 'voce', text: 'Vamos começar pelo resumo de cobrança do projeto.', running: false },
    { id: 'history-1', kind: 'ia', text: 'Combinado. Primeiro vou ler os requisitos e listar o que já existe.', running: false },
    ...current.map((item, index) => ({ ...item, id: `history-${index + 2}` })),
  ];
  return { ok: true, items, total: items.length };
}

export function demoThread(id: string): ThreadView {
  const world = demoWorld(0, /^demo-0-[5-9]$/.test(id));
  const hero = world.heroes.find((candidate) => candidate.id === id);
  const project = world.projects.find(project => project.id === hero?.projectId || project.threads.some(thread => thread.id === id));
  const thread = project?.threads.find(thread => thread.id === id);
  const hasQuestions = id === 'demo-1-0';
  const hasProposedPlan = hero?.hasProposedPlan ?? false;
  // Na demonstração o herói guarda o nome do modelo; o painel precisa do provedor e do slug.
  const modelLabel = hero?.model ?? thread?.model ?? '';
  const option = demoModels.all.find(item => item.label === modelLabel);
  const baseTelemetry = hero?.mana ?? { used: 310000, max: 1000000 };
  // A conversa com perguntas mostra também o radar de cache; as demais ficam só com o uso de contexto.
  const telemetry = hasQuestions ? { ...baseTelemetry, inputTokens: 223955, cachedInputTokens: 219480, outputTokens: 993,
    reasoningOutputTokens: 120, cacheHitPercent: 98, promptCacheExpiresAt: demoCacheExpiresAt } : baseTelemetry;
  return {
    id, projectId: project?.id ?? null, projectTitle: project?.title ?? '',
    model: option?.model ?? modelLabel, provider: option?.provider ?? 'demo', reasoningLevel: hero?.reasoningLevel ?? '', branch: hero?.branch ?? thread?.branch ?? null,
    isWorktree: hero?.isWorktree ?? thread?.isWorktree ?? false, pullRequests: hero?.pullRequests ?? [], startedAt: hero?.startedAt ?? null,
    queuedCount: hasQuestions ? 1 : 0, hasProposedPlan, lastError: null, usageLimitResetAt: null,
    todos: hasQuestions || hasProposedPlan ? [
      { text: 'Revisar requisitos', done: true, active: false },
      { text: 'Validar escopo', done: false, active: true },
      { text: 'Preparar primeira entrega', done: false, active: false },
    ] : [],
    subagents: world.heroes.filter(({ parentId }) => parentId === id).map((child) => ({ id: child.id,
      title: child.title, model: child.model, status: child.state, progress: child.label, canOpen: true })),
    changedFiles: [{ path: 'src/login.tsx', changes: 2 }, { path: 'src/cobranca.ts', changes: 1 }],
    title: hero?.title ?? thread?.title ?? 'Conversa de demonstração',
    state: hero?.state ?? thread?.state ?? 'trabalhando',
    mana: telemetry,
    contextTelemetry: telemetry,
    canMessage: true,
    stopTargetId: thread?.state === 'concluido' ? null : id,
    canDismiss: thread?.state === 'concluido',
    needsApproval: false,
    hasOlder: hasQuestions,
    link: null,
    items: hasProposedPlan ? [
      { id: '1', kind: 'voce', text: 'Planeje os testes da primeira entrega.', running: false },
      { id: '2', kind: 'plano', text: '### Como vamos validar a entrega\n\n1. Cobrir os fluxos de login e cadastro.\n2. Rodar testes focais antes da revisão.\n3. Registrar os resultados para a equipe.', running: false },
    ] : [
      { id: '3', kind: 'pensamento', text: 'O painel pode esperar; primeiro precisamos validar o acesso.', running: false },
      { id: '2', kind: 'ia', text: '| Tela | Prioridade |\n| :--- | :---: |\n| Login | **Alta** |\n\n```bash\nnpm run build\n```', running: false },
      { id: '4', kind: 'ferramenta', text: 'Leu os requisitos do projeto', toolActivity: 'lendo', running: false },
      { id: '5', kind: 'ferramenta', text: 'Testou o fluxo de login', toolActivity: 'testando', running: false },
      { id: '6', kind: 'ferramenta', text: 'Atualizou o resumo', toolActivity: 'editando', running: false },
      { id: '7', kind: 'ferramenta', text: 'Preparando o resumo da entrega', toolActivity: 'comando', running: true },
    ],
    questions: hasQuestions ? [
      {
        id: 'database', header: 'Banco de dados', question: 'Qual banco de dados usar?', multi: false,
        options: [
          { label: 'SQLite', value: 'sqlite', description: 'Banco local, sem servidor separado.' },
          { label: 'Postgres', value: 'postgres', description: 'Banco em servidor, com acesso simultâneo.' },
        ],
      },
      {
        id: 'screens', header: 'Primeira entrega', question: 'Quais telas entram agora?', multi: true,
        options: ['Login', 'Cadastro', 'Painel'].map((label) => ({ label, value: label.toLowerCase(), description: '' })),
      },
    ] : [],
  };
}

// ---- Forja (demonstração): scripts, processos e log fictícios. Nada roda de verdade. ----

const demoScriptKinds: Record<string, ProjectScriptSpec['kind']> = { dev: 'dev', test: 'test', build: 'build', typecheck: 'typecheck', lint: 'lint' };
const demoScriptCommands: Record<string, string> = {
  dev: 'vite', test: 'vitest run', build: 'vite build', typecheck: 'tsc --noEmit', lint: 'eslint .',
};

/** Projetos 1 a 5 têm scripts; o 6º (fora do Git) e os demais mostram o aviso de projeto sem package.json. */
export function demoRunnerScripts(projectId: string): RunnerScriptsView {
  const slot = Number(/^demo-p(\d+)$/.exec(projectId)?.[1] ?? -1);
  const cwd = `C:\\ProjetosExemplo\\${titles[slot] ?? 'demonstracao'}`;
  if (slot < 0 || slot > 4) return { ok: true, scripts: [], packageManager: 'npm', cwd, warning: 'Esta pasta não tem package.json na demonstração.' };
  const scripts: ProjectScriptSpec[] = Object.keys(demoScriptCommands).map(name => ({
    id: `npm:${name}`, name, commandPreview: demoScriptCommands[name], kind: demoScriptKinds[name], source: 'package.json',
  }));
  if (slot === 0) scripts.push({ id: 't3:compilar', name: 'Compilar', commandPreview: 'npm run build', kind: 'build', source: 't3' });
  return { ok: true, scripts, packageManager: 'npm', cwd };
}

interface DemoRun { view: RunnerProcessView; lines: string[] }
type DemoRunnerEvent = { type: 'runner'; process: RunnerProcessView } | { type: 'log'; event: RunnerLogEvent };

const demoRuns = new Map<string, DemoRun>();
const demoRunnerListeners = new Set<(event: DemoRunnerEvent) => void>();
let demoRunCounter = 0;
let demoRunsSeeded = false;

const emitDemoRunner = (event: DemoRunnerEvent) => { for (const listener of demoRunnerListeners) listener(event); };

function demoRunView(run: DemoRun): RunnerProcessView {
  run.view = { ...run.view, lineCount: run.lines.length };
  return run.view;
}

function pushDemoLine(run: DemoRun, line: string): void {
  run.lines.push(line);
  if (run.lines.length > 1000) run.lines.shift();
  run.view = { ...run.view, lineCount: run.lines.length };
  emitDemoRunner({ type: 'log', event: { runId: run.view.runId, line } });
}

function addDemoRun(init: { projectId: string; scriptName: string; threadId: string | null; startedAt: number; lines: string[]; status?: RunnerProcessView['status'];
  exitCode?: number | null; endedAt?: number | null; previewUrls?: string[]; runId?: string; cwd?: string; branch?: string | null }): DemoRun {
  const slot = Number(/^demo-p(\d+)$/.exec(init.projectId)?.[1] ?? 0);
  const run: DemoRun = {
    lines: [...init.lines],
    view: {
      runId: init.runId ?? `demo-run-${++demoRunCounter}`, projectId: init.projectId, projectTitle: titles[slot] ?? 'Demonstração',
      cwd: init.cwd ?? `C:\\ProjetosExemplo\\${titles[slot] ?? 'demonstracao'}`, branch: init.branch === undefined ? 'main' : init.branch, threadId: init.threadId,
      scriptId: `npm:${init.scriptName}`, scriptName: init.scriptName, status: init.status ?? 'running', exitCode: init.exitCode ?? null,
      startedAt: new Date(init.startedAt).toISOString(), endedAt: init.endedAt ? new Date(init.endedAt).toISOString() : null,
      previewUrls: init.previewUrls ?? [], lineCount: init.lines.length,
    },
  };
  demoRuns.set(run.view.runId, run);
  return run;
}

function finishDemoRun(run: DemoRun, status: 'exited' | 'failed' | 'stopped', exitCode: number | null): void {
  run.view = { ...run.view, status, exitCode, endedAt: new Date().toISOString(), lineCount: run.lines.length };
  emitDemoRunner({ type: 'runner', process: run.view });
}

const demoDevLines = [
  '> codecraft@0.1.0 dev', '> vite', '', '  VITE v8.4.1  ready in 412 ms', '', '  ➜  Local:   http://localhost:5173/', '  ➜  Network: use --host to expose',
];
const demoTestFailLines = [
  '> codecraft@0.1.0 test', '> vitest run', '', ' RUN  v5.1.2 C:/ProjetosExemplo/loja-demo', '',
  ' ✓ src/server/cobranca.test.ts (6 tests) 12ms', ' ❯ src/web/resumo.test.ts (3 tests | 1 failed) 21ms',
  '   × resumo > soma os itens do mês ignorando cancelados 4ms', '',
  ' FAIL  src/web/resumo.test.ts > resumo > soma os itens do mês ignorando cancelados',
  'AssertionError: expected 15 to be 5 // Object.is equality', '', '- Expected', '+ Received', '', '- 5', '+ 15', '',
  ' ❯ src/web/resumo.test.ts:22:41', '     20|   const itens = [{ valor: 10, cancelado: true }, { valor: 5 }];',
  '     21|   const total = totalDoMes(itens);', '     22|   expect(total).toBe(5);', '       |                 ^',
  '     23| });', ' ❯ totalDoMes src/server/cobranca.ts:14:5', '', ' Test Files  1 failed | 1 passed (2)', '      Tests  1 failed | 8 passed (9)',
  'npm ERR! Lifecycle script `test` failed with error:', 'npm ERR! code ELIFECYCLE',
];
const demoBuildOkLines = ['> codecraft@0.1.0 build', '> vite build', '', 'vite v8.4.1 building for production...', '✓ 214 modules transformed.',
  'dist/index.html                  0.62 kB', 'dist/assets/index-9f3a2c1.js  842.10 kB', '✓ built in 3.41s'];

function seedDemoRuns(): void {
  if (demoRunsSeeded) return;
  demoRunsSeeded = true;
  const now = Date.now();
  addDemoRun({ runId: 'demo-run-build', projectId: 'demo-p1', scriptName: 'build', threadId: null, startedAt: now - 20 * 60_000, endedAt: now - 20 * 60_000 + 3600,
    status: 'exited', exitCode: 0, lines: demoBuildOkLines, branch: 'main' });
  addDemoRun({ runId: 'demo-run-test', projectId: 'demo-p0', scriptName: 'test', threadId: null, startedAt: now - 15 * 60_000, endedAt: now - 14 * 60_000,
    status: 'failed', exitCode: 1, lines: demoTestFailLines, branch: 'fix/login-pix' });
  addDemoRun({ runId: 'demo-run-dev', projectId: 'demo-p0', scriptName: 'dev', threadId: null, startedAt: now - 4 * 60_000, previewUrls: ['http://localhost:5173/'],
    lines: [...demoDevLines, '[vite] hmr update /src/web/hud/App.tsx', '[vite] hmr update /src/web/styles.css'], branch: 'main' });
}

const sortedDemoRuns = () => [...demoRuns.values()].sort((a, b) => Date.parse(b.view.startedAt) - Date.parse(a.view.startedAt));

export function demoRunnerList(): { ok: true; processes: RunnerProcessView[] } {
  seedDemoRuns();
  return { ok: true, processes: sortedDemoRuns().map(run => run.view) };
}

export function demoRunnerLogs(runId: string): { ok: true; process: RunnerProcessView; lines: string[] } | null {
  seedDemoRuns();
  const run = demoRuns.get(runId);
  return run ? { ok: true, process: demoRunView(run), lines: [...run.lines] } : null;
}

const demoHmrFiles = ['/src/web/hud/App.tsx', '/src/web/hud/ProjectPanel.tsx', '/src/web/styles.css', '/src/web/runnerView.ts'];

/** Inicia um "processo" fictício: `dev` fica rodando; `test` falha com uma pilha; os demais terminam bem depois de alguns segundos. */
export function demoRunnerStart(projectId: string, scriptName: string, threadId: string | null): RunnerResult<RunnerProcessView> {
  seedDemoRuns();
  const scripts = demoRunnerScripts(projectId).scripts.filter(script => script.source === 'package.json');
  if (!scripts.some(script => script.name === scriptName)) return { ok: false, status: 400, error: 'Esse script não existe neste projeto da demonstração.' };
  if ([...demoRuns.values()].filter(run => run.view.status === 'running').length >= 6) {
    return { ok: false, status: 409, error: 'Já há 6 scripts rodando. Pare um deles antes de iniciar outro.' };
  }
  const run = addDemoRun({ projectId, scriptName, threadId, startedAt: Date.now(), lines: [`> codecraft@0.1.0 ${scriptName}`, `> ${demoScriptCommands[scriptName]}`, ''] });
  const first = run.view;
  setTimeout(() => {
    if (run.view.status !== 'running') return;
    if (scriptName === 'dev') {
      pushDemoLine(run, '  ➜  Local:   http://localhost:5174/');
      run.view = { ...run.view, previewUrls: ['http://localhost:5174/'] };
      emitDemoRunner({ type: 'runner', process: demoRunView(run) });
      return;
    }
    for (const line of scriptName === 'test' ? demoTestFailLines.slice(3) : ['✓ concluído sem erros']) pushDemoLine(run, line);
    finishDemoRun(run, scriptName === 'test' ? 'failed' : 'exited', scriptName === 'test' ? 1 : 0);
  }, 2500);
  emitDemoRunner({ type: 'runner', process: first });
  return { ok: true, data: first };
}

export function demoRunnerStop(runId: string): RunnerResult<null> {
  seedDemoRuns();
  const run = demoRuns.get(runId);
  if (run?.view.status === 'running') {
    pushDemoLine(run, '[CodeCraft] processo parado');
    finishDemoRun(run, 'stopped', null);
  }
  return { ok: true, data: null };
}

/** Verificação fictícia: typecheck, test e build rodam em sequência (≈1,2 s cada) e todos passam. */
export async function demoRunnerVerify(threadId: string): Promise<RunnerResult<RunnerVerifyResult>> {
  seedDemoRuns();
  const thread = demoThread(threadId);
  const projectId = thread.projectId ?? 'demo-p0';
  const results: RunnerVerifyResult['results'] = [];
  for (const scriptName of ['typecheck', 'test', 'build']) {
    const run = addDemoRun({ projectId, scriptName, threadId, startedAt: Date.now(), cwd: 'C:/ProjetosExemplo/demo-cobranca-worktree', branch: thread.branch,
      lines: [`> codecraft@0.1.0 ${scriptName}`, `> ${demoScriptCommands[scriptName]}`] });
    emitDemoRunner({ type: 'runner', process: run.view });
    await new Promise(resolve => setTimeout(resolve, 1200));
    pushDemoLine(run, '✓ concluído sem erros');
    finishDemoRun(run, 'exited', 0);
    results.push({ scriptName, runId: run.view.runId, status: 'exited', exitCode: 0 });
  }
  return { ok: true, data: { ok: true, runIds: results.flatMap(({ runId }) => runId ?? []), results } };
}

/** Fluxo da Forja na demonstração: estado atual dos processos e uma linha nova de HMR a cada 1,5 s nos servidores rodando. */
export function connectDemoRunnerStream(handlers: RunnerStreamHandlers): () => void {
  seedDemoRuns();
  const listener = (event: DemoRunnerEvent) => {
    if (event.type === 'runner') handlers.onProcess(event.process);
    else handlers.onLog(event.event);
  };
  demoRunnerListeners.add(listener);
  for (const run of sortedDemoRuns().reverse()) handlers.onProcess(run.view);
  handlers.onOpen();
  let step = 0;
  const timer = setInterval(() => {
    for (const run of demoRuns.values()) {
      if (run.view.status === 'running' && run.view.scriptName === 'dev') pushDemoLine(run, `[vite] hmr update ${demoHmrFiles[step++ % demoHmrFiles.length]}`);
    }
  }, 1500);
  return () => { demoRunnerListeners.delete(listener); clearInterval(timer); };
}
