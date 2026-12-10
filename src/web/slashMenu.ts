import type { SlashCommandView } from '../shared/types';
import { matchesSearch } from './filter';

/** Texto digitado depois da barra, enquanto a mensagem é só "/algo" (sem espaço). null = menu fechado. */
export function slashQuery(text: string): string | null {
  const match = /^\/([^\s/]*)$/.exec(text);
  return match ? match[1] : null;
}

/** Primeiro os nomes que começam com a busca; depois os que a contêm no nome ou na descrição. */
export function filterSlash(items: readonly SlashCommandView[], query: string, limit = 50): SlashCommandView[] {
  const wanted = query.toLowerCase();
  const starts = items.filter(({ name }) => name.toLowerCase().startsWith(wanted));
  const rest = items.filter((item) => !starts.includes(item) && matchesSearch(query, item.name, item.description));
  return [...starts, ...rest].slice(0, limit);
}
