import { describe, expect, it, vi } from 'vitest';
import type { ProjectScriptSpec } from '../shared/types';
import { demoRunnerScripts, demoWorld } from './demo';
import {
  activeCommand, buildCommands, createBackdropTracker, discoverScripts, moveActive, paletteResults, runnableScripts, scriptCandidates, selectedProjectId,
  type PaletteActions, type PaletteCommand, type PaletteContext, type PaletteScripts,
} from './paletteLogic';

const world = demoWorld(0);

function fakeActions(): { [K in keyof PaletteActions]: ReturnType<typeof vi.fn> } {
  const keys: (keyof PaletteActions)[] = ['newMission', 'toggleView', 'goToView', 'nextPending', 'openConfig', 'openWorkflows', 'openDecisions', 'openSquads',
    'openSentinels', 'openEnergy', 'resetCamera', 'toggleSound', 'toggleTheme', 'startDuel', 'openConsole', 'runScript', 'splitCurrentChat', 'showHero', 'showProject'];
  return Object.fromEntries(keys.map(key => [key, vi.fn()])) as { [K in keyof PaletteActions]: ReturnType<typeof vi.fn> };
}

function context(patch: Partial<PaletteContext> = {}) {
  const actions = fakeActions();
  const ready: PaletteScripts = { status: 'ready', projectId: 'demo-p0', projectTitle: 'loja-demo',
    scripts: runnableScripts(demoRunnerScripts('demo-p0').scripts) };
  const value: PaletteContext = { world, muted: false, theme: 'dark', viewMode: 'map', selection: null, splitAllowed: true, scripts: ready,
    actions: actions as unknown as PaletteActions, ...patch };
  return { value, actions };
}

const byId = (commands: PaletteCommand[], id: string) => commands.find(command => command.id === id)!;

describe('comandos da paleta', () => {
  it('traz todos os comandos da lista da v5.0', () => {
    const titles = buildCommands(context().value).filter(({ group }) => group !== 'Missões' && group !== 'Projetos').map(({ title }) => title);
    expect(titles).toEqual(expect.arrayContaining([
      'Alternar tema (Escuro Tático / Pergaminho)', 'Ir para Mapa', 'Ir para Quadro', 'Ir para Arena A/B', 'Iniciar Duelo A/B na Arena',
      'Abrir Console & Scripts', 'Rodar script: dev', 'Rodar script: test', 'Rodar script: build', 'Abrir Split View (dividir conversa atual)',
      'Abrir Fila de Decisões', 'Abrir Esquadrões automáticos', 'Abrir Sentinelas e Jornal da Manhã', 'Abrir Energia dos provedores',
      'Nova missão', 'Alternar Mapa / Quadro / Arena', 'Próxima pendência', 'Configurar CodeCraft', 'Workflows', 'Ajustar câmera',
    ]));
    expect(byId(buildCommands(context().value), 'decisions').shortcut).toBe('Ctrl+D');
  });

  it('inclui uma missão por herói e um comando por projeto', () => {
    const commands = buildCommands(context().value);
    expect(commands.filter(({ group }) => group === 'Missões')).toHaveLength(world.allHeroes.length);
    expect(commands.filter(({ group }) => group === 'Projetos')).toHaveLength(world.projects.length);
    expect(new Set(commands.map(({ id }) => id)).size).toBe(commands.length);
  });

  it('cada comando chama a ação certa', () => {
    const { value, actions } = context({ selection: { kind: 'hero', id: 'demo-1-0' } });
    const commands = buildCommands(value);
    const run = (id: string) => byId(commands, id).run();
    run('theme'); expect(actions.toggleTheme).toHaveBeenCalledTimes(1);
    run('go-board'); expect(actions.goToView).toHaveBeenLastCalledWith('board');
    run('go-arena'); expect(actions.goToView).toHaveBeenLastCalledWith('arena');
    run('go-map'); expect(actions.goToView).toHaveBeenLastCalledWith('map');
    run('duel'); expect(actions.startDuel).toHaveBeenCalledWith('demo-p1');
    run('console'); expect(actions.openConsole).toHaveBeenCalledTimes(1);
    run('split'); expect(actions.splitCurrentChat).toHaveBeenCalledTimes(1);
    run('decisions'); expect(actions.openDecisions).toHaveBeenCalledTimes(1);
    run('squads'); expect(actions.openSquads).toHaveBeenCalledTimes(1);
    run('sentinels'); expect(actions.openSentinels).toHaveBeenCalledTimes(1);
    run('energy'); expect(actions.openEnergy).toHaveBeenCalledTimes(1);
    run('hero-demo-1-0'); expect(actions.showHero).toHaveBeenCalledWith('demo-1-0');
    run('project-demo-p2'); expect(actions.showProject).toHaveBeenCalledWith('demo-p2');
  });

  it('o título do tema mostra o tema atual e para qual ele vai; o do som acompanha o estado', () => {
    expect(byId(buildCommands(context({ theme: 'dark' }).value), 'theme').detail).toContain('Escuro → Pergaminho');
    expect(byId(buildCommands(context({ theme: 'parchment' }).value), 'theme').detail).toContain('Pergaminho → Escuro');
    expect(byId(buildCommands(context({ muted: false }).value), 'sound').title).toBe('Desligar som');
    expect(byId(buildCommands(context({ muted: true }).value), 'sound').title).toBe('Ligar som');
  });
});

