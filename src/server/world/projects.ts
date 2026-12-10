import { isMapSlot, levelForMissions, MAX_HEROES_PER_PROJECT, SLOT_COLORS, SLOTS } from '../../shared/layout';
import { isFactionColor, type FactionColor, type HeroView, type ProjectView } from '../../shared/types';
import type { T3Shell, T3Thread } from '../t3/api';
import { heroStateOf, threadMetadata } from './heroes';

export interface GuarnicaoConfig {
  rootFolder: string;
  obsidianVaultPath?: string;
  hidden: string[];
  slots: Record<string, number>;
  colors?: Record<string, FactionColor>;
}

export function assignSlots(projectIds: string[], config: GuarnicaoConfig): Record<string, number> {
  const slots = new Map<string, number>();
  const taken = new Set<number>();
  for (const id of projectIds) {
    const slot = config.slots[id];
    if (isMapSlot(slot) && !taken.has(slot)) {
      slots.set(id, slot);
      taken.add(slot);
    }
  }
  let next = 0;
  for (const id of projectIds) {
    if (slots.has(id)) continue;
    while (taken.has(next)) next++;
    if (next >= SLOTS.length) break;
    slots.set(id, next++);
  }
  return Object.fromEntries(slots);
}

export function buildProjects(shell: T3Shell, heroes: HeroView[], config: GuarnicaoConfig): ProjectView[] {
  const previous = new Map(shell.olderSettled?.counts.map(({ projectId, count }) => [projectId, count]));
  const hidden = new Set(config.hidden);
  const rootsByProject = new Map<string, T3Thread[]>();
  for (const thread of shell.threads) {
    if (thread.archivedAt != null || thread.lineage.parentThreadId !== null) continue;
    const roots = rootsByProject.get(thread.projectId);
    if (roots) roots.push(thread);
    else rootsByProject.set(thread.projectId, [thread]);
  }
  const heroesByProject = new Map<string, HeroView[]>();
  for (const hero of heroes) {
    const crew = heroesByProject.get(hero.projectId);
    if (crew) crew.push(hero);
    else heroesByProject.set(hero.projectId, [hero]);
  }
  const candidates = shell.projects.filter(project => project.archivedAt === null).map(project => {
    const roots = rootsByProject.get(project.id) ?? [];
    return { project, roots, missions: (previous.get(project.id) ?? 0) + roots.length };
  });
  const byTitle = (a: typeof candidates[number], b: typeof candidates[number]) => a.project.title.localeCompare(b.project.title);
  const visible = candidates.filter(({ project }) => !hidden.has(project.id))
    .sort((a, b) => b.missions - a.missions || byTitle(a, b));
  const slots = assignSlots(visible.map(({ project }) => project.id), config);
  return candidates.sort(byTitle).map(({ project, roots, missions }) => {
    const { id, title, workspaceRoot: path } = project;
    const slot = Object.hasOwn(slots, id) ? slots[id] : null;
    const crew = heroesByProject.get(id) ?? [];
    const byId = new Map(crew.map(hero => [hero.id, hero]));
    const childCount = new Map<string, number>();
    for (const { parentId } of crew) if (parentId !== null) childCount.set(parentId, (childCount.get(parentId) ?? 0) + 1);
    const unsettled = roots.filter(thread => thread.settledAt === null);
    const preferredColor = config.colors?.[id];
    const color = isFactionColor(preferredColor) ? preferredColor : slot === null ? 'Blue' : SLOT_COLORS[slot];
    return {
      id, title, path, slot, color, level: levelForMissions(missions), missions,
      running: crew.filter(hero => hero.state === 'trabalhando').length,
      needsYou: crew.filter(hero => hero.state === 'esperando_voce').length,
      failed: crew.filter(hero => hero.state === 'falhou').length,
      overflowHeroes: Math.max(0, crew.length - MAX_HEROES_PER_PROJECT),
      totalUnsettledThreads: unsettled.length,
      defaultModelLabel: project.defaultModelSelection?.model ?? '',
      scripts: (project.scripts ?? []).flatMap(({ name, command }) => name && command ? [{ name, command }] : []),
      threads: unsettled.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 24).map(thread => {
        const hero = byId.get(thread.id);
        return {
          id: thread.id, title: thread.title, state: heroStateOf(thread), model: thread.modelSelection?.model ?? '', updatedAt: thread.updatedAt,
          ...threadMetadata(thread), activityLabel: hero ? [hero.label, hero.detail].filter(Boolean).join(' ') : '',
          subagentCount: childCount.get(thread.id) ?? 0,
        };
      }),
    };
  });
}
