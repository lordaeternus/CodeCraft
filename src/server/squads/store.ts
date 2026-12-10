import fs from 'node:fs';
import type { CampaignRun, CampaignStatus, SquadRecipe } from '../../shared/types';
import { BUILTIN_RECIPES } from '../../shared/presets';
import { atomicWriteFileSync } from '../fsAtomic';

export interface SquadState { recipes: SquadRecipe[]; campaigns: CampaignRun[] }
export interface SquadStore { load(): SquadState; save(state: SquadState): void }

const CAMPAIGN_LIMIT = 40;
// Campanhas que ainda dependem do motor ou do usuário: nunca podem ser descartadas pelo corte.
const ACTIVE_STATUSES: ReadonlySet<CampaignStatus> = new Set<CampaignStatus>([
  'rodando', 'esperando_voce', 'aguardando_aprovacao', 'aguardando_entrega', 'pausada_erro',
]);

function normalize({ recipes, campaigns }: SquadState): SquadState {
  const ids = new Set(BUILTIN_RECIPES.map(recipe => recipe.id));
  const sorted = [...campaigns].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let room = Math.max(0, CAMPAIGN_LIMIT - sorted.filter(campaign => ACTIVE_STATUSES.has(campaign.status)).length);
  const kept = sorted.filter(campaign => {
    if (ACTIVE_STATUSES.has(campaign.status)) return true;
    if (room === 0) return false;
    room--;
    return true;
  });
  return {
    recipes: [...structuredClone(BUILTIN_RECIPES), ...recipes.filter(recipe => !recipe.builtIn && !ids.has(recipe.id))],
    campaigns: kept,
  };
}

const emptyState = (): SquadState => normalize({ recipes: [], campaigns: [] });

export function fileSquadStore(filePath: string): SquadStore {
  return {
    load() {
      let text: string;
      try { text = fs.readFileSync(filePath, 'utf8'); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return emptyState();
      }
      let saved: Partial<SquadState> | null;
      try { saved = JSON.parse(text) as Partial<SquadState> | null; }
      catch { return emptyState(); } // JSON corrompido: começa do padrão em vez de derrubar a API com erro 500
      if (!Array.isArray(saved?.recipes) || !Array.isArray(saved.campaigns)) return emptyState();
      return normalize({ recipes: saved.recipes, campaigns: saved.campaigns });
    },
    save(state) {
      atomicWriteFileSync(filePath, JSON.stringify(normalize(state), null, 2));
    },
  };
}
