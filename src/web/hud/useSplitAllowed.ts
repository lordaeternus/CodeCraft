import { useSyncExternalStore } from 'react';
import { canSplit } from '../splitView';

function subscribe(listener: () => void): () => void {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

/** Verdadeiro quando a janela tem largura para duas conversas lado a lado (≥ 1280 px). */
export function useSplitAllowed(): boolean {
  return useSyncExternalStore(subscribe, () => canSplit(window.innerWidth), () => false);
}
