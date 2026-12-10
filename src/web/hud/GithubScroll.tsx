import { useCallback, useEffect, useRef, useState } from 'react';
import type { GithubIssueView, GithubPrView, GithubProjectSnapshot, ProjectView } from '../../shared/types';
import { safeExternalHref } from '../../shared/urls';
import { fetchGithubProject } from '../api';
import { ciBadge, issueMissionDraft, reviewBadge } from '../githubView';
import { store } from '../store';

const WEB_SCHEMES = ['http:', 'https:'] as const;

function checkedAt(fetchedAt: string): string {
  const time = new Date(fetchedAt);
  return Number.isNaN(time.getTime()) ? '' : time.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function PrRow({ pr }: { pr: GithubPrView }) {
  const ci = ciBadge(pr.ci);
  const review = reviewBadge(pr.reviewDecision);
  const href = safeExternalHref(pr.url, WEB_SCHEMES);
  return <li className="github-item">
    <strong className="github-item-title">#{pr.number} {pr.title}</strong>
    <div className="board-badges">
      <span className="board-tag" title="Ramo do Pull Request"><span aria-hidden="true">⑂ </span>{pr.branch}</span>
      {pr.isDraft && <span className="board-tag">Rascunho</span>}
      <span className="github-badge" data-tone={ci.tone} title={pr.ciSummary || undefined}>
        {ci.label}{pr.ciSummary && pr.ciSummary !== ci.label && ` · ${pr.ciSummary}`}
      </span>
      {review && <span className="github-badge" data-tone={review.tone}>{review.label}</span>}
    </div>
    {href && <a className="repo-action" href={href} target="_blank" rel="noopener noreferrer">Abrir no GitHub ↗</a>}
  </li>;
}

function IssueRow({ issue, onMission, onSquad }: { issue: GithubIssueView; onMission: () => void; onSquad: () => void }) {
  const href = safeExternalHref(issue.url, WEB_SCHEMES);
  return <li className="github-item">
    <strong className="github-item-title">#{issue.number} {issue.title}</strong>
    {issue.labels.length > 0 && <div className="board-badges">{issue.labels.map(label => <span key={label} className="board-tag">{label}</span>)}</div>}
    {issue.bodyPreview && <p className="github-preview">{issue.bodyPreview}</p>}
    <div className="github-actions">
      <button type="button" className="btn-secondary" onClick={onMission}>Virar Missão</button>
      <button type="button" className="btn-secondary" onClick={onSquad}>⚔️ Esquadrão</button>
      {href && <a className="repo-action" href={href} target="_blank" rel="noopener noreferrer">Abrir no GitHub ↗</a>}
    </div>
  </li>;
}

/** Aba GitHub do projeto: só busca ao ser aberta e cancela a requisição ao fechar ou trocar de projeto (o pai usa `key` do projeto). */
export function GithubScroll({ project }: { project: ProjectView }) {
  const projectId = project.id;
  const [data, setData] = useState<GithubProjectSnapshot>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const current = useRef<AbortController | null>(null);

  const load = useCallback(async (refresh: boolean) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setLoading(true);
    setError('');
    try {
      const next = await fetchGithubProject(projectId, refresh, controller.signal);
      if (!controller.signal.aborted) setData(next);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Não foi possível carregar os dados do GitHub.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load(false);
    return () => current.current?.abort();
  }, [load]);

  const refreshButton = (label: string) => <button type="button" className="btn-secondary" disabled={loading} onClick={() => void load(true)}>{label}</button>;

  if (!data) return <div className="obsidian-scroll github-scroll" aria-busy={loading}>
    {error ? <><p className="mission-error" role="alert">{error}</p>{refreshButton('Tentar novamente')}</>
      : <p role="status">Carregando dados do GitHub…</p>}
  </div>;

  if (!data.available) return <div className="obsidian-scroll github-scroll" aria-busy={loading}>
    <h3>GitHub não conectado</h3>
    <p>A integração com o GitHub é opcional: o CodeCraft funciona normalmente sem ela.</p>
    <p>Para ver Pull Requests e Issues aqui, instale o GitHub CLI, rode <code>gh auth login</code> e confirme que o projeto tem um remote do GitHub.</p>
    {data.reason && <p className="github-reason" role="note">{data.reason}</p>}
    {error && <p className="mission-error" role="alert">{error}</p>}
    {refreshButton(loading ? 'Verificando…' : 'Verificar novamente')}
  </div>;

  const time = checkedAt(data.fetchedAt);
  const missionFor = (issue: GithubIssueView) => store.set({ selection: { kind: 'mission', projectId, ...issueMissionDraft(issue) } });
  const squadFor = (issue: GithubIssueView) => {
    const { draftTitle, draftText } = issueMissionDraft(issue);
    store.set({ selection: null, squadsOpen: true, squadDraft: { projectId, title: draftTitle, goal: draftText } });
  };

  return <div className="obsidian-scroll github-scroll" aria-busy={loading}>
    <div className="github-toolbar">
      <span>{data.repo && <code>{data.repo}</code>}{time && <small> · atualizado às {time}</small>}</span>
      {refreshButton(loading ? 'Atualizando…' : 'Atualizar')}
    </div>
    {error && <p className="mission-error" role="alert">{error}</p>}
    <section><h3>Pull Requests abertos ({data.prs.length})</h3>
      {data.prs.length ? <ul className="github-list">{data.prs.map(pr => <PrRow key={pr.number} pr={pr} />)}</ul>
        : <p>Nenhum Pull Request aberto.</p>}
    </section>
    <section><h3>Issues abertas ({data.issues.length})</h3>
      {data.issues.length ? <ul className="github-list">{data.issues.map(issue => <IssueRow key={issue.number} issue={issue}
        onMission={() => missionFor(issue)} onSquad={() => squadFor(issue)} />)}</ul>
        : <p>Nenhuma issue aberta.</p>}
    </section>
  </div>;
}
