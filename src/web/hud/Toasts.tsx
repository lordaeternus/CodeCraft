import { useAppSelector, type AppState } from '../store';
import { toastHost, type ToastHost } from './hudLogic';

/** Sem `items`, lê os avisos direto do store (ex.: dentro de um diálogo modal, que fica acima do HUD). */
export function Toasts({ items }: { items?: AppState['toasts'] }) {
  const live = useAppSelector((state) => state.toasts);
  return (
    <div className="toasts" role="status">
      {(items ?? live).map(({ id, text, tone }) => <div className={`toast toast-${tone}`} key={id}>{text}</div>)}
    </div>
  );
}

/** Mostra os avisos dentro do diálogo só se ele for o anfitrião ativo (ver `toastHost`), para não duplicar. */
export function ModalToasts({ host }: { host: ToastHost }) {
  const active = useAppSelector((state) => toastHost(state) === host);
  return active ? <Toasts /> : null;
}
