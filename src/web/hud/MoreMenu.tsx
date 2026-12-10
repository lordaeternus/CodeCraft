import { useEffect, useRef, useState } from 'react';
import { nextTheme, type Theme } from '../preferences';
import { store, useAppSelector, type AppState } from '../store';
import { moreMenuAlert, notifyToggleView, soundToggleView, themeToggleView } from '../topBarView';
import { useManualPopover } from './useManualPopover';

interface MoreMenuProps {
  sentinelCount: number;
  goldToday: number;
  theme: Theme;
  muted: boolean;
  /** Os avisos do sistema dependem da API Notification; sem ela o alternador nem aparece. */
  notifySupported: boolean;
  notifyActive: boolean;
  onToggleNotify: () => void;
}

/** Botão ⋯ e o popover com o que sai da barra: Sentinelas, histórico, Workflows, Configurar e as preferências rápidas. */
export function MoreMenu(props: MoreMenuProps) {
  const [open, setOpen] = useState(false);
  const alert = moreMenuAlert(props.sentinelCount);

  // Outras camadas que abrem por atalho ou pelo próprio botão (busca, decisões, atividade, energia) fecham o menu.
  const covered = useAppSelector((state) => state.paletteOpen || state.decisionsOpen || state.feedOpen || state.energyOpen);
  useEffect(() => { if (covered) setOpen(false); }, [covered]);

  return (
    <>
      <button id="more-toggle" type="button" className="btn-secondary more-toggle" aria-label="Mais opções" aria-haspopup="true" aria-expanded={open}
        aria-controls={open ? 'more-menu' : undefined} aria-description={alert.description}
        onClick={() => {
          if (!open) store.set({ feedOpen: false, energyOpen: false });
          setOpen(!open);
        }}>
        <span aria-hidden="true">⋯</span>{alert.dot && <span className="alert-dot" aria-hidden="true" />}
      </button>
      {open && <MoreMenuPopover {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function MoreMenuPopover({ sentinelCount, goldToday, theme, muted, notifySupported, notifyActive, onToggleNotify, onClose }: MoreMenuProps & { onClose: () => void }) {
  const popover = useRef<HTMLDivElement>(null);
  const tema = themeToggleView(theme);
  const avisos = notifyToggleView(notifyActive);
  const som = soundToggleView(muted);

  useManualPopover(popover, 'more-toggle', onClose);

  function choose(patch: Partial<AppState>) {
    onClose();
    store.set({ feedOpen: false, energyOpen: false, ...patch });
  }

  return (
    <div id="more-menu" ref={popover} className="panel more-menu" popover="manual" aria-label="Mais opções">
      <button type="button" className="btn-secondary menu-item" onClick={() => choose({ sentinelsOpen: true })}>
        <span><span aria-hidden="true">🛡</span> Sentinelas &amp; Jornal da Manhã</span>
        {sentinelCount > 0 && <span className="hud-badge" aria-label={`${sentinelCount} alertas`}>{sentinelCount}</span>}
      </button>
      <button type="button" className="btn-secondary menu-item" onClick={() => choose({ feedOpen: true })}>
        <span><span aria-hidden="true">📜</span> Histórico de eventos</span>
        <small>Ouro hoje: <b>{goldToday}</b></small>
      </button>
      <button type="button" className="btn-secondary menu-item" onClick={() => choose({ workflowsOpen: true })}>
        <span><span aria-hidden="true">⚙</span> Workflows</span>
      </button>
      <button type="button" className="btn-secondary menu-item" onClick={() => choose({ selection: { kind: 'config' } })}>
        <span><span aria-hidden="true">⚙</span> Configurar</span>
      </button>
      <hr />
      <div className="menu-toggles" role="group" aria-label="Preferências rápidas">
        <button type="button" className="btn-secondary menu-item" title={tema.title} aria-label={`Tema: ${tema.current}. ${tema.title}`}
          onClick={() => store.set({ theme: nextTheme(theme) })}>
          <span><span aria-hidden="true">{tema.icon}</span> Tema</span><small>{tema.current}</small>
        </button>
        {notifySupported && <button type="button" className="btn-secondary menu-item" title={avisos.title} aria-pressed={notifyActive} onClick={onToggleNotify}>
          <span><span aria-hidden="true">{avisos.icon}</span> {avisos.label}</span><small>{notifyActive ? 'Ligados' : 'Desligados'}</small>
        </button>}
        <button type="button" className="btn-secondary menu-item" title={som.title} aria-pressed={!muted} onClick={() => store.set({ muted: !muted })}>
          <span><span aria-hidden="true">{som.icon}</span> {som.label}</span><small>{muted ? 'Desligado' : 'Ligado'}</small>
        </button>
      </div>
    </div>
  );
}
