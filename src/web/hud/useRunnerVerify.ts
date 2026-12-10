import { useEffect, useRef, useState } from 'react';
import type { RunnerVerifyResult } from '../../shared/types';
import { verifyRunner } from '../api';
import { holdRunnerStream, useRunnerSelector } from '../runnerStore';
import { verificationProgress, type VerifyStep } from '../runnerView';

/**
 * `▶ Rodar verificação real` de uma missão (mesma rota e mesmo andamento do boletim de entrega):
 * roda typecheck/test/build/lint na pasta do ramo e acompanha os passos pelos processos da Forja.
 */
export function useRunnerVerify(threadId: string | null) {
  const lifecycle = useRef(new AbortController());
  const pending = useRef(false);
  const since = useRef(0);
  const [result, setResult] = useState<RunnerVerifyResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const processes = useRunnerSelector(state => state.processes);

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, []);

  async function run() {
    const signal = lifecycle.current.signal;
    if (!threadId || pending.current || signal.aborted) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setResult(null);
    since.current = Date.now();
    const release = holdRunnerStream();
    try {
      const reply = await verifyRunner(threadId, signal);
      if (signal.aborted) return;
      if (reply.ok) setResult(reply.data);
      else setError(reply.error);
    } finally {
      release();
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  const steps: VerifyStep[] = busy && threadId
    ? verificationProgress(Object.values(processes), { threadId, since: since.current })
    : (result?.results ?? []).map(({ scriptName, runId, status, exitCode }) => ({ scriptName, runId, status, exitCode }));
  return { result, busy, error, steps, run };
}
