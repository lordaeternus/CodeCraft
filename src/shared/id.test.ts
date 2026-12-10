import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomId } from './id';

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => { vi.unstubAllGlobals(); });

describe('randomId', () => {
  it('usa crypto.randomUUID quando existe', () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'id-fixo' });
    expect(randomId()).toBe('id-fixo');
  });

  it('sem randomUUID usa getRandomValues e gera UUID v4 válido', () => {
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => { bytes.fill(255); return bytes; } });
    expect(randomId()).toMatch(uuidV4);
    expect(randomId()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });

  it('gera ids diferentes com getRandomValues real, sem randomUUID', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
    const ids = new Set(Array.from({ length: 50 }, randomId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(uuidV4);
  });

  it('sem nenhum recurso de crypto cai em Math.random + horário', () => {
    vi.stubGlobal('crypto', undefined);
    const first = randomId();
    expect(first).toMatch(/^[0-9a-z]+-[0-9a-z]+-[0-9a-z]+$/);
    expect(randomId()).not.toBe(first);
  });

  it('se randomUUID lançar, usa o fallback', () => {
    vi.stubGlobal('crypto', {
      randomUUID: () => { throw new TypeError('Contexto inseguro'); },
      getRandomValues: (bytes: Uint8Array) => { bytes.fill(0); return bytes; },
    });
    expect(randomId()).toBe('00000000-0000-4000-8000-000000000000');
  });
});
