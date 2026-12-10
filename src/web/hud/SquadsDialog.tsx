import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { randomId } from '../../shared/id';
import type { CampaignRun, EnergySnapshot, ModelOption, SquadRecipe, SquadStageRecipe, WorldState } from '../../shared/types';
import { getJson, isDemo, post, refreshSquads } from '../api';
import { missionEnergyWarning } from '../energyView';
import { campaignCount, campaignStartBody, campaignStatusText, campaignSteps, deliveryThread, isActiveCampaign, newestCampaigns, reviewRoundText, type StageOverride } from '../squadView';
import { store, toast, useAppSelector } from '../store';
import { ConfirmDialog } from './ConfirmDialog';
import { ModalToasts } from './Toasts';
import { openHeroBeside } from './navigation';
import { useSplitAllowed } from './useSplitAllowed';
import { useModalDialog } from './useModalDialog';

const close = () => store.set({ squadsOpen: false, squadDraft: null });

async function changeSquads(path: string, body: unknown) {
  const result = await post(path, body);
  if (!result.ok) { toast(result.error, 'erro'); return null; }
  try { return await refreshSquads(); }
  catch { toast('A ação foi enviada, mas não foi possível atualizar os esquadrões.', 'erro'); return null; }
}

export function SquadGate({ campaign, onResolved }: { campaign: CampaignRun; onResolved?: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const run = campaign.runs[campaign.currentStageIndex];
  async function send(action: 'advance' | 'revise') {
    setBusy(true);
    const result = await changeSquads(`/api/campaigns/${action}`, { campaignId: campaign.id, note: note.trim() || undefined });
    setBusy(false);
    if (result) { setNote(''); onResolved?.(); }
  }
  return <div className="squad-gate">
    <h4>Portão do esquadrão{run && ` · ${run.name}`}</h4>
    <p>{run?.outputSummary || 'A etapa terminou sem resumo.'}</p>
    <label>Observações (opcionais para aprovar)
      <textarea rows={3} value={note} disabled={busy} onChange={event => setNote(event.target.value)} />
    </label>
    <div className="chat-actions">
      <button className="btn-success" type="button" disabled={busy} onClick={() => void send('advance')}>Aprovar e avançar</button>
      <button className="btn-secondary" type="button" disabled={busy || !note.trim()} onClick={() => void send('revise')}>
        {onResolved ? 'Pedir ajuste' : 'Pedir ajuste nesta etapa'}
      </button>
    </div>
  </div>;
}

function CampaignCard({ campaign }: { campaign: CampaignRun }) {
  const splitAllowed = useSplitAllowed();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const threadId = deliveryThread(campaign);
  const round = reviewRoundText(campaign);
  async function send(action: 'retry' | 'cancel') {
    setConfirm(false);
    setBusy(true);
    await changeSquads(`/api/campaigns/${action}`, { campaignId: campaign.id });
    setBusy(false);
  }
  return <article className="squad-card">
    <h3>{campaign.title}</h3>
    <p>{campaign.projectTitle} · {campaign.recipeName}</p>
    <p><strong>{campaignStatusText[campaign.status]}</strong>{round && ` · ${round}`}</p>
    <ol className="squad-steps" aria-label="Etapas da campanha">
      {campaignSteps(campaign).map((step, index) => <li key={step.id} aria-current={index === campaign.currentStageIndex ? 'step' : undefined}>
        {step.threadId ? <>
          <button type="button" className="btn-secondary" title={splitAllowed ? 'Shift+Clique abre ao lado' : undefined} onClick={(event) => {
            const id = step.threadId;
            if (!id) return;
            if (event.shiftKey && splitAllowed) openHeroBeside(id, { squadsOpen: false, squadDraft: null });
            else store.set({ squadsOpen: false, squadDraft: null, selection: { kind: 'hero', id } });
          }}>{step.text}</button>
          {splitAllowed && <button type="button" className="btn-ghost squad-side" aria-label={`Abrir ao lado: ${step.text}`} title="Abrir ao lado (Shift+Clique)"
            onClick={() => { if (step.threadId) openHeroBeside(step.threadId, { squadsOpen: false, squadDraft: null }); }}>⊞</button>}
        </> : <span>{step.text}</span>}
      </li>)}
    </ol>
    {campaign.status === 'aguardando_aprovacao' && <SquadGate key={campaign.currentStageIndex} campaign={campaign} />}
    {campaign.status === 'pausada_erro' && <p className="mission-error">{campaign.lastError}</p>}
    <div className="chat-actions">
      {threadId && <button type="button" className="btn-secondary" onClick={() =>
        store.set({ squadsOpen: false, squadDraft: null, deliveryThreadId: threadId })}>Abrir Boletim de entrega</button>}
      {campaign.status === 'pausada_erro' && <button type="button" className="btn-secondary" disabled={busy}
        onClick={() => void send('retry')}>Tentar etapa novamente</button>}
      {isActiveCampaign(campaign) && <button type="button" className="btn-ghost" disabled={busy}
        onClick={() => setConfirm(true)}>Cancelar campanha</button>}
    </div>
    {confirm && <ConfirmDialog open title="Cancelar campanha?" text={`A campanha “${campaign.title}” deixará de avançar.`}
      confirmLabel="Cancelar campanha" onConfirm={() => void send('cancel')} onCancel={() => setConfirm(false)} />}
  </article>;
}

const modelKey = ({ provider, model }: { provider: string; model: string }) => JSON.stringify([provider, model]);

function StageOptions({ stage, models, energy, onChange }: {
  stage: SquadStageRecipe; models: ModelOption[]; energy?: EnergySnapshot; onChange: (patch: StageOverride) => void;
}) {
  const key = modelKey(stage);
  const selected = models.find(model => modelKey(model) === key);
  const warning = missionEnergyWarning(energy?.providers.find(({ provider }) => provider === stage.provider));
  return <>
    <div className="mission-model-fields">
      <label>Modelo
        <select value={key} onChange={event => {
          const model = models.find(option => modelKey(option) === event.target.value);
          onChange({ provider: model?.provider ?? '', model: model?.model ?? '', reasoning: model?.reasoning?.default ?? '' });
        }}>
          <option value={modelKey({ provider: '', model: '' })}>Padrão do projeto</option>
          {!selected && (stage.model || stage.provider) && <option value={key}>{stage.model || stage.provider}</option>}
          {models.map(model => <option key={modelKey(model)} value={modelKey(model)}>{model.label} · {model.provider}</option>)}
        </select>
      </label>
      {selected?.reasoning ? <label>Raciocínio
        <select value={stage.reasoning} onChange={event => onChange({ reasoning: event.target.value })}>
          <option value="">Padrão do modelo</option>
          {stage.reasoning && !selected.reasoning.options.some(option => option.id === stage.reasoning) && <option value={stage.reasoning}>{stage.reasoning}</option>}
          {selected.reasoning.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </label> : <label>Raciocínio <select disabled aria-description="O modelo não oferece uma configuração de raciocínio.">
        <option>{stage.reasoning || 'Padrão do modelo'}</option>
      </select></label>}
    </div>
    <label className="mission-check"><input type="checkbox" checked={stage.gateBeforeNext === 'manual'}
      onChange={event => onChange({ gateBeforeNext: event.target.checked ? 'manual' : 'auto' })} /> Portão manual antes da próxima etapa</label>
    {warning && <p className="energy-warning" role="status">{warning}</p>}
  </>;
}

export function SquadsDialog({ world }: { world: WorldState }) {
  const squadDraft = useAppSelector((state) => state.squadDraft);
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const titleId = useId();
  const [tab, setTab] = useState<'active' | 'start' | 'recipes'>(squadDraft ? 'start' : 'active');
  const [recipes, setRecipes] = useState<SquadRecipe[]>([]);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [energy, setEnergy] = useState<EnergySnapshot>();
  const [loadError, setLoadError] = useState('');
  const [load, setLoad] = useState(0);
  const [projectId, setProjectId] = useState(squadDraft?.projectId ?? '');
  const [recipeId, setRecipeId] = useState('');
  const [goal, setGoal] = useState(squadDraft?.goal ?? '');
  const [title, setTitle] = useState(squadDraft?.title ?? '');
  const [base, setBase] = useState('HEAD');
  const [overrides, setOverrides] = useState<Record<number, StageOverride>>({});
  const [editor, setEditor] = useState<SquadRecipe | null>(null);
  const [busy, setBusy] = useState(false);
  const recipe = recipes.find(item => item.id === recipeId) ?? recipes[0];
  const project = world.projects.find(item => item.id === projectId) ?? world.projects[0];
  const campaigns = newestCampaigns(world.campaigns);

  useModalDialog(dialog, close);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void refreshSquads(signal).then(data => {
      if (!signal.aborted) { setRecipes(data.recipes); setLoadError(''); }
    }).catch(error => { if (!signal.aborted) setLoadError(error instanceof Error ? error.message : 'Não foi possível carregar as receitas.'); });
    void getJson<{ favorites: ModelOption[]; all: ModelOption[] }>('/api/models', signal).then(({ favorites, all }) => {
      if (!signal.aborted) setModels([...new Map([...all, ...favorites].map(item => [modelKey(item), item])).values()]);
    }).catch(() => {});
    void getJson<EnergySnapshot>('/api/energy', signal).then(setEnergy).catch(() => {});
    return () => controller.abort();
  }, [load]);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!recipe || !project || !goal.trim() || pending.current) return;
    pending.current = true;
    setBusy(true);
    const data = await changeSquads('/api/campaigns/start', campaignStartBody(project.id, recipe, goal, title, base, overrides));
    pending.current = false;
    setBusy(false);
    if (data) {
      setRecipes(data.recipes);
      if (!isDemo()) { setGoal(''); setTitle(''); setOverrides({}); }
      setTab('active');
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor?.name.trim() || editor.stages.some(stage => !stage.name.trim()) || pending.current) return;
    pending.current = true;
    setBusy(true);
    const data = await changeSquads('/api/squads/recipes', { action: 'save', recipe: editor });
    pending.current = false;
    setBusy(false);
    if (data) { setRecipes(data.recipes); setEditor(null); }
  }

  function editStage(index: number, patch: Partial<SquadStageRecipe>) {
    setEditor(previous => previous && { ...previous, stages: previous.stages.map((stage, i) => i === index ? { ...stage, ...patch } : stage) });
  }

  return <dialog ref={dialog} className="panel squads-dialog" aria-labelledby={titleId}>
    <header className="panel-heading"><h2 id={titleId}>Esquadrões</h2>
      <button type="button" className="btn-ghost" aria-label="Fechar esquadrões" onClick={close}>×</button>
    </header>
    <nav className="chat-actions" aria-label="Seções de esquadrões">
      {([['active', `Campanhas ativas (${campaignCount(campaigns)})`], ['start', 'Nova campanha'], ['recipes', 'Receitas']] as const)
        .map(([id, label]) => <button type="button" key={id} className={id === tab ? 'btn-primary' : 'btn-secondary'}
          aria-pressed={id === tab} onClick={() => setTab(id)}>{label}</button>)}
    </nav>
    {loadError && <div role="alert"><p>{loadError}</p><button className="btn-secondary" type="button"
      onClick={() => setLoad(value => value + 1)}>Tentar carregar novamente</button></div>}
    {tab === 'active' && (campaigns.length ? campaigns.map(campaign => <CampaignCard key={campaign.id} campaign={campaign} />)
      : <p>Nenhuma campanha por enquanto.</p>)}
    {tab === 'start' && <form className="squad-form" aria-busy={busy} onSubmit={start}>
      <label>Projeto <select required value={project?.id ?? ''} onChange={event => setProjectId(event.target.value)}>
        {world.projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select></label>
      <label>Receita <select required value={recipe?.id ?? ''} onChange={event => { setRecipeId(event.target.value); setOverrides({}); }}>
        {recipes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Objetivo <textarea rows={5} required maxLength={20000} value={goal} onChange={event => setGoal(event.target.value)} /></label>
      <label>Título curto (opcional) <input maxLength={120} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label>Base do ramo isolado <input maxLength={120} value={base} onChange={event => setBase(event.target.value)} /></label>
      {recipe?.stages.map((stage, index) => <fieldset key={stage.id}><legend>{index + 1}. {stage.name}</legend>
        <StageOptions stage={{ ...stage, ...overrides[index] }} models={models} energy={energy}
          onChange={patch => setOverrides(previous => ({ ...previous, [index]: { ...previous[index], ...patch } }))} />
      </fieldset>)}
      <button type="submit" className="btn-primary" disabled={busy || !recipe || !project || !goal.trim()}>Lançar Esquadrão</button>
    </form>}
    {tab === 'recipes' && <>
      {recipes.map(item => <article key={item.id} className="squad-card">
        <h3>{item.name}</h3><p>{item.builtIn ? 'Padrão' : 'Personalizada'} · {item.description}</p>
        <div className="chat-actions">
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditor({ ...item, id: randomId(),
            name: `${item.name.slice(0, 71)} — cópia`, builtIn: false })}>Duplicar para personalizar</button>
          {!item.builtIn && <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditor(item)}>Editar receita</button>}
        </div>
      </article>)}
      {editor && <form className="squad-card squad-form" aria-label="Editor de receita" aria-busy={busy} onSubmit={save}>
        <label>Nome da receita <input required maxLength={80} value={editor.name}
          onChange={event => setEditor({ ...editor, name: event.target.value })} /></label>
        <label>Descrição <input value={editor.description} onChange={event => setEditor({ ...editor, description: event.target.value })} /></label>
        {editor.stages.map((stage, index) => <fieldset key={stage.id}><legend>Etapa {index + 1}</legend>
          <label>Nome da etapa <input required value={stage.name} onChange={event => editStage(index, { name: event.target.value })} /></label>
          <label>Instruções da etapa <textarea rows={4} value={stage.promptTemplate}
            onChange={event => editStage(index, { promptTemplate: event.target.value })} /></label>
          <StageOptions stage={stage} models={models} energy={energy} onChange={patch => editStage(index, patch)} />
        </fieldset>)}
        <div className="chat-actions"><button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditor(null)}>Fechar editor</button>
          <button className="btn-primary" type="submit" disabled={busy}>Salvar receita</button></div>
      </form>}
    </>}
    <ModalToasts host="squads" />
  </dialog>;
}
