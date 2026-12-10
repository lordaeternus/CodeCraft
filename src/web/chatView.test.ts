import { describe, expect, it } from 'vitest';
import { clockLabel, limitRemainingLabel } from './chatView';

describe('clockLabel', () => {
  it('formata minutos e segundos com dois dígitos', () => {
    expect(clockLabel(0)).toBe('00:00');
    expect(clockLabel(65)).toBe('01:05');
    expect(clockLabel(3725)).toBe('62:05');
  });
});

describe('limitRemainingLabel', () => {
  it('mostra segundos abaixo de 1 minuto', () => {
    expect(limitRemainingLabel(1)).toBe('1 s');
    expect(limitRemainingLabel(59_001)).toBe('60 s');
  });
  it('mostra minutos a partir de 1 minuto, arredondando para cima', () => {
    expect(limitRemainingLabel(60_000)).toBe('1 min');
    expect(limitRemainingLabel(61_000)).toBe('2 min');
  });
});
