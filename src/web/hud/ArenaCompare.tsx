import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ArenaCompetitor, ArenaMatch, DeliveryReportView, RunnerVerifyResult, TrustLevel } from '../../shared/types';
import { getJson } from '../api';
import {
  arenaBadge, arenaMetricRows, canPickWinner, competitorClock, competitorStatusLabels, isLiveCompetitor, pickWinnerBlockedReason, summarizeReport,
  WINNER_BUTTON_LABEL, type ArenaSlot, type CompetitorReportSummary,
} from '../arenaView';
import { deliveryTrustLabels } from '../deliveryView';
import { Markdown } from '../markdown';
import { combineVerifyWithTrust, verifyStepLabel } from '../runnerView';
import { store } from '../store';
import { DeliveryReview } from './DeliveryReview';
import { useRunnerVerify } from './useRunnerVerify';

type ReportState = { status: 'loading' } | { status: 'ready'; report: DeliveryReportView } | { status: 'error'; message: string };
type Reports = Partial<Record<ArenaSlot, ReportState>>;

/** O boletim e o diff só são buscados com o duelo aberto e para quem já tem o que mostrar. */
const hasDeliverable = (arena: ArenaMatch, competitor: ArenaCompetitor): boolean =>
  (arena.status === 'rodando' || arena.status === 'pronta_comparacao') && competitor.threadId !== null
  && (competitor.status === 'concluido' || competitor.status === 'esperando_voce' || competitor.status === 'vencedor');

function useArenaReports(arena: ArenaMatch) {
  const [reports, setReports] = useState<Reports>({});
  const [attempt, setAttempt] = useState(0);
  const signature = arena.competitors.filter(competitor => hasDeliverable(arena, competitor))
    .map(({ slot, threadId, status, completedAt }) => `${slot}|${threadId}|${status}|${completedAt}`).join(',');

  useEffect(() => {
    const controller = new AbortController();
    const targets = arena.competitors.filter(competitor => hasDeliverable(arena, competitor));
    // Mantém o boletim já carregado enquanto o novo chega, para a tela não piscar.
    setReports(current => Object.fromEntries(targets.map(({ slot }) => [slot, current[slot]?.status === 'ready' ? current[slot] : { status: 'loading' }])));
    for (const { slot, threadId } of targets) {
      void getJson<DeliveryReportView>(`/api/delivery?id=${encodeURIComponent(threadId!)}`, controller.signal).then(report => {
        if (!controller.signal.aborted) setReports(current => ({ ...current, [slot]: { status: 'ready', report } }));
      }).catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setReports(current => ({ ...current, [slot]: { status: 'error', message: cause instanceof Error ? cause.message : 'Não foi possível carregar o boletim.' } }));
        }
      });
    }
    return () => controller.abort();
  }, [arena.id, signature, attempt]);

  return { reports, retry: () => setAttempt(value => value + 1) };
}

const NARROW_QUERY = '(max-width: 900px)';
function subscribeNarrow(listener: () => void): () => void {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
/** Telas estreitas (≤ 900 px) empilham as colunas e mostram um diff por vez. */
const useNarrow = (): boolean => useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW_QUERY).matches, () => false);

/** O relógio tem estado próprio: só ele redesenha a cada segundo, nunca o app nem a tabela. */
function ElapsedClock({ competitor }: { competitor: ArenaCompetitor }) {
  const live = isLiveCompetitor(competitor);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  return <span className="arena-clock" role="timer" aria-label={`Tempo do competidor ${competitor.slot}`}>⏱ {competitorClock(competitor, now)}</span>;
}

