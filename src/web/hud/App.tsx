import { useEffect } from 'react';
import { refreshRepoHealth, refreshSentinels } from '../api';
import { isDecisionTextInput } from '../decisionQueue';
import { store, useAppState } from '../store';
import { ActivityFeed } from './ActivityFeed';
import { EnergyPopover } from './EnergyPopover';
import { ErrorBoundary } from './ErrorBoundary';
import { ArenaView } from './ArenaView';
import { BoardView } from './BoardView';
import { ChatPanel } from './ChatPanel';
import { CommandPalette } from './CommandPalette';
import { ConfigDialog } from './ConfigDialog';
import { DecisionQueueDialog } from './DecisionQueueDialog';
import { SentinelsDialog } from './SentinelsDialog';
import { SquadsDialog } from './SquadsDialog';
import { DeliveryPanel } from './DeliveryPanel';
import { HeroDock } from './HeroDock';
import { MapControls } from './MapControls';
import { HeroTooltip } from './HeroTooltip';
import { MissionDialog } from './MissionDialog';
import { ProjectPanel } from './ProjectPanel';
import { RunnerDrawer } from './RunnerDrawer';
import { Toasts } from './Toasts';
import { TopBar } from './TopBar';
import { WorkflowsDialog } from './WorkflowsDialog';
import { toastHost } from './hudLogic';
import { toggleView } from './navigation';
import { useSplitAllowed } from './useSplitAllowed';

