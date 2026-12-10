import { useEffect, useRef, useState } from 'react';
import type { ArenaMatch, WorldState } from '../../shared/types';
import { cancelArenaDuel, pickArenaWinner, refreshArenas } from '../api';
import {
  arenaProgressText, arenaStatusLabels, canCancelArena, cleanupLine, competitorStatusLabels, isActiveArena, sortArenas, winnerOptions, winnerRequest,
  WINNER_BUTTON_LABEL, type ArenaSlot, type WinnerOptionId,
} from '../arenaView';
import { Markdown } from '../markdown';
import { store, useAppSelector } from '../store';
import { ArenaCompare } from './ArenaCompare';
import { ArenaNewDuelDialog } from './ArenaNewDuelDialog';
import { ConfirmDialog } from './ConfirmDialog';

type Load = { state: 'loading' } | { state: 'ready' } | { state: 'error'; message: string };
interface Outcome {
  arenaId: string;
  tone: 'ok' | 'erro';
  title: string;
  lines: string[];
  conflicts: string[];
}

function ArenaListItem({ arena, selected, onSelect }: { arena: ArenaMatch; selected: boolean; onSelect: () => void }) {
  return <li>
    <button type="button" className="arena-item" aria-current={selected ? 'true' : undefined} data-active={isActiveArena(arena) || undefined} onClick={onSelect}>
      <span className="arena-item-title">{arena.title}</span>
      <span className="arena-item-meta">{arena.projectTitle} · <span className="arena-status" data-status={arena.status}>{arenaStatusLabels[arena.status]}</span></span>
      <span className="arena-item-meta">{arena.status === 'rodando' ? arenaProgressText(arena) : `Base ${arena.baseRef}`}</span>
      <span className="arena-item-slots">{arena.competitors.map(({ slot, label, status }) => <span key={slot} className="arena-chip" data-status={status}
        title={`${label} · ${competitorStatusLabels[status]}`}>{slot}{arena.winnerSlot === slot && ' 🏆'}</span>)}</span>
    </button>
  </li>;
}

