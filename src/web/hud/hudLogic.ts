import type { HeroView, WorldState } from '../../shared/types';
import type { AppState, FeedEvent } from '../store';
import type { LabelMode } from '../game/cameraBus';

export function nextHero<T extends Pick<HeroView, 'id' | 'state'>>(
  heroes: readonly T[], state: 'trabalhando' | 'esperando_voce', previousId?: string,
): T | undefined {
  const matches = heroes.filter((hero) => hero.state === state);
  if (!matches.length) return undefined;
  return matches[(matches.findIndex((hero) => hero.id === previousId) + 1) % matches.length];
}

const labelModes = ['full', 'compact', 'active'] as const;
export function nextLabelMode(mode: LabelMode): LabelMode {
  return labelModes[(labelModes.indexOf(mode) + 1) % labelModes.length];
}

const eventByState = {
  concluido: { kind: 'ouro', verb: 'Concluiu' },
  esperando_voce: { kind: 'alerta', verb: 'Pede sua atenção' },
  falhou: { kind: 'falha', verb: 'Falhou' },
} as const;

export function heroEvents(previous: HeroView[], current: HeroView[], time: string): Omit<FeedEvent, 'id'>[] {
  const before = new Map(previous.map(({ id, state }) => [id, state]));
  return current.flatMap((hero) => {
    const old = before.get(hero.id);
    if (old === hero.state) return [];
    if (hero.state !== 'concluido' && hero.state !== 'esperando_voce' && hero.state !== 'falhou') return [];
    if (hero.state === 'concluido' && !old) return [];
    const { kind, verb } = eventByState[hero.state];
    return [{ time, kind, text: `${verb}: ${hero.title}`, heroId: hero.id, projectId: hero.projectId }];
  });
}

/**
 * Decide o que anunciar quando chega um mundo novo. `baseline` é o último mundo bom já visto (ou null antes da 1ª carga):
 * a 1ª carga só forma a base, sem sons, avisos do sistema nem eventos no Feed; com o T3 Code fora, nada é anunciado
 * e a base é mantida, para que a volta não repita o que já foi dito.
 */
export function ingestEvents(baseline: WorldState | null, next: WorldState):
  { baseline: WorldState | null; events: Omit<FeedEvent, 'id'>[] } {
  if (next.t3.status !== 'ok') return { baseline, events: [] };
  if (baseline === null) return { baseline: next, events: [] };
  return { baseline: next, events: heroEvents(baseline.allHeroes, next.allHeroes, next.generatedAt) };
}

export function dockTitle(title: string): string {
  const characters = Array.from(title);
  return characters.length > 20 ? `${characters.slice(0, 19).join('')}…` : title;
}

export type ToastHost = 'modelPicker' | 'decisions' | 'delivery' | 'sentinels' | 'squads' | 'workflows' | 'mission' | 'config' | 'app';

/** Um único lugar mostra os avisos: o diálogo modal de cima (no top-layer) ou o próprio HUD. */
export function toastHost({ modelPickerOpen, decisionsOpen, deliveryThreadId, sentinelsOpen, squadsOpen, workflowsOpen, selection }:
  Pick<AppState, 'decisionsOpen' | 'deliveryThreadId' | 'sentinelsOpen' | 'squadsOpen' | 'workflowsOpen' | 'selection'>
  & Partial<Pick<AppState, 'modelPickerOpen'>>): ToastHost {
  // O seletor de modelo abre por cima de qualquer painel ou diálogo.
  if (modelPickerOpen) return 'modelPicker';
  if (decisionsOpen) return 'decisions';
  if (deliveryThreadId) return 'delivery';
  if (sentinelsOpen) return 'sentinels';
  if (squadsOpen) return 'squads';
  if (workflowsOpen) return 'workflows';
  if (selection?.kind === 'mission') return 'mission';
  if (selection?.kind === 'config') return 'config';
  return 'app';
}

export interface BackdropPoint {
  x: number;
  y: number;
  box: { left: number; right: number; top: number; bottom: number };
}

/**
 * Clique no fundo escurecido de um <dialog> modal só fecha se o botão foi apertado E solto no próprio <dialog>
 * (não em um filho) e o ponto de soltura está fora da caixa. Assim, arrastar um texto selecionado para fora não fecha.
 */
export function isBackdropDismiss(downTarget: EventTarget | null, upTarget: EventTarget | null, dialog: EventTarget, point?: BackdropPoint): boolean {
  if (downTarget !== dialog || upTarget !== dialog) return false;
  if (!point) return true;
  const { x, y, box } = point;
  return x < box.left || x > box.right || y < box.top || y > box.bottom;
}

/** Formata uma data ISO; devolve "—" se for inválida (evita RangeError, que derrubaria a HUD). */
export function safeDateLabel(value: string | null | undefined, format: (date: Date) => string): string {
  const date = new Date(value ?? '');
  if (Number.isNaN(date.getTime())) return '—';
  try { return format(date); } catch { return '—'; }
}
