import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { consumeChatFocus, deliverChatDraft, readDraft, subscribeChatDraft, writeDraft } from './chatDraft';

let storage: Map<string, string>;
beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('rascunho da conversa', () => {
  it('lê e grava por conversa; texto vazio apaga', () => {
    expect(readDraft('a')).toBe('');
    writeDraft('a', 'oi');
    expect(readDraft('a')).toBe('oi');
    expect(storage.has('guarnicao.draft.a')).toBe(true);
    writeDraft('a', '');
    expect(storage.size).toBe(0);
  });

  it('sem armazenamento, não lança', () => {
    vi.stubGlobal('sessionStorage', { getItem: () => { throw new Error('bloqueado'); }, setItem: () => { throw new Error('bloqueado'); }, removeItem: () => { throw new Error('bloqueado'); } });
    expect(readDraft('a')).toBe('');
    expect(() => writeDraft('a', 'x')).not.toThrow();
  });
});

describe('texto vindo de fora', () => {
  it('com o painel aberto, quem está inscrito recebe o texto e o rascunho guardado não é tocado', () => {
    const inbox = vi.fn().mockReturnValue(true);
    const unsubscribe = subscribeChatDraft('a', inbox);
    expect(deliverChatDraft('a', 'bloco')).toEqual({ ok: true, opened: true });
    expect(inbox).toHaveBeenCalledWith('bloco');
    expect(readDraft('a')).toBe('');
    unsubscribe();
  });

  it('o painel aberto pode recusar (rascunho cheio)', () => {
    const unsubscribe = subscribeChatDraft('a', () => false);
    expect(deliverChatDraft('a', 'bloco')).toEqual({ ok: false, opened: true });
    unsubscribe();
  });

  it('com o painel fechado, soma ao rascunho guardado e pede o foco para quando abrir (uma vez só)', () => {
    writeDraft('b', 'já escrevi isto');
    expect(deliverChatDraft('b', 'bloco')).toEqual({ ok: true, opened: false });
    expect(readDraft('b')).toBe('já escrevi isto\n\nbloco');
    expect(consumeChatFocus('b')).toBe(true);
    expect(consumeChatFocus('b')).toBe(false);
  });

  it('depois de cancelar a inscrição, volta a guardar no rascunho', () => {
    const inbox = vi.fn().mockReturnValue(true);
    subscribeChatDraft('c', inbox)();
    expect(deliverChatDraft('c', 'bloco').opened).toBe(false);
    expect(inbox).not.toHaveBeenCalled();
  });

  it('rascunho guardado que não comporta o bloco recusa, sem gravar nem pedir foco', () => {
    writeDraft('d', 'x'.repeat(19_990));
    expect(deliverChatDraft('d', 'bloco bloco bloco')).toEqual({ ok: false, opened: false });
    expect(readDraft('d')).toHaveLength(19_990);
    expect(consumeChatFocus('d')).toBe(false);
  });
});
