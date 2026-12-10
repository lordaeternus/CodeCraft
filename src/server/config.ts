import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMapSlot } from '../shared/layout';
import { atomicWriteFileSync } from './fsAtomic';
import { isFactionColor, type FactionColor } from '../shared/types';
import type { T3Project } from './t3/api';
import type { GuarnicaoConfig } from './world/projects';

export interface ConfigStore { load(): GuarnicaoConfig; save(c: GuarnicaoConfig): void }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function fileConfigStore(filePath: string): ConfigStore {
  return {
    load() {
      const config: GuarnicaoConfig = { rootFolder: '', hidden: [], slots: {}, colors: {} };
      let data: unknown;
      try { data = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return config; }
      if (!isRecord(data)) return config;
      if (typeof data.rootFolder === 'string') config.rootFolder = data.rootFolder;
      if (typeof data.obsidianVaultPath === 'string') config.obsidianVaultPath = data.obsidianVaultPath;
      if (Array.isArray(data.hidden)) {
        config.hidden = data.hidden.filter((id): id is string => typeof id === 'string');
      }
      if (isRecord(data.slots)) {
        config.slots = Object.fromEntries(Object.entries(data.slots)
          .filter((entry): entry is [string, number] => isMapSlot(entry[1])));
      }
      if (isRecord(data.colors)) {
        config.colors = Object.fromEntries(Object.entries(data.colors)
          .filter((entry): entry is [string, FactionColor] => isFactionColor(entry[1])));
      }
      return config;
    },
    save(c) {
      atomicWriteFileSync(filePath, JSON.stringify(c, null, 2));
    },
  };
}

export function defaultObsidianVault(home = os.homedir()): string {
  const vault = path.join(home, 'Documents', 'Obsidian Vault');
  try { return fs.statSync(vault).isDirectory() ? vault : ''; } catch { return ''; }
}

export function defaultRootFolder(projects: T3Project[]): string {
  const counts = new Map<string, { folder: string; count: number }>();
  for (const { workspaceRoot } of projects) {
    const folder = path.dirname(workspaceRoot);
    const key = folder.toLowerCase();
    const existing = counts.get(key);
    if (existing) existing.count++;
    else counts.set(key, { folder, count: 1 });
  }
  let best = { folder: '', count: 0 };
  for (const entry of counts.values()) if (entry.count > best.count) best = entry;
  return best.folder;
}
