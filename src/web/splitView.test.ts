import { beforeEach, describe, expect, it } from 'vitest';
import {
  SPLIT_MIN_WIDTH, canSplit, closeBeside, dedupeSlots, openBeside, pinBeside, sidePanelsWidth, splitVisible, swapSlots,
  type SplitSlots,
} from './splitView';
import { store } from './store';

const hero = (id: string) => ({ kind: 'hero', id }) as const;
const wide = 1440;

describe('largura mínima do Split View', () => {
  it('só permite dois painéis a partir de 1280 px', () => {
    expect(SPLIT_MIN_WIDTH).toBe(1280);
    expect(canSplit(1279)).toBe(false);
    expect(canSplit(1280)).toBe(true);
    expect(splitVisible('b', 1279)).toBe(false);
    expect(splitVisible('b', 1280)).toBe(true);
    expect(splitVisible(null, 1920)).toBe(false);
  });
});

describe('abrir ao lado', () => {
  it('em tela larga coloca a conversa no lado e preserva o painel principal', () => {
    expect(openBeside({ selection: hero('a'), splitThreadId: null }, 'b', wide)).toEqual({ selection: hero('a'), splitThreadId: 'b' });
    expect(openBeside({ selection: { kind: 'project', id: 'p' }, splitThreadId: null }, 'b', wide))
      .toEqual({ selection: { kind: 'project', id: 'p' }, splitThreadId: 'b' });
  });

  it('substitui a conversa que já estava no lado', () => {
    expect(openBeside({ selection: hero('a'), splitThreadId: 'b' }, 'c', wide)).toEqual({ selection: hero('a'), splitThreadId: 'c' });
  });

  it('impede duplicata: abrir ao lado a conversa principal move ela para o lado', () => {
    expect(openBeside({ selection: hero('a'), splitThreadId: null }, 'a', wide)).toEqual({ selection: null, splitThreadId: 'a' });
  });

  it('abaixo de 1280 px abre normal, no painel principal, sem lado', () => {
    expect(openBeside({ selection: hero('a'), splitThreadId: null }, 'b', 1279)).toEqual({ selection: hero('b'), splitThreadId: null });
  });

  it('abaixo de 1280 px, abrir a conversa que estava no lado traz ela para o principal sem duplicar', () => {
    expect(openBeside({ selection: hero('a'), splitThreadId: 'b' }, 'b', 1000)).toEqual({ selection: hero('b'), splitThreadId: null });
  });
});

describe('fixar ao lado, trocar e fechar', () => {
  it('fixar leva a conversa principal ao lado e libera o principal', () => {
    expect(pinBeside({ selection: hero('a'), splitThreadId: null }, wide)).toEqual({ selection: null, splitThreadId: 'a' });
  });

  it('fixar com o lado ocupado troca a conversa do lado, sem duplicar', () => {
    expect(pinBeside({ selection: hero('a'), splitThreadId: 'b' }, wide)).toEqual({ selection: null, splitThreadId: 'a' });
  });

  it('fixar não faz nada abaixo de 1280 px ou sem conversa principal', () => {
    const narrow: SplitSlots = { selection: hero('a'), splitThreadId: null };
    expect(pinBeside(narrow, 1279)).toBe(narrow);
    const project: SplitSlots = { selection: { kind: 'project', id: 'p' }, splitThreadId: null };
    expect(pinBeside(project, wide)).toBe(project);
  });

  it('trocar inverte os lados; sem conversa principal, a do lado vira a principal', () => {
    expect(swapSlots({ selection: hero('a'), splitThreadId: 'b' })).toEqual({ selection: hero('b'), splitThreadId: 'a' });
    expect(swapSlots({ selection: null, splitThreadId: 'b' })).toEqual({ selection: hero('b'), splitThreadId: null });
    expect(swapSlots({ selection: { kind: 'project', id: 'p' }, splitThreadId: 'b' })).toEqual({ selection: hero('b'), splitThreadId: null });
    const none: SplitSlots = { selection: hero('a'), splitThreadId: null };
    expect(swapSlots(none)).toBe(none);
  });

  it('fechar o lado zera só o splitThreadId', () => {
    expect(closeBeside({ selection: hero('a'), splitThreadId: 'b' })).toEqual({ selection: hero('a'), splitThreadId: null });
  });

  it('dedupeSlots mantém o lado que acabou de ser pedido', () => {
    const both: SplitSlots = { selection: hero('a'), splitThreadId: 'a' };
    expect(dedupeSlots(both, 'selection')).toEqual({ selection: hero('a'), splitThreadId: null });
    expect(dedupeSlots(both, 'split')).toEqual({ selection: null, splitThreadId: 'a' });
    const ok: SplitSlots = { selection: hero('a'), splitThreadId: 'b' };
    expect(dedupeSlots(ok, 'selection')).toBe(ok);
  });
});

