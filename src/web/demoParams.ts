import type { Theme } from './preferences';
import { canSplit, type SplitSlots } from './splitView';
import type { ViewMode } from './topBarView';

export function demoPanelFlags(params: URLSearchParams) {
  if (params.get('demo') !== '1') return {};
  return {
    squadsOpen: params.get('squads') === '1',
    decisionsOpen: params.get('decisions') === '1',
    sentinelsOpen: params.get('sentinels') === '1',
    energyOpen: params.get('energy') === '1',
    runnerOpen: params.get('runner') === '1',
  };
}

/** Visão aberta pelo demo: `?arena=1` abre a Arena e `?view=board` abre o Quadro; sem nenhum dos dois, `null` (vale a preferência salva). */
export function demoViewMode(params: URLSearchParams): ViewMode | null {
  if (params.get('demo') !== '1') return null;
  if (params.get('arena') === '1') return 'arena';
  return params.get('view') === 'board' ? 'board' : null;
}

/**
 * Tema pedido pelo demo (`?theme=dark` ou `?theme=parchment`). Vale só para esta sessão: quem aplica deve fazê-lo sem gravar a preferência,
 * para o demo nunca sobrescrever a escolha salva fora dele. Qualquer outro valor é ignorado (`null`).
 */
export function demoTheme(params: URLSearchParams): Theme | null {
  if (params.get('demo') !== '1') return null;
  const theme = params.get('theme');
  return theme === 'dark' || theme === 'parchment' ? theme : null;
}

/** Conversas do demo abertas por `?split=1`: a que tem perguntas e a do "Corrigir login Pix", lado a lado. */
export const DEMO_SPLIT_MAIN = 'demo-1-0';
export const DEMO_SPLIT_SIDE = 'demo-0-1';

/** `?split=1` abre duas conversas do demo em Split View. Em janela estreita (< 1280 px) ou sem o parâmetro, `null`: nada é aberto. */
export function demoSplitSlots(params: URLSearchParams, viewportWidth: number): SplitSlots | null {
  if (params.get('demo') !== '1' || params.get('split') !== '1' || !canSplit(viewportWidth)) return null;
  return { selection: { kind: 'hero', id: DEMO_SPLIT_MAIN }, splitThreadId: DEMO_SPLIT_SIDE };
}
