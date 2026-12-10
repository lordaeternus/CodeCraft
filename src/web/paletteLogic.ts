import type { ProjectScriptSpec, ProjectView, RunnerScriptsView, WorldState } from '../shared/types';
import { filterCommands } from './filter';
import type { Theme } from './preferences';
import { scriptDisabledReason } from './runnerView';
import { SPLIT_MIN_WIDTH } from './splitView';
import type { Selection } from './store';
import { themeToggleView, VIEW_MODES, type ViewMode } from './topBarView';

/**
 * Lógica pura da paleta de comandos (Ctrl+K): montagem dos comandos, filtro, agrupamento, navegação por teclado
 * e a regra de fechar ao clicar no fundo. Nada aqui lê o `store` nem o DOM: tudo entra por parâmetro, então é testável em Node.
 */

export type CommandGroup = 'Ações rápidas' | 'Navegação' | 'Arena' | 'Console & Scripts' | 'Painéis' | 'Missões' | 'Projetos';
export const COMMAND_GROUPS: readonly CommandGroup[] = ['Ações rápidas', 'Navegação', 'Arena', 'Console & Scripts', 'Painéis', 'Missões', 'Projetos'];

export interface PaletteCommand {
  id: string;
  title: string;
  detail?: string;
  shortcut?: string;
  keywords?: string;
  group: CommandGroup;
  /** Comando indisponível agora: aparece apagado, o `detail` explica o motivo e Enter/clique não fazem nada. */
  disabled?: boolean;
  run: () => void;
}

/** Tudo o que um comando pode fazer no app. O componente liga isto ao `store`; os testes usam um dublê. */
export interface PaletteActions {
  newMission(): void;
  toggleView(): void;
  goToView(mode: ViewMode): void;
  nextPending(): void;
  openConfig(): void;
  openWorkflows(): void;
  openDecisions(): void;
  openSquads(): void;
  openSentinels(): void;
  openEnergy(): void;
  resetCamera(): void;
  toggleSound(): void;
  toggleTheme(): void;
  startDuel(projectId: string | null): void;
  openConsole(): void;
  runScript(projectId: string, scriptName: string): void;
  splitCurrentChat(): void;
  showHero(id: string): void;
  showProject(id: string): void;
}

/** Scripts que a Forja descobriu (via API do runner) para o projeto-alvo da paleta. */
export type PaletteScripts =
  | { status: 'loading' }
  | { status: 'ready'; projectId: string; projectTitle: string; scripts: ProjectScriptSpec[] }
  | { status: 'empty'; projectTitle?: string };

export interface PaletteContext {
  world: Pick<WorldState, 'projects' | 'allHeroes'>;
  muted: boolean;
  theme: Theme;
  viewMode: ViewMode;
  selection: Selection;
  /** Janela larga o bastante para duas conversas lado a lado. */
  splitAllowed: boolean;
  scripts: PaletteScripts;
  actions: PaletteActions;
}

/** Projeto "atual" da paleta: o do painel aberto (projeto, conversa ou nova missão) ou `null`. */
export function selectedProjectId(world: Pick<WorldState, 'projects' | 'allHeroes'>, selection: Selection): string | null {
  if (!selection) return null;
  if (selection.kind === 'project') return selection.id;
  if (selection.kind === 'mission') return selection.projectId;
  if (selection.kind === 'hero') {
    return world.allHeroes.find(({ id }) => id === selection.id)?.projectId
      ?? world.projects.find(({ threads }) => threads.some(({ id }) => id === selection.id))?.id ?? null;
  }
  return null;
}

/** Projetos onde procurar scripts: só o selecionado, ou todos (na ordem do mapa) quando nada está selecionado. */
export function scriptCandidates(world: Pick<WorldState, 'projects' | 'allHeroes'>, selection: Selection): Pick<ProjectView, 'id' | 'title'>[] {
  const selected = selectedProjectId(world, selection);
  const projects = selected ? world.projects.filter(({ id }) => id === selected) : world.projects;
  return projects.map(({ id, title }) => ({ id, title }));
}

/** Só os scripts do package.json rodam pelo CodeCraft; os do T3 Code são apenas consulta. */
export const runnableScripts = (scripts: readonly ProjectScriptSpec[]): ProjectScriptSpec[] =>
  scripts.filter(script => scriptDisabledReason(script) === null);

/**
 * Percorre os candidatos em ordem e devolve o primeiro que declara scripts rodáveis. Os scripts vêm sempre da API da Forja
 * (nunca de texto livre). Uma consulta que falha só pula aquele projeto.
 */
