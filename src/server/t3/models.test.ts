import { expect, it, vi } from 'vitest';
import { requestRpc, type SocketLike } from './commands';
import { parseCommandCatalog, parseModelCatalog, type ModelCatalog } from './models';

const levels = (...ids: string[]) => ids.map(id => ({ id, label: id[0].toUpperCase() + id.slice(1) }));
const thinking = levels('off', 'minimal', 'low', 'medium', 'high');
const effort = [...levels('low', 'medium', 'high'), { id: 'xhigh', label: 'Extra High' }, ...levels('max', 'ultrathink')];
const thoughtLevel = [...levels('low', 'medium', 'high'), { id: 'xhigh', label: 'Extra' }];

const value = {
  auth: { token: 'not part of the catalog' },
  providers: [
    {
      instanceId: 'pi', enabled: true, status: 'ready',
      models: [{
        slug: 'omniroute-oracle/gpt-6.2-sol-medium', name: 'omni-gpt-6.2-sol-medium (Médio)', subProvider: 'omniroute-oracle',
        capabilities: { optionDescriptors: [{ id: 'thinking', label: 'Thinking', type: 'select', options: thinking }] },
      }],
    },
    {
      instanceId: 'claudeAgent', enabled: true, status: 'ready',
      models: [{
        slug: 'claude-opus-5-5', name: 'Claude Opus 5.5', capabilities: { optionDescriptors: [
          { id: 'effort', label: 'Reasoning', type: 'select', options: effort.map(option => ({ ...option, isDefault: option.id === 'medium' })), currentValue: 'high' },
          { id: 'ultracode', type: 'boolean' }, { id: 'fastMode', type: 'boolean' },
        ] },
      }],
    },
    {
      instanceId: 'antigravity', enabled: true, status: 'ready',
      models: [{
        slug: 'gemini-4-neon', name: 'Gemini 4 Neon', capabilities: { optionDescriptors: [
          { id: 'thought_level', label: 'Thinking Level', type: 'select', options: thoughtLevel, currentValue: 'high', role: 'reasoning' },
        ] },
      }],
    },
  ],
};

it('extracts only model names and reasoning from all three providers', () => {
  const expected: ModelCatalog = new Map<string, NonNullable<ReturnType<ModelCatalog['get']>>>([
    ['pi', new Map([['omniroute-oracle/gpt-6.2-sol-medium', { label: 'omni-gpt-6.2-sol-medium (Médio)' }]])],
    ['claudeAgent', new Map([['claude-opus-5-5', {
      label: 'Claude Opus 5.5', reasoning: { id: 'effort', options: effort, default: 'medium' },
    }]])],
    ['antigravity', new Map([['gemini-4-neon', {
      label: 'Gemini 4 Neon', reasoning: { id: 'thought_level', options: thoughtLevel, default: 'high' },
    }]])],
  ]);
  expect(parseModelCatalog(value)).toEqual(expected);
});

it('omits reasoning for omniroute models by subProvider or by slug, keeping the label', () => {
  const descriptors = { optionDescriptors: [{ id: 'thinking', type: 'select', options: thinking }] };
  const catalog = parseModelCatalog({ providers: [{ instanceId: 'pi', models: [
    { slug: 'x/by-sub', name: 'By sub', subProvider: 'omniroute-oracle', capabilities: descriptors },
    { slug: 'omniroute-x/by-slug', name: 'By slug', capabilities: descriptors },
    { slug: 'other/model', name: 'Other', subProvider: 'other', capabilities: descriptors },
  ] }] });
  expect(catalog.get('pi')?.get('x/by-sub')).toEqual({ label: 'By sub' });
  expect(catalog.get('pi')?.get('omniroute-x/by-slug')).toEqual({ label: 'By slug' });
  expect(catalog.get('pi')?.get('other/model')?.reasoning?.id).toBe('thinking');
});

it('returns an empty catalog for malformed data', () => {
  for (const malformed of [null, 'invalid', { providers: {} }, { providers: [null, { instanceId: 'pi', models: [null, { slug: 'x' }] }] }]) {
    expect(parseModelCatalog(malformed).size).toBe(0);
  }
});