describe('comandos indisponíveis aparecem desabilitados com motivo', () => {
  it('Ir para a visão em que já está', () => {
    const commands = buildCommands(context({ viewMode: 'arena' }).value);
    expect(byId(commands, 'go-arena')).toMatchObject({ disabled: true, detail: 'Você já está na Arena.' });
    expect(byId(commands, 'go-map').disabled).toBeFalsy();
    expect(byId(buildCommands(context({ viewMode: 'board' }).value), 'go-board')).toMatchObject({ disabled: true, detail: 'Você já está no Quadro.' });
  });

  it('Split View exige janela larga e uma conversa aberta', () => {
    const narrow = byId(buildCommands(context({ splitAllowed: false, selection: { kind: 'hero', id: 'demo-1-0' } }).value), 'split');
    expect(narrow).toMatchObject({ disabled: true, detail: expect.stringContaining('1280 px') });
    const noChat = byId(buildCommands(context({ splitAllowed: true, selection: null }).value), 'split');
    expect(noChat).toMatchObject({ disabled: true, detail: expect.stringContaining('conversa') });
    expect(byId(buildCommands(context({ selection: { kind: 'hero', id: 'demo-1-0' } }).value), 'split').disabled).toBeFalsy();
  });

  it('Próxima pendência e Duelo dependem do mundo', () => {
    const calm = { ...world, allHeroes: world.allHeroes.filter(({ state }) => state !== 'esperando_voce') };
    expect(byId(buildCommands(context({ world: calm }).value), 'pending')).toMatchObject({ disabled: true, detail: 'Nenhuma pendência no momento' });
    expect(byId(buildCommands(context().value), 'pending').disabled).toBe(false);
    const empty = { projects: [], allHeroes: [] };
    expect(byId(buildCommands(context({ world: empty }).value), 'duel')).toMatchObject({ disabled: true, detail: expect.stringContaining('projeto') });
  });

  it('Rodar script mostra o motivo enquanto procura e quando não há scripts', () => {
    const loading = byId(buildCommands(context({ scripts: { status: 'loading' } }).value), 'script-none');
    expect(loading).toMatchObject({ disabled: true, title: 'Rodar script…', detail: expect.stringContaining('Procurando') });
    const none = byId(buildCommands(context({ scripts: { status: 'empty', projectTitle: 'ReceitasDemo' } }).value), 'script-none');
    expect(none).toMatchObject({ disabled: true, detail: 'ReceitasDemo não declara scripts no package.json.' });
    expect(byId(buildCommands(context({ scripts: { status: 'empty' } }).value), 'script-none').detail).toContain('Nenhum projeto');
  });

  it('comando desabilitado nunca é o ativo nem é alcançado pelas setas', () => {
    const { flat } = paletteResults(buildCommands(context({ viewMode: 'arena' }).value), 'ir para');
    expect(flat.map(({ id }) => id)).toContain('go-arena');
    expect(activeCommand(flat, 'go-arena')?.id).not.toBe('go-arena');
  });
});

