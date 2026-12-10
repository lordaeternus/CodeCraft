import { describe, expect, it } from 'vitest';
import type { ChatItem } from '../shared/types';
import { groupChatItems } from './chatGroup';

const tool = (id: string, toolActivity?: ChatItem['toolActivity'], running = false): ChatItem =>
  ({ id, text: id, kind: 'ferramenta', toolActivity, running });
const item = (kind: ChatItem['kind']): ChatItem => ({ id: kind, text: kind, kind, running: false });

describe('groupChatItems', () => {
  it('mantém itens isolados e conversa vazia', () => {
    const isolated = tool('1');
    expect(groupChatItems([])).toEqual([]);
    expect(groupChatItems([isolated])).toEqual([{ type: 'item', item: isolated }]);
  });

  it('resuma atividades sem repetir e preserva a ordem e as falhas', () => {
    const items = [tool('1', 'lendo'), { ...tool('2', 'testando'), failed: true }, tool('3', 'lendo'), tool('4', 'editando')];
    expect(groupChatItems(items)).toEqual([{ type: 'tools', items, summary: '4 ações técnicas (ler, testar, editar)' }]);
  });

  it('separa ações em andamento, raciocínio, plano e mensagens', () => {
    const running = tool('3', 'testando', true);
    const thought = item('pensamento');
    const plan = item('plano');
    const answer = item('ia');
    const first = [tool('1'), tool('2')];
    const last = [tool('5'), tool('6')];
    const isolated = tool('4');
    expect(groupChatItems([...first, running, isolated, thought, plan, answer, ...last])).toEqual([
      { type: 'tools', items: first, summary: '2 ações técnicas' },
      ...[running, isolated, thought, plan, answer].map((item) => ({ type: 'item', item })),
      { type: 'tools', items: last, summary: '2 ações técnicas' },
    ]);
  });
});
