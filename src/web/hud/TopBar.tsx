import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { EnergySnapshot } from '../../shared/types';
import { getJson } from '../api';
import { buildDecisionQueue } from '../decisionQueue';
import { energyAlertLevel } from '../energyView';
import { cameraBus } from '../game/cameraBus';
import { activeArenaCount } from '../arenaView';
import { sentinelBadgeCount } from '../sentinelView';
import { campaignCount } from '../squadView';
import { toggleRunner, useRunnerSelector } from '../runnerStore';
import { runnerPillState } from '../runnerView';
import { isNotifyActive } from '../notify';
import { store, toast, useAppSelector, type AppState } from '../store';
import { decisionsLabel, inFieldLabel } from '../topBarView';
import { nextHero } from './hudLogic';
import { MoreMenu } from './MoreMenu';

const energyAlertDescriptions = { none: undefined, amber: 'Uso alto em um provedor', red: 'Limite atingido em um provedor' };

type TopBarProps = Pick<AppState, 'world' | 'connected' | 'muted' | 'theme' | 'notify' | 'viewMode' | 'energyOpen' | 'sentinels'>;

/** Pílula ▶ Console (N): verde pulsante com script rodando, vermelha quando um falhou há pouco; abre e fecha o console da Forja. */
function ConsolePill() {
  const processes = useRunnerSelector(state => state.processes);
  const open = useAppSelector(state => state.runnerOpen);
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const pill = runnerPillState(Object.values(processes), Date.now());
  // "Falhou há pouco" expira sozinho: enquanto houver uma falha recente, a pílula confere de novo a cada 30 s.
  useEffect(() => {
    if (pill.failedRecently === 0) return;
    const timer = window.setInterval(refresh, 30_000);
    return () => window.clearInterval(timer);
  }, [pill.failedRecently]);
  return (
    <button type="button" className={pill.tone === 'failed' ? 'console-pill' : 'btn-secondary console-pill'} data-tone={pill.tone} aria-pressed={open}
      aria-description={pill.description} title={pill.description} onClick={toggleRunner}>
      {pill.tone === 'running' && <span className="runner-dot" data-pulse={pill.tone === 'running' || undefined} aria-hidden="true" />}
      <span className="label-full">{pill.tone === 'failed' && <span aria-hidden="true">✗ </span>}{pill.label.full}</span><span className="label-short" aria-hidden="true">{pill.label.short}</span>
    </button>
  );
}

