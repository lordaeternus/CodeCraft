import { describe, expect, it } from 'vitest';
import { filterBoardHeroes, filterCommands } from './filter';

const heroes = [
  { title: 'Revisar autenticação', projectId: 'a', model: 'Claude', branch: 'feat/sessão' },
  { title: 'Revisar autenticação', projectId: 'b', model: 'GPT', branch: null },
];
const projects = new Map([['a', 'CodeCraft'], ['b', 'Loja']]);

describe('busca do Quadro', () => {
  it('busca título, projeto, modelo e ramo sem depender de acentos ou caixa', () => {
    expect(filterBoardHeroes(heroes, projects, ' AUTENTICACAO   codecraft CLAUDE sessao ', '')).toEqual([heroes[0]]);
    expect(filterBoardHeroes(heroes, projects, 'loja', '')).toEqual([heroes[1]]);
  });

  it('combina projeto e busca; aceita busca vazia e ramo ausente', () => {
    expect(filterBoardHeroes(heroes, projects, 'revisar', 'b')).toEqual([heroes[1]]);
    expect(filterBoardHeroes(heroes, projects, 'claude', 'b')).toEqual([]);
    expect(filterBoardHeroes(heroes, projects, '  ', '')).toEqual(heroes);
  });
});

describe('busca da Paleta', () => {
  const commands = [
    { title: 'Próxima pendência' },
    { title: 'Revisar sessão', detail: 'Loja · Em execução', keywords: 'Claude' },
    { title: 'CodeCraft', detail: 'Nível 4' },
  ];
  it('filtra ações, tarefas e projetos pela mesma busca sem acentos', () => {
    expect(filterCommands(commands, 'PROXIMA')).toEqual([commands[0]]);
    expect(filterCommands(commands, 'sessao execucao claude')).toEqual([commands[1]]);
    expect(filterCommands(commands, 'codecraft nivel')).toEqual([commands[2]]);
    expect(filterCommands(commands, 'sem resultado')).toEqual([]);
    expect(filterCommands(commands, '')).toEqual(commands);
  });
});
