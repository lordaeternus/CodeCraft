import { useEffect, useId, useRef, type ReactNode } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  text: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** Campos extras entre o texto e os botões (ex.: escolher entre opções). */
  children?: ReactNode;
  confirmDisabled?: boolean;
}

export function ConfirmDialog({ open, title, text, confirmLabel, onConfirm, onCancel, children, confirmDisabled }: ConfirmDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      cancelButton.current?.focus();
    } else if (!open && element.open) {
      element.close();
    }
  }, [open]);

  return (
    <dialog ref={dialog} className="panel confirm-dialog" aria-labelledby={titleId}
      onCancel={(event) => {
        // Esc: fecha sem confirmar, sem fechar o diálogo de baixo.
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
      onClose={() => { if (open) onCancel(); }}
      onClick={(event) => {
        // Clique fora (no fundo escurecido) cai no próprio <dialog>, fora da caixa.
        const box = event.currentTarget.getBoundingClientRect();
        const { clientX: x, clientY: y } = event;
        if (event.target === event.currentTarget && (x < box.left || x > box.right || y < box.top || y > box.bottom)) onCancel();
      }}>
      <h2 id={titleId}>{title}</h2>
      <p>{text}</p>
      {children}
      <div className="mission-actions">
        <button ref={cancelButton} className="secondary" type="button" onClick={onCancel}>Cancelar</button>
        <button className="chat-stop" type="button" disabled={confirmDisabled} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </dialog>
  );
}
