import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { DeliveryCategory, DeliveryReportView, DeliveryStrategy, RunnerVerifyResult } from '../../shared/types';
import { safeExternalHref } from '../../shared/urls';
import { createGithubPr, getJson, HttpError, isDemo, post, postDeliveryMerge, verifyRunner } from '../api';
import {
  deliveryCategoryLabels, deliveryCheckLabels, deliveryImageUrl, deliveryMergeBody, deliveryStrategyLabels, deliveryTrustLabels,
  deliveryWorktreeHref, MAX_COMMIT_MESSAGE, mergeConfirmationText, mergeStrategyNote, SUPERSEDED_NOTICE,
} from '../deliveryView';
import { defaultPrBody, defaultPrTitle, MAX_PR_BODY, MAX_PR_TITLE, prBlockedReason, prConfirmationText, validatePrBody, validatePrTitle } from '../githubView';
import { Markdown } from '../markdown';
import { holdRunnerStream, useRunnerSelector } from '../runnerStore';
import { combineVerifyWithTrust, verificationProgress, verifyStepLabel, type VerifyStep } from '../runnerView';
import { store, toast } from '../store';
import { ConfirmDialog } from './ConfirmDialog';
import { DeliveryReview } from './DeliveryReview';
import { ModalToasts } from './Toasts';
import { useModalDialog } from './useModalDialog';

/** `onResolved`: chamado depois que o merge ou o descarte dá certo (a fila de decisões usa para avançar). */
type DeliveryPanelProps = { threadId: string; onClose: () => void; onResolved?: () => void; inline?: boolean };
type DeliveryAction = 'merge' | 'discard' | 'diary';

export function DeliveryPanel(props: DeliveryPanelProps) {
  return <DeliveryPanelContent key={props.threadId} {...props} />;
}

