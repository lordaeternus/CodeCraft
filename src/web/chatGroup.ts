import type { Activity, ChatItem } from '../shared/types';

export type GroupedEntry =
  | { type: 'item'; item: ChatItem }
  | { type: 'tools'; items: ChatItem[]; summary: string };

const actionLabels: Record<Activity, string> = {
  lendo: 'ler', testando: 'testar', editando: 'editar', comando: 'executar',
  pesquisando: 'pesquisar', delegando: 'delegar', pensando: '', nenhuma: '',
};

export function groupChatItems(items: ChatItem[]): GroupedEntry[] {
  const entries: GroupedEntry[] = [];
  let tools: ChatItem[] = [];
  function flush() {
    if (tools.length === 1) entries.push({ type: 'item', item: tools[0] });
    if (tools.length >= 2) {
      const labels = [...new Set(tools.map(({ toolActivity }) => actionLabels[toolActivity ?? 'nenhuma']).filter(Boolean))];
      entries.push({ type: 'tools', items: tools,
        summary: `${tools.length} ações técnicas${labels.length ? ` (${labels.join(', ')})` : ''}` });
    }
    tools = [];
  }
  for (const item of items) {
    if (item.kind === 'ferramenta' && !item.running) tools.push(item);
    else {
      flush();
      entries.push({ type: 'item', item });
    }
  }
  flush();
  return entries;
}
