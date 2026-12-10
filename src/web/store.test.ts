import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeSliceReader, shallowEqual, store, type AppState } from './store';

afterEach(() => {
  vi.restoreAllMocks();
  store.set({ selection: null, splitThreadId: null, hoveredHero: null, groupTools: true, chatWide: false }, false);
  store.set({ lastPanelClosedAt: Number.NEGATIVE_INFINITY }, false);
});

describe('lastPanelClosedAt', () => {
  it('registra o instante em que um painel de herói ou projeto fecha', () => {
    vi.spyOn(performance, 'now').mockReturnValue(4321);
    store.set({ selection: { kind: 'hero', id: 'a' } });
    expect(store.get().lastPanelClosedAt).toBe(Number.NEGATIVE_INFINITY);
    store.set({ selection: null });
    expect(store.get().lastPanelClosedAt).toBe(4321);
    vi.spyOn(performance, 'now').mockReturnValue(9000);
    store.set({ selection: { kind: 'project', id: 'p' } });
    store.set({ selection: null });
    expect(store.get().lastPanelClosedAt).toBe(9000);
  });

  it('registra também ao fechar a conversa fixada ao lado', () => {
    vi.spyOn(performance, 'now').mockReturnValue(5555);
    store.set({ splitThreadId: 'lado' });
    expect(store.get().lastPanelClosedAt).toBe(Number.NEGATIVE_INFINITY);
    store.set({ splitThreadId: null });
    expect(store.get().lastPanelClosedAt).toBe(5555);
  });

  it('não muda ao fechar outros diálogos nem ao trocar de painel', () => {
    vi.spyOn(performance, 'now').mockReturnValue(777);
    store.set({ selection: { kind: 'mission', projectId: null } });
    store.set({ selection: null });
    store.set({ selection: { kind: 'hero', id: 'a' } });
    store.set({ selection: { kind: 'project', id: 'p' } });
    expect(store.get().lastPanelClosedAt).toBe(Number.NEGATIVE_INFINITY);
  });
});

describe('makeSliceReader (useAppSelector)', () => {
  const pick = (state: AppState) => ({ groupTools: state.groupTools, chatWide: state.chatWide });

  it('devolve a mesma referência enquanto a fatia não muda, mesmo com outras partes mudando', () => {
    const read = makeSliceReader();
    const first = read(store.get(), pick, shallowEqual);
    store.set({ hoveredHero: null, selection: { kind: 'config' } }, false);
    const second = read(store.get(), pick, shallowEqual);
    expect(second).toBe(first);
  });

  it('devolve uma fatia nova quando o valor selecionado muda', () => {
    const read = makeSliceReader();
    const first = read(store.get(), pick, shallowEqual);
    store.set({ chatWide: !first.chatWide }, false);
    const second = read(store.get(), pick, shallowEqual);
    expect(second).not.toBe(first);
    expect(second.chatWide).toBe(!first.chatWide);
  });

  it('sem comparador usa Object.is; e reavalia quando o seletor é outro', () => {
    const read = makeSliceReader();
    const state = store.get();
    expect(read(state, (s) => s.groupTools)).toBe(state.groupTools);
    expect(read(state, (s) => s.chatWide)).toBe(state.chatWide);
  });

  it('shallowEqual compara campo a campo', () => {
    expect(shallowEqual({ a: 1, b: 'x' }, { a: 1, b: 'x' })).toBe(true);
    expect(shallowEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(shallowEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(shallowEqual(null, {})).toBe(false);
    expect(shallowEqual(3, 3)).toBe(true);
  });
});
