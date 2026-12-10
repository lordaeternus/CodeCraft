import { useEffect, useRef, useState } from 'react';
import type { WorkflowRow } from '../../shared/types';
import { getJson } from '../api';
import { store } from '../store';
import { ModalToasts } from './Toasts';
import { useModalDialog } from './useModalDialog';

const statuses: Record<string, string> = {
  running: 'Em execução', queued: 'Na fila', pending: 'Pendente', completed: 'Concluído',
  failed: 'Falhou', cancelled: 'Cancelado', canceled: 'Cancelado', waiting: 'Aguardando', paused: 'Pausado',
};

export function WorkflowsDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [version, refresh] = useState(0);
  const [result, setResult] = useState<{ items: WorkflowRow[]; available: boolean } | null>(null);

  useModalDialog(dialog, () => store.set({ workflowsOpen: false }));
  useEffect(() => {
    const controller = new AbortController();
    void getJson<NonNullable<typeof result>>('/api/workflows', controller.signal).then(data => {
      if (!controller.signal.aborted) setResult(data);
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ available: false, items: [] });
    });
    return () => controller.abort();
  }, [version]);

  return <dialog ref={dialog} className="panel workflows-dialog" aria-labelledby="workflows-title">
    <header className="panel-heading"><h1 id="workflows-title">Workflows</h1>
      <button type="button" className="secondary" aria-label="Fechar" autoFocus onClick={() => dialog.current?.close()}>×</button>
    </header>
    {!result ? <p role="status">Buscando workflows…</p> : !result.available ?
      <p role="status">Não foi possível consultar os workflows no T3 Code. Tente atualizar.</p> : result.items.length ?
      <ul className="thread-list">{result.items.map((item, index) => <li key={`${item.id}-${index}`} className="project-thread">
        <strong>{item.title}</strong>
        <p><span className="board-tag">{Object.hasOwn(statuses, item.status.toLowerCase())
          ? statuses[item.status.toLowerCase()] : item.status}</span></p>
        {item.detail && <p>{item.detail}</p>}
      </li>)}</ul> : <div className="project-empty">
        <strong>Nenhum workflow para mostrar.</strong>
        <p>Workflows duráveis são tarefas de várias etapas que salvam o progresso.<br />
          Assim, o T3 Code pode retomá-las do ponto em que pararam.</p>
      </div>}
    <div className="mission-actions">
      <button type="button" className="secondary" disabled={!result} onClick={() => { setResult(null); refresh(n => n + 1); }}>Atualizar</button>
    </div>
    <ModalToasts host="workflows" />
  </dialog>;
}