export function App({ demo }: { demo: boolean }) {
  const { world, selection, connected, muted, theme, notify, hoveredHero, viewMode, labelMode, dockCollapsed, paletteOpen, feedOpen, energyOpen, workflowsOpen, decisionsOpen, squadsOpen, sentinelsOpen, sentinels, deliveryThreadId, events, splitThreadId, runnerOpen } = useAppState();
  const hovered = viewMode === 'map' && hoveredHero && world.heroes.find(({ id }) => id === hoveredHero.hero.id);
  const project = selection?.kind === 'project' ? world.projects.find(({ id }) => id === selection.id) : undefined;
  const hero = selection?.kind === 'hero' ? world.allHeroes.find(({ id }) => id === selection.id) : undefined;
  const thread = selection?.kind === 'hero' && !hero
    ? world.projects.flatMap(({ threads }) => threads).find(({ id }) => id === selection.id)
    : undefined;

  // A conversa fixada ao lado carrega por /api/thread como o painel principal (mesmo fora da lista recente do mundo);
  // se ela sumir, o próprio painel avisa "Conversa não encontrada." e fecha pelo ×.
  // O lado só aparece com a janela larga; em telas estreitas a conversa fixada espera escondida.
  const splitAllowed = useSplitAllowed();
  const splitOpen = splitThreadId !== null && splitAllowed;
  const splitHero = splitOpen ? world.allHeroes.find(({ id }) => id === splitThreadId) : undefined;
  const splitThread = splitOpen && !splitHero
    ? world.projects.flatMap(({ threads }) => threads).find(({ id }) => id === splitThreadId) : undefined;

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      // O navegador fecha só a camada superior. Segurar Esc não deve fechar as demais.
      if (event.repeat) { event.preventDefault(); return; }
      if (document.querySelector('dialog[open]')) return;
      // Os popovers manuais (Atividade e Energia) fecham o próprio Esc; aqui só sobra o painel lateral.
      // No Split View o Esc fecha apenas o painel principal; o painel do lado fecha pelo seu ×.
      const { selection } = store.get();
      if (document.querySelector(':popover-open')) return;
      if (selection?.kind === 'project' || selection?.kind === 'hero') {
        event.preventDefault();
        store.set({ selection: null });
      }
    };
    const onShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.shiftKey || event.isComposing) return;
      // Alt+V (em qualquer lugar) ou V (fora de campos de texto) alterna Mapa/Quadro/Arena. Tab continua navegando normalmente.
      if (event.code === 'KeyV' && !event.ctrlKey && !event.metaKey) {
        if (document.querySelector('dialog[open], :popover-open')) return;
        if (!event.altKey && isDecisionTextInput(event.target)) return;
        event.preventDefault();
        if (!event.repeat) toggleView();
        return;
      }
      if (event.altKey) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        if (document.querySelector('dialog[open]:not(.command-palette)')) return;
        event.preventDefault();
        if (!event.repeat) store.set({ paletteOpen: !store.get().paletteOpen, feedOpen: false, energyOpen: false });
        return;
      }
      if (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'd' && !isDecisionTextInput(event.target)) {
        event.preventDefault();
        if (!event.repeat && !document.querySelector('dialog[open]:not(.decision-dialog)')) {
          store.set({ decisionsOpen: !store.get().decisionsOpen, feedOpen: false, energyOpen: false });
        }
        return;
      }
    };
    window.addEventListener('keydown', onEscape);
    window.addEventListener('keydown', onShortcut);
    return () => {
      window.removeEventListener('keydown', onEscape);
      window.removeEventListener('keydown', onShortcut);
    };
  }, []);

  // Projeto removido enquanto o painel estava aberto: some junto, em vez de ficar uma seleção fantasma.
  const projectMissing = selection?.kind === 'project' && !project && world.t3.status === 'ok';
  useEffect(() => {
    if (projectMissing) store.set({ selection: null });
  }, [projectMissing]);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => void refreshSentinels(controller.signal).catch(() => {});
    refresh();
    if (demo) return () => controller.abort();
    const timer = window.setInterval(refresh, 30_000);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, [demo]);

  // Raio-X Git dos prédios: o servidor guarda 10 s em cache, então 20 s aqui nunca martela o git; aba escondida não consulta.
  useEffect(() => {
    const controller = new AbortController();
    const load = () => void refreshRepoHealth(controller.signal).catch(() => {});
    // No demo não há polling: carrega uma vez mesmo com a aba em segundo plano.
    if (demo) {
      load();
      return () => controller.abort();
    }
    const refresh = () => {
      if (!document.hidden) load();
    };
    refresh();
    const timer = window.setInterval(refresh, 20_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      controller.abort();
    };
  }, [demo]);

  return (
    <>
      <TopBar world={world} connected={connected} muted={muted} theme={theme} notify={notify} viewMode={viewMode} energyOpen={energyOpen} sentinels={sentinels} />
      {viewMode === 'board' && <ErrorBoundary name="Quadro"><BoardView world={world} /></ErrorBoundary>}
      {viewMode === 'arena' && <ErrorBoundary name="Arena" onReset={() => store.set({ viewMode: 'map' })}><ArenaView world={world} /></ErrorBoundary>}
      {feedOpen && <ActivityFeed events={events} world={world} />}
      {energyOpen && <EnergyPopover />}
      {paletteOpen && <CommandPalette world={world} muted={muted} />}
      {viewMode === 'map' && <div className="map-hud">
        <MapControls labelMode={labelMode} />
        <HeroDock world={world} selection={selection} dockCollapsed={dockCollapsed} />
      </div>}
      {(project || selection?.kind === 'hero' || splitOpen) && <div className="side-panels-dock" data-split={splitOpen || undefined}>
        {project && <ProjectPanel key={project.id} project={project} />}
        {selection?.kind === 'hero' && (
          <ErrorBoundary key={selection.id} name="Conversa" onReset={() => store.set({ selection: null })}>
            <ChatPanel id={selection.id} hero={hero} thread={thread} />
          </ErrorBoundary>
        )}
        {splitOpen && splitThreadId && (
          <ErrorBoundary key={`split-${splitThreadId}`} name="Conversa ao lado" onReset={() => store.set({ splitThreadId: null })}>
            <ChatPanel id={splitThreadId} hero={splitHero} thread={splitThread} slot="secondary" />
          </ErrorBoundary>
        )}
      </div>}
      {selection?.kind === 'mission' && <MissionDialog projectId={selection.projectId} projects={world.projects} demo={demo}
        draftTitle={selection.draftTitle} draftText={selection.draftText} />}
      {selection?.kind === 'config' && <ConfigDialog demo={demo} />}
      {workflowsOpen && <WorkflowsDialog />}
      {deliveryThreadId && <ErrorBoundary key={deliveryThreadId} name="Entrega" onReset={() => store.set({ deliveryThreadId: null })}>
        <DeliveryPanel threadId={deliveryThreadId} onClose={() => store.set({ deliveryThreadId: null })} />
      </ErrorBoundary>}
      {hovered && hoveredHero && <HeroTooltip key={hovered.id} hover={{ ...hoveredHero, hero: hovered }}
        project={world.projects.find(({ id }) => id === hovered.projectId)?.title ?? ''} />}
      {runnerOpen && <ErrorBoundary name="Console" onReset={() => store.set({ runnerOpen: false })}><RunnerDrawer /></ErrorBoundary>}
      {squadsOpen && <SquadsDialog world={world} />}
      {sentinelsOpen && <SentinelsDialog projects={world.projects} />}
      {decisionsOpen && <DecisionQueueDialog world={world} />}
      {toastHost({ decisionsOpen, deliveryThreadId, sentinelsOpen, squadsOpen, workflowsOpen, selection }) === 'app' && <Toasts />}
    </>
  );
}
