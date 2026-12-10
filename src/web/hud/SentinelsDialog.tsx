import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { SENTINEL_PRESETS } from '../../shared/presets';
import type { ModelOption, ProjectView, SentinelConfig } from '../../shared/types';
import { getJson, isDemo, post, refreshSentinels } from '../api';
import { Markdown } from '../markdown';
import { briefingSourceLabel, missedSentinelCount, sentinelFrequency, severityLabel, weekdayLabels } from '../sentinelView';
import { store, toast, useAppSelector } from '../store';
import { ConfirmDialog } from './ConfirmDialog';
import { safeDateLabel } from './hudLogic';
import { ModalToasts } from './Toasts';
import { useModalDialog } from './useModalDialog';

type Draft = Omit<SentinelConfig, 'id' | 'lastRunAt' | 'lastThreadId' | 'lastStatus'> & { id?: string };
const draftFor = (projectId: string): Draft => ({ projectId, name: '', prompt: '', kind: 'personalizada', enabled: true,
  readOnlyGuard: true, schedule: { type: 'diario', timeOfDay: '08:00', weekdays: [] }, provider: '', model: '', reasoning: '' });
const close = () => store.set({ sentinelsOpen: false });
const modelKey = (option: { provider: string; model: string }) => JSON.stringify([option.provider, option.model]);
const dateLabel = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const statusLabel = { ...severityLabel, nunca: 'Nunca rodou', rodando: 'Rodando', falhou: 'Falhou' };