it('uses the first matching select, falls back on option ids, and ignores an invalid default', () => {
  const catalog = parseModelCatalog({ providers: [{ instanceId: 'pi', models: [
    { slug: 'plain', name: 'Plain', capabilities: { optionDescriptors: [{ id: 'thinking', type: 'boolean' }] } },
    { slug: 'custom', name: 'Custom', capabilities: { optionDescriptors: [
      null, { id: 'unrelated', type: 'select' },
      { id: 'custom-level', type: 'select', role: 'reasoning', options: [null, { id: '' }, { id: 'low' }], currentValue: 'invalid' },
      { id: 'reasoningEffort', type: 'select', options: levels('high') },
    ] } },
  ] }] });
  expect(catalog.get('pi')?.get('plain')).toEqual({ label: 'Plain' });
  expect(catalog.get('pi')?.get('custom')).toEqual({
    label: 'Custom', reasoning: { id: 'custom-level', options: [{ id: 'low', label: 'low' }], default: null },
  });
});

it('requests server.getConfig using the shared ticket RPC and the value parses into the catalog', async () => {
  const origin = 'http://127.0.0.1:3773';
  const socket: SocketLike = { send: vi.fn(), close: vi.fn(), onopen: null, onmessage: null, onerror: null, onclose: null };
  const fetcher = vi.fn().mockResolvedValue({ status: 200, text: async () => '{"ticket":"a+b"}' });
  const openSocket = vi.fn(() => socket);
  const result = requestRpc(origin, 'fake-token', 'server.getConfig', {}, { fetcher, openSocket });
  await Promise.resolve();
  await Promise.resolve();
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(`${origin}/api/auth/websocket-ticket/rpc`, {
    method: 'POST', headers: { Authorization: 'Bearer fake-token', 'x-t3-orchestration-protocol': '2' }, signal: expect.any(AbortSignal),
  });
  expect(openSocket).toHaveBeenCalledExactlyOnceWith('ws://127.0.0.1:3773/ws?wsTicket=a%2Bb&orchestrationProtocol=2');
  socket.onopen?.(null);
  expect(socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ _tag: 'Request', id: '1', tag: 'server.getConfig', payload: {}, headers: [] }));
  socket.onmessage?.({ data: JSON.stringify({ _tag: 'Exit', requestId: '1', exit: { _tag: 'Success', value } }) });
  const response = await result;
  expect(response).toEqual({ ok: true, value });
  expect(response.ok && parseModelCatalog(response.value)).toEqual(parseModelCatalog(value));
  expect(socket.close).toHaveBeenCalledTimes(1);
});

const commandConfig = { providers: [{
  instanceId: 'claudeAgent',
  slashCommands: [
    { name: 'compact', description: 'Resume a conversa', input: { hint: '<instruções>' } },
    { name: 'esquadrao', description: 'Fluxo de entrega' },
    { name: 'com espaco' }, { name: 'compact' },
  ],
  skills: [
    { name: 'esquadrao', description: 'Fluxo de entrega', enabled: true },
    { name: 'so-skill', shortDescription: 'Curta', description: 'Longa', enabled: true },
    { name: 'desligada', enabled: false }, { name: 'interna', enabled: true, userInvocable: false },
  ],
  workspaceSnapshots: [{ cwd: 'C:\\ProjetosExemplo\\X', slashCommands: [{ name: 'local' }], skills: [] }, { cwd: '' }],
}, { instanceId: '' }] };

it('parses the slash commands and skills of a provider without duplicates or hidden skills', () => {
  const entry = parseCommandCatalog(commandConfig).get('claudeAgent');
  expect(entry?.commands.map(command => command.name)).toEqual(['compact', 'esquadrao', 'so-skill']);
  expect(entry?.commands[0]).toMatchObject({ kind: 'comando', hint: '<instruções>' });
  expect(entry?.commands[1]).toMatchObject({ kind: 'skill' });
  expect(entry?.commands[2]).toMatchObject({ kind: 'skill', description: 'Curta' });
});

it('keeps only the workspace snapshots that have a folder', () => {
  const entry = parseCommandCatalog(commandConfig).get('claudeAgent');
  expect(entry?.snapshots).toHaveLength(1);
  expect(entry?.snapshots[0].cwd).toBe('C:\\ProjetosExemplo\\X');
  expect(entry?.snapshots[0].commands.map(command => command.name)).toEqual(['local']);
  expect(parseCommandCatalog(commandConfig).size).toBe(1);
});

it('returns an empty command catalog for a malformed config', () => {
  expect(parseCommandCatalog(null).size).toBe(0);
});
