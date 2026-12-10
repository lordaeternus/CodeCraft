import { useEffect, useRef, useState } from 'react';
import type { EnergySnapshot } from '../../shared/types';
import { getJson } from '../api';
import { energyMeterLevel, energyResetText, energyStatusLabel } from '../energyView';
import { store } from '../store';
import { useManualPopover } from './useManualPopover';

export function EnergyPopover() {
  const popover = useRef<HTMLElement>(null);
  const [snapshot, setSnapshot] = useState<EnergySnapshot>();
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const close = () => store.set({ energyOpen: false });

  useManualPopover(popover, 'energy-toggle', close);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading) return;
      loading = true;
      setBusy(true);
      try {
        const energy = await getJson<EnergySnapshot>('/api/energy', controller.signal);
        if (controller.signal.aborted) return;
        setSnapshot(energy);
        setNow(Date.now());
        setError(false);
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        loading = false;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    void load();
    const timer = window.setInterval(load, 30_000);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, [refresh]);

  const alternative = snapshot?.recommendedAlternative;
  return <aside id="energy-popover" className="panel energy-popover" ref={popover} popover="manual" aria-label="Energia dos provedores">
    <header className="panel-heading">
      <h2>Energia dos provedores</h2>
      <div className="energy-actions">
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => setRefresh(value => value + 1)}>Atualizar</button>
        <button type="button" className="btn-ghost" aria-label="Fechar energia" onClick={close}>×</button>
      </div>
    </header>
    {error && <p role="status">Não foi possível atualizar a energia dos provedores.</p>}
    {!snapshot && !error && <p role="status">Carregando energia…</p>}
    {snapshot && snapshot.providers.length === 0 && <p>Nenhum provedor disponível.</p>}
    {snapshot?.providers.map(provider => <section className="energy-card" key={provider.provider}>
      <div className="energy-card-heading">
        <h3>{provider.displayName}</h3>
        <span className="energy-status" data-status={provider.status}>{energyStatusLabel(provider.status)}</span>
        <small>{provider.activeThreads} em campo</small>
      </div>
      {provider.windows.map(window => {
        const reset = energyResetText(window.resetsAt, now);
        return <div className="energy-window" key={window.id}>
          <div className="energy-window-label"><span>{window.label}</span><strong>{window.usedPercent}%</strong></div>
          <div className="energy-meter" role="meter" aria-label={`${provider.displayName} · ${window.label}`}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={window.usedPercent} data-level={energyMeterLevel(window.usedPercent)}>
            <span style={{ width: `${window.usedPercent}%` }} />
          </div>
          {reset && <small>{reset}</small>}
        </div>;
      })}
      {provider.resetCredits > 0 && <small>Créditos de recarga disponíveis: {provider.resetCredits}</small>}
      {!provider.hasMeter && <p>{provider.note}</p>}
    </section>)}
    {alternative && <p className="energy-tip"><strong>Alternativa: {alternative.displayName}</strong> · {alternative.reason}</p>}
  </aside>;
}
