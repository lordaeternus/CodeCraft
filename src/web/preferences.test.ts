import { describe, expect, it } from 'vitest';
import { applyTheme, DEFAULT_THEME, nextTheme, parseTheme, preferenceStorageKey, readStoredPreference } from './preferences';

const storageOf = (values: Record<string, string>) => ({ getItem: (key: string) => values[key] ?? null });

describe('readStoredPreference', () => {
  it('lê a chave nova codecraft.* quando ela existe', () => {
    expect(readStoredPreference(storageOf({ 'codecraft.theme': 'parchment' }), 'theme')).toBe('parchment');
  });

  it('a chave nova tem prioridade sobre a antiga guarnicao.*', () => {
    const storage = storageOf({ 'codecraft.muted': '0', 'guarnicao.muted': '1' });
    expect(readStoredPreference(storage, 'muted')).toBe('0');
  });

  it('cai para a chave antiga guarnicao.* quando a nova não existe', () => {
    expect(readStoredPreference(storageOf({ 'guarnicao.viewMode': 'board' }), 'viewMode')).toBe('board');
  });

  it('devolve null sem nenhuma das duas, sem storage ou quando o storage lança erro', () => {
    expect(readStoredPreference(storageOf({}), 'notify')).toBeNull();
    expect(readStoredPreference(null, 'notify')).toBeNull();
    expect(readStoredPreference(undefined, 'notify')).toBeNull();
    expect(readStoredPreference({ getItem: () => { throw new Error('bloqueado'); } }, 'notify')).toBeNull();
  });

  it('o valor "0" gravado na chave nova não é confundido com ausência', () => {
    expect(readStoredPreference(storageOf({ 'codecraft.groupTools': '0', 'guarnicao.groupTools': '1' }), 'groupTools')).toBe('0');
  });
});

describe('preferenceStorageKey', () => {
  it('grava sempre com o prefixo novo', () => {
    expect(preferenceStorageKey('theme')).toBe('codecraft.theme');
  });
});

describe('tema', () => {
  it('o padrão é escuro', () => {
    expect(DEFAULT_THEME).toBe('dark');
    expect(parseTheme(null)).toBe('dark');
    expect(parseTheme(undefined)).toBe('dark');
    expect(parseTheme('')).toBe('dark');
    expect(parseTheme('azul')).toBe('dark');
  });

  it('aceita só os dois temas conhecidos', () => {
    expect(parseTheme('dark')).toBe('dark');
    expect(parseTheme('parchment')).toBe('parchment');
  });

  it('alterna entre escuro e pergaminho', () => {
    expect(nextTheme('dark')).toBe('parchment');
    expect(nextTheme('parchment')).toBe('dark');
  });

  it('aplica o tema no data-theme do elemento raiz e ignora a falta de DOM', () => {
    const root = { dataset: {} as DOMStringMap };
    applyTheme('parchment', root);
    expect(root.dataset.theme).toBe('parchment');
    applyTheme('dark', root);
    expect(root.dataset.theme).toBe('dark');
    expect(() => applyTheme('dark', undefined)).not.toThrow();
  });
});
