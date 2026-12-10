import { describe, expect, it } from 'vitest';
import type { QuestionView } from '../shared/types';
import { buildAnswers, draftOf, patchDraft } from './answers';

const single: QuestionView = {
  id: 'id', header: '', question: 'Qual opção?', multi: false,
  options: [{ label: 'Opção', value: 'valor', description: '' }],
};
const multi = { ...single, id: 'multi', multi: true };
const selected = { selected: ['valor'], other: '' };
const empty = { selected: [], other: '  ' };

describe('buildAnswers', () => {
  it('retorna o valor marcado para escolha única', () => {
    expect(buildAnswers([single], { id: selected })).toEqual({ id: 'valor' });
  });
  it('prioriza outra resposta sobre a opção marcada', () => {
    expect(buildAnswers([single], { id: { ...selected, other: ' outra ' } })).toEqual({ id: 'outra' });
  });
  it('retorna a lista de valores para múltipla escolha', () => {
    expect(buildAnswers([multi], { multi: { ...selected, selected: ['valor', 'segundo'] } }))
      .toEqual({ multi: ['valor', 'segundo'] });
  });
  it('retorna texto livre mesmo para múltipla escolha', () => {
    expect(buildAnswers([multi], { multi: { selected: [], other: ' outra ' } })).toEqual({ multi: 'outra' });
  });
  it('retorna null para pergunta sem resposta', () => {
    expect(buildAnswers([single], { id: empty })).toBeNull();
    expect(buildAnswers([multi], { multi: empty })).toBeNull();
  });
  it('retorna null se uma das duas perguntas estiver sem resposta', () => {
    expect(buildAnswers([single, multi], { id: selected, multi: empty })).toBeNull();
  });
  it('retorna null quando falta um rascunho', () => {
    expect(buildAnswers([single], {})).toBeNull();
  });
});

describe('buildAnswers: múltipla escolha com "Outra resposta"', () => {
  it('preserva as opções marcadas e a outra resposta', () => {
    expect(buildAnswers([multi], { multi: { selected: ['a', 'b'], other: ' outra ' } }))
      .toEqual({ multi: ['a', 'b', 'outra'] });
  });
  it('não duplica a outra resposta quando ela repete uma opção marcada', () => {
    expect(buildAnswers([multi], { multi: { selected: ['a'], other: 'a' } })).toEqual({ multi: ['a'] });
  });
  it('escolha única continua priorizando a outra resposta', () => {
    expect(buildAnswers([single], { id: { selected: ['valor'], other: 'texto' } })).toEqual({ id: 'texto' });
  });
});

describe('buildAnswers: pergunta sem opções', () => {
  const free: QuestionView = { ...single, id: 'livre', options: [] };
  const freeMulti: QuestionView = { ...free, id: 'livreMulti', multi: true };
  it('exige texto', () => {
    expect(buildAnswers([free], { livre: empty })).toBeNull();
    expect(buildAnswers([freeMulti], { livreMulti: empty })).toBeNull();
  });
  it('devolve o texto digitado', () => {
    expect(buildAnswers([free], { livre: { selected: [], other: ' resposta ' } })).toEqual({ livre: 'resposta' });
    expect(buildAnswers([freeMulti], { livreMulti: { selected: [], other: 'resposta' } })).toEqual({ livreMulti: 'resposta' });
  });
});

describe('patchDraft / draftOf', () => {
  it('parte do estado anterior em vez de uma cópia antiga', () => {
    const first = patchDraft({}, 'id', { selected: ['a'] });
    const second = patchDraft(first, 'id', { other: 'x' });
    expect(second.id).toEqual({ selected: ['a'], other: 'x' });
  });
  it('mantém os rascunhos das outras perguntas', () => {
    const drafts = patchDraft({ outra: { selected: ['z'], other: '' } }, 'id', { other: 'x' });
    expect(drafts.outra).toEqual({ selected: ['z'], other: '' });
    expect(draftOf(drafts, 'id').other).toBe('x');
  });
  it('devolve rascunho vazio sem herdar chaves do protótipo', () => {
    expect(draftOf({}, 'constructor')).toEqual({ selected: [], other: '' });
  });
});
