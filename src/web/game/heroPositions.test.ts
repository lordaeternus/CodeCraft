import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clampToLand, savedPost, savePost } from './heroPositions';

describe('posições dos heróis', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value); },
    });
  });

  it('limita a posição à terra do mapa', () => {
    expect(clampToLand({ x: -50, y: 5000 })).toEqual({ x: 96, y: 1310 });
    expect(clampToLand({ x: 500, y: 600 })).toEqual({ x: 500, y: 600 });
  });

  it('guarda a posição em relação à porta e a reaplica numa porta nova', () => {
    savePost('h1', { x: 400, y: 300 }, { x: 450, y: 340 });
    expect(savedPost('h1', { x: 400, y: 300 })).toEqual({ x: 450, y: 340 });
    expect(savedPost('h1', { x: 1000, y: 700 })).toEqual({ x: 1050, y: 740 });
    expect(savedPost('outro', { x: 400, y: 300 })).toBeUndefined();
  });

  it('ignora dados corrompidos', () => {
    localStorage.setItem('guarnicao.heroPositions', '{quebrado');
    expect(savedPost('h1', { x: 400, y: 300 })).toBeUndefined();
  });
});
