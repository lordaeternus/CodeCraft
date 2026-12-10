import { useEffect, useRef, useState } from 'react';
import { SLOTS } from '../../shared/layout';
import type { ConfigView, FactionColor, FolderRow } from '../../shared/types';
import { getJson, HttpError, post } from '../api';
import { store, type AppState } from '../store';
import { swapSlot } from '../swapSlot';
import { ModalToasts } from './Toasts';
import { useModalDialog } from './useModalDialog';

type Preferences = Pick<AppState, 'viewMode' | 'labelMode' | 'groupTools'>;
const factionLabels: Record<FactionColor, string> = {
  Red: 'Vermelho', Purple: 'Roxo', Yellow: 'Amarelo', Black: 'Preto', Blue: 'Azul',
};

function initialSlots(view: ConfigView) {
  return { ...view.slots, ...Object.fromEntries([...view.folders, ...view.otherProjects]
    .flatMap(({ projectId, slot }) => projectId !== null && slot !== null ? [[projectId, slot]] : [])) };
}

const loadError = (cause: unknown) => cause instanceof HttpError ? cause.message : 'Não foi possível listar as pastas.';

export function ConfigDialog({ demo }: { demo: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<ConfigView | null>(null);
  const [rootFolder, setRootFolder] = useState('');
  const [obsidianVaultPath, setObsidianVaultPath] = useState('');
  const [visibility, setVisibility] = useState<Map<string, boolean>>(() => new Map());
  const [slotDraft, setSlotDraft] = useState<Record<string, number> | null>(null);
  const [colorDraft, setColorDraft] = useState<ConfigView['colors'] | null>(null);
  const [preferences, setPreferences] = useState<Preferences>(() => {
    const { viewMode, labelMode, groupTools } = store.get();
    return { viewMode, labelMode, groupTools };
  });
  const [busy, setBusy] = useState(!demo);
  const [error, setError] = useState('');

  useModalDialog(dialog, () => {
    if (store.get().selection?.kind === 'config') store.set({ selection: null });
  }, { locked: () => busy && view !== null });

  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    void getJson<ConfigView>('/api/config', controller.signal).then((next) => {
      setView(next);
      setRootFolder(next.rootFolder);
      setObsidianVaultPath(next.obsidianVaultPath);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(loadError(cause));
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [demo]);

  const rows = view ? [...view.folders, ...view.otherProjects] : [];
  const isVisible = (row: FolderRow) => (row.projectId !== null ? visibility.get(row.projectId) : undefined) ?? row.visible;
  const visibleIds = rows.flatMap(row => row.projectId !== null && isVisible(row) ? [row.projectId] : []);
  const slots = slotDraft ?? (view ? initialSlots(view) : {});
  const colors = colorDraft ?? view?.colors ?? {};

  async function update(action: 'list' | 'save' | 'add', folder?: string) {
    if (busy) return;
    if (demo) {
      if (action === 'save') {
        store.set(preferences);
        dialog.current?.close();
      }
      return;
    }
    setBusy(true);
    setError('');
    try {
      const hidden = [...new Set(rows.flatMap(row => row.projectId !== null && !isVisible(row) ? [row.projectId] : []))];
      const result = action === 'add'
        ? await post('/api/projects/add', { path: folder })
        : await post('/api/config', { rootFolder, obsidianVaultPath, hidden, slots: slotDraft ?? undefined, colors: colorDraft ?? undefined });
      if (!dialog.current?.open) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (action === 'save') {
        store.set(preferences);
        dialog.current.close();
        return;
      }
      let next = await getJson<ConfigView>('/api/config');
      if (action === 'add') {
        // The server refreshes its project list every three seconds.
        for (let attempt = 0; attempt < 4 && next.folders.some(row => row.path === folder && row.projectId === null); attempt++) {
          await new Promise(resolve => window.setTimeout(resolve, 1000));
          if (!dialog.current?.open) return;
          next = await getJson<ConfigView>('/api/config');
        }
      } else {
        setRootFolder(next.rootFolder);
        setObsidianVaultPath(next.obsidianVaultPath);
        setVisibility(new Map());
        setSlotDraft(null);
        setColorDraft(null);
      }
      setView(next);
    } catch (cause) {
      setError(loadError(cause));
    } finally {
      setBusy(false);
    }
  }

  function folderList(rows: FolderRow[], empty: string) {
    if (rows.length === 0) return <p>{empty}</p>;
    return (
      <ul className="config-folders">
        {rows.map((row) => {
          const { projectId, name, path } = row;
          return (
            <li key={projectId ?? path} className="config-row">
              <span>{name}</span>
              {projectId !== null ? (
                <label>
                  <input type="checkbox" checked={isVisible(row)} disabled={busy}
                    aria-label={`Mostrar no mapa: ${name}`} onChange={(event) => {
                      const { checked } = event.target;
                      if (checked && Object.hasOwn(slots, projectId) && visibleIds.some(id => slots[id] === slots[projectId])) {
                        setSlotDraft(swapSlot(slots, visibleIds, projectId, null));
                      }
                      setVisibility(previous => new Map(previous).set(projectId, checked));
                    }} />
                  Mostrar no mapa
                </label>
              ) : (
                <button type="button" className="secondary" disabled={busy || rootFolder !== view?.rootFolder}
                  aria-label={`Adicionar ao T3 Code: ${name}`} onClick={() => void update('add', path)}>
                  Adicionar ao T3 Code
                </button>
              )}
              {projectId !== null && isVisible(row) && (
                <div className="config-project-options">
                  <label>
                    Vaga no mapa
                    <select aria-label={`Vaga no mapa: ${name}`} disabled={busy}
                      value={Object.hasOwn(slots, projectId) ? slots[projectId] : ''}
                      onChange={({ target: { value } }) => setSlotDraft(swapSlot(slots, visibleIds, projectId, value === '' ? null : Number(value)))}>
                      <option value="">Auto</option>
                      {SLOTS.map((_, slot) => <option key={slot} value={slot}>Vaga {slot + 1}</option>)}
                    </select>
                  </label>
                  <div className="config-colors" role="group" aria-label={`Cor da facção: ${name}`}>
                    {(Object.keys(factionLabels) as FactionColor[]).map(color => (
                      <button key={color} type="button" className="secondary" disabled={busy}
                        title={factionLabels[color]} aria-label={factionLabels[color]} aria-pressed={colors[projectId] === color}
                        onClick={() => setColorDraft({ ...colors, [projectId]: color })}>
                        <span className="faction-dot" data-faction={color} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <dialog ref={dialog} className="panel config-dialog" aria-labelledby="config-title">
      <h1 id="config-title">Configurar o CodeCraft</h1>
      <div className="config-content">
        <div>
          <label htmlFor="config-root">Pasta dos projetos</label>
          <div className="config-root">
            <input id="config-root" type="text" value={rootFolder} disabled={demo || busy}
              aria-describedby="config-list-help" onChange={(event) => setRootFolder(event.target.value)} />
            <button type="button" className="secondary" disabled={demo || busy || !view}
              onClick={() => void update('list')}>Listar</button>
          </div>
          <small id="config-list-help">Listar salva a pasta e as escolhas atuais antes de atualizar a lista.</small>
        </div>
        <section className="config-connector" aria-labelledby="config-connector-title">
          <h2 id="config-connector-title">Conector opcional: Obsidian</h2>
          <p>O CodeCraft já lê os documentos do próprio repositório. Se você usa um cofre Obsidian, a memória do projeto aparece como sub-aba em “Docs &amp; Tarefas”.</p>
          <label htmlFor="config-obsidian">Pasta do cofre Obsidian</label>
          <div className="config-root config-obsidian">
            <input id="config-obsidian" type="text" value={obsidianVaultPath} disabled={demo || busy || !view}
              placeholder={'Ex.: C:\\Users\\Example\\Documents\\Obsidian Vault'} aria-describedby="config-obsidian-help"
              onChange={(event) => setObsidianVaultPath(event.target.value)} />
          </div>
          <small id="config-obsidian-help">Deixe em branco para desligar a integração com o Obsidian.</small>
        </section>
        {demo && <p>Os projetos não podem ser alterados no modo demonstração.</p>}
        {busy && <p role="status">{view ? 'Atualizando…' : 'Carregando…'}</p>}
        {error && <p className="mission-error" role="alert">{error}</p>}
        {view && (
          <>
            <section>
              <h2>Pastas em {view.rootFolder || '—'}</h2>
              {folderList(view.folders, 'Nenhuma subpasta encontrada.')}
            </section>
            <section>
              <h2>Outros projetos do T3 Code</h2>
              {folderList(view.otherProjects, 'Nenhum outro projeto.')}
            </section>
          </>
        )}
        {view && <p>O mapa tem 13 lugares. Se houver mais projetos marcados do que lugares, os com menos missões ficam de fora.</p>}
        <section className="config-preferences">
          <h2>Preferências da interface</h2>
          <label>
            Visão inicial
            <select disabled={busy} value={preferences.viewMode === 'board' ? 'board' : 'map'} onChange={({ target }) =>
              setPreferences({ ...preferences, viewMode: target.value === 'board' ? 'board' : 'map' })}>
              <option value="map">Mapa 2D</option>
              <option value="board">Quadro de Missões</option>
            </select>
          </label>
          <label>
            Densidade dos rótulos
            <select disabled={busy} value={preferences.labelMode} onChange={({ target: { value } }) =>
              setPreferences({ ...preferences, labelMode: value === 'compact' || value === 'active' ? value : 'full' })}>
              <option value="full">Completo</option>
              <option value="compact">Compacto</option>
              <option value="active">Só ativos</option>
            </select>
          </label>
          <label>
            Agrupar ações técnicas na conversa
            <select disabled={busy} value={preferences.groupTools ? 'yes' : 'no'} onChange={({ target }) =>
              setPreferences({ ...preferences, groupTools: target.value === 'yes' })}>
              <option value="yes">Sim</option>
              <option value="no">Não</option>
            </select>
          </label>
        </section>
        <footer>
          <div className="mission-actions">
            <button type="button" className="secondary" disabled={busy && view !== null}
              onClick={() => dialog.current?.close()}>Cancelar</button>
            <button type="button" disabled={busy || (!demo && !view)} onClick={() => void update('save')}>Salvar</button>
          </div>
        </footer>
      </div>
      <ModalToasts host="config" />
    </dialog>
  );
}
