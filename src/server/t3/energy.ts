import type { EnergySnapshot, EnergyWindowView, ProviderEnergyView } from '../../shared/types';
import { ACTIVE_STATUSES } from '../world/heroes';
import type { T3Thread } from './api';

const windowLabels = new Map([
  ['Session', 'Sessão'], ['Weekly', 'Semanal'], ['Weekly · Fable', 'Semanal · Fable'],
]);

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 60) : '';
}

function timestamp(value: unknown): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
}

function parseWindows(value: unknown): EnergyWindowView[] {
  if (!Array.isArray(value)) return [];
  const windows: EnergyWindowView[] = [];
  for (const item of value) {
    const window = record(item);
    if (!window || typeof window.usedPercent !== 'number' || !Number.isFinite(window.usedPercent)) continue;
    const kind = window.kind === 'session' || window.kind === 'weekly' ? window.kind : 'other';
    const id = text(window.id) || `janela-${windows.length + 1}`;
    const label = text(window.label);
    windows.push({
      id, kind, label: (windowLabels.get(label) ?? label) || 'Período de uso',
      usedPercent: Math.round(Math.max(0, Math.min(100, window.usedPercent))),
      resetsAt: timestamp(window.resetsAt),
    });
  }
  return windows;
}

export function parseProviderEnergy(rawConfig: unknown, threads: T3Thread[], now: Date = new Date()): EnergySnapshot {
  const rawProviders = record(rawConfig)?.providers;
  const providers: ProviderEnergyView[] = [];
  if (!Array.isArray(rawProviders)) return { providers, recommendedAlternative: null };

  for (const item of rawProviders) {
    const raw = record(item);
    if (raw?.enabled !== true || typeof raw.instanceId !== 'string' || !raw.instanceId.trim()) continue;
    const provider = raw.instanceId;
    const usage = record(raw.usageLimits);
    const windows = parseWindows(usage?.windows);
    const hasMeter = windows.length > 0;
    const highestPercent = hasMeter ? windows.reduce((max, window) => Math.max(max, window.usedPercent), 0) : null;
    const credits = record(usage?.resetCredits)?.availableCount;
    const resetCredits = typeof credits === 'number' && Number.isFinite(credits) && credits >= 0 ? credits : 0;
    let activeThreads = 0;
    let latestReset = now.getTime();
    let limitResetAt: string | null = null;
    for (const thread of threads) {
      if ((thread.modelSelection?.instanceId || thread.providerInstanceId) !== provider) continue;
      if (ACTIVE_STATUSES.has(thread.status)) activeThreads++;
      if (!thread.usageLimitResetAt) continue;
      const reset = Date.parse(thread.usageLimitResetAt);
      if (reset > latestReset) {
        latestReset = reset;
        limitResetAt = thread.usageLimitResetAt;
      }
    }

    let status: ProviderEnergyView['status'] = 'pronto';
    let note = hasMeter ? 'Com folga disponível.' : 'Ativo (sem medidor de cota no T3 Code).';
    if (raw.status !== 'ready') {
      status = 'indisponivel';
      note = 'Provedor indisponível no T3 Code.';
    } else if (limitResetAt !== null || (highestPercent !== null && highestPercent >= 98)) {
      status = 'limite_atingido';
      note = 'Limite atingido. Aguarde a recarga ou troque de provedor.';
    } else if (highestPercent !== null && highestPercent >= 80) {
      status = 'atencao';
      note = 'Uso alto neste período.';
    }
    providers.push({
      provider, displayName: text(raw.displayName) || provider, status,
      planLabel: text(record(raw.auth)?.label), checkedAt: timestamp(usage?.checkedAt), windows,
      resetCredits, activeThreads, limitResetAt, hasMeter, highestPercent, note,
    });
  }

  providers.sort((a, b) => Number(b.hasMeter) - Number(a.hasMeter) || a.displayName.localeCompare(b.displayName, 'pt-BR'));
  const alternative = providers.some(({ status }) => status === 'atencao' || status === 'limite_atingido')
    ? providers.filter(({ status }) => status === 'pronto').sort((a, b) =>
      (a.highestPercent ?? Infinity) - (b.highestPercent ?? Infinity) || a.activeThreads - b.activeThreads)[0]
    : undefined;
  return { providers, recommendedAlternative: alternative ? {
    provider: alternative.provider, displayName: alternative.displayName, reason: 'Disponível sem aviso de limite.',
  } : null };
}
