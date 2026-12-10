import { describe, expect, it } from 'vitest';
import { isNotifyActive, shouldNotify, tabTitle } from './notify';

const on = { enabled: true, hidden: true, permission: 'granted' };

describe('tabTitle', () => {
  it('mostra só o nome sem pendências', () => {
    expect(tabTitle(0)).toBe('CodeCraft');
  });
  it('mostra o número de pendências', () => {
    expect(tabTitle(3)).toBe('(3) CodeCraft');
  });
});

describe('isNotifyActive', () => {
  it.each([
    [true, 'granted', true],
    [true, 'denied', false],
    [true, 'default', false],
    [false, 'granted', false],
  ] as const)('com preferência %s e permissão %s retorna %s', (enabled, permission, active) => {
    expect(isNotifyActive(enabled, permission)).toBe(active);
  });
});

describe('shouldNotify', () => {
  it('não avisa com os avisos desligados', () => {
    expect(shouldNotify({ kind: 'alerta' }, true, { ...on, enabled: false })).toBe(false);
  });
  it('não avisa com a aba visível', () => {
    expect(shouldNotify({ kind: 'alerta' }, true, { ...on, hidden: false })).toBe(false);
  });
  it('não avisa sem permissão', () => {
    expect(shouldNotify({ kind: 'alerta' }, true, { ...on, permission: 'default' })).toBe(false);
  });
  it('avisa em alerta e falha', () => {
    expect(shouldNotify({ kind: 'alerta' }, false, on)).toBe(true);
    expect(shouldNotify({ kind: 'falha' }, false, on)).toBe(true);
  });
  it('avisa ouro só da missão principal', () => {
    expect(shouldNotify({ kind: 'ouro' }, true, on)).toBe(true);
    expect(shouldNotify({ kind: 'ouro' }, false, on)).toBe(false);
  });
  it('não avisa em info', () => {
    expect(shouldNotify({ kind: 'info' }, true, on)).toBe(false);
  });
});
