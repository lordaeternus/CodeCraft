import fs from 'node:fs';
import type { BriefingItem, SentinelConfig } from '../../shared/types';
import { atomicWriteFileSync } from '../fsAtomic';

export interface SentinelState {
  globalEnabled: boolean;
  lastSeenBriefingAt: string | null;
  sentinels: SentinelConfig[];
  briefing: BriefingItem[];
}
export interface SentinelStore { load(): SentinelState; save(state: SentinelState): void }
export const BRIEFING_LIMIT = 60;

const emptyState = (): SentinelState => ({ globalEnabled: false, lastSeenBriefingAt: null, sentinels: [], briefing: [] });

export function fileSentinelStore(filePath: string): SentinelStore {
  return {
    load() {
      let text: string;
      try { text = fs.readFileSync(filePath, 'utf8'); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return emptyState();
      }
      let saved: SentinelState | null;
      try { saved = JSON.parse(text) as SentinelState | null; }
      catch { return emptyState(); } // JSON corrompido: começa do padrão em vez de derrubar a API com erro 500
      if (!Array.isArray(saved?.sentinels) || !Array.isArray(saved.briefing)) return emptyState();
      return { ...saved, globalEnabled: saved.globalEnabled === true, lastSeenBriefingAt: saved.lastSeenBriefingAt ?? null };
    },
    save(state) {
      const briefing = [...state.briefing].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, BRIEFING_LIMIT);
      atomicWriteFileSync(filePath, JSON.stringify({ ...state, briefing }, null, 2));
    },
  };
}
