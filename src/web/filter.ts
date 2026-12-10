import type { HeroView } from '../shared/types';

const normalize = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function matchesSearch(query: string, ...fields: (string | null | undefined)[]): boolean {
  const haystack = normalize(fields.filter(Boolean).join(' '));
  return normalize(query).trim().split(/\s+/).every((word) => haystack.includes(word));
}

type SearchableHero = Pick<HeroView, 'projectId' | 'title' | 'model' | 'branch'>;

export function filterBoardHeroes<T extends SearchableHero>(heroes: readonly T[], projects: ReadonlyMap<string, string>,
  query: string, projectId: string): T[] {
  return heroes.filter((hero) => (!projectId || hero.projectId === projectId)
    && matchesSearch(query, hero.title, projects.get(hero.projectId), hero.model, hero.branch));
}

export function filterCommands<T extends { title: string; detail?: string; keywords?: string }>(commands: readonly T[], query: string): T[] {
  return commands.filter(({ title, detail, keywords }) => matchesSearch(query, title, detail, keywords));
}
