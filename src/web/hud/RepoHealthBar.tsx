import type { RepoHealthView } from '../../shared/types';
import { repoSummary } from '../repoHealthView';

/** Barra de Raio-X do repositório: `⎇ branch · limpo | N alterações locais · ↑ahead ↓behind`. */
export function RepoHealthBar({ health }: { health: RepoHealthView | undefined }) {
  if (!health) return null;
  const summary = repoSummary(health);
  if (!summary) return <p className="repo-health" data-git="false">Sem repositório Git nesta pasta.</p>;
  return <div className="repo-health" role="group" aria-label="Raio-X do repositório">
    <span className="repo-health-branch" title={health.githubRepo ? `GitHub: ${health.githubRepo}` : undefined}>{summary.branch}</span>
    <span className="repo-health-sep" aria-hidden="true">·</span>
    <span className="repo-health-status" data-dirty={summary.dirty}><i className="repo-health-dot" aria-hidden="true" />{summary.status}</span>
    {summary.sync && <>
      <span className="repo-health-sep" aria-hidden="true">·</span>
      <span className="repo-health-sync" title="Commits à frente (↑) e atrás (↓) do remoto">{summary.sync}</span>
    </>}
  </div>;
}
