import { afterEach, describe, expect, it, vi } from 'vitest';
import { store } from './store';

afterEach(() => {
  vi.unstubAllGlobals();
  store.set({ runnerOpen: false, runnerHeight: 260, runnerSelectedRunId: null, runnerRunningProjects: [] }, false);
});

describe('estado da Forja no store', () => {
  it('começa recolhido, na altura compacta e sem processo escolhido', () => {
    expect(store.get()).toMatchObject({ runnerOpen: false, runnerHeight: 260, runnerSelectedRunId: null, runnerRunningProjects: [] });
  });

  it('a altura do drawer é salva como preferência codecraft.runnerHeight; abrir e fechar não é', () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { setItem, getItem: () => null });
    store.set({ runnerHeight: 420 });
    expect(setItem).toHaveBeenCalledWith('codecraft.runnerHeight', '420');
    setItem.mockClear();
    store.set({ runnerOpen: true, runnerSelectedRunId: 'r1' });
    store.set({ runnerOpen: false });
    expect(setItem).not.toHaveBeenCalled();
  });

  it('sem persistir (persist = false), a altura vale só em memória', () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { setItem, getItem: () => null });
    store.set({ runnerHeight: 333 }, false);
    expect(setItem).not.toHaveBeenCalled();
    expect(store.get().runnerHeight).toBe(333);
  });

  it('armazenamento bloqueado não derruba a atualização', () => {
    vi.stubGlobal('localStorage', { setItem: () => { throw new Error('cheio'); }, getItem: () => null });
    expect(() => store.set({ runnerHeight: 500 })).not.toThrow();
    expect(store.get().runnerHeight).toBe(500);
  });
});