describe('Rodar script: <nome>', () => {
  it('só roda script declarado, do projeto descoberto; o do T3 Code não vira comando', () => {
    const { value, actions } = context();
    const scripts = buildCommands(value).filter(({ id }) => id.startsWith('script-'));
    expect(scripts.map(({ title }) => title)).toEqual(['Rodar script: dev', 'Rodar script: test', 'Rodar script: build', 'Rodar script: typecheck', 'Rodar script: lint']);
    expect(scripts.some(({ title }) => title.includes('Compilar'))).toBe(false);
    expect(scripts[0].detail).toBe('loja-demo · vite');
    scripts[1].run();
    expect(actions.runScript).toHaveBeenCalledWith('demo-p0', 'test');
  });

  it('runnableScripts descarta scripts do T3 Code', () => {
    const t3: ProjectScriptSpec = { id: 't3:x', name: 'x', commandPreview: 'make x', kind: 'other', source: 't3' };
    const npm: ProjectScriptSpec = { id: 'npm:y', name: 'y', commandPreview: 'y', kind: 'other', source: 'package.json' };
    expect(runnableScripts([t3, npm])).toEqual([npm]);
  });

  it('o alvo é o projeto selecionado (projeto, conversa ou missão); sem seleção, todos em ordem', () => {
    expect(selectedProjectId(world, { kind: 'project', id: 'demo-p3' })).toBe('demo-p3');
    expect(selectedProjectId(world, { kind: 'hero', id: 'demo-1-0' })).toBe('demo-p1');
    expect(selectedProjectId(world, { kind: 'hero', id: 'demo-done-0' })).toBe('demo-p0');
    expect(selectedProjectId(world, { kind: 'mission', projectId: 'demo-p2' })).toBe('demo-p2');
    expect(selectedProjectId(world, { kind: 'mission', projectId: null })).toBeNull();
    expect(selectedProjectId(world, { kind: 'config' })).toBeNull();
    expect(selectedProjectId(world, null)).toBeNull();
    expect(scriptCandidates(world, { kind: 'project', id: 'demo-p3' })).toEqual([{ id: 'demo-p3', title: 'painel-financeiro' }]);
    expect(scriptCandidates(world, null).map(({ id }) => id)).toEqual(world.projects.map(({ id }) => id));
  });

  it('discoverScripts devolve o primeiro projeto com scripts da API, pula os vazios e os que falham', async () => {
    const fetchScripts = vi.fn(async (projectId: string) => {
      if (projectId === 'demo-p5') throw new Error('falhou');
      return demoRunnerScripts(projectId);
    });
    const found = await discoverScripts([{ id: 'demo-p5', title: 'fora do Git' }, { id: 'demo-p6', title: 'guia-de-marca' }, { id: 'demo-p1', title: 'guia-local' }], fetchScripts);
    expect(found).toMatchObject({ status: 'ready', projectId: 'demo-p1', projectTitle: 'guia-local' });
    expect(fetchScripts.mock.calls.map(([id]) => id)).toEqual(['demo-p5', 'demo-p6', 'demo-p1']);
    if (found.status === 'ready') expect(found.scripts.map(({ name }) => name)).toEqual(['dev', 'test', 'build', 'typecheck', 'lint']);
  });

  it('discoverScripts para de consultar os projetos restantes quando a busca é abortada', async () => {
    const controller = new AbortController();
    const fetchScripts = vi.fn(async (projectId: string, signal?: AbortSignal) => {
      expect(signal).toBe(controller.signal);
      controller.abort();
      return demoRunnerScripts(projectId === 'demo-p6' ? projectId : 'demo-p6');
    });
    const found = await discoverScripts([{ id: 'demo-p6', title: 'A' }, { id: 'demo-p1', title: 'B' }, { id: 'demo-p0', title: 'C' }], fetchScripts, controller.signal);
    expect(fetchScripts).toHaveBeenCalledTimes(1);
    expect(found).toEqual({ status: 'loading' });
  });

  it('discoverScripts avisa quando nenhum projeto tem scripts (com o nome, se havia só um candidato)', async () => {
    const none = async (projectId: string) => demoRunnerScripts(projectId === 'demo-p5' ? projectId : 'demo-p6');
    expect(await discoverScripts([{ id: 'demo-p5', title: 'A' }, { id: 'demo-p6', title: 'B' }], none)).toEqual({ status: 'empty' });
    expect(await discoverScripts([{ id: 'demo-p5', title: 'A' }], none)).toEqual({ status: 'empty', projectTitle: 'A' });
    expect(await discoverScripts([], none)).toEqual({ status: 'empty' });
  });
});

