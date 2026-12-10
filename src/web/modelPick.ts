import type { ModelOption } from '../shared/types';
import { matchesSearch } from './filter';

type Catalog = { favorites: readonly ModelOption[]; all: readonly ModelOption[] };

const PROVIDER_NAMES: Record<string, string> = { claudeAgent: 'Claude', antigravity: 'Antigravity', pi: 'Pi', codex: 'Codex', cursor: 'Cursor' };

/** Nome curto do provedor para mostrar ao lado do modelo. */
export const providerName = (provider: string) => PROVIDER_NAMES[provider] ?? provider;

/** Chave única de um modelo: o mesmo slug pode existir em dois provedores. */
export const modelKey = (option: { provider: string; model: string }) => `${option.provider}\u0000${option.model}`;

/**
 * Modelos para trocar numa conversa, como no seletor do T3 Code: favoritos de todos os provedores primeiro,
 * depois o modelo atual. Com `showAll` ou uma busca, entram também os demais modelos do catálogo.
 */
export function pickerModels(catalog: Catalog, current: { provider: string; model: string }, query: string, showAll: boolean, limit = 200): ModelOption[] {
  const seen = new Set<string>();
  const result: ModelOption[] = [];
  const currentKey = modelKey(current);
  for (const option of [...catalog.favorites, ...catalog.all]) {
    const key = modelKey(option);
    if (seen.has(key)) continue;
    const listed = catalog.favorites.includes(option) || key === currentKey || showAll || query.trim() !== '';
    if (!listed) continue;
    seen.add(key);
    if (matchesSearch(query, option.label, option.model, providerName(option.provider))) result.push(option);
  }
  return result.slice(0, limit);
}