export async function discoverScripts(candidates: readonly Pick<ProjectView, 'id' | 'title'>[],
  fetchScripts: (projectId: string, signal?: AbortSignal) => Promise<Pick<RunnerScriptsView, 'scripts'>>,
  signal?: AbortSignal): Promise<PaletteScripts> {
  for (const { id, title } of candidates) {
    // Paleta fechada ou alvo trocado: nenhuma consulta a mais para os projetos restantes.
    if (signal?.aborted) return { status: 'loading' };
    try {
      const scripts = runnableScripts((await fetchScripts(id, signal)).scripts);
      if (scripts.length > 0) return { status: 'ready', projectId: id, projectTitle: title, scripts };
    } catch { /* Sem a lista deste projeto, segue para o próximo. */ }
  }
  return candidates.length === 1 ? { status: 'empty', projectTitle: candidates[0].title } : { status: 'empty' };
}

function scriptCommands({ scripts, actions }: PaletteContext): PaletteCommand[] {
  if (scripts.status !== 'ready') {
    const detail = scripts.status === 'loading' ? 'Procurando scripts do projeto…'
      : scripts.projectTitle ? `${scripts.projectTitle} não declara scripts no package.json.` : 'Nenhum projeto declara scripts no package.json.';
    return [{ id: 'script-none', title: 'Rodar script…', detail, group: 'Console & Scripts', disabled: true, keywords: 'executar npm dev test build', run: () => undefined }];
  }
  const { projectId, projectTitle } = scripts;
  return scripts.scripts.map((script): PaletteCommand => ({
    id: `script-${script.name}`, title: `Rodar script: ${script.name}`, detail: `${projectTitle} · ${script.commandPreview}`,
    group: 'Console & Scripts', keywords: 'executar npm console forja', run: () => actions.runScript(projectId, script.name),
  }));
}

/** Monta todos os comandos da paleta para o estado atual do app. */
export function buildCommands(context: PaletteContext): PaletteCommand[] {
  const { world, muted, theme, viewMode, selection, splitAllowed, actions } = context;
  const titles = new Map(world.projects.map(({ id, title }) => [id, title]));
  const quick = (id: string, title: string, group: CommandGroup, run: () => void, extra: Partial<PaletteCommand> = {}): PaletteCommand =>
    ({ id, title, group, run, ...extra });
  const pending = world.allHeroes.some(({ state }) => state === 'esperando_voce');
  const themeView = themeToggleView(theme);
  const projectId = selectedProjectId(world, selection);
  const canSplitChat = splitAllowed && selection?.kind === 'hero';
  const splitReason = !splitAllowed ? `Precisa de uma janela com pelo menos ${SPLIT_MIN_WIDTH} px de largura.` : 'Abra uma conversa primeiro para dividi-la.';
  const viewLabels: Record<ViewMode, string> = { map: 'Ir para Mapa', board: 'Ir para Quadro', arena: 'Ir para Arena A/B' };
  const viewHere: Record<ViewMode, string> = { map: 'no Mapa', board: 'no Quadro', arena: 'na Arena' };

  return [
    quick('mission', 'Nova missão', 'Ações rápidas', actions.newMission),
    quick('theme', 'Alternar tema (Escuro Tático / Pergaminho)', 'Ações rápidas', actions.toggleTheme,
      { detail: `${themeView.icon} ${themeView.current} → ${themeView.next}`, keywords: 'tema escuro pergaminho aparência cores' }),
    quick('view', 'Alternar Mapa / Quadro / Arena', 'Ações rápidas', actions.toggleView, { shortcut: 'V' }),
    quick('pending', 'Próxima pendência', 'Ações rápidas', actions.nextPending,
      { disabled: !pending, detail: pending ? undefined : 'Nenhuma pendência no momento' }),
    quick('config', 'Configurar CodeCraft', 'Ações rápidas', actions.openConfig),
    quick('workflows', 'Workflows', 'Ações rápidas', actions.openWorkflows),
    quick('camera', 'Ajustar câmera', 'Ações rápidas', actions.resetCamera),
    quick('sound', muted ? 'Ligar som' : 'Desligar som', 'Ações rápidas', actions.toggleSound, { keywords: 'Áudio' }),
    ...VIEW_MODES.map(({ mode }) => quick(`go-${mode}`, viewLabels[mode], 'Navegação', () => actions.goToView(mode), {
      disabled: viewMode === mode, detail: viewMode === mode ? `Você já está ${viewHere[mode]}.` : undefined,
      keywords: mode === 'arena' ? 'duelo competição modelos' : mode === 'board' ? 'kanban colunas' : 'pátio prédios',
    })),
    quick('duel', 'Iniciar Duelo A/B na Arena', 'Arena', () => actions.startDuel(projectId), {
      disabled: world.projects.length === 0, detail: world.projects.length === 0 ? 'Nenhum projeto disponível para o duelo.' : undefined,
      keywords: 'duelo competição modelos comparar',
    }),
    quick('console', 'Abrir Console & Scripts', 'Console & Scripts', actions.openConsole, { keywords: 'forja terminal log servidor preview' }),
    ...scriptCommands(context),
    quick('split', 'Abrir Split View (dividir conversa atual)', 'Painéis', actions.splitCurrentChat,
      { disabled: !canSplitChat, detail: canSplitChat ? undefined : splitReason, keywords: 'dividir lado a lado duas conversas' }),
    quick('decisions', 'Abrir Fila de Decisões', 'Painéis', actions.openDecisions, { shortcut: 'Ctrl+D', keywords: 'modo foco pendências aprovar' }),
    quick('squads', 'Abrir Esquadrões automáticos', 'Painéis', actions.openSquads, { keywords: 'campanhas receitas' }),
    quick('sentinels', 'Abrir Sentinelas e Jornal da Manhã', 'Painéis', actions.openSentinels, { keywords: 'patrulhas alertas briefing' }),
    quick('energy', 'Abrir Energia dos provedores', 'Painéis', actions.openEnergy, { keywords: 'cota limite uso' }),
    ...world.allHeroes.map((hero): PaletteCommand => ({
      id: `hero-${hero.id}`, title: hero.title, group: 'Missões', run: () => actions.showHero(hero.id),
      detail: [titles.get(hero.projectId), hero.label || 'Sem atividade'].filter(Boolean).join(' · '),
      keywords: [hero.model, hero.branch].filter(Boolean).join(' '),
    })),
    ...world.projects.map((project): PaletteCommand => {
      const count = project.running + project.needsYou;
      return { id: `project-${project.id}`, title: project.title, group: 'Projetos', run: () => actions.showProject(project.id),
        detail: `Nível ${project.level} · ${count} ${count === 1 ? 'missão ativa' : 'missões ativas'}` };
    }),
  ];
}

