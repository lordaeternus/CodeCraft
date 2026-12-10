import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Popover `manual`: o navegador não fecha nada sozinho, então o clique no botão que o abre não vira "fechar e reabrir".
 * Fecha por clique fora (exceto no botão de alternar), por Esc e por `onClose`.
 */
export function useManualPopover(ref: RefObject<HTMLElement | null>, toggleId: string, onClose: () => void): void {
  const latest = useRef(onClose);
  useLayoutEffect(() => { latest.current = onClose; });

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const toggle = document.getElementById(toggleId);
    if (!node.matches(':popover-open')) node.showPopover(toggle ? { source: toggle } : undefined);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || node.contains(target) || document.getElementById(toggleId)?.contains(target)) return;
      latest.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      latest.current();
      document.getElementById(toggleId)?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      if (node.matches(':popover-open')) node.hidePopover();
    };
  }, [ref, toggleId]);
}
