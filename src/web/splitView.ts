import type { Selection } from './store';

/** Largura mínima da janela para mostrar duas conversas lado a lado. */
export const SPLIT_MIN_WIDTH = 1280;
/** Abaixo desta largura o painel lateral ocupa a tela inteira e não empurra o mapa. */
const PANEL_MIN_WIDTH = 900;
const PROJECT_PANEL_WIDTH = 400;
const CHAT_PANEL_WIDTH = 560;
const CHAT_WIDE_MAX = 1120;
const CHAT_WIDE_MARGIN = 24;
const SPLIT_PANEL_MAX = 540;
const SPLIT_PANEL_VW = 0.46;
const DOCK_GAP = 8;

/** Parte do estado que o Split View lê e altera: o painel principal e a conversa fixada ao lado. */
export interface SplitSlots {
  selection: Selection;
  splitThreadId: string | null;
}

export const canSplit = (viewportWidth: number): boolean => viewportWidth >= SPLIT_MIN_WIDTH;

const heroId = (selection: Selection): string | null => selection?.kind === 'hero' ? selection.id : null;

/** A mesma conversa não ocupa os dois lados: quem foi mexido por último (`prefer`) fica, o outro lado fecha. */
export function dedupeSlots(slots: SplitSlots, prefer: 'selection' | 'split'): SplitSlots {
  if (slots.splitThreadId === null || heroId(slots.selection) !== slots.splitThreadId) return slots;
  return prefer === 'selection' ? { ...slots, splitThreadId: null } : { ...slots, selection: null };
}

/**
 * Abre uma conversa no lado (Shift+Clique ou ⊞). Abaixo de 1280 px não há lado:
 * abre normalmente no painel principal. Se a conversa já é a principal, ela passa para o lado.
 */
export function openBeside(slots: SplitSlots, id: string, viewportWidth: number): SplitSlots {
  if (!canSplit(viewportWidth)) return dedupeSlots({ ...slots, selection: { kind: 'hero', id } }, 'selection');
  return dedupeSlots({ ...slots, splitThreadId: id }, 'split');
}

/** "⊞ Fixar ao lado": leva a conversa do painel principal para o lado e libera o principal para outra. */
export function pinBeside(slots: SplitSlots, viewportWidth: number): SplitSlots {
  const id = heroId(slots.selection);
  if (id === null || !canSplit(viewportWidth)) return slots;
  return { selection: null, splitThreadId: id };
}

/** Troca de lugar a conversa principal e a do lado. Sem conversa principal, a do lado vira a principal. */
export function swapSlots(slots: SplitSlots): SplitSlots {
  if (slots.splitThreadId === null) return slots;
  return { selection: { kind: 'hero', id: slots.splitThreadId }, splitThreadId: heroId(slots.selection) };
}

export const closeBeside = (slots: SplitSlots): SplitSlots => slots.splitThreadId === null ? slots : { ...slots, splitThreadId: null };

/** A conversa do lado só deve ser limpa quando o T3 Code está de pé e ela realmente sumiu do mundo. */
export interface PanelsLayout {
  selection: Selection;
  chatWide: boolean;
  splitThreadId: string | null;
  viewportWidth: number;
}

/** O lado só aparece em telas largas; em telas estreitas a conversa fixada espera escondida. */
export const splitVisible = (splitThreadId: string | null, viewportWidth: number): boolean =>
  splitThreadId !== null && canSplit(viewportWidth);

/** Largura (em px) que os painéis laterais cobrem à direita do mapa, igual ao CSS de `.side-panels-dock`. */
export function sidePanelsWidth({ selection, chatWide, splitThreadId, viewportWidth }: PanelsLayout): number {
  if (viewportWidth < PANEL_MIN_WIDTH) return 0;
  const split = splitVisible(splitThreadId, viewportWidth);
  const half = Math.min(SPLIT_PANEL_MAX, viewportWidth * SPLIT_PANEL_VW);
  const widths: number[] = [];
  if (selection?.kind === 'project') widths.push(PROJECT_PANEL_WIDTH);
  else if (selection?.kind === 'hero') {
    widths.push(split ? half : chatWide ? Math.min(CHAT_WIDE_MAX, viewportWidth - CHAT_WIDE_MARGIN) : CHAT_PANEL_WIDTH);
  }
  if (split) widths.push(half);
  if (!widths.length) return 0;
  return widths.reduce((sum, width) => sum + width, 0) + DOCK_GAP * (widths.length - 1);
}