describe('largura coberta pelos painéis (centralizar o mapa)', () => {
  const none = { selection: null, chatWide: false, splitThreadId: null, viewportWidth: 1440 } as const;

  it('é zero sem painel e em telas estreitas', () => {
    expect(sidePanelsWidth(none)).toBe(0);
    expect(sidePanelsWidth({ ...none, selection: hero('a'), viewportWidth: 899 })).toBe(0);
  });

  it('considera projeto, conversa e conversa ampliada', () => {
    expect(sidePanelsWidth({ ...none, selection: { kind: 'project', id: 'p' } })).toBe(400);
    expect(sidePanelsWidth({ ...none, selection: hero('a') })).toBe(560);
    expect(sidePanelsWidth({ ...none, selection: hero('a'), chatWide: true })).toBe(1120);
    expect(sidePanelsWidth({ ...none, selection: hero('a'), chatWide: true, viewportWidth: 1000 })).toBe(976);
  });

  it('com Split View soma os dois painéis e o espaço entre eles (ampliar não vale)', () => {
    expect(sidePanelsWidth({ ...none, selection: hero('a'), splitThreadId: 'b', chatWide: true })).toBe(540 + 8 + 540);
    expect(sidePanelsWidth({ ...none, selection: null, splitThreadId: 'b' })).toBe(540);
    expect(sidePanelsWidth({ ...none, selection: { kind: 'project', id: 'p' }, splitThreadId: 'b' })).toBe(400 + 8 + 540);
    expect(sidePanelsWidth({ ...none, selection: hero('a'), splitThreadId: 'b', viewportWidth: 1280 })).toBe(540 + 8 + 540);
  });

  it('o lado escondido (tela < 1280) não cobre o mapa', () => {
    expect(sidePanelsWidth({ ...none, selection: null, splitThreadId: 'b', viewportWidth: 1100 })).toBe(0);
    expect(sidePanelsWidth({ ...none, selection: hero('a'), splitThreadId: 'b', viewportWidth: 1100 })).toBe(560);
  });
});

describe('store: a mesma conversa não ocupa os dois lados', () => {
  beforeEach(() => store.set({ selection: null, splitThreadId: null }, false));

  it('abrir no painel principal a conversa que está no lado fecha o lado', () => {
    store.set({ splitThreadId: 'b' }, false);
    store.set({ selection: hero('b') }, false);
    expect(store.get().selection).toEqual(hero('b'));
    expect(store.get().splitThreadId).toBeNull();
  });

  it('fixar ao lado a conversa principal libera o principal', () => {
    store.set({ selection: hero('a') }, false);
    store.set({ splitThreadId: 'a' }, false);
    expect(store.get().selection).toBeNull();
    expect(store.get().splitThreadId).toBe('a');
  });

  it('trocar de lado em um único set não perde nenhuma conversa', () => {
    store.set({ selection: hero('a'), splitThreadId: 'b' }, false);
    store.set(swapSlots({ selection: store.get().selection, splitThreadId: store.get().splitThreadId }), false);
    expect(store.get().selection).toEqual(hero('b'));
    expect(store.get().splitThreadId).toBe('a');
  });
});