export function TopBar({ world, connected, muted, theme, notify, viewMode, energyOpen, sentinels }: TopBarProps) {
  const { goldToday, running, needsYou } = world.stats;
  const header = useRef<HTMLElement>(null);
  const last = useRef<string | undefined>(undefined);
  const activeCount = running + needsYou;
  const arenaCount = activeArenaCount(world.arenas);
  const decisionCount = buildDecisionQueue(world).length;
  const inField = inFieldLabel(running);
  const decisions = decisionsLabel(decisionCount);
  const sentinelCount = sentinelBadgeCount(sentinels);
  const notifyActive = 'Notification' in window && isNotifyActive(notify, Notification.permission);

  const [energyAlert, setEnergyAlert] = useState<ReturnType<typeof energyAlertLevel>>('none');
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => void getJson<EnergySnapshot>('/api/energy', controller.signal).then(({ providers }) => {
      if (!controller.signal.aborted) setEnergyAlert(energyAlertLevel(providers));
    }).catch(() => {});
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, []);

  useLayoutEffect(() => {
    const node = header.current!;
    const style = document.documentElement.style;
    const resize = () => style.setProperty('--header-offset', `${node.getBoundingClientRect().height}px`);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => { observer.disconnect(); style.removeProperty('--header-offset'); };
  }, []);

  /** Pula para a próxima missão em campo; se nenhuma estiver no mapa, mostra o Quadro. */
  function jump() {
    const hero = nextHero(world.heroes, 'trabalhando', last.current);
    if (!hero) {
      if (running) store.set({ viewMode: 'board' });
      return;
    }
    last.current = hero.id;
    store.set({ viewMode: 'map', selection: null });
    cameraBus.focusHero(hero.id);
  }

  async function toggleNotify() {
    if (notifyActive) { store.set({ notify: false }); return; }
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (permission !== 'granted') {
      toast('O navegador bloqueou os avisos. Libere "Notificações" nas permissões desta página.', 'erro');
      return;
    }
    store.set({ notify: true });
    toast('Avisos ligados: você será avisado quando uma missão precisar de você.');
  }

  return (
    <header ref={header} className="hud-header">
      <div className="top-bar">
        <div className="top-bar-brand">
          <h1 className="brand-logo"><img src="/assets/brand/codecraft-logo.svg" alt="CodeCraft" width="155" height="45" /></h1>
          <div className="view-switch" role="group" aria-label="Visualização">
            <button type="button" aria-pressed={viewMode === 'map'} aria-keyshortcuts="V" onClick={() => store.set({ viewMode: 'map' })}>Mapa</button>
            <button type="button" aria-pressed={viewMode === 'board'} aria-keyshortcuts="V" onClick={() => store.set({ viewMode: 'board' })}>
              Quadro <span className="hud-badge" aria-label={`${activeCount} missões ativas`}>{activeCount}</span>
            </button>
            <button type="button" aria-pressed={viewMode === 'arena'} aria-keyshortcuts="V" onClick={() => store.set({ viewMode: 'arena' })}>
              Arena{arenaCount > 0 && <> <span className="hud-badge" aria-label={`${arenaCount} ${arenaCount === 1 ? 'duelo ativo' : 'duelos ativos'}`}>{arenaCount}</span></>}
            </button>
          </div>
        </div>
        <div className="top-bar-pulse" role="group" aria-label="Pulso das missões">
          <button type="button" className="btn-secondary" disabled={!running} onClick={jump}>
            <span aria-hidden="true">⚔️</span> <span className="label-full">{inField.full}</span><span className="label-short" aria-hidden="true">{inField.short}</span>
          </button>
          <button type="button" className={decisionCount > 0 ? 'btn-primary needs-you' : 'btn-secondary'} aria-haspopup="dialog"
            aria-keyshortcuts="Control+D" onClick={() => store.set({ decisionsOpen: true, feedOpen: false, energyOpen: false })}>
            <span aria-hidden="true">🎯</span> <span className="label-full">{decisions.full}</span><span className="label-short" aria-hidden="true">{decisions.short}</span>
          </button>
          <ConsolePill />
        </div>
        <div className="top-bar-actions">
          <button type="button" className="btn-secondary" aria-haspopup="dialog"
            onClick={() => store.set({ squadsOpen: true, squadDraft: null, feedOpen: false, energyOpen: false })}>
            <span aria-hidden="true">⚔️</span> <span className="label-full">Esquadrões</span> <span className="hud-badge">{campaignCount(world.campaigns)}</span>
          </button>
          <button id="energy-toggle" type="button" className="btn-secondary" aria-expanded={energyOpen} aria-controls={energyOpen ? 'energy-popover' : undefined}
            aria-description={energyAlertDescriptions[energyAlert]}
            onClick={() => store.set({ energyOpen: !energyOpen, feedOpen: false })}>
            <span aria-hidden="true">⚡</span> <span className="label-full">Energia</span>{energyAlert !== 'none' && <span className="energy-dot" data-level={energyAlert} aria-hidden="true" />}
          </button>
          <button type="button" className="btn-ghost" aria-label="Buscar" title="Buscar (Ctrl+K)" aria-keyshortcuts="Control+K Meta+K" onClick={() => store.set({ paletteOpen: true, feedOpen: false, energyOpen: false })}>
            <svg aria-hidden="true" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="6.8" cy="6.8" r="4.2" /><path d="m10 10 4 4" /></svg> <kbd>Ctrl+K</kbd>
          </button>
          <button type="button" className="btn-primary" aria-label="Nova missão" onClick={() => store.set({ selection: { kind: 'mission', projectId: null } })}>+ <span className="label-full" aria-hidden="true">Nova missão</span></button>
          <MoreMenu sentinelCount={sentinelCount} goldToday={goldToday} theme={theme} muted={muted} notifySupported={'Notification' in window}
            notifyActive={notifyActive} onToggleNotify={() => void toggleNotify()} />
        </div>
      </div>
      {world.t3.status !== 'ok' && <div className="hud-banner" role="status"><span aria-hidden="true">⚠ </span>{world.t3.message}</div>}
      {!connected && <div className="hud-banner" role="status"><span aria-hidden="true">⚠ </span>Sem conexão com o CodeCraft. Tentando de novo…</div>}
    </header>
  );
}
