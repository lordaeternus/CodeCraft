import { describe, expect, it } from 'vitest';
import { diarySummary, missionDraft, splitObsidianTodos } from './obsidianView';

const todo = (lineIndex: number, done: boolean) => ({ lineIndex, done, text: `Pendência ${lineIndex}` });

describe('memória do projeto', () => {
  it('corta só o título da missão e mantém a nota e o texto inteiro', () => {
    const text = 'Revisar a seção de pendências. '.repeat(4).trim();
    expect(missionDraft(text, 'Projeto - Memória.md')).toEqual({
      draftTitle: text.slice(0, 72),
      draftText: `Pendência da memória do projeto (Projeto - Memória.md):\n\n${text}\n\nLeia a memória do projeto antes de agir e proponha o plano se houver decisões importantes.`,
    });
  });

  it('separa as pendências sem perder a ordem ou os índices da nota', () => {
    const todos = [todo(4, false), todo(7, true), todo(9, false), todo(11, true)];
    expect(splitObsidianTodos(todos)).toEqual({ open: [todos[0], todos[2]], done: [todos[1], todos[3]] });
    expect(splitObsidianTodos([])).toEqual({ open: [], done: [] });
  });

  it('preenche o resumo com até 500 caracteres da resposta e até cinco arquivos', () => {
    const reply = 'A'.repeat(500);
    const files = Array.from({ length: 6 }, (_, i) => ({ path: `arquivo-${i}.ts`, changes: 1 }));
    expect(diarySummary(`${reply}fim`, files)).toBe(`${reply}\n\nArquivos alterados:\n- arquivo-0.ts\n- arquivo-1.ts\n- arquivo-2.ts\n- arquivo-3.ts\n- arquivo-4.ts`);
  });

  it('omite seções sem dados e respeita o limite de tamanho do Diário', () => {
    expect(diarySummary(undefined, [])).toBe('');
    expect(diarySummary('Terminei a revisão.', [])).toBe('Terminei a revisão.');
    expect(diarySummary(undefined, [{ path: 'README.md', changes: 1 }])).toBe('Arquivos alterados:\n- README.md');
    expect(diarySummary(undefined, [{ path: 'a'.repeat(4000), changes: 1 }])).toHaveLength(3000);
  });
});