function CompetitorHead({ arena, competitor, report, locked, onVerified, onPick }: {
  arena: ArenaMatch; competitor: ArenaCompetitor; report: ReportState | undefined; locked: boolean;
  onVerified: (slot: ArenaSlot, result: RunnerVerifyResult | null) => void; onPick: (slot: ArenaSlot) => void;
}) {
  const verify = useRunnerVerify(competitor.threadId);
  const { result } = verify;
  useEffect(() => { onVerified(competitor.slot, result); }, [competitor.slot, result]);
  const blocked = pickWinnerBlockedReason(arena, competitor);
  const trust: TrustLevel | null = report?.status === 'ready'
    ? combineVerifyWithTrust({ trust: report.report.trust, headline: report.report.trustHeadline, reasons: report.report.trustReasons }, result).trust
    : competitor.status === 'concluido' || competitor.status === 'vencedor' ? competitor.trust : null;
  const canVerify = (arena.status === 'rodando' || arena.status === 'pronta_comparacao') && competitor.worktreePath !== null
    && (competitor.status === 'concluido' || competitor.status === 'esperando_voce');
  const winner = arena.winnerSlot === competitor.slot;
  return <header className="arena-head" data-winner={winner || undefined}>
    <div className="arena-head-title">
      <span className="arena-seal" aria-hidden="true">{arenaBadge(competitor.slot)}</span>
      <h3>Competidor {competitor.slot}</h3>
      {winner && <span className="arena-winner-tag">🏆 Vencedor</span>}
    </div>
    <p className="arena-model" title={`${competitor.provider} · ${competitor.model}`}>◇ {competitor.label}</p>
    <div className="arena-head-badges">
      <span className="arena-status" data-status={competitor.status}>{competitorStatusLabels[competitor.status]}</span>
      <ElapsedClock competitor={competitor} />
      {trust && <span className="trust-badge" data-level={trust}>Semáforo: {deliveryTrustLabels[trust]}</span>}
    </div>
    {competitor.status === 'falhou' && competitor.lastError && <p className="mission-error" role="alert">{competitor.lastError}</p>}
    <div className="chat-actions">
      <button type="button" className="btn-secondary" disabled={!competitor.threadId}
        onClick={() => { if (competitor.threadId) store.set({ selection: { kind: 'hero', id: competitor.threadId } }); }}>Abrir chat</button>
      <button type="button" className="btn-secondary" disabled={!canVerify || verify.busy || locked} onClick={() => void verify.run()}>
        {verify.busy ? 'Verificando…' : '▶ Rodar verificação real'}</button>
      <button type="button" className="btn-primary" disabled={blocked !== null || locked} title={blocked ?? undefined}
        aria-describedby={blocked ? `arena-blocked-${competitor.slot}` : undefined} onClick={() => onPick(competitor.slot)}>{WINNER_BUTTON_LABEL}</button>
    </div>
    {blocked && !canPickWinner(arena, competitor) && <small id={`arena-blocked-${competitor.slot}`} className="arena-blocked">{blocked}</small>}
    {verify.steps.length > 0 && <ul className="delivery-verify-steps" aria-label={`Andamento da verificação do competidor ${competitor.slot}`}>
      {verify.steps.map(step => <li key={step.scriptName} data-status={step.status}>{verifyStepLabel(step)}</li>)}
    </ul>}
    {verify.error && <p className="mission-error" role="alert">{verify.error}</p>}
    {result && result.results.length === 0 && !verify.error && <p role="status">O projeto não tem scripts typecheck, test, build ou lint para verificar.</p>}
  </header>;
}

function SummaryCell({ competitor }: { competitor: ArenaCompetitor }) {
  const placeholder = competitor.status === 'falhou' ? (competitor.lastError || 'Este competidor falhou antes de entregar.')
    : competitor.status === 'pendente' || competitor.status === 'rodando' || competitor.status === 'esperando_voce'
      ? 'O resumo aparece quando o competidor terminar.' : 'Nenhum resumo registrado.';
  return <section className="arena-cell" aria-label={`Resumo do competidor ${competitor.slot}`}>
    <h4>Resumo final · {competitor.slot}</h4>
    {competitor.summary ? <Markdown text={competitor.summary} /> : <p className="arena-muted">{placeholder}</p>}
  </section>;
}

function DiffCell({ arena, competitor, report, inline, retry }: {
  arena: ArenaMatch; competitor: ArenaCompetitor; report: ReportState | undefined; inline: boolean; retry: () => void;
}) {
  let body;
  if (report?.status === 'ready') {
    body = <DeliveryReview files={report.report.files} diffText={report.report.diffText} diffTruncated={report.report.diffTruncated} inline={inline} />;
  } else if (report?.status === 'error') {
    body = <div role="alert"><p className="mission-error">{report.message}</p><button type="button" className="btn-secondary" onClick={retry}>Tentar novamente</button></div>;
  } else if (report?.status === 'loading') {
    body = <p role="status">Carregando o diff…</p>;
  } else if (arena.status === 'encerrada' || arena.status === 'cancelada') {
    body = <p className="arena-muted">O duelo terminou: o diff deste competidor não é mais carregado aqui.</p>;
  } else {
    body = <p className="arena-muted">{competitor.status === 'falhou' ? 'Sem diff: o competidor falhou.' : 'O diff aparece quando o competidor terminar.'}</p>;
  }
  return <section className="arena-cell arena-diff-cell" aria-label={`Diff do competidor ${competitor.slot}`}>
    <h4>Diff · {competitor.slot}</h4>
    {body}
  </section>;
}

