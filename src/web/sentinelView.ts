import type { BriefingItem, BriefingSeverity, SentinelConfig, SentinelsSnapshot } from '../shared/types';

export const severityLabel: Record<BriefingSeverity, string> = { ok: 'OK', atencao: 'Atenção', critico: 'Crítico' };
export const briefingSourceLabel: Record<BriefingItem['source'], string> = {
  sentinela: 'Sentinela', esquadrao: 'Esquadrão', missao: 'Missão',
};
export const weekdayLabels = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export function sentinelFrequency(schedule: SentinelConfig['schedule']): string {
  if (schedule.type === 'intervalo') return schedule.everyHours === 1 ? 'A cada hora' : `A cada ${schedule.everyHours} horas`;
  const days = weekdayLabels.filter((_, index) => schedule.weekdays.includes(index));
  return `${days.length === 0 || days.length === 7 ? 'Todos os dias' : days.join(', ')} às ${schedule.timeOfDay}`;
}

export const missedSentinelCount = (snapshot: SentinelsSnapshot | null) => snapshot?.sentinels.filter(item => item.missed).length ?? 0;
export const sentinelBadgeCount = (snapshot: SentinelsSnapshot | null) => (snapshot?.unreadAlerts ?? 0) + missedSentinelCount(snapshot);