export interface PaletteResults {
  /** Resultados por grupo, na ordem em que aparecem na tela. */
  groups: { group: CommandGroup; items: PaletteCommand[] }[];
  /** Os mesmos itens numa lista só, na ordem de exibição: é por ela que as setas andam. */
  flat: PaletteCommand[];
}

/** Filtra pela busca e agrupa. A navegação usa a ordem de exibição, não a ordem em que os comandos foram declarados. */
export function paletteResults(commands: readonly PaletteCommand[], query: string): PaletteResults {
  const found = filterCommands(commands, query);
  const groups = COMMAND_GROUPS.map(group => ({ group, items: found.filter(command => command.group === group) })).filter(({ items }) => items.length > 0);
  return { groups, flat: groups.flatMap(({ items }) => items) };
}

const enabled = (commands: readonly PaletteCommand[]): PaletteCommand[] => commands.filter(({ disabled }) => !disabled);

/** Item ativo: o escolhido, se ainda estiver na lista e disponível; senão o primeiro disponível. `undefined` quando tudo está indisponível. */
export function activeCommand(flat: readonly PaletteCommand[], activeId: string): PaletteCommand | undefined {
  const available = enabled(flat);
  return available.find(({ id }) => id === activeId) ?? available[0];
}

/** ↑/↓: anda só entre itens disponíveis (pula os desabilitados) e dá a volta ao chegar no início ou no fim. */
export function moveActive(flat: readonly PaletteCommand[], activeId: string, direction: 1 | -1): string | undefined {
  const available = enabled(flat);
  if (available.length === 0) return undefined;
  const index = available.findIndex(({ id }) => id === activeId);
  if (index < 0) return available[direction === 1 ? 0 : available.length - 1].id;
  return available[(index + direction + available.length) % available.length].id;
}

/** Alvo do clique/arrasto do mouse: só importa se é o próprio fundo (o `<dialog>`) ou outra coisa. */
export interface BackdropTracker {
  down(target: unknown, backdrop: unknown): void;
  /** Verdadeiro só se o botão desceu E subiu no próprio fundo. Arrastar um texto selecionado para fora não fecha. */
  up(target: unknown, backdrop: unknown): boolean;
}

export function createBackdropTracker(): BackdropTracker {
  let startedOnBackdrop = false;
  return {
    down(target, backdrop) { startedOnBackdrop = target === backdrop; },
    up(target, backdrop) {
      const close = startedOnBackdrop && target === backdrop;
      startedOnBackdrop = false;
      return close;
    },
  };
}
