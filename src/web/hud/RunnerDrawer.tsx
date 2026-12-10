import { memo, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { RunnerProcessView } from '../../shared/types';
import { copyText } from '../clipboard';
import {
  canEmbedPreview, clampRunnerHeight, errorActionLabel, isErrorLine, localPreviewUrls, processDuration, processStatusLabel, processTabLabel,
  runnerHeightPreset, sortRunnerProcesses, stripAnsi, MAX_RUNNER_LINES,
} from '../runnerView';
import {
  ensureRunnerLogs, openRunner, runnerState, runScript, sendErrorToAi, stopScript, useRunnerSelector,
} from '../runnerStore';
import { store, toast, useAppSelector } from '../store';

/** Altura da faixa do título (usada quando o drawer está recolhido). */
const HEADER_HEIGHT = 44;
const KEY_STEP = 24;

function useWindowHeight(): number {
  const [height, setHeight] = useState(() => window.innerHeight);
  useEffect(() => {
    const update = () => setHeight(window.innerHeight);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return height;
}

/** Relógio que só corre enquanto `active`: a duração do processo rodando sobe a cada segundo sem redesenhar o resto do app. */
function useClock(active: boolean): number {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return Date.now();
}

export function RunnerDrawer() {
  const preferred = useAppSelector(state => state.runnerHeight);
  const selected = useAppSelector(state => state.runnerSelectedRunId);
  const processes = useRunnerSelector(state => state.processes);
  const viewport = useWindowHeight();
  const [collapsed, setCollapsed] = useState(false);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const sorted = useMemo(() => sortRunnerProcesses(Object.values(processes)), [processes]);
  const runId = selected && processes[selected] ? selected : sorted[0]?.runId ?? null;
  const process = runId ? processes[runId] : undefined;
  const height = clampRunnerHeight(dragHeight ?? preferred, viewport);
  const tall = height >= clampRunnerHeight(viewport, viewport);
  const offset = collapsed ? HEADER_HEIGHT : height;

  // As áreas do app (painéis laterais, controles do mapa) sobem junto com o drawer em vez de ficarem escondidas atrás dele.
  useLayoutEffect(() => {
    const style = document.documentElement.style;
    style.setProperty('--runner-offset', `${offset}px`);
    return () => { style.removeProperty('--runner-offset'); };
  }, [offset]);

  useEffect(() => { ensureRunnerLogs(runId); }, [runId]);

  function commit(next: number) {
    store.set({ runnerHeight: clampRunnerHeight(next, window.innerHeight) });
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (collapsed || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const move = (moveEvent: globalThis.PointerEvent) => setDragHeight(clampRunnerHeight(window.innerHeight - moveEvent.clientY, window.innerHeight));
    let finished = false;
    // `lostpointercapture` cobre a captura perdida sem pointerup (ex.: janela trocada no meio do arraste).
    const end = (endEvent: globalThis.PointerEvent) => {
      if (finished) return;
      finished = true;
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      handle.removeEventListener('lostpointercapture', end);
      setDragHeight(null);
      commit(window.innerHeight - endEvent.clientY);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('lostpointercapture', end);
  }

  function resizeByKey(event: KeyboardEvent<HTMLDivElement>) {
    const steps: Record<string, number> = { ArrowUp: KEY_STEP, ArrowDown: -KEY_STEP };
    if (event.key in steps) commit(height + steps[event.key]);
    else if (event.key === 'Home') commit(runnerHeightPreset('compact', viewport));
    else if (event.key === 'End') commit(runnerHeightPreset('tall', viewport));
    else return;
    event.preventDefault();
  }

  return (
    <section className="panel runner-drawer" aria-label="Console da Forja" data-collapsed={collapsed || undefined} style={{ height: offset }}>
      {!collapsed && <div className="runner-resize" role="separator" aria-orientation="horizontal" aria-label="Ajustar a altura do console"
        aria-valuemin={clampRunnerHeight(0, viewport)} aria-valuemax={clampRunnerHeight(viewport, viewport)} aria-valuenow={height} tabIndex={0}
        title="Arraste para ajustar a altura (ou use as setas)" onPointerDown={startDrag} onKeyDown={resizeByKey} />}
      <header className="runner-header">
        <h2>▶ Console</h2>
        <div className="runner-tabs" role="tablist" aria-label="Processos">
          {sorted.map(item => <button key={item.runId} type="button" role="tab" className="btn-secondary runner-tab" aria-selected={item.runId === runId}
            data-status={item.status} title={`${item.scriptName} · ${item.projectTitle}`} onClick={() => openRunner(item.runId)}>{processTabLabel(item)}</button>)}
        </div>
        <div className="runner-window-actions">
          <button type="button" className="btn-ghost" aria-pressed={tall} aria-label={tall ? 'Console compacto' : 'Console alto'} title={tall ? 'Console compacto' : 'Console alto'}
            disabled={collapsed} onClick={() => commit(runnerHeightPreset(tall ? 'compact' : 'tall', viewport))}>{tall ? '⤓' : '⤒'}</button>
          <button type="button" className="btn-ghost" aria-expanded={!collapsed} aria-label={collapsed ? 'Expandir console' : 'Recolher console'}
            title={collapsed ? 'Expandir' : 'Recolher'} onClick={() => setCollapsed(value => !value)}>{collapsed ? '▴' : '▾'}</button>
          <button type="button" className="btn-ghost" aria-label="Fechar console" title="Fechar console" onClick={() => store.set({ runnerOpen: false })}>×</button>
        </div>
      </header>
      {!collapsed && (process
        ? <ProcessView key={process.runId} process={process} />
        : <p className="runner-empty" role="status">Nenhum script rodou ainda. Use <strong>▶ Rodar</strong> em “Scripts do projeto” ou a verificação real de uma entrega.</p>)}
    </section>
  );
}

function ProcessView({ process }: { process: RunnerProcessView }) {
  const urls = useMemo(() => localPreviewUrls(process.previewUrls), [process.previewUrls]);
  const [embedded, setEmbedded] = useState(false);
  const embedUrl = urls.find(url => canEmbedPreview(url, location.port)) ?? null;
  return (
    <div className="runner-body">
      <ProcessBar process={process} urls={urls} embedUrl={embedUrl} embedded={embedded} onToggleEmbed={() => setEmbedded(value => !value)} />
      <div className="runner-panes" data-split={(embedded && embedUrl) || undefined}>
        <LogView runId={process.runId} running={process.status === 'running'} />
        {embedded && embedUrl && <iframe className="runner-preview" title={`Preview de ${process.scriptName}`} src={embedUrl}
          sandbox="allow-scripts allow-forms allow-same-origin" referrerPolicy="no-referrer" loading="lazy" />}
      </div>
    </div>
  );
}

function ProcessBar({ process, urls, embedUrl, embedded, onToggleEmbed }: {
  process: RunnerProcessView; urls: string[]; embedUrl: string | null; embedded: boolean; onToggleEmbed: () => void;
}) {
  const running = process.status === 'running';
  const now = useClock(running);
  const [busy, setBusy] = useState<'stop' | 'rerun' | null>(null);
  const failed = process.status === 'failed';

  async function stop() {
    if (busy) return;
    setBusy('stop');
    await stopScript(process.runId);
    setBusy(null);
  }

  async function rerun() {
    if (busy) return;
    setBusy('rerun');
    await runScript({ projectId: process.projectId, scriptName: process.scriptName, threadId: process.threadId });
    setBusy(null);
  }

  async function copyLog() {
    const lines = runnerState.get().logs[process.runId]?.lines ?? [];
    if (lines.length === 0) {
      toast('Ainda não há linhas no log para copiar.', 'erro');
      return;
    }
    if (await copyText(lines.map(stripAnsi).join('\n'))) toast('Log copiado.');
    else toast('Não foi possível copiar o log. Selecione o texto e copie com Ctrl+C.', 'erro');
  }

  return (
    <div className="runner-bar">
      <div className="runner-info">
        <strong>{process.projectTitle}</strong>
        {process.branch && <span className="board-tag" title={process.threadId ? 'Ramo da missão' : 'Ramo do projeto'}><span aria-hidden="true">⑂ </span>{process.branch}</span>}
        <code title={process.cwd}>npm run {process.scriptName}</code>
        <span className="runner-status" data-status={process.status} role="status">{processStatusLabel(process)}</span>
        <span className="runner-duration" aria-label="Duração">{processDuration(process, now)}</span>
      </div>
      <div className="runner-actions">
        {running && <button type="button" className="btn-danger" disabled={busy !== null} onClick={() => void stop()}>■ Parar</button>}
        <button type="button" className="btn-secondary" disabled={running || busy !== null} title={running ? 'Pare o processo antes de rodar de novo' : undefined}
          onClick={() => void rerun()}>↻ Rodar de novo</button>
        <button type="button" className="btn-secondary" onClick={() => void copyLog()}>📋 Copiar log</button>
        {urls.map(url => <a key={url} className="repo-action runner-preview-link" href={url} target="_blank" rel="noopener noreferrer">🌐 Abrir Preview ↗ <small>{new URL(url).host}</small></a>)}
        {embedUrl && <button type="button" className="btn-secondary" aria-pressed={embedded} onClick={onToggleEmbed}>👁 Preview embutido</button>}
        <button type="button" className={failed ? 'btn-primary runner-send' : 'btn-secondary runner-send'} data-highlight={failed || undefined}
          title="Coloca o comando, o código de saída e o fim do log no rascunho de uma conversa (sem enviar sozinho)"
          onClick={() => sendErrorToAi(process.runId)}>{errorActionLabel(process)}</button>
      </div>
    </div>
  );
}

const LogLine = memo(function LogLine({ text }: { text: string }) {
  const clean = stripAnsi(text);
  return <div className="runner-line" data-error={isErrorLine(clean) || undefined}>{clean || ' '}</div>;
});

const NEAR_END_PX = 24;

/** Log ao vivo: acompanha o fim sozinho e pausa quando o usuário rola para cima. Só este componente redesenha a cada lote de linhas. */
function LogView({ runId, running }: { runId: string; running: boolean }) {
  const log = useRunnerSelector(state => state.logs[runId]);
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [paused, setPaused] = useState(false);
  const lines = log?.lines;
  const dropped = log?.dropped ?? 0;

  useLayoutEffect(() => {
    const node = box.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }, [lines]);

  function onScroll() {
    const node = box.current;
    if (!node) return;
    const near = node.scrollHeight - node.scrollTop - node.clientHeight <= NEAR_END_PX;
    following.current = near;
    setPaused(!near);
  }

  function backToEnd() {
    const node = box.current;
    following.current = true;
    setPaused(false);
    if (node) node.scrollTop = node.scrollHeight;
  }

  return (
    <div className="runner-log-wrap">
      <div ref={box} className="runner-log" role="log" aria-label="Log do processo" aria-live="off" tabIndex={0} onScroll={onScroll}>
        {lines && lines.length >= MAX_RUNNER_LINES && <div className="runner-note">Mostrando só as últimas {MAX_RUNNER_LINES} linhas.</div>}
        {!lines || lines.length === 0
          ? <div className="runner-note">{log?.loaded || !running ? 'Este processo ainda não escreveu nada.' : 'Aguardando a primeira linha…'}</div>
          : lines.map((line, index) => <LogLine key={dropped + index} text={line} />)}
      </div>
      {paused && <button type="button" className="btn-secondary runner-follow" onClick={backToEnd}>⬇ Voltar ao fim</button>}
    </div>
  );
}
