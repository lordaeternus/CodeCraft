import { useEffect, useRef, type RefObject } from 'react';
import { isBackdropDismiss } from './hudLogic';

interface ModalOptions {
  /** Enquanto devolver true, Esc e clique no fundo não fecham o diálogo (ex.: salvando). */
  locked?: () => boolean;
}

/**
 * Abre o <dialog> como modal ao montar (só se ainda não estiver aberto) e o fecha ao desmontar.
 * `onClose` roda quando o diálogo fecha por qualquer caminho (Esc, clique no fundo ou `close()`), nunca no desmonte.
 * O fundo só fecha se o botão foi apertado e solto no próprio <dialog>.
 */
export function useModalDialog(ref: RefObject<HTMLDialogElement | null>, onClose: () => void, options: ModalOptions = {}): void {
  const latest = useRef({ onClose, locked: options.locked });
  // Fechamentos provocados pelo próprio cleanup: o evento `close` chega depois e não deve virar `onClose`.
  const silenced = useRef(0);

  useEffect(() => { latest.current = { onClose, locked: options.locked }; });

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (!element.open) element.showModal();
    let downTarget: EventTarget | null = null;
    const onCancel = (event: Event) => { if (latest.current.locked?.()) event.preventDefault(); };
    const onCloseEvent = () => {
      if (silenced.current > 0) { silenced.current--; return; }
      latest.current.onClose();
    };
    const onMouseDown = (event: MouseEvent) => { downTarget = event.target; };
    const onMouseUp = (event: MouseEvent) => {
      const down = downTarget;
      downTarget = null;
      if (latest.current.locked?.()) return;
      const point = { x: event.clientX, y: event.clientY, box: element.getBoundingClientRect() };
      if (isBackdropDismiss(down, event.target, element, point)) element.close();
    };
    element.addEventListener('cancel', onCancel);
    element.addEventListener('close', onCloseEvent);
    element.addEventListener('mousedown', onMouseDown);
    element.addEventListener('mouseup', onMouseUp);
    return () => {
      element.removeEventListener('cancel', onCancel);
      element.removeEventListener('close', onCloseEvent);
      element.removeEventListener('mousedown', onMouseDown);
      element.removeEventListener('mouseup', onMouseUp);
      if (element.open) { silenced.current++; element.close(); }
    };
  }, [ref]);
}
