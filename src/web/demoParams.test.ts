import { describe, expect, it, vi } from 'vitest';
import { store } from './store';
import { DEMO_SPLIT_MAIN, DEMO_SPLIT_SIDE, demoPanelFlags, demoSplitSlots, demoTheme, demoViewMode } from './demoParams';

const closed = { squadsOpen: false, decisionsOpen: false, sentinelsOpen: false, energyOpen: false, runnerOpen: false };

describe('demoPanelFlags', () => {
  it.each([
    ['squads', 'squadsOpen'], ['decisions', 'decisionsOpen'],
    ['sentinels', 'sentinelsOpen'], ['energy', 'energyOpen'], ['runner', 'runnerOpen'],
  ])('abre só o painel indicado por %s=1', (param, flag) => {
    expect(demoPanelFlags(new URLSearchParams(`?demo=1&${param}=1`))).toEqual({ ...closed, [flag]: true });
  });

  it('ignora valores diferentes de 1', () => {
    expect(demoPanelFlags(new URLSearchParams('?demo=1&squads=0&decisions=true&sentinels=&energy=2&runner=yes'))).toEqual(closed);
  });

  it.each(['', 'demo=0&'])('ignora todos os painéis fora do demo (%s)', (demo) => {
    expect(demoPanelFlags(new URLSearchParams(`?${demo}squads=1&decisions=1&sentinels=1&energy=1&runner=1`))).toEqual({});
  });
});

describe('demoViewMode', () => {
  it('?arena=1 abre a Arena e ?view=board abre o Quadro', () => {
    expect(demoViewMode(new URLSearchParams('?demo=1&arena=1'))).toBe('arena');
    expect(demoViewMode(new URLSearchParams('?demo=1&view=board'))).toBe('board');
  });

  it('a Arena tem prioridade quando os dois aparecem', () => {
    expect(demoViewMode(new URLSearchParams('?demo=1&view=board&arena=1'))).toBe('arena');
  });

  it('sem parâmetro válido não força nenhuma visão', () => {
    expect(demoViewMode(new URLSearchParams('?demo=1'))).toBeNull();
    expect(demoViewMode(new URLSearchParams('?demo=1&arena=0&view=map'))).toBeNull();
    expect(demoViewMode(new URLSearchParams('?demo=1&arena=true'))).toBeNull();
  });

  it.each(['', 'demo=0&'])('ignora as visões fora do demo (%s)', (demo) => {
    expect(demoViewMode(new URLSearchParams(`?${demo}arena=1&view=board`))).toBeNull();
  });
});

describe('demoTheme', () => {
  it.each(['dark', 'parchment'])('?theme=%s vale no demo', (theme) => {
    expect(demoTheme(new URLSearchParams(`?demo=1&theme=${theme}`))).toBe(theme);
  });

  it.each(['', 'light', 'Dark', 'PARCHMENT', 'obsidiana', '1'])('ignora o valor inválido "%s"', (theme) => {
    expect(demoTheme(new URLSearchParams(`?demo=1&theme=${theme}`))).toBeNull();
  });

  it('sem theme, ou fora do demo, não força tema', () => {
    expect(demoTheme(new URLSearchParams('?demo=1'))).toBeNull();
    expect(demoTheme(new URLSearchParams('?theme=parchment'))).toBeNull();
    expect(demoTheme(new URLSearchParams('?demo=0&theme=dark'))).toBeNull();
  });
});

describe('demoSplitSlots', () => {
  const params = (query: string) => new URLSearchParams(query);

  it('?split=1 em janela larga abre a conversa do demo com outra ao lado', () => {
    expect(demoSplitSlots(params('?demo=1&split=1'), 1440)).toEqual({ selection: { kind: 'hero', id: DEMO_SPLIT_MAIN }, splitThreadId: DEMO_SPLIT_SIDE });
    expect(DEMO_SPLIT_MAIN).not.toBe(DEMO_SPLIT_SIDE);
  });

  it('o limite é 1280 px: abaixo dele nada é aberto', () => {
    expect(demoSplitSlots(params('?demo=1&split=1'), 1280)).not.toBeNull();
    expect(demoSplitSlots(params('?demo=1&split=1'), 1279)).toBeNull();
  });

  it.each(['?demo=1', '?demo=1&split=0', '?demo=1&split=true', '?demo=1&split=', '?split=1', '?demo=0&split=1'])('ignora %s', (query) => {
    expect(demoSplitSlots(params(query), 1920)).toBeNull();
  });
});

describe('parâmetros combinados do demo', () => {
  it('arena=1, runner=1, split=1 e theme=parchment convivem sem interferir entre si', () => {
    const query = new URLSearchParams('?demo=1&arena=1&runner=1&split=1&theme=parchment');
    expect(demoViewMode(query)).toBe('arena');
    expect(demoPanelFlags(query)).toEqual({ ...closed, runnerOpen: true });
    expect(demoTheme(query)).toBe('parchment');
    expect(demoSplitSlots(query, 1600)).not.toBeNull();
  });

  it('valores inválidos de todos os parâmetros novos são ignorados juntos', () => {
    const query = new URLSearchParams('?demo=1&arena=x&runner=x&split=x&theme=x');
    expect(demoViewMode(query)).toBeNull();
    expect(demoPanelFlags(query)).toEqual(closed);
    expect(demoTheme(query)).toBeNull();
    expect(demoSplitSlots(query, 1600)).toBeNull();
  });
});

describe('tema do demo só na sessão', () => {
  it('aplicar o tema com persist=false não grava a preferência do usuário', () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem });
    const before = store.get().theme;
    try {
      store.set({ theme: before === 'dark' ? 'parchment' : 'dark' }, false);
      expect(store.get().theme).not.toBe(before);
      expect(setItem).not.toHaveBeenCalled();
      store.set({ theme: before }, false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
