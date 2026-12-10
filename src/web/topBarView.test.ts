import { describe, expect, it } from 'vitest';
import { decisionsLabel, inFieldLabel, moreMenuAlert, nextViewMode, notifyToggleView, soundToggleView, themeToggleView, VIEW_MODES } from './topBarView';

describe('themeToggleView', () => {
  it('no escuro mostra 🌙 Escuro e oferece o Pergaminho', () => {
    expect(themeToggleView('dark')).toEqual({ icon: '🌙', current: 'Escuro', next: 'Pergaminho', title: 'Mudar para o tema Pergaminho' });
  });

  it('no pergaminho mostra 📜 Pergaminho e oferece o Escuro', () => {
    expect(themeToggleView('parchment')).toEqual({ icon: '📜', current: 'Pergaminho', next: 'Escuro', title: 'Mudar para o tema Escuro' });
  });
});

describe('moreMenuAlert', () => {
  it('sem alertas de Sentinelas não há ponto nem descrição', () => {
    expect(moreMenuAlert(0)).toEqual({ dot: false, description: undefined });
    expect(moreMenuAlert(-3)).toEqual({ dot: false, description: undefined });
    expect(moreMenuAlert(Number.NaN)).toEqual({ dot: false, description: undefined });
  });

  it('com alertas o ponto aparece e a descrição concorda no singular e no plural', () => {
    expect(moreMenuAlert(1)).toEqual({ dot: true, description: '1 alerta ou patrulha atrasada em Sentinelas' });
    expect(moreMenuAlert(4)).toEqual({ dot: true, description: '4 alertas ou patrulhas atrasadas em Sentinelas' });
  });
});

describe('rótulos da barra', () => {
  it('formata missões em campo e decisões', () => {
    expect(inFieldLabel(0)).toEqual({ full: '0 em campo', short: '0' });
    expect(inFieldLabel(3)).toEqual({ full: '3 em campo', short: '3' });
    expect(decisionsLabel(2)).toEqual({ full: 'Decisões (2)', short: '2' });
    expect(decisionsLabel(-1)).toEqual({ full: 'Decisões (0)', short: '0' });
  });

  it('avisos do SO e som trocam ícone e título conforme o estado', () => {
    expect(notifyToggleView(true)).toEqual({ icon: '🔔', label: 'Avisos do SO', title: 'Desligar avisos do sistema' });
    expect(notifyToggleView(false).icon).toBe('🔕');
    expect(soundToggleView(true)).toEqual({ icon: '🔇', label: 'Som', title: 'Ativar som' });
    expect(soundToggleView(false)).toEqual({ icon: '🔊', label: 'Som', title: 'Silenciar' });
  });
});

describe('alternador de visões', () => {
  it('lista Mapa, Quadro e Arena nessa ordem', () => {
    expect(VIEW_MODES).toEqual([{ mode: 'map', label: 'Mapa' }, { mode: 'board', label: 'Quadro' }, { mode: 'arena', label: 'Arena' }]);
  });

  it('o atalho V percorre Mapa → Quadro → Arena → Mapa', () => {
    expect(nextViewMode('map')).toBe('board');
    expect(nextViewMode('board')).toBe('arena');
    expect(nextViewMode('arena')).toBe('map');
  });
});
