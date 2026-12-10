import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { EnergySnapshot, ModelOption, ProjectView } from '../../shared/types';
import { getJson, post } from '../api';
import { findEnergyAlternative, missionEnergyWarning } from '../energyView';
import { matchesSearch } from '../filter';
import { store, toast } from '../store';
import { ModalToasts } from './Toasts';
import { useModalDialog } from './useModalDialog';

const templates = [
  ['Corrigir bug', 'Problema observado:\n\nComo reproduzir:\n\nComportamento esperado:'],
  ['Nova funcionalidade', 'Objetivo:\n\nRequisitos:\n\nComo verificar:'],
  ['Revisar código', 'Trecho ou mudanças para revisar:\n\nPontos de atenção:'],
  ['Pesquisar', 'Pergunta principal:\n\nContexto:\n\nO que a resposta deve incluir:'],
] as const;

export function MissionDialog({ projectId, projects, demo, draftTitle, draftText }: {
  projectId: string | null; projects: ProjectView[]; demo: boolean; draftTitle?: string; draftText?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const textField = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(false);
  const [selectedProject, setSelectedProject] = useState(projectId ?? '');
  const [catalog, setCatalog] = useState<{ favorites: ModelOption[]; all: ModelOption[] }>({ favorites: [], all: [] });
  const [energy, setEnergy] = useState<EnergySnapshot>();
  const [showAll, setShowAll] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [modelKey, setModelKey] = useState('');
  const [reasoning, setReasoning] = useState('');
  const [isolated, setIsolated] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const project = projects.find(({ id }) => id === selectedProject) ?? projects[0];
  const keyOf = ({ provider, model }: ModelOption) => JSON.stringify([provider, model]);
  const allModels = showAll ? Array.from(new Map([...catalog.favorites, ...catalog.all].map(option => [keyOf(option), option])).values()) : catalog.favorites;
  const models = showAll && modelQuery.trim()
    ? allModels.filter(option => keyOf(option) === modelKey || matchesSearch(modelQuery, option.label, option.model, option.provider))
    : allModels;
  const model = models.find(option => keyOf(option) === modelKey);
  const energyWarning = missionEnergyWarning(energy?.providers.find(({ provider }) => provider === model?.provider));
  const alternative = energyWarning ? energy?.recommendedAlternative ?? null : null;
  const alternativeModel = findEnergyAlternative(alternative, catalog.favorites, catalog.all);

  function selectModel(option: ModelOption | undefined) {
    setModelKey(option ? keyOf(option) : '');
    setReasoning(option?.reasoning?.default ?? '');
  }

  useModalDialog(dialog, () => { if (store.get().selection?.kind === 'mission') store.set({ selection: null }); });

  useEffect(() => {
    textField.current?.focus();
    const controller = new AbortController();
    void getJson<typeof catalog>('/api/models', controller.signal).then(setCatalog).catch(() => {});
    void getJson<EnergySnapshot>('/api/energy', controller.signal).then(setEnergy).catch(() => {});
    return () => controller.abort();
  }, []);

  function applyTemplate(label: string, skeleton: string) {
    const field = textField.current;
    if (!field) return;
    const value = field.value.trim() ? `${label}\n\n${field.value}` : skeleton;
    if (value.length > field.maxLength) return;
    field.value = value;
    field.focus();
    field.setSelectionRange(value.length, value.length);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (demo || pending.current || !project) return;
    const fields = new FormData(event.currentTarget);
    const text = textField.current?.value.trim();
    if (!text) {
      setError('O que você quer que seja feito?');
      textField.current?.focus();
      return;
    }
    const selection = store.get().selection;
    const branchName = String(fields.get('branchName') ?? '').trim();
    pending.current = true;
    setSending(true);
    setError('');
    const result = await post('/api/missions', {
      projectId: project.id, text, title: fields.get('title'),
      ...(model && { provider: model.provider, model: model.model }),
      ...(model?.reasoning && reasoning && { reasoning }),
      ...(isolated && { worktreeBase: String(fields.get('worktreeBase') ?? '').trim() || 'HEAD', ...(branchName && { branchName }) }),
    });
    if (result.ok) toast('Missão criada. O herói já vai aparecer no mapa.');
    if (store.get().selection !== selection || !dialog.current?.open) return;
    pending.current = false;
    setSending(false);
    if (result.ok) {
      dialog.current.close();
      store.set({ selection: result.threadId ? { kind: 'hero', id: result.threadId } : null });
    } else setError(result.error);
  }

  return (
    <dialog ref={dialog} className="panel mission-dialog" aria-labelledby="mission-title">
      <h1 id="mission-title">Nova missão</h1>
      <form onSubmit={submit} aria-busy={sending} onKeyDown={event => {
        if (event.ctrlKey && event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (!event.repeat) event.currentTarget.requestSubmit();
        }
      }}>
        <div className="mission-templates" role="group" aria-label="Modelos de texto">
          {templates.map(([label, skeleton]) => <button key={label} className="btn-secondary" type="button"
            onClick={() => applyTemplate(label, skeleton)}>{label}</button>)}
        </div>
        <label>Projeto
          <select required value={project?.id ?? ''} onChange={event => setSelectedProject(event.target.value)}>
            {projects.map(({ id, title, defaultModelLabel }) => <option key={id} value={id}>
              {title}{defaultModelLabel && ` (padrão: ${defaultModelLabel})`}
            </option>)}
          </select>
        </label>
        <div className="mission-model-fields">
          <label>Modelo
            <select value={model ? modelKey : ''} onChange={event => {
              selectModel(models.find(option => keyOf(option) === event.target.value));
            }}>
              <option value="">Padrão do projeto{project?.defaultModelLabel && ` · ${project.defaultModelLabel}`}</option>
              {models.map(option => <option key={keyOf(option)} value={keyOf(option)}>{option.label}</option>)}
            </select>
          </label>
          {model?.reasoning && <label>Raciocínio
            <select value={reasoning} onChange={event => setReasoning(event.target.value)}>
              <option value="">Padrão do modelo</option>
              {model.reasoning.options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>}
        </div>
        {energyWarning && <div className="energy-warning" role="status">
          <span>{energyWarning}</span>
          {alternative && alternativeModel && <button className="btn-secondary" type="button"
            onClick={() => selectModel(alternativeModel)}>Trocar para {alternative.displayName}</button>}
        </div>}
        <label className="mission-check"><input type="checkbox" checked={showAll} onChange={event => {
          setShowAll(event.target.checked);
          if (!event.target.checked && !catalog.favorites.some(option => keyOf(option) === modelKey)) {
            setModelKey('');
            setReasoning('');
          }
        }} /> Ver todos os modelos do T3 Code</label>
        {showAll && <label>Filtrar modelos <input type="search" value={modelQuery} placeholder="Nome do modelo ou do provedor"
          onChange={event => setModelQuery(event.target.value)} /></label>}
        <label>Título curto <input name="title" defaultValue={draftTitle} maxLength={120} placeholder="Automático a partir do texto" /></label>
        <label>O que você quer que seja feito?
          <textarea ref={textField} defaultValue={draftText} required rows={5} maxLength={20000} />
        </label>
        <details className="hud-disclosure">
          <summary>Isolamento Git (Worktree){isolated && ' · Ativado'}</summary>
          <label className="mission-check"><input type="checkbox" checked={isolated} onChange={event => setIsolated(event.target.checked)} />
            Trabalhar em ramo isolado (não mexe nos arquivos atuais)
          </label>
          {isolated && <div className="mission-model-fields">
            <label>Base <input name="worktreeBase" defaultValue="HEAD" maxLength={120} /></label>
            <label>Nome da nova branch <input name="branchName" placeholder="Ex.: feat/login" maxLength={120} /></label>
          </div>}
        </details>
        <button type="button" className="btn-ghost" disabled={sending} onClick={event => {
          const form = event.currentTarget.form;
          const title = form ? String(new FormData(form).get('title') ?? '') : '';
          store.set({ selection: null, squadsOpen: true, squadDraft: { projectId: project?.id, title, goal: textField.current?.value } });
        }}>Prefere rodar em Esquadrão? →</button>
        {error && <p className="mission-error" role="alert">{error}</p>}
        <div className="mission-actions">
          <button className="secondary" type="button" onClick={() => dialog.current?.close()}>Cancelar</button>
          <button type="submit" disabled={demo || sending || !project}>{sending ? 'Enviando…' : 'Enviar missão'}</button>
        </div>
      </form>
      <ModalToasts host="mission" />
    </dialog>
  );
}
