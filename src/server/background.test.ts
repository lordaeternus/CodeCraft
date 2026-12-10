import { expect, it, vi } from 'vitest';
import { arenasNeedBackground, campaignsNeedBackground, createHasBackgroundWork, sentinelsNeedBackground } from './background';

it('só duelos da Arena rodando pedem o poller ligado', () => {
  expect(arenasNeedBackground([])).toBe(false);
  expect(arenasNeedBackground([{ status: 'encerrada' }, { status: 'rodando' }])).toBe(true);
  for (const status of ['pronta_comparacao', 'encerrada', 'cancelada'] as const) {
    expect(arenasNeedBackground([{ status }])).toBe(false);
  }
});

it('só campanhas rodando ou esperando o usuário pedem o poller ligado', () => {
  expect(campaignsNeedBackground([])).toBe(false);
  expect(campaignsNeedBackground([{ status: 'rodando' }])).toBe(true);
  expect(campaignsNeedBackground([{ status: 'concluida' }, { status: 'esperando_voce' }])).toBe(true);
  for (const status of ['aguardando_aprovacao', 'aguardando_entrega', 'concluida', 'pausada_erro', 'cancelada'] as const) {
    expect(campaignsNeedBackground([{ status }])).toBe(false);
  }
});

it('sentinela rodando ou patrulha global ligada com sentinela ativa pedem o poller ligado', () => {
  const sentinel = (enabled: boolean, lastStatus = 'nunca') => ({ enabled, lastStatus });
  expect(sentinelsNeedBackground({ globalEnabled: true, sentinels: [] })).toBe(false);
  expect(sentinelsNeedBackground({ globalEnabled: false, sentinels: [sentinel(true)] })).toBe(false);
  expect(sentinelsNeedBackground({ globalEnabled: true, sentinels: [sentinel(false)] })).toBe(false);
  expect(sentinelsNeedBackground({ globalEnabled: true, sentinels: [sentinel(false), sentinel(true)] })).toBe(true);
  expect(sentinelsNeedBackground({ globalEnabled: false, sentinels: [sentinel(false, 'rodando')] })).toBe(true);
});

it('junta fontes extensíveis e trata uma fonte que falha como sem trabalho', () => {
  const idle = vi.fn(() => false);
  const busy = vi.fn(() => true);
  const broken = vi.fn(() => { throw new Error('falha'); });
  expect(createHasBackgroundWork([])()).toBe(false);
  expect(createHasBackgroundWork([idle, broken])()).toBe(false);
  expect(createHasBackgroundWork([idle, broken, busy])()).toBe(true);
});
