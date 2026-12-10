import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import type { ArenaMatch, ModelOption, ProjectView } from '../../shared/types';
import { getJson, refreshArenas, startArenaDuel } from '../api';
import {
  ARENA_BASE_MAX, ARENA_DEFAULT_BASE, ARENA_GOAL_MAX, ARENA_MAX_COMPETITORS, ARENA_MIN_COMPETITORS, ARENA_SLOTS, ARENA_TITLE_MAX,
  arenaPresets, arenaStartBody, catalogModels, emptySelection, selectionKey, selectionOf, validateArenaForm,
  type ArenaSelection,
} from '../arenaView';
import { modelKey, providerName } from '../modelPick';
import { useModalDialog } from './useModalDialog';

type Catalog = { favorites: ModelOption[]; all: ModelOption[] };

const optionLabel = (option: ModelOption) => `${option.label} · ${providerName(option.provider)}`;

function CompetitorFields({ slot, selection, models, catalog, error, disabled, onChange, onRemove }: {
  slot: string; selection: ArenaSelection; models: Map<string, ModelOption>; catalog: Catalog; error?: string; disabled: boolean;
  onChange: (next: ArenaSelection) => void; onRemove?: () => void;
}) {
  const key = selection.provider && selection.model ? selectionKey(selection) : '';
  const option = models.get(key);
  const favoriteKeys = new Set(catalog.favorites.map(modelKey));
  const others = catalog.all.filter(item => !favoriteKeys.has(modelKey(item)));
  return <fieldset className="arena-competitor-fields" disabled={disabled}>
    <legend>Competidor {slot}</legend>
    <div className="mission-model-fields">
      <label>Modelo
        <select value={option ? key : ''} aria-invalid={error ? true : undefined} onChange={event => {
          const next = models.get(event.target.value);
          onChange(next ? selectionOf(next) : emptySelection());
        }}>
          <option value="">Escolha um modelo</option>
          {catalog.favorites.length > 0 && <optgroup label="Favoritos do T3 Code">
            {catalog.favorites.map(item => <option key={modelKey(item)} value={modelKey(item)}>{optionLabel(item)}</option>)}
          </optgroup>}
          {others.length > 0 && <optgroup label="Outros modelos">
            {others.map(item => <option key={modelKey(item)} value={modelKey(item)}>{optionLabel(item)}</option>)}
          </optgroup>}
        </select>
      </label>
      {option?.reasoning && <label>Raciocínio
        <select value={selection.reasoning} onChange={event => onChange({ ...selection, reasoning: event.target.value })}>
          <option value="">Padrão do modelo</option>
          {option.reasoning.options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>}
    </div>
    {error && <small className="arena-field-error" role="alert">{error}</small>}
    {onRemove && <button type="button" className="btn-ghost" onClick={onRemove}>Remover competidor {slot}</button>}
  </fieldset>;
}

/** Diálogo `+ Novo Duelo A/B`: projeto, título, objetivo, base Git e 2 ou 3 modelos (com atalhos de presets). */
export function ArenaNewDuelDialog({ projects, draft: initial, onClose, onStarted }: {
  projects: ProjectView[]; draft?: { projectId?: string | null; title?: string; goal?: string } | null;
  onClose: () => void; onStarted: (arena: ArenaMatch) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const titleId = useId();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [projectId, setProjectId] = useState(() => projects.find(({ id }) => id === initial?.projectId)?.id ?? projects[0]?.id ?? '');
  const [title, setTitle] = useState(() => (initial?.title ?? '').slice(0, ARENA_TITLE_MAX));
  const [goal, setGoal] = useState(() => (initial?.goal ?? '').slice(0, ARENA_GOAL_MAX));
  const [baseRef, setBaseRef] = useState(ARENA_DEFAULT_BASE);
  const [competitors, setCompetitors] = useState<ArenaSelection[]>([emptySelection(), emptySelection()]);
  const [showErrors, setShowErrors] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useModalDialog(dialog, onClose, { locked: () => pending.current });

  useEffect(() => {
    const controller = new AbortController();
    setCatalogFailed(false);
    void getJson<Catalog>('/api/models', controller.signal).then(next => {
      if (!controller.signal.aborted) setCatalog({ favorites: next.favorites ?? [], all: next.all ?? [] });
    }).catch(() => { if (!controller.signal.aborted) setCatalogFailed(true); });
    return () => controller.abort();
  }, [attempt]);

  const models = useMemo(() => catalog ? catalogModels(catalog) : [], [catalog]);
  const byKey = useMemo(() => new Map(models.map(option => [modelKey(option), option])), [models]);
  const presets = useMemo(() => catalog ? arenaPresets(catalog) : [], [catalog]);
  const draft = { projectId, title, goal, baseRef, competitors };
  const { ok, errors } = validateArenaForm(draft, models, projects.map(({ id }) => id));
  const visible = showErrors ? errors : { competitorErrors: [] as (string | undefined)[] };

  function setCompetitor(index: number, next: ArenaSelection) {
    setCompetitors(current => current.map((item, position) => position === index ? next : item));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    if (!ok) {
      setShowErrors(true);
      setError('');
      return;
    }
    pending.current = true;
    setSending(true);
    setError('');
    const reply = await startArenaDuel(arenaStartBody(draft));
    pending.current = false;
    setSending(false);
    if (reply.ok) {
      onStarted(reply.data.arena);
      dialog.current?.close();
      return;
    }
    setError(reply.error);
    // O duelo cancelado (nenhum competidor abriu) fica registrado; a lista passa a mostrá-lo.
    if (reply.arena) void refreshArenas().catch(() => {});
  }

  return <dialog ref={dialog} className="panel mission-dialog arena-dialog" aria-labelledby={titleId}>
    <h1 id={titleId}>Novo duelo A/B</h1>
    <p className="arena-dialog-note">O mesmo desafio vai para {ARENA_MIN_COMPETITORS} ou {ARENA_MAX_COMPETITORS} modelos, cada um em um ramo isolado. Você compara as entregas e elege o vencedor.</p>
    <form onSubmit={submit} aria-busy={sending} noValidate onKeyDown={event => {
      if (event.ctrlKey && event.key === 'Enter' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        if (!event.repeat) event.currentTarget.requestSubmit();
      }
    }}>
      <label>Projeto
        <select value={projectId} aria-invalid={visible.project ? true : undefined} disabled={sending} onChange={event => setProjectId(event.target.value)}>
          {projects.map(({ id, title: name }) => <option key={id} value={id}>{name}</option>)}
        </select>
        {visible.project && <small className="arena-field-error" role="alert">{visible.project}</small>}
      </label>
      <label>Título do duelo
        <input value={title} maxLength={ARENA_TITLE_MAX} disabled={sending} placeholder="Ex.: Refatorar o resumo de cobrança" autoFocus
          aria-invalid={visible.title ? true : undefined} onChange={event => setTitle(event.target.value)} />
        {visible.title && <small className="arena-field-error" role="alert">{visible.title}</small>}
      </label>
      <label>Objetivo (o mesmo texto vai para todos)
        <textarea rows={5} value={goal} maxLength={ARENA_GOAL_MAX} disabled={sending} aria-invalid={visible.goal ? true : undefined}
          onChange={event => setGoal(event.target.value)} />
        {visible.goal && <small className="arena-field-error" role="alert">{visible.goal}</small>}
      </label>
      <label>Base Git
        <input value={baseRef} maxLength={ARENA_BASE_MAX} disabled={sending} aria-invalid={visible.baseRef ? true : undefined}
          onChange={event => setBaseRef(event.target.value)} />
        {visible.baseRef && <small className="arena-field-error" role="alert">{visible.baseRef}</small>}
      </label>
      {!catalog && !catalogFailed && <p role="status">Buscando modelos…</p>}
      {catalogFailed && <div role="alert">
        <p className="mission-error">Não foi possível listar os modelos. O T3 Code está aberto?</p>
        <button type="button" className="btn-secondary" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button>
      </div>}
      {catalog && <>
        {presets.length > 0 && <div className="arena-presets" role="group" aria-label="Presets de modelos">
          <span>Presets:</span>
          {presets.map(preset => <button key={preset.id} type="button" className="btn-secondary" disabled={sending}
            onClick={() => setCompetitors(preset.selections)}>{preset.label}</button>)}
        </div>}
        {competitors.map((selection, index) => <CompetitorFields key={ARENA_SLOTS[index]} slot={ARENA_SLOTS[index]} selection={selection} models={byKey}
          catalog={catalog} disabled={sending} error={visible.competitorErrors[index]} onChange={next => setCompetitor(index, next)}
          onRemove={index === ARENA_MAX_COMPETITORS - 1 ? () => setCompetitors(current => current.slice(0, ARENA_MAX_COMPETITORS - 1)) : undefined} />)}
        {competitors.length < ARENA_MAX_COMPETITORS && <button type="button" className="btn-ghost" disabled={sending}
          onClick={() => setCompetitors(current => [...current, emptySelection()])}>+ Adicionar competidor {ARENA_SLOTS[competitors.length]}</button>}
        {visible.competitors && <small className="arena-field-error" role="alert">{visible.competitors}</small>}
      </>}
      {error && <p className="mission-error" role="alert">{error}</p>}
      <div className="mission-actions">
        <button className="secondary" type="button" disabled={sending} onClick={() => dialog.current?.close()}>Cancelar</button>
        <button type="submit" disabled={sending || !catalog || projects.length === 0}>{sending ? 'Iniciando o duelo…' : 'Iniciar duelo'}</button>
      </div>
    </form>
  </dialog>;
}
