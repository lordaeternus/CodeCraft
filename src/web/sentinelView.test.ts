import { expect, it } from 'vitest';
import { demoSentinels } from './demo';
import { sentinelBadgeCount, sentinelFrequency, severityLabel } from './sentinelView';

it('traduz as severidades', () => {
  expect(severityLabel).toEqual({ ok: 'OK', atencao: 'Atenção', critico: 'Crítico' });
});

it('descreve dias locais e intervalos no singular ou plural', () => {
  expect(sentinelFrequency({ type: 'diario', timeOfDay: '08:00', weekdays: [] })).toBe('Todos os dias às 08:00');
  expect(sentinelFrequency({ type: 'diario', timeOfDay: '17:30', weekdays: [6, 1] })).toBe('Seg, Sáb às 17:30');
  expect(sentinelFrequency({ type: 'intervalo', everyHours: 1 })).toBe('A cada hora');
  expect(sentinelFrequency({ type: 'intervalo', everyHours: 12 })).toBe('A cada 12 horas');
});

it('soma apenas atrasadas e alertas não lidos no badge', () => {
  expect(sentinelBadgeCount(null)).toBe(0);
  expect(sentinelBadgeCount(demoSentinels)).toBe(2);
  expect(sentinelBadgeCount({ ...demoSentinels, unreadAlerts: 0 })).toBe(1);
});