describe('busca e agrupamento', () => {
  const commands = buildCommands(context().value);

  it('encontra por título, detalhe e palavras-chave, ignorando acentos e caixa', () => {
    expect(paletteResults(commands, 'esquadroes').flat.map(({ id }) => id)).toContain('squads');
    expect(paletteResults(commands, 'PERGAMINHO').flat.map(({ id }) => id)).toContain('theme');
    expect(paletteResults(commands, 'duelo').flat.map(({ id }) => id)).toEqual(expect.arrayContaining(['duel', 'go-arena']));
    expect(paletteResults(commands, 'rodar script').flat.length).toBeGreaterThanOrEqual(5);
    expect(paletteResults(commands, 'zzzz-nada').flat).toEqual([]);
  });

  it('os grupos saem na ordem de exibição e `flat` é a mesma ordem', () => {
    const { groups, flat } = paletteResults(commands, '');
    expect(groups.map(({ group }) => group)).toEqual(['Ações rápidas', 'Navegação', 'Arena', 'Console & Scripts', 'Painéis', 'Missões', 'Projetos']);
    expect(flat).toEqual(groups.flatMap(({ items }) => items));
    expect(flat).toHaveLength(commands.length);
  });
});

describe('navegação por teclado', () => {
  const item = (id: string, disabled = false): PaletteCommand => ({ id, title: id, group: 'Ações rápidas', disabled, run: () => undefined });
  const flat = [item('a'), item('b', true), item('c'), item('d', true), item('e')];

  it('ArrowDown pula os desabilitados e dá a volta ao início', () => {
    expect(moveActive(flat, 'a', 1)).toBe('c');
    expect(moveActive(flat, 'c', 1)).toBe('e');
    expect(moveActive(flat, 'e', 1)).toBe('a');
  });

  it('ArrowUp pula os desabilitados e dá a volta ao fim', () => {
    expect(moveActive(flat, 'e', -1)).toBe('c');
    expect(moveActive(flat, 'c', -1)).toBe('a');
    expect(moveActive(flat, 'a', -1)).toBe('e');
  });

  it('sem item ativo válido, ↓ vai ao primeiro disponível e ↑ ao último', () => {
    expect(moveActive(flat, '', 1)).toBe('a');
    expect(moveActive(flat, '', -1)).toBe('e');
    expect(moveActive(flat, 'b', 1)).toBe('a');
    expect(moveActive([item('x', true), item('a'), item('y', true)], '', 1)).toBe('a');
  });

  it('com um só item disponível, as setas ficam nele; sem nenhum, não andam', () => {
    expect(moveActive([item('x', true), item('a')], 'a', 1)).toBe('a');
    expect(moveActive([item('x', true), item('a')], 'a', -1)).toBe('a');
    expect(moveActive([item('x', true)], '', 1)).toBeUndefined();
    expect(moveActive([], '', -1)).toBeUndefined();
  });

  it('o ativo é o escolhido; se sumiu ou está desabilitado, o primeiro disponível', () => {
    expect(activeCommand(flat, 'c')?.id).toBe('c');
    expect(activeCommand(flat, 'b')?.id).toBe('a');
    expect(activeCommand(flat, 'sumiu')?.id).toBe('a');
    expect(activeCommand([item('x', true), item('a')], '')?.id).toBe('a');
    expect(activeCommand([item('x', true)], '')).toBeUndefined();
    expect(activeCommand([], '')).toBeUndefined();
  });
});

describe('fundo da paleta (mousedown + mouseup)', () => {
  const backdrop = { name: 'fundo' };
  const content = { name: 'conteúdo' };

  it('fecha quando o botão desce e sobe no próprio fundo', () => {
    const tracker = createBackdropTracker();
    tracker.down(backdrop, backdrop);
    expect(tracker.up(backdrop, backdrop)).toBe(true);
  });

  it('arrastar uma seleção de texto para fora (desce no conteúdo, sobe no fundo) não fecha', () => {
    const tracker = createBackdropTracker();
    tracker.down(content, backdrop);
    expect(tracker.up(backdrop, backdrop)).toBe(false);
  });

  it('descer no fundo e soltar sobre o conteúdo também não fecha', () => {
    const tracker = createBackdropTracker();
    tracker.down(backdrop, backdrop);
    expect(tracker.up(content, backdrop)).toBe(false);
  });

  it('clicar no conteúdo não fecha e um mouseup sozinho (sem mousedown) também não', () => {
    const tracker = createBackdropTracker();
    tracker.down(content, backdrop);
    expect(tracker.up(content, backdrop)).toBe(false);
    expect(tracker.up(backdrop, backdrop)).toBe(false);
  });

  it('cada clique vale por si: o estado de um clique não vaza para o seguinte', () => {
    const tracker = createBackdropTracker();
    tracker.down(backdrop, backdrop);
    expect(tracker.up(backdrop, backdrop)).toBe(true);
    expect(tracker.up(backdrop, backdrop)).toBe(false);
    tracker.down(backdrop, backdrop);
    tracker.down(content, backdrop);
    expect(tracker.up(backdrop, backdrop)).toBe(false);
  });
});
