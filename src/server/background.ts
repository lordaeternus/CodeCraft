import type { ArenaMatch, CampaignRun, SentinelsSnapshot } from '../shared/types';

/** Uma fonte de trabalho em segundo plano: devolve true enquanto precisa do poller ligado sem nenhuma aba aberta. */
export type BackgroundSource = () => boolean;

/** Junta as fontes (campanhas, duelos da Arena, sentinelas e outras tarefas). Uma fonte que falha não conta como trabalho. */
export function createHasBackgroundWork(sources: readonly BackgroundSource[]): () => boolean {
  return () => sources.some((source) => {
    try { return source(); } catch { return false; }
  });
}

/** Campanha andando ou esperando uma resposta do usuário precisa de acompanhamento contínuo. */
export function campaignsNeedBackground(campaigns: readonly Pick<CampaignRun, 'status'>[]): boolean {
  return campaigns.some(({ status }) => status === 'rodando' || status === 'esperando_voce');
}

/** Duelo da Arena com competidores em andamento precisa do poller ligado mesmo sem nenhuma aba aberta. */
export function arenasNeedBackground(matches: readonly Pick<ArenaMatch, 'status'>[]): boolean {
  return matches.some(({ status }) => status === 'rodando');
}

/** Sentinela rodando, ou patrulhas automáticas ligadas com pelo menos uma sentinela ativa. */
export function sentinelsNeedBackground(snapshot: Pick<SentinelsSnapshot, 'globalEnabled'> & { sentinels: readonly { enabled: boolean; lastStatus: string }[] }): boolean {
  return snapshot.sentinels.some(({ lastStatus }) => lastStatus === 'rodando')
    || (snapshot.globalEnabled && snapshot.sentinels.some(({ enabled }) => enabled));
}
