import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { WorldState } from '../../shared/types';
import { fetchRunnerScripts } from '../api';
import { cameraBus } from '../game/cameraBus';
import {
  activeCommand, buildCommands, createBackdropTracker, discoverScripts, moveActive, paletteResults, scriptCandidates,
  type PaletteActions, type PaletteCommand, type PaletteScripts,
} from '../paletteLogic';
import { nextTheme } from '../preferences';
import { openRunner, runScript } from '../runnerStore';
import { store, useAppSelector } from '../store';
import { nextHero } from './hudLogic';
import { pinSelectionBeside, showHeroOnMap, showProjectOnMap, toggleView } from './navigation';
import { useSplitAllowed } from './useSplitAllowed';

/** Liga cada comando da paleta ao app. A paleta fecha antes de rodar, então os painéis abertos aqui não brigam com ela. */
const paletteActions: PaletteActions = {
  newMission: () => store.set({ selection: { kind: 'mission', projectId: null } }),
  toggleView,
  goToView: mode => store.set(mode === 'arena' ? { viewMode: mode, selection: null } : { viewMode: mode }),
  nextPending() {
    const { world, selection } = store.get();
    const hero = nextHero(world.allHeroes, 'esperando_voce', selection?.kind === 'hero' ? selection.id : undefined);
    if (hero) showHeroOnMap(hero.id, true);
  },
  openConfig: () => store.set({ selection: { kind: 'config' } }),
  openWorkflows: () => store.set({ workflowsOpen: true }),
  openDecisions: () => store.set({ decisionsOpen: true, feedOpen: false, energyOpen: false }),
  openSquads: () => store.set({ squadsOpen: true, squadDraft: null, feedOpen: false, energyOpen: false }),
  openSentinels: () => store.set({ sentinelsOpen: true, feedOpen: false, energyOpen: false }),
  openEnergy: () => store.set({ energyOpen: true, feedOpen: false }),
  resetCamera() {
    store.set({ viewMode: 'map', selection: null });
    cameraBus.resetView();
  },
  toggleSound: () => store.set({ muted: !store.get().muted }),
  toggleTheme: () => store.set({ theme: nextTheme(store.get().theme) }),
  startDuel: projectId => store.set({ viewMode: 'arena', selection: null, arenaDraft: { projectId } }),
  openConsole: () => openRunner(),
  runScript: (projectId, scriptName) => { void runScript({ projectId, scriptName }); },
  splitCurrentChat: pinSelectionBeside,
  showHero: id => showHeroOnMap(id, true),
  showProject: showProjectOnMap,
};

export function CommandPalette({ world, muted }: { world: WorldState; muted: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const backdrop = useRef(createBackdropTracker());
  const id = useId();
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState('');
  const [scripts, setScripts] = useState<PaletteScripts>({ status: 'loading' });
  const theme = useAppSelector(state => state.theme);
  const viewMode = useAppSelector(state => state.viewMode);
  const selection = useAppSelector(state => state.selection);
  const splitAllowed = useSplitAllowed();
  const close = () => store.set({ paletteOpen: false });

  // Os scripts vêm da API da Forja (os mesmos do package.json que a aba Scripts do Projeto mostra), do projeto aberto ou do primeiro que declare algum.
  // Refaz a busca quando o alvo muda (mundo chegou depois da abertura, outro projeto selecionado); a busca antiga é abortada.
  const candidates = useMemo(() => scriptCandidates(world, selection), [world, selection]);
  const candidatesKey = candidates.map(({ id }) => id).join('\u0000');
  const candidatesRef = useRef(candidates);
  candidatesRef.current = candidates;
  useEffect(() => {
    const controller = new AbortController();
    setScripts({ status: 'loading' });
    void discoverScripts(candidatesRef.current, (projectId, signal) => fetchRunnerScripts(projectId, null, signal), controller.signal)
      .then(found => { if (!controller.signal.aborted) setScripts(found); });
    return () => controller.abort();
  }, [candidatesKey]);

  const commands = useMemo(() => buildCommands({ world, muted, theme, viewMode, selection, splitAllowed, scripts, actions: paletteActions }),
    [world, muted, theme, viewMode, selection, splitAllowed, scripts]);
  const { groups, flat } = useMemo(() => paletteResults(commands, query), [commands, query]);
  const active = activeCommand(flat, activeId);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    input.current?.focus();
    return () => node.close();
  }, []);

  useLayoutEffect(() => {
    const option = list.current?.querySelector('[aria-selected="true"]');
    option?.scrollIntoView({ block: 'nearest' });
  }, [active?.id]);

  function execute(command: PaletteCommand) {
    if (command.disabled) return;
    close();
    command.run();
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (active) execute(active);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = moveActive(flat, active?.id ?? '', event.key === 'ArrowDown' ? 1 : -1);
      if (next !== undefined) setActiveId(next);
    }
  }

  return <dialog className="panel command-palette" ref={dialog} aria-labelledby={`${id}-title`}
    onCancel={(event) => { event.preventDefault(); close(); }}
    onMouseDown={(event) => backdrop.current.down(event.target, event.currentTarget)}
    onMouseUp={(event) => { if (backdrop.current.up(event.target, event.currentTarget)) close(); }}>
    <div className="palette-content">
      <header className="panel-heading">
        <h2 id={`${id}-title`}>Paleta de comandos</h2>
        <button type="button" className="btn-ghost" onClick={close} aria-label="Fechar paleta"><kbd>Esc</kbd></button>
      </header>
      <input ref={input} role="combobox" aria-label="Buscar comando" aria-expanded="true"
        aria-controls={`${id}-list`} aria-activedescendant={active && `${id}-${active.id}`} autoComplete="off"
        placeholder="Busque uma ação, missão ou projeto…" value={query} onKeyDown={navigate}
        onChange={(event) => { setQuery(event.target.value); setActiveId(''); }} />
      <div className="palette-results" id={`${id}-list`} role="listbox" aria-label="Resultados da busca" ref={list}>
        {groups.map(({ group, items }) => <div key={group} role="group" aria-label={group}>
          <h3 aria-hidden="true">{group}</h3>
          {items.map((command) => <div key={command.id} id={`${id}-${command.id}`} role="option"
            aria-selected={command.id === active?.id} aria-disabled={command.disabled || undefined}
            onMouseDown={(event) => event.preventDefault()} onClick={() => execute(command)}>
            <strong>{command.title}</strong>{command.shortcut && <kbd>{command.shortcut}</kbd>}
            {command.detail && <small>{command.detail}</small>}
          </div>)}
        </div>)}
      </div>
      {flat.length === 0 && <p className="palette-empty" role="status">Nenhum resultado. Tente outro termo.</p>}
      <footer><span><kbd>↑</kbd> <kbd>↓</kbd> Navegar</span><span><kbd>Enter</kbd> Abrir</span><span><kbd>Esc</kbd> Fechar</span></footer>
    </div>
  </dialog>;
}
