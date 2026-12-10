import { describe, expect, it } from 'vitest';
import { demoWorld } from '../demo';
import { dockTitle, heroEvents, ingestEvents, isBackdropDismiss, nextHero, nextLabelMode, safeDateLabel, toastHost } from './hudLogic';

it('cycles through matching heroes, including pending heroes outside the map', () => {
  const all = demoWorld(0).allHeroes;
  const pending = all.find(({ state }) => state === 'esperando_voce')!;
  // Só uma pendência na lista, para o teste não depender de quantas o demo tem.
  const heroes = all.filter((hero) => hero.state !== 'esperando_voce' || hero === pending);
  const hidden = { ...pending, id: 'hidden' };
  expect(nextHero([...heroes, hidden], 'esperando_voce', pending.id)).toBe(hidden);
  expect(nextHero([...heroes, hidden], 'esperando_voce', hidden.id)).toBe(pending);
  const firstWorking = heroes.find(({ state }) => state === 'trabalhando');
  expect(firstWorking).toBeDefined();
  expect(nextHero(heroes, 'trabalhando', 'unknown')).toBe(firstWorking);
  expect(nextHero([], 'trabalhando')).toBeUndefined();
});

it('cycles the three label modes and truncates long titles without splitting surrogate pairs', () => {
  expect(nextLabelMode('full')).toBe('compact');
  expect(nextLabelMode('compact')).toBe('active');
  expect(nextLabelMode('active')).toBe('full');
  expect(dockTitle('A'.repeat(20))).toBe('A'.repeat(20));
  expect(dockTitle(`${'A'.repeat(18)}🪙 Fim`)).toBe(`${'A'.repeat(18)}🪙…`);
});

it('tracks statuses per hero, not by net counts, and ignores historical completions', () => {
  const [first, second, third, fourth] = demoWorld(0).allHeroes;
  const previous = [first, { ...second, state: 'esperando_voce' as const }, third];
  const current = [
    { ...first, state: 'esperando_voce' as const }, second,
    { ...third, state: 'concluido' as const }, { ...fourth, state: 'falhou' as const },
    { ...fourth, id: 'old', state: 'concluido' as const },
  ];
  expect(heroEvents(previous, current, 'now')).toMatchObject([
    { kind: 'alerta', heroId: first.id, projectId: first.projectId, time: 'now' },
    { kind: 'ouro', heroId: third.id }, { kind: 'falha', heroId: fourth.id },
  ]);
  expect(heroEvents(current, current, 'now')).toEqual([]);
});

it('mostra os avisos em um único lugar, mesmo com vários diálogos abertos', () => {
  const closed = { decisionsOpen: false, deliveryThreadId: null, sentinelsOpen: false, squadsOpen: false, workflowsOpen: false, selection: null };
  expect(toastHost(closed)).toBe('app');
  expect(toastHost({ ...closed, modelPickerOpen: true, decisionsOpen: true, selection: { kind: 'config' } })).toBe('modelPicker');
  expect(toastHost({ ...closed, squadsOpen: true })).toBe('squads');
  expect(toastHost({ ...closed, squadsOpen: true, sentinelsOpen: true })).toBe('sentinels');
  expect(toastHost({ ...closed, sentinelsOpen: true, deliveryThreadId: 't1' })).toBe('delivery');
  expect(toastHost({ ...closed, decisionsOpen: true, deliveryThreadId: 't1', sentinelsOpen: true, squadsOpen: true, workflowsOpen: true })).toBe('decisions');
});

it('toastHost cobre todos os modais, inclusive Workflows, Nova missão e Configurar', () => {
  const closed = { decisionsOpen: false, deliveryThreadId: null, sentinelsOpen: false, squadsOpen: false, workflowsOpen: false, selection: null };
  expect(toastHost({ ...closed, workflowsOpen: true })).toBe('workflows');
  expect(toastHost({ ...closed, selection: { kind: 'mission', projectId: null } })).toBe('mission');
  expect(toastHost({ ...closed, selection: { kind: 'config' } })).toBe('config');
  // Painéis que não são modais deixam o aviso no próprio HUD.
  expect(toastHost({ ...closed, selection: { kind: 'hero', id: 'h1' } })).toBe('app');
  expect(toastHost({ ...closed, selection: { kind: 'project', id: 'p1' } })).toBe('app');
  // O modal de cima ganha dos de baixo.
  expect(toastHost({ ...closed, squadsOpen: true, workflowsOpen: true })).toBe('squads');
  expect(toastHost({ ...closed, workflowsOpen: true, selection: { kind: 'config' } })).toBe('workflows');
});

describe('isBackdropDismiss', () => {
  const dialog = {} as EventTarget;
  const child = {} as EventTarget;
  const box = { left: 100, right: 500, top: 100, bottom: 400 };
  it('só fecha se apertou e soltou no próprio dialog', () => {
    expect(isBackdropDismiss(dialog, dialog, dialog)).toBe(true);
    expect(isBackdropDismiss(child, dialog, dialog)).toBe(false);
    expect(isBackdropDismiss(dialog, child, dialog)).toBe(false);
    expect(isBackdropDismiss(null, dialog, dialog)).toBe(false);
    expect(isBackdropDismiss(dialog, null, dialog)).toBe(false);
  });
  it('com a posição, ignora cliques no espaçamento interno da caixa', () => {
    expect(isBackdropDismiss(dialog, dialog, dialog, { x: 50, y: 200, box })).toBe(true);
    expect(isBackdropDismiss(dialog, dialog, dialog, { x: 300, y: 450, box })).toBe(true);
    expect(isBackdropDismiss(dialog, dialog, dialog, { x: 300, y: 200, box })).toBe(false);
  });
});

it('safeDateLabel devolve um travessão para datas inválidas em vez de lançar RangeError', () => {
  const format = (date: Date) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' }).format(date);
  expect(safeDateLabel('2026-12-06T10:30:00Z', format)).toMatch(/06\/12\/2026/);
  expect(safeDateLabel('não é data', format)).toBe('—');
  expect(safeDateLabel('', format)).toBe('—');
  expect(safeDateLabel(null, format)).toBe('—');
  expect(safeDateLabel('2026-12-06T10:30:00Z', () => { throw new RangeError('x'); })).toBe('—');
});

describe('ingestEvents', () => {
  const world = demoWorld(0);
  const waiting = { ...world, allHeroes: world.allHeroes.map((hero, index) => index === 0 ? { ...hero, state: 'esperando_voce' as const } : hero) };

  it('ignora a 1ª carga: só forma a base, sem eventos de threads antigas', () => {
    const first = ingestEvents(null, waiting);
    expect(first.events).toEqual([]);
    expect(first.baseline).toBe(waiting);
  });

  it('depois da 1ª carga anuncia só o que mudou', () => {
    const next = ingestEvents(world, waiting);
    expect(next.events).toMatchObject([{ kind: 'alerta', heroId: world.allHeroes[0].id }]);
    expect(next.baseline).toBe(waiting);
  });

  it('com o T3 Code fora não anuncia nada e guarda a base boa (e a 1ª carga offline não conta)', () => {
    const offline = { ...waiting, t3: { ...waiting.t3, status: 'offline' as const } };
    expect(ingestEvents(world, offline)).toEqual({ baseline: world, events: [] });
    expect(ingestEvents(null, offline)).toEqual({ baseline: null, events: [] });
    // Ao voltar, a primeira carga boa ainda é só base.
    expect(ingestEvents(ingestEvents(null, offline).baseline, waiting).events).toEqual([]);
  });
});
