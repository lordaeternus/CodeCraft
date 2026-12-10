import { useEffect, useRef, useState } from 'react';
import type { ModelOption } from '../../shared/types';
import { getJson, isDemo, post } from '../api';
import { modelKey, pickerModels, providerName } from '../modelPick';
import { store, toast } from '../store';
import { ModalToasts } from './Toasts';
import { useModalDialog } from './useModalDialog';

type Catalog = { favorites: ModelOption[]; all: ModelOption[] };
type PickerProps = { threadId: string; provider: string; model: string; reasoning: string; onApplied: () => void };

export function ModelPicker(props: PickerProps) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="btn-secondary" type="button" onClick={() => setOpen(true)}>Trocar modelo</button>
    {open && <ModelPickerDialog {...props} onDismiss={() => setOpen(false)} />}
  </>;
}

/** Só existe enquanto aberto: cada abertura começa com o modelo atual, sem filtro e com o catálogo recarregado. */
function ModelPickerDialog({ threadId, provider, model, reasoning, onApplied, onDismiss }: PickerProps & { onDismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const currentKey = modelKey({ provider, model });
  const [selected, setSelected] = useState(currentKey);
  const [showAll, setShowAll] = useState(false);
  const [level, setLevel] = useState(reasoning);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useModalDialog(dialog, onDismiss, { locked: () => pending.current });
  useEffect(() => {
    store.set({ modelPickerOpen: true });
    return () => store.set({ modelPickerOpen: false });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void getJson<Catalog>('/api/models', controller.signal).then((next) => {
      if (!controller.signal.aborted) setCatalog(next);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [attempt]);

  const current = catalog ? [...catalog.favorites, ...catalog.all].find((option) => modelKey(option) === selected) : undefined;
  const listed = catalog ? pickerModels(catalog, { provider, model }, query, showAll) : [];
  // O modelo escolhido continua na lista mesmo que a busca o esconda, para o botão Aplicar não agir sobre algo invisível.
  const models = current && listed.length > 0 && !listed.some((option) => modelKey(option) === selected) ? [current, ...listed] : listed;
  const levels = current?.reasoning?.options ?? [];
  const unchanged = selected === currentKey && (level || '') === (reasoning || '');
  const switchesProvider = current !== undefined && current.provider !== provider;

  async function apply() {
    if (pending.current || !current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const result = await post('/api/model', { threadId, provider: current.provider, model: current.model, ...(levels.length > 0 && { reasoning: levels.some(({ id }) => id === level) ? level : '' }) });
    pending.current = false;
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    if (!isDemo()) toast(switchesProvider
      ? 'Provedor trocado. Na próxima mensagem o T3 Code passa o contexto da conversa para o novo modelo.'
      : 'Modelo atualizado. Vale a partir da próxima mensagem.');
    onApplied();
    dialog.current?.close();
  }

  return <dialog ref={dialog} className="panel model-picker" aria-labelledby="model-picker-title" aria-busy={busy}>
    <h2 id="model-picker-title">Trocar modelo desta conversa</h2>
    <p className="model-picker-note">Seus favoritos do T3 Code aparecem primeiro. Ao trocar de provedor, o T3 Code leva o contexto da conversa para o novo modelo na próxima mensagem.</p>
    <label className="chat-text-field">Buscar modelo
      <input type="search" value={query} autoFocus placeholder="Nome do modelo" onChange={(event) => setQuery(event.target.value)} />
    </label>
    <label className="model-picker-all"><input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.target.checked)} /> Ver todos os modelos</label>
    {!catalog && !failed && <p role="status">Buscando modelos…</p>}
    {failed && <div role="alert">
      <p className="mission-error">Não foi possível listar os modelos. O T3 Code está aberto?</p>
      <button type="button" className="btn-secondary" onClick={() => { setFailed(false); setAttempt((value) => value + 1); }}>Tentar novamente</button>
    </div>}
    {catalog && (models.length ? <select className="model-picker-list" size={8} aria-label="Modelos disponíveis" value={selected}
      onChange={(event) => {
        setSelected(event.target.value);
        setLevel(models.find((option) => modelKey(option) === event.target.value)?.reasoning?.default ?? '');
      }}>
      {models.map((option) => <option key={modelKey(option)} value={modelKey(option)}>
        {option.label} · {providerName(option.provider)}{modelKey(option) === currentKey ? ' (atual)' : ''}
      </option>)}
    </select> : <p role="status">Nenhum modelo encontrado.</p>)}
    {levels.length > 0 && <label className="chat-text-field">Raciocínio
      <select value={levels.some(({ id }) => id === level) ? level : ''} onChange={(event) => setLevel(event.target.value)}>
        <option value="">Padrão do modelo</option>
        {levels.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>}
    {error && <p className="mission-error" role="alert">{error}</p>}
    <div className="mission-actions">
      <button className="secondary" type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancelar</button>
      <button type="button" disabled={busy || !current || unchanged} onClick={() => void apply()}>{busy ? 'Aplicando…' : 'Aplicar'}</button>
    </div>
    <ModalToasts host="modelPicker" />
  </dialog>;
}