/** Visão principal `Arena`: lista de duelos A/B à esquerda e, à direita, o comparador do duelo escolhido. */
export function ArenaView({ world }: { world: WorldState }) {
  const arenas = sortArenas(world.arenas);
  const hasData = world.arenas !== undefined;
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const arenaDraft = useAppSelector(state => state.arenaDraft ?? null);
  const [newOpen, setNewOpen] = useState(() => arenaDraft !== null);
  const [picking, setPicking] = useState<ArenaSlot | null>(null);
  const [optionId, setOptionId] = useState<WinnerOptionId>('squash');
  const [cancelling, setCancelling] = useState(false);
  const [cleanupWorktrees, setCleanupWorktrees] = useState(false);
  const [busy, setBusy] = useState<'pick' | 'cancel' | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const pending = useRef(false);
  const arena = arenas.find(({ id }) => id === selectedId) ?? arenas[0];
  const pickedCompetitor = arena?.competitors.find(({ slot }) => slot === picking);
  const losers = arena ? arena.competitors.length - 1 : 1;

  // Um rascunho novo (vindo de uma tarefa) abre o diálogo mesmo com a Arena já aberta.
  useEffect(() => { if (arenaDraft) setNewOpen(true); }, [arenaDraft]);

  function closeNewDuel() {
    setNewOpen(false);
    store.set({ arenaDraft: null });
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ state: 'loading' });
    void refreshArenas(controller.signal).then(() => {
      if (!controller.signal.aborted) setLoad({ state: 'ready' });
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setLoad({ state: 'error', message: cause instanceof Error ? cause.message : 'Não foi possível carregar os duelos.' });
    });
    return () => controller.abort();
  }, [attempt]);

  function select(id: string) {
    setSelectedId(id);
    setOutcome(null);
  }

  async function pickWinner() {
    if (!arena || !picking || pending.current) return;
    const slot = picking;
    pending.current = true;
    setPicking(null);
    setBusy('pick');
    setOutcome(null);
    const reply = await pickArenaWinner(winnerRequest(arena.id, slot, optionId));
    pending.current = false;
    setBusy(null);
    if (reply.ok) {
      const { message, warning, cleanup } = reply.data;
      setOutcome({ arenaId: arena.id, tone: 'ok', title: `Competidor ${slot} eleito.`, conflicts: [],
        lines: [message, ...(warning ? [`⚠ ${warning}`] : []), ...(cleanup ?? []).map(cleanupLine)] });
    } else {
      setOutcome({ arenaId: arena.id, tone: 'erro', title: 'Não foi possível eleger o vencedor. O duelo continua aberto.', lines: [reply.error], conflicts: reply.conflicts });
    }
    void refreshArenas().catch(() => {});
  }

  async function cancelDuel() {
    if (!arena || pending.current) return;
    const id = arena.id;
    pending.current = true;
    setCancelling(false);
    setBusy('cancel');
    setOutcome(null);
    const reply = await cancelArenaDuel(id, cleanupWorktrees);
    pending.current = false;
    setBusy(null);
    if (reply.ok) {
      const { warnings, cleanup } = reply.data;
      setOutcome({ arenaId: id, tone: 'ok', title: 'Duelo cancelado.', conflicts: [],
        lines: [...(warnings ?? []).map(item => `⚠ ${item}`), ...(cleanup ?? []).map(cleanupLine)] });
    } else {
      setOutcome({ arenaId: id, tone: 'erro', title: 'Não foi possível cancelar o duelo.', lines: [reply.error], conflicts: [] });
    }
    void refreshArenas().catch(() => {});
  }

  const showError = load.state === 'error' && !hasData;
  const showLoading = load.state === 'loading' && !hasData;

  return <section className="arena-view" aria-labelledby="arena-title">
    <div className="arena-toolbar">
      <div className="arena-heading"><h2 id="arena-title">Arena</h2><span>{arenas.length} {arenas.length === 1 ? 'duelo' : 'duelos'}</span></div>
      <button type="button" className="btn-primary" aria-haspopup="dialog" disabled={world.projects.length === 0} onClick={() => setNewOpen(true)}>+ Novo Duelo A/B</button>
      <button type="button" className="btn-secondary" aria-keyshortcuts="V" onClick={() => store.set({ viewMode: 'map' })}>Voltar ao Mapa <kbd>V</kbd></button>
    </div>

    {showLoading && <p className="arena-state" role="status">Carregando os duelos…</p>}
    {showError && load.state === 'error' && <div className="arena-state" role="alert">
      <p className="mission-error">{load.message}</p>
      <button type="button" className="btn-secondary" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button>
    </div>}
    {!showLoading && !showError && arenas.length === 0 && <div className="arena-state arena-empty">
      <h3>Nenhum duelo por enquanto</h3>
      <p>Lance o mesmo desafio para 2 ou 3 modelos em ramos isolados, compare as entregas lado a lado e escolha o vencedor com 1 clique.</p>
      {world.projects.length > 0
        ? <button type="button" className="btn-primary" onClick={() => setNewOpen(true)}>+ Novo Duelo A/B</button>
        : <p className="arena-muted">Nenhum projeto disponível. Abra um projeto no T3 Code para começar.</p>}
    </div>}

    {arena && <div className="arena-layout">
      <nav className="arena-list" aria-label="Duelos">
        <ul>{arenas.map(item => <ArenaListItem key={item.id} arena={item} selected={item.id === arena.id} onSelect={() => select(item.id)} />)}</ul>
      </nav>
      <article className="arena-detail" aria-labelledby={`arena-detail-${arena.id}`} aria-busy={busy !== null}>
        <header className="arena-detail-head">
          <div>
            <p className="delivery-kicker">{arena.projectTitle} · base <code>{arena.baseRef}</code></p>
            <h3 id={`arena-detail-${arena.id}`}>{arena.title}</h3>
            <p><span className="arena-status" data-status={arena.status}>{arenaStatusLabels[arena.status]}</span> {arena.status === 'rodando' && <span className="arena-muted">{arenaProgressText(arena)}</span>}</p>
          </div>
          {canCancelArena(arena) && <button type="button" className="btn-ghost arena-cancel" disabled={busy !== null}
            onClick={() => { setCleanupWorktrees(false); setCancelling(true); }}>Cancelar duelo</button>}
        </header>
        <details className="hud-disclosure arena-goal">
          <summary>Objetivo do duelo</summary>
          <Markdown text={arena.goal} />
        </details>
        {busy && <p role="status">{busy === 'pick' ? 'Aplicando o vencedor e limpando os ramos…' : 'Cancelando o duelo…'}</p>}
        {outcome && outcome.arenaId === arena.id && <div className="arena-outcome" data-tone={outcome.tone} role={outcome.tone === 'erro' ? 'alert' : 'status'}>
          <p><strong>{outcome.title}</strong></p>
          {outcome.lines.length > 0 && <ul>{outcome.lines.map((line, index) => <li key={index}>{line}</li>)}</ul>}
          {outcome.conflicts.length > 0 && <><p>Arquivos em conflito:</p>
            <ul className="delivery-conflicts">{outcome.conflicts.map(path => <li key={path}><code>{path}</code></li>)}</ul></>}
        </div>}
        <ArenaCompare key={arena.id} arena={arena} locked={busy !== null} onPick={slot => { setOptionId('squash'); setPicking(slot); }} />
      </article>
    </div>}

    {newOpen && <ArenaNewDuelDialog projects={world.projects} draft={arenaDraft} onClose={closeNewDuel} onStarted={started => { select(started.id); void refreshArenas().catch(() => {}); }} />}

    <ConfirmDialog open={picking !== null} title={`${WINNER_BUTTON_LABEL}: competidor ${picking ?? ''}?`}
      text={`${pickedCompetitor ? `${pickedCompetitor.label} será o vencedor de “${arena?.title ?? ''}”. ` : ''}Escolha o que fazer com a entrega dele; ${losers > 1 ? 'os ramos dos perdedores serão apagados' : 'o ramo do perdedor será apagado'}.`}
      confirmLabel={WINNER_BUTTON_LABEL} onCancel={() => setPicking(null)} onConfirm={() => void pickWinner()}>
      <fieldset className="arena-options">
        <legend>O que fazer com o vencedor</legend>
        {winnerOptions.map(option => <label key={option.id} className="arena-option">
          <input type="radio" name="arena-winner-option" value={option.id} checked={optionId === option.id} onChange={() => setOptionId(option.id)} />
          <span><strong>{option.label(losers)}</strong><small>{option.description}</small></span>
        </label>)}
      </fieldset>
    </ConfirmDialog>

    <ConfirmDialog open={cancelling} title="Cancelar duelo?" confirmLabel="Cancelar duelo" onCancel={() => setCancelling(false)} onConfirm={() => void cancelDuel()}
      text={`Os competidores de “${arena?.title ?? ''}” deixam de trabalhar e nenhum vencedor será eleito.`}>
      <label className="arena-option">
        <input type="checkbox" checked={cleanupWorktrees} onChange={event => setCleanupWorktrees(event.target.checked)} />
        <span><strong>Apagar também os ramos e as pastas dos competidores</strong>
          <small>As alterações que não foram aplicadas ao projeto serão perdidas. Esta ação não pode ser desfeita.</small></span>
      </label>
    </ConfirmDialog>
  </section>;
}
