import { useEffect, useMemo, useState } from 'react';
import type { RunnerScriptsView } from '../../shared/types';
import { fetchRunnerScripts } from '../api';
import { copyText } from '../clipboard';
import { openRunner, runScript, stopScript, useRunnerSelector } from '../runnerStore';
import { runningScripts, scriptDisabledReason } from '../runnerView';
import { toast } from '../store';

/** "Scripts do Projeto": ▶ Rodar de verdade (scripts do package.json) e os do T3 Code só para consulta, com o motivo. */
export function ProjectScripts({ projectId }: { projectId: string }) {
  const [data, setData] = useState<RunnerScriptsView | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const processes = useRunnerSelector(state => state.processes);
  const running = useMemo(() => runningScripts(Object.values(processes), projectId), [processes, projectId]);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    fetchRunnerScripts(projectId, null, controller.signal).then(next => {
      if (!controller.signal.aborted) setData(next);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Não foi possível listar os scripts do projeto.');
    });
    return () => controller.abort();
  }, [projectId, attempt]);

  async function start(scriptName: string) {
    if (pending) return;
    setPending(scriptName);
    await runScript({ projectId, scriptName });
    setPending(null);
  }

  async function stop(runId: string, scriptName: string) {
    if (pending) return;
    setPending(scriptName);
    await stopScript(runId);
    setPending(null);
  }

  async function copyCommand(command: string) {
    if (await copyText(command)) toast('Comando copiado.');
    else toast('Não foi possível copiar.', 'erro');
  }

  return (
    <section className="project-runner" aria-labelledby={`scripts-${projectId}`}>
      <h3 id={`scripts-${projectId}`}>Scripts do Projeto</h3>
      {error && <div>
        <p className="mission-error" role="alert">{error}</p>
        <button type="button" className="btn-secondary" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button>
      </div>}
      {!data && !error && <p role="status">Procurando scripts…</p>}
      {data?.warning && <p className="delivery-blocked" role="note">{data.warning}</p>}
      {data && data.scripts.length === 0 && !data.warning && <p className="project-empty">Este projeto não declara scripts no package.json.</p>}
      {data && data.scripts.length > 0 && <ul className="runner-script-list">
        {data.scripts.map(script => {
          const reason = scriptDisabledReason(script);
          const process = running.get(script.name);
          const note = reason ? `${script.id}-note` : undefined;
          return <li key={script.id} className="runner-script">
            <div>
              <strong>{script.name}</strong>
              <code>{script.commandPreview}</code>
            </div>
            <div className="runner-script-actions">
              {reason ? <>
                <button type="button" className="btn-ghost" onClick={() => void copyCommand(script.commandPreview)}>Copiar</button>
                <button type="button" className="btn-secondary" disabled aria-describedby={note}>▶ Rodar</button>
              </> : process ? <>
                <span className="runner-status" data-status="running" role="status">🟢 Rodando</span>
                <button type="button" className="btn-ghost" onClick={() => openRunner(process.runId)}>Ver console</button>
                <button type="button" className="btn-danger" disabled={pending !== null} onClick={() => void stop(process.runId, script.name)}>■ Parar</button>
              </> : <button type="button" className="btn-secondary" disabled={pending !== null} onClick={() => void start(script.name)}>
                {pending === script.name ? 'Iniciando…' : '▶ Rodar'}
              </button>}
            </div>
            {reason && <small id={note}>{reason}</small>}
          </li>;
        })}
      </ul>}
      {data && data.scripts.length > 0 && <small className="project-path">Gerenciador detectado: {data.packageManager}. Os scripts rodam com npm, na pasta do projeto.</small>}
    </section>
  );
}