/** Comparador lado a lado: colunas A | B (| C) sincronizadas por seção — cabeçalho, métricas, resumo e diff. */
export function ArenaCompare({ arena, locked, onPick }: { arena: ArenaMatch; locked: boolean; onPick: (slot: ArenaSlot) => void }) {
  const { reports, retry } = useArenaReports(arena);
  const [verified, setVerified] = useState<Partial<Record<ArenaSlot, RunnerVerifyResult | null>>>({});
  const [diffChoice, setDiffChoice] = useState<'both' | ArenaSlot>('both');
  const narrow = useNarrow();
  const slots = arena.competitors.map(({ slot }) => slot);
  const diffSlot = diffChoice !== 'both' && slots.includes(diffChoice) ? diffChoice : null;
  const showBoth = !narrow && diffSlot === null;
  const diffCompetitors = showBoth ? arena.competitors : arena.competitors.filter(({ slot }) => slot === (diffSlot ?? slots[0]));

  const summaries = useMemo(() => {
    const result: Partial<Record<ArenaSlot, CompetitorReportSummary>> = {};
    for (const { slot } of arena.competitors) {
      const state = reports[slot];
      if (state?.status !== 'ready') continue;
      const summary = summarizeReport(state.report);
      const combined = combineVerifyWithTrust({ trust: state.report.trust, headline: state.report.trustHeadline, reasons: state.report.trustReasons }, verified[slot] ?? null);
      result[slot] = { ...summary, trust: combined.trust };
    }
    return result;
  }, [arena.competitors, reports, verified]);
  const rows = useMemo(() => arenaMetricRows(arena.competitors, summaries), [arena.competitors, summaries]);
  const onVerified = useMemo(() => (slot: ArenaSlot, result: RunnerVerifyResult | null) =>
    setVerified(current => current[slot] === result || (current[slot] === undefined && result === null) ? current : { ...current, [slot]: result }), []);

  return <div className="arena-compare">
    <div className="arena-grid" data-cols={arena.competitors.length}>
      {arena.competitors.map(competitor => <CompetitorHead key={competitor.slot} arena={arena} competitor={competitor} report={reports[competitor.slot]}
        locked={locked} onVerified={onVerified} onPick={onPick} />)}
    </div>

    <section className="arena-metrics-wrap" aria-labelledby={`arena-metrics-${arena.id}`}>
      <h4 id={`arena-metrics-${arena.id}`}>Comparativo</h4>
      <div className="arena-table-scroll">
        <table className="arena-metrics">
          <thead><tr>
            <th scope="col">Métrica</th>
            {arena.competitors.map(({ slot, label }) => <th scope="col" key={slot}>{slot} · {label}</th>)}
          </tr></thead>
          <tbody>
            {rows.map(row => <tr key={row.id}>
              <th scope="row">{row.label}</th>
              {row.cells.map(cell => <td key={cell.slot} data-best={cell.best || undefined}>
                {cell.text}{cell.best && <span className="arena-best" title="Melhor valor desta linha"> ★<span className="visually-hidden"> (melhor desta linha)</span></span>}
              </td>)}
            </tr>)}
          </tbody>
        </table>
      </div>
      <p className="arena-muted">★ só marca o melhor valor de cada linha. Quem escolhe o vencedor é você.</p>
    </section>

    <div className="arena-grid" data-cols={arena.competitors.length}>
      {arena.competitors.map(competitor => <SummaryCell key={competitor.slot} competitor={competitor} />)}
    </div>

    <section className="arena-diff-section" aria-label="Diff dos competidores">
      <div className="arena-diff-toolbar" role="group" aria-label="Qual diff mostrar">
        <span>Diff:</span>
        {!narrow && <button type="button" className="btn-secondary" aria-pressed={showBoth} onClick={() => setDiffChoice('both')}>Lado a lado</button>}
        {arena.competitors.map(({ slot }) => <button key={slot} type="button" className="btn-secondary"
          aria-pressed={!showBoth && (diffSlot ?? slots[0]) === slot} onClick={() => setDiffChoice(slot)}>{slot}</button>)}
      </div>
      <div className="arena-grid" data-cols={showBoth ? arena.competitors.length : 1}>
        {diffCompetitors.map(competitor => <DiffCell key={competitor.slot} arena={arena} competitor={competitor} report={reports[competitor.slot]}
          inline={showBoth} retry={retry} />)}
      </div>
    </section>
  </div>;
}
