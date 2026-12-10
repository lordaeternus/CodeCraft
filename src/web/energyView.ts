import type { EnergySnapshot, ModelOption, ProviderEnergyView } from '../shared/types';

const statusLabels: Record<ProviderEnergyView['status'], string> = {
  pronto: 'Pronto', atencao: 'Uso alto', limite_atingido: 'Limite atingido', indisponivel: 'Indisponível',
};
const localResetFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

export function energyStatusLabel(status: ProviderEnergyView['status']): string {
  return statusLabels[status];
}

export function energyResetText(resetsAt: string | null, now: number): string | null {
  const reset = resetsAt ? Date.parse(resetsAt) : NaN;
  if (!Number.isFinite(reset)) return null;
  const minutes = Math.ceil((reset - now) / 60_000);
  if (reset <= now || minutes >= 24 * 60) return `Recarga: ${localResetFormat.format(reset)}`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return `Recarrega em ${hours ? `${hours}h${remainder ? ` ${remainder}min` : ''}` : `${remainder}min`}`;
}

export function energyMeterLevel(percent: number): 'normal' | 'amber' | 'red' {
  return percent >= 95 ? 'red' : percent >= 80 ? 'amber' : 'normal';
}

export function energyAlertLevel(providers: ProviderEnergyView[]): 'none' | 'amber' | 'red' {
  if (providers.some(({ status }) => status === 'limite_atingido')) return 'red';
  return providers.some(({ status }) => status === 'atencao') ? 'amber' : 'none';
}

export function missionEnergyWarning(provider: ProviderEnergyView | undefined): string | null {
  if (!provider || (provider.status !== 'atencao' && provider.status !== 'limite_atingido')) return null;
  const window = provider.hasMeter ? provider.windows.reduce<ProviderEnergyView['windows'][number] | undefined>(
    (highest, candidate) => !highest || candidate.usedPercent > highest.usedPercent ? candidate : highest, undefined,
  ) : undefined;
  if (provider.status === 'limite_atingido') {
    const usage = window ? ` (${window.usedPercent}% da cota de ${window.label} usada)` : '';
    return `${provider.displayName} atingiu o limite de uso${usage}.`;
  }
  return window ? `${provider.displayName} está com ${window.usedPercent}% da cota de ${window.label} usada.`
    : `${provider.displayName} está com uso alto.`;
}

export function findEnergyAlternative(
  alternative: EnergySnapshot['recommendedAlternative'], favorites: ModelOption[], all: ModelOption[],
): ModelOption | undefined {
  return favorites.find(option => option.provider === alternative?.provider &&
    all.some(({ provider, model }) => provider === option.provider && model === option.model));
}