function DeliveryPanelContent({ threadId, onClose, onResolved, inline = false }: DeliveryPanelProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lifecycle = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const titleId = useId();
  const blockedId = useId();
  const [report, setReport] = useState<DeliveryReportView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [strategy, setStrategy] = useState<DeliveryStrategy>('merge');
  const [cleanupWorktree, setCleanupWorktree] = useState(true);
  const [commitMessage, setCommitMessage] = useState('');
  const [busy, setBusy] = useState<DeliveryAction | null>(null);
  const [confirmation, setConfirmation] = useState<'merge' | 'discard' | null>(null);
  const [prOpen, setPrOpen] = useState(false);
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [prDraft, setPrDraft] = useState(false);
  const [prBusy, setPrBusy] = useState(false);
  const [prError, setPrError] = useState('');
  const [prUrl, setPrUrl] = useState('');
  const [prConfirm, setPrConfirm] = useState(false);
  const prBlockedId = useId();
  const [verify, setVerify] = useState<RunnerVerifyResult | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyError, setVerifyError] = useState('');
  const verifySince = useRef(0);
  const runnerProcesses = useRunnerSelector(state => state.processes);
  const load =useCallback(async (signal: AbortSignal, onMissing?: () => void) => {
    setLoadError('');
    try {
      const next = await getJson<DeliveryReportView>(`/api/delivery?id=${encodeURIComponent(threadId)}`, signal);
      if (!signal.aborted) setReport(next);
    } catch (cause) {
      if (signal.aborted) return;
      if (onMissing && cause instanceof HttpError && cause.status === 404) onMissing();
      else setLoadError(cause instanceof Error ? cause.message : 'Não foi possível carregar o boletim.');
    }
  }, [threadId]);

  useModalDialog(dialog, onClose);

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const canMerge = !!(report?.canMerge && report.targetBranch);
  const worktreeHref = deliveryWorktreeHref(report?.worktreePath);
  async function runAction(action: DeliveryAction) {
    const signal = lifecycle.current?.signal;
    if (!report || !signal || signal.aborted || pending.current
      || (action === 'merge' && !canMerge) || (action === 'discard' && !report.canDiscard)) return;
    pending.current = true;
    setBusy(action);
    setConfirmation(null);
    setActionError('');
    setConflicts([]);
    try {
      const result = action === 'diary'
        ? await post('/api/obsidian/diary', { projectId: report.projectId, title: (report.title.trim() || 'Boletim de entrega').slice(0, 120),
          summary: report.aiSummary.trim().slice(0, 3000) || 'Nenhum resumo registrado nesta entrega.' })
        : action === 'merge'
          ? await postDeliveryMerge(deliveryMergeBody({ threadId, strategy, cleanupWorktree, commitMessage }))
          : await post('/api/delivery/discard', { threadId });
      if (signal.aborted) return;
      if (!result.ok) {
        setActionError(result.error);
        setConflicts(result.conflicts ?? []);
        return;
      }
      if (result.warning) toast(result.warning, 'erro');
      if (!isDemo()) toast(action === 'merge' ? 'Entrega aplicada no projeto.'
        : action === 'discard' ? 'Ramo isolado descartado.' : 'Registrado no Diário do Obsidian.');
      if (action !== 'diary') {
        onResolved?.();
        setReport(null);
        await load(signal, onClose);
      }
    } finally {
      pending.current = false;
      if (!signal.aborted) setBusy(null);
    }
  }

  const prBlocked = report ? prBlockedReason(report) : 'Carregando o boletim…';
  const prTitleError = validatePrTitle(prTitle);
  const prBodyError = validatePrBody(prBody);
  const locked = busy !== null || prBusy || verifyBusy;

  function openPrForm() {
    if (!report || prBlocked) return;
    setPrTitle(defaultPrTitle(report.title));
    setPrBody(defaultPrBody(report));
    setPrDraft(false);
    setPrError('');
    setPrUrl('');
    setPrOpen(true);
  }

  async function createPr() {
    const signal = lifecycle.current?.signal;
    setPrConfirm(false);
    if (!report || !signal || signal.aborted || pending.current) return;
    // O boletim pode ter mudado com o formulário aberto: o motivo aparece em vez de um clique sem resposta.
    if (prBlocked || prTitleError || prBodyError) {
      setPrError(prBlocked || prTitleError || prBodyError || '');
      return;
    }
    pending.current = true;
    setPrBusy(true);
    setPrError('');
    try {
      const result = await createGithubPr({ threadId, title: prTitle.trim(), body: prBody, draft: prDraft });
      if (signal.aborted) return;
      if (!result.ok) {
        setPrError(result.error);
        return;
      }
      setPrUrl(result.url);
      setPrOpen(false);
      if (!isDemo()) toast('Pull Request criado no GitHub.');
    } finally {
      pending.current = false;
      if (!signal.aborted) setPrBusy(false);
    }
  }

  const prHref = safeExternalHref(prUrl, ['https:']);

  /** Roda typecheck/test/build/lint no worktree. O pedido só responde no fim; o andamento vem dos processos da Forja. */
  async function runVerify() {
    const signal = lifecycle.current?.signal;
    if (!report?.worktreePath || !signal || signal.aborted || pending.current || verifyBusy) return;
    pending.current = true;
    setVerifyBusy(true);
    setVerifyError('');
    setVerify(null);
    verifySince.current = Date.now();
    const release = holdRunnerStream();
    try {
      const result = await verifyRunner(threadId, signal);
      if (signal.aborted) return;
      if (result.ok) setVerify(result.data);
      else setVerifyError(result.error);
    } finally {
      release();
      pending.current = false;
      if (!signal.aborted) setVerifyBusy(false);
    }
  }

  const verifySteps: VerifyStep[] = verifyBusy
    ? verificationProgress(Object.values(runnerProcesses), { threadId, since: verifySince.current })
    : (verify?.results ?? []).map(({ scriptName, runId, status, exitCode }) => ({ scriptName, runId, status, exitCode }));
  const trust = report ? combineVerifyWithTrust({ trust: report.trust, headline: report.trustHeadline, reasons: report.trustReasons }, verify) : null;

  function requestAdjustment() {
    store.set({ deliveryThreadId: null, selection: { kind: 'hero', id: threadId, deliveryAdjustment: true } });
    if (inline) onClose();
  }

  const content = <div className="delivery-content">
    <header>
      <div className="panel-heading">
        <div>
          <p className="delivery-kicker">Boletim de entrega</p>
          <h2 id={titleId}>{report?.title || 'Boletim de entrega'}</h2>
        </div>
        {!inline && <button type="button" className="btn-ghost" aria-label="Fechar boletim" onClick={onClose}>×</button>}
      </div>
      {report && <>
        <p>Projeto: <strong>{report.projectTitle || 'Não identificado'}</strong></p>
        {report.branch && <p>Ramo da entrega: <code>⑂ {report.branch}</code></p>}
        <p>Ramo de destino: {report.targetBranch ? <code>{report.targetBranch}</code> : 'Não foi possível identificar.'}</p>
        {trust && <>
          <p><span className="trust-badge" data-level={trust.trust}>Semáforo de Confiança: {deliveryTrustLabels[trust.trust]}</span></p>
          <p><strong>{trust.headline}</strong></p>
          {trust.reasons.length > 0 && <ul>{trust.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>}
        </>}
      </>}
    </header>

    {!report && (loadError ? <div>
      <p className="mission-error" role="alert">{loadError}</p>
      <button type="button" className="btn-secondary" onClick={() => {
        const signal = lifecycle.current?.signal;
        if (signal && !signal.aborted) void load(signal);
      }}>Tentar novamente</button>
    </div> : <p role="status">Carregando boletim…</p>)}

    {report && <>
      <section>
        <h3>Resumo do que foi feito</h3>
        {report.aiSummary ? <Markdown text={report.aiSummary} /> : <p>Nenhum resumo registrado nesta entrega.</p>}
      </section>
      <section>
        <h3>Mapa de impacto</h3>
        <p><strong>+{report.totalAdded} / −{report.totalRemoved} linhas</strong></p>
        <ul className="impact-grid">{(Object.keys(deliveryCategoryLabels) as DeliveryCategory[]).map((category) => {
          const count = report.categoryCounts[category];
          return count > 0 && <li key={category}>{deliveryCategoryLabels[category]}: {count}</li>;
        })}</ul>
        {report.files.some(({ sensitive }) => sensitive) && <ul className="delivery-files">
          {report.files.filter(({ sensitive }) => sensitive).map(({ path }) => <li key={path}><code>{path}</code> <span className="delivery-sensitive">⚠ Sensível</span></li>)}
        </ul>}
      </section>
      <section>
        <h3>Verificações rodadas</h3>
        {report.checks.length ? <ul className="delivery-checks">{report.checks.map(({ label, command, status, superseded }, index) => (
          <li key={index} data-superseded={superseded === true}>
            <span data-status={status}>{deliveryCheckLabels[status]}</span> <strong>{label}</strong> <code>{command}</code>
            {superseded && <small className="delivery-superseded-note"> {SUPERSEDED_NOTICE}</small>}
          </li>
        ))}</ul> : <p>Nenhuma verificação automática registrada nesta conversa.</p>}
      </section>
      {report.worktreePath && <section className="delivery-verify" aria-busy={verifyBusy}>
        <h3>Verificação real</h3>
        <p>Roda typecheck, test, build e lint (os que o projeto tiver) na pasta do ramo isolado e reflete o resultado no semáforo de confiança.</p>
        <div className="chat-actions">
          <button type="button" className="btn-secondary" disabled={verifyBusy || locked} onClick={() => void runVerify()}>
            {verifyBusy ? 'Verificando… (pode levar alguns minutos)' : '▶ Rodar verificação real no worktree'}</button>
        </div>
        {verifySteps.length > 0 && <ul className="delivery-verify-steps" aria-label="Andamento da verificação">
          {verifySteps.map(step => <li key={step.scriptName} data-status={step.status}>{verifyStepLabel(step)}</li>)}
        </ul>}
        {verifyBusy && verifySteps.length === 0 && <p role="status">Preparando a verificação…</p>}
        {verifyError && <p className="mission-error" role="alert">{verifyError}</p>}
        {verify && verify.results.length === 0 && !verifyError && <p role="status">O projeto não tem scripts typecheck, test, build ou lint para verificar.</p>}
      </section>}
      {report.images.length > 0 && <section>
        <h3>Galeria visual</h3>
        {report.images.map(({ label, beforeFile, afterFile }) => <div key={afterFile}>
          <h4>{label}</h4>
          <div className="delivery-images" data-paired={!!beforeFile}>
            {beforeFile && <figure><figcaption>Antes</figcaption>
              <img loading="lazy" src={deliveryImageUrl(threadId, beforeFile)} alt={`${label} — antes`} /></figure>}
            <figure>{beforeFile && <figcaption>Depois</figcaption>}
              <img loading="lazy" src={deliveryImageUrl(threadId, afterFile)} alt={beforeFile ? `${label} — depois` : label} /></figure>
          </div>
        </div>)}
      </section>}
      <section>
        <h3>Revisão do código</h3>
        <DeliveryReview files={report.files} diffText={report.diffText} diffTruncated={report.diffTruncated} inline={inline} />
      </section>
      <section>
        <h3>Ações da entrega</h3>
        <fieldset className="delivery-options" disabled={!canMerge || locked}>
          <legend>Como aplicar no projeto</legend>
          <label>Estratégia
            <select value={strategy} onChange={(event) => setStrategy(event.target.value as DeliveryStrategy)}>
              {(Object.keys(deliveryStrategyLabels) as DeliveryStrategy[]).map((key) => <option key={key} value={key}>{deliveryStrategyLabels[key]}</option>)}
            </select>
          </label>
          <label className="delivery-check"><input type="checkbox" checked={cleanupWorktree} onChange={(event) => setCleanupWorktree(event.target.checked)} />
            Limpar worktree e branch após aceitar</label>
          <label>Mensagem do commit (opcional)
            <input type="text" value={commitMessage} maxLength={MAX_COMMIT_MESSAGE} placeholder={`CodeCraft: aplicar ${report.branch ?? '<branch>'}`}
              onChange={(event) => setCommitMessage(event.target.value)} />
          </label>
        </fieldset>
        {!canMerge && <p id={blockedId} className="delivery-blocked" role="note">{report.mergeBlockedReason ?? 'Não é possível aplicar esta entrega agora.'}</p>}
        <div className="chat-actions">
          <button type="button" className="btn-primary" disabled={!canMerge || locked} aria-describedby={canMerge ? undefined : blockedId}
            onClick={() => setConfirmation('merge')}>Aceitar e aplicar no projeto</button>
          <button type="button" className="btn-secondary" disabled={locked} onClick={requestAdjustment}>Pedir ajuste</button>
          {report.canDiscard && <button type="button" className="btn-danger" disabled={locked} onClick={() => setConfirmation('discard')}>Descartar ramo isolado</button>}
          <button type="button" className="btn-ghost" disabled={locked} onClick={() => void runAction('diary')}>Registrar no Diário</button>
          {worktreeHref && <a className="repo-action" href={worktreeHref}>Abrir worktree no VS Code</a>}
        </div>
        <div className="delivery-pr">
          {!prOpen && <button type="button" className="btn-secondary" disabled={!!prBlocked || locked}
            aria-describedby={prBlocked ? prBlockedId : undefined} onClick={openPrForm}>🚀 Abrir Pull Request no GitHub</button>}
          {prBlocked && !prOpen && <p id={prBlockedId} className="delivery-blocked" role="note">{prBlocked}</p>}
          {prOpen && <form className="delivery-pr-form" aria-label="Abrir Pull Request no GitHub" aria-busy={prBusy}
            onSubmit={(event) => { event.preventDefault(); if (!prTitleError && !prBodyError && !prBusy) setPrConfirm(true); }}>
            <p className="delivery-pr-route">Ramo <code>⑂ {report.branch}</code> → <code>{report.targetBranch}</code></p>
            <label>Título do Pull Request
              <input type="text" value={prTitle} disabled={prBusy} aria-invalid={!!prTitleError} onChange={(event) => setPrTitle(event.target.value)} />
              <small className="delivery-pr-count" data-over={prTitle.trim().length > MAX_PR_TITLE}>{prTitle.trim().length}/{MAX_PR_TITLE}</small>
            </label>
            {prTitleError && <p className="mission-error" role="alert">{prTitleError}</p>}
            <label className="delivery-check"><input type="checkbox" checked={prDraft} disabled={prBusy} onChange={(event) => setPrDraft(event.target.checked)} />
              Abrir como rascunho (draft)</label>
            <label>Descrição (Markdown, gerada a partir do boletim)
              <textarea rows={10} value={prBody} disabled={prBusy} aria-invalid={!!prBodyError} onChange={(event) => setPrBody(event.target.value)} />
              <small className="delivery-pr-count" data-over={prBody.length > MAX_PR_BODY}>{prBody.length}/{MAX_PR_BODY}</small>
            </label>
            {prBodyError && <p className="mission-error" role="alert">{prBodyError}</p>}
            <div className="chat-actions">
              <button type="submit" className="btn-primary" disabled={prBusy || !!prBlocked || !!prTitleError || !!prBodyError}>{prBusy ? 'Criando Pull Request…' : 'Criar Pull Request'}</button>
              <button type="button" className="btn-ghost" disabled={prBusy} onClick={() => setPrOpen(false)}>Cancelar</button>
            </div>
          </form>}
          {prBusy && <p role="status">Enviando o ramo e abrindo o Pull Request…</p>}
          {prError && <p className="mission-error" role="alert">{prError}</p>}
          {prUrl && !prOpen && <p className="delivery-pr-result" role="status">Pull Request criado: {prHref
            ? <a href={prHref} target="_blank" rel="noopener noreferrer">{prUrl}</a> : <code>{prUrl}</code>}</p>}
        </div>
        {busy && <p role="status">{busy === 'diary' ? 'Registrando no Diário…' : busy === 'merge' ? 'Aplicando entrega…' : 'Descartando ramo…'}</p>}
        {actionError && <div className="mission-error" role="alert">
          <p>{actionError}</p>
          {conflicts.length > 0 && <><p>Arquivos em conflito:</p><ul className="delivery-conflicts">{conflicts.map((path) => <li key={path}><code>{path}</code></li>)}</ul></>}
        </div>}
      </section>
    </>}
    <ConfirmDialog open={confirmation !== null} title={confirmation === 'merge' ? 'Aplicar entrega no projeto?' : 'Descartar ramo isolado?'}
      text={confirmation === 'merge' ? `${mergeConfirmationText(report?.targetBranch ?? null)} ${mergeStrategyNote(strategy, cleanupWorktree)}`
        : `O ramo isolado${report?.branch ? ` ${report.branch}` : ''} e sua pasta serão excluídos. As alterações que não foram aplicadas ao projeto principal serão perdidas. Esta ação não pode ser desfeita.`}
      confirmLabel={confirmation === 'merge' ? 'Aplicar entrega' : 'Descartar definitivamente'} onCancel={() => setConfirmation(null)}
      onConfirm={() => { if (confirmation) void runAction(confirmation); }} />
    <ConfirmDialog open={prConfirm} title="Abrir Pull Request no GitHub?" text={prConfirmationText(report?.branch ?? null, report?.targetBranch ?? null, prDraft)}
      confirmLabel="Enviar e abrir Pull Request" onCancel={() => setPrConfirm(false)} onConfirm={() => void createPr()} />
  </div>;

  return inline ? <div className="delivery-inline">{content}</div>
    : <dialog ref={dialog} className="panel delivery-dialog" aria-labelledby={titleId}>{content}<ModalToasts host="delivery" /></dialog>;
}