export function SentinelsDialog({ projects }: { projects: ProjectView[] }) {
  const snapshot = useAppSelector((state) => state.sentinels);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [tab, setTab] = useState<'jornal' | 'sentinelas'>('jornal');
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [remove, setRemove] = useState<SentinelConfig | null>(null);
  const missed = missedSentinelCount(snapshot);
  const model = draft && models.find(item => modelKey(item) === modelKey(draft));

  useModalDialog(dialog, close);

  useEffect(() => {
    const controller = new AbortController();
    void getJson<{ all: ModelOption[] }>('/api/models', controller.signal).then(data => setModels(data.all)).catch(() => {});
    void refreshSentinels(controller.signal).catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (tab !== 'jornal' || isDemo()) return;
    const controller = new AbortController();
    void post('/api/sentinels/mark-seen', {}).then(result => {
      if (controller.signal.aborted) return;
      if (!result.ok) { toast(result.error, 'erro'); return; }
      return refreshSentinels(controller.signal).then(() => { if (!controller.signal.aborted) setLoadError(false); });
    }).catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [tab]);

  async function reload() {
    try { await refreshSentinels(); setLoadError(false); }
    catch { setLoadError(true); }
  }

  async function change(action: string, body: unknown) {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    try {
      const result = await post(`/api/sentinels/${action}`, body);
      if (!result.ok) { toast(result.error, 'erro'); return false; }
      await reload();
      return true;
    } finally { pending.current = false; setBusy(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft && await change('save', draft)) setDraft(null);
  }

  return <dialog ref={dialog} className="panel sentinels-dialog" aria-labelledby={titleId}>
    <header className="panel-heading"><h2 id={titleId}>Sentinelas</h2>
      <button type="button" className="btn-ghost" aria-label="Fechar sentinelas" onClick={close}>×</button>
    </header>
    <nav className="chat-actions" aria-label="Seções de sentinelas">
      <button type="button" className={tab === 'jornal' ? 'btn-primary' : 'btn-secondary'} aria-pressed={tab === 'jornal'} onClick={() => setTab('jornal')}>Jornal da Manhã</button>
      <button type="button" className={tab === 'sentinelas' ? 'btn-primary' : 'btn-secondary'} aria-pressed={tab === 'sentinelas'} onClick={() => setTab('sentinelas')}>Minhas Sentinelas</button>
    </nav>
    {loadError && <div role="alert"><p>Não foi possível atualizar as sentinelas.</p>
      <button type="button" className="btn-secondary" onClick={() => void reload()}>Tentar novamente</button></div>}
    {!snapshot && !loadError && <p role="status">Carregando sentinelas…</p>}
    {tab === 'jornal' && snapshot && <>
      <p>Sentinelas, esquadrões e missões das últimas 24 horas.</p>
      {!snapshot.briefing.length && <p>Nenhuma atividade concluída nas últimas 24 horas.</p>}
      {snapshot.briefing.map(item => <article className="squad-card sentinel-briefing" key={item.id}>
        <h3>{item.title} <span className="sentinel-severity" data-severity={item.severity}>{severityLabel[item.severity]}</span></h3>
        <p>{briefingSourceLabel[item.source]} · {item.projectTitle} · <time dateTime={item.createdAt}>{safeDateLabel(item.createdAt, date => dateLabel.format(date))}</time></p>
        <Markdown text={item.summary} />
        <div className="chat-actions">
          {item.threadId && <button type="button" className="btn-secondary" onClick={() => {
            if (item.threadId) store.set({ sentinelsOpen: false, selection: { kind: 'hero', id: item.threadId } });
          }}>Abrir conversa</button>}
          <button type="button" className="btn-secondary" onClick={() => store.set({ sentinelsOpen: false,
            selection: { kind: 'mission', projectId: item.projectId, draftTitle: item.title.slice(0, 120), draftText: item.summary } })}>Virar missão</button>
        </div>
      </article>)}
    </>}
    {tab === 'sentinelas' && snapshot && <>
      <section className="squad-card"><label className="mission-check"><input type="checkbox" checked={snapshot.globalEnabled} disabled={busy}
        onChange={event => void change('toggle-global', { enabled: event.target.checked })} /> Patrulhas automáticas ligadas</label>
        <p>As sentinelas só rodam enquanto o CodeCraft estiver aberto.</p></section>
      {missed > 0 && <aside className="squad-gate"><p>O horário de algumas patrulhas passou. Elas não serão disparadas automaticamente hoje.</p>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void change('run', { missed: true })}>Rodar sentinelas atrasadas ({missed})</button></aside>}
      <div className="chat-actions">
        {SENTINEL_PRESETS.map(preset => <button type="button" className="btn-secondary" disabled={busy} key={preset.kind}
          onClick={() => setDraft({ ...draftFor(projects[0]?.id ?? ''), ...preset })}>{preset.name}</button>)}
        <button type="button" className="btn-primary" disabled={busy} onClick={() => setDraft(draftFor(projects[0]?.id ?? ''))}>Nova sentinela</button>
      </div>
      {draft && <form className="squad-card squad-form" onSubmit={save} aria-busy={busy}>
        <h3>{draft.id ? 'Editar sentinela' : 'Criar sentinela'}</h3>
        <label>Nome <input required maxLength={80} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
        <label>Projeto <select required value={draft.projectId} onChange={event => setDraft({ ...draft, projectId: event.target.value })}>
          <option value="" disabled>Escolha um projeto</option>
          {draft.projectId && !projects.some(item => item.id === draft.projectId) && <option value={draft.projectId} disabled>Projeto indisponível</option>}
          {projects.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
        </select></label>
        <label>Frequência <select value={draft.schedule.type} onChange={event => setDraft({ ...draft, schedule: event.target.value === 'diario'
          ? { type: 'diario', timeOfDay: '08:00', weekdays: [] } : { type: 'intervalo', everyHours: 24 } })}>
          <option value="diario">Diária</option><option value="intervalo">Por intervalo</option>
        </select></label>
        {draft.schedule.type === 'diario' && (() => {
          const schedule = draft.schedule;
          return <>
            <label>Horário local <input type="time" required value={schedule.timeOfDay}
              onChange={event => setDraft({ ...draft, schedule: { ...schedule, timeOfDay: event.target.value } })} /></label>
            <fieldset><legend>Dias da semana (nenhum marcado = todos)</legend><div className="chat-actions">
              {weekdayLabels.map((label, day) => <label className="mission-check" key={day}><input type="checkbox" checked={schedule.weekdays.includes(day)}
                onChange={event => setDraft({ ...draft, schedule: { ...schedule, weekdays: event.target.checked
                  ? [...schedule.weekdays, day] : schedule.weekdays.filter(value => value !== day) } })} /> {label}</label>)}
            </div></fieldset>
          </>;
        })()}
        {draft.schedule.type === 'intervalo' && <label>Intervalo em horas <input type="number" required min={1} max={168} value={draft.schedule.everyHours || ''}
          onChange={event => setDraft({ ...draft, schedule: { type: 'intervalo', everyHours: Number(event.target.value) } })} /></label>}
        <label>Modelo <select value={draft.model ? modelKey(draft) : ''} onChange={event => {
          const selected = models.find(item => modelKey(item) === event.target.value);
          setDraft({ ...draft, provider: selected?.provider ?? '', model: selected?.model ?? '', reasoning: '' });
        }}>
          <option value="">Padrão do projeto</option>
          {draft.model && !model && <option value={modelKey(draft)}>{draft.model} · {draft.provider}</option>}
          {models.map(item => <option value={modelKey(item)} key={modelKey(item)}>{item.label} · {item.provider}</option>)}
        </select></label>
        {model?.reasoning && <label>Raciocínio <select value={draft.reasoning} onChange={event => setDraft({ ...draft, reasoning: event.target.value })}>
          <option value="">Padrão do modelo</option>
          {model.reasoning.options.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>}
        <label>Instruções <textarea rows={5} required maxLength={20000} value={draft.prompt} onChange={event => setDraft({ ...draft, prompt: event.target.value })} /></label>
        <label className="mission-check"><input type="checkbox" checked={draft.readOnlyGuard} onChange={event => setDraft({ ...draft, readOnlyGuard: event.target.checked })} /> Somente leitura</label>
        {draft.readOnlyGuard
          ? <p role="note">Atenção: a trava é apenas uma instrução enviada ao agente, não um bloqueio técnico. Se o agente ignorar o pedido, ele ainda poderá editar arquivos e rodar ferramentas. Para isolamento real, use uma cópia descartável do projeto.</p>
          : <p role="note">Sem a trava, a sentinela poderá alterar arquivos do projeto. Ative “Somente leitura” para pedir ao agente que não faça alterações.</p>}
        <label className="mission-check"><input type="checkbox" checked={draft.isolatedWorktree === true}
          onChange={event => setDraft({ ...draft, isolatedWorktree: event.target.checked })} /> Rodar em pasta isolada temporária</label>
        <p role="note">A patrulha trabalha numa cópia temporária do projeto, que é descartada quando ela termina. Útil para patrulhas pesadas, que não devem mexer na pasta principal.</p>
        <div className="chat-actions"><button type="submit" className="btn-primary" disabled={busy || !projects.length}>Salvar sentinela</button>
          <button type="button" className="btn-secondary" onClick={() => setDraft(null)}>Cancelar edição</button></div>
      </form>}
      {!snapshot.sentinels.length && <p>Nenhuma sentinela cadastrada.</p>}
      {snapshot.sentinels.map(item => <article key={item.id} className="squad-card">
        <h3>{item.name}</h3>
        <p>{projects.find(project => project.id === item.projectId)?.title ?? 'Projeto indisponível'} · {sentinelFrequency(item.schedule)}</p>
        <p>Última patrulha: {statusLabel[item.lastStatus]} · Próxima: {item.nextRunLabel}</p>
        <div className="chat-actions">
          <label className="mission-check"><input type="checkbox" checked={item.enabled} disabled={busy}
            aria-label={`Ativar ${item.name}`} onChange={event => void change('save', { ...item, enabled: event.target.checked })} /> Ativa</label>
          <button type="button" className="btn-secondary" disabled={busy || item.lastStatus === 'rodando'} onClick={() => void change('run', { id: item.id })}>Rodar agora</button>
          {item.lastThreadId && <button type="button" className="btn-secondary" onClick={() => {
            if (item.lastThreadId) store.set({ sentinelsOpen: false, selection: { kind: 'hero', id: item.lastThreadId } });
          }}>Abrir conversa</button>}
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => setDraft(item)}>Editar</button>
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => setRemove(item)}>Excluir</button>
        </div>
      </article>)}
    </>}
    <ConfirmDialog open={remove !== null} title="Excluir sentinela" text={`Excluir ${remove?.name ?? ''}? Os resultados já publicados ficam no Jornal da Manhã.`}
      confirmLabel="Excluir" onCancel={() => setRemove(null)} onConfirm={() => {
        if (remove) void change('delete', { id: remove.id }).then(ok => { if (ok && draft?.id === remove.id) setDraft(null); });
        setRemove(null);
      }} />
    <ModalToasts host="sentinels" />
  </dialog>;
}
