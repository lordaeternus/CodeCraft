import type { ModelOption, SlashCommandView } from '../../shared/types';
import { requestRpc, type CommandDeps } from './commands';

type ModelDetails = Pick<ModelOption, 'label' | 'reasoning'>;
export type ModelCatalog = Map<string, Map<string, ModelDetails>>;

const reasoningIds = new Set(['effort', 'thinking', 'thought_level', 'reasoningEffort']);

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function parseReasoning(value: unknown): ModelOption['reasoning'] {
  if (!Array.isArray(value)) return;
  const descriptor = value.map(record).find(entry =>
    entry?.type === 'select' && (entry.role === 'reasoning' ||
      (typeof entry.id === 'string' && reasoningIds.has(entry.id))));
  if (typeof descriptor?.id !== 'string' || !descriptor.id || !Array.isArray(descriptor.options)) return;

  const options: NonNullable<ModelOption['reasoning']>['options'] = [];
  let defaultId: string | null = null;
  for (const rawOption of descriptor.options) {
    const option = record(rawOption);
    if (typeof option?.id !== 'string' || !option.id) continue;
    options.push({ id: option.id, label: typeof option.label === 'string' && option.label ? option.label : option.id });
    if (option.isDefault === true) defaultId ??= option.id;
  }
  if (!options.length) return;
  const currentValue = descriptor.currentValue;
  return { id: descriptor.id, options, default: defaultId ?? options.find(option => option.id === currentValue)?.id ?? null };
}

export function parseModelCatalog(value: unknown): ModelCatalog {
  const catalog: ModelCatalog = new Map();
  const providers = record(value)?.providers;
  if (!Array.isArray(providers)) return catalog;
  for (const rawProvider of providers) {
    const provider = record(rawProvider);
    if (typeof provider?.instanceId !== 'string' || !provider.instanceId || !Array.isArray(provider.models)) continue;
    const models = new Map<string, ModelDetails>();
    for (const rawModel of provider.models) {
      const model = record(rawModel);
      if (typeof model?.slug !== 'string' || !model.slug || typeof model.name !== 'string' || !model.name) continue;
      // Nos modelos do omniroute o nível de raciocínio já faz parte do próprio modelo.
      const omniroute = model.slug.startsWith('omniroute') ||
        (typeof model.subProvider === 'string' && model.subProvider.startsWith('omniroute'));
      const reasoning = omniroute ? undefined : parseReasoning(record(model.capabilities)?.optionDescriptors);
      models.set(model.slug, { label: model.name, ...(reasoning && { reasoning }) });
    }
    if (models.size) catalog.set(provider.instanceId, models);
  }
  return catalog;
}

/** Resposta crua de server.getConfig (modelos, comandos e skills de todos os provedores). */
export async function fetchServerConfig(origin: string, token: string, deps?: Partial<Omit<CommandDeps, 'newId'>>) {
  const result = await requestRpc(origin, token, 'server.getConfig', {}, deps);
  return result.ok ? { ok: true as const, data: result.value } : result;
}

export interface CommandCatalogEntry { commands: SlashCommandView[]; snapshots: { cwd: string; commands: SlashCommandView[] }[] }
export type CommandCatalog = Map<string, CommandCatalogEntry>;

const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function parseCommands(source: Record<string, unknown>): SlashCommandView[] {
  const skills = new Map<string, Record<string, unknown>>();
  for (const raw of Array.isArray(source.skills) ? source.skills : []) {
    const skill = record(raw);
    const name = text(skill?.name, 80);
    if (skill && name && skill.enabled !== false && skill.userInvocable !== false) skills.set(name, skill);
  }
  const commands = new Map<string, SlashCommandView>();
  const listedSkills = new Set<string>();
  for (const raw of Array.isArray(source.slashCommands) ? source.slashCommands : []) {
    const command = record(raw);
    const name = text(command?.name, 80);
    if (!command || !name || /[\s/]/.test(name) || commands.has(name)) continue;
    const skillName = name.startsWith('skill:') ? name.slice(6) : name;
    const isSkill = skills.has(skillName);
    if (isSkill) listedSkills.add(skillName);
    commands.set(name, { name, description: text(command.description, 240), hint: text(record(command.input)?.hint, 120), kind: isSkill ? 'skill' : 'comando' });
  }
  for (const [name, skill] of skills) {
    if (listedSkills.has(name) || commands.has(name) || /[\s/]/.test(name)) continue;
    commands.set(name, { name, description: text(skill.shortDescription, 240) || text(skill.description, 240), hint: '', kind: 'skill' });
  }
  return [...commands.values()].slice(0, 400);
}

export function parseCommandCatalog(value: unknown): CommandCatalog {
  const catalog: CommandCatalog = new Map();
  const providers = record(value)?.providers;
  if (!Array.isArray(providers)) return catalog;
  for (const rawProvider of providers) {
    const provider = record(rawProvider);
    if (typeof provider?.instanceId !== 'string' || !provider.instanceId) continue;
    const snapshots = (Array.isArray(provider.workspaceSnapshots) ? provider.workspaceSnapshots : []).flatMap((raw) => {
      const snapshot = record(raw);
      return snapshot && typeof snapshot.cwd === 'string' && snapshot.cwd ? [{ cwd: snapshot.cwd, commands: parseCommands(snapshot) }] : [];
    });
    catalog.set(provider.instanceId, { commands: parseCommands(provider), snapshots });
  }
  return catalog;
}
