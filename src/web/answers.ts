import type { Answers, QuestionView } from '../shared/types';

export interface AnswerDraft { selected: string[]; other: string }

export const emptyDraft: AnswerDraft = { selected: [], other: '' };

/** Rascunho de uma pergunta; usa sempre o valor mais recente (nunca uma cópia de closure). */
export function draftOf(drafts: Record<string, AnswerDraft>, id: string): AnswerDraft {
  return Object.hasOwn(drafts, id) ? drafts[id] : emptyDraft;
}

/** Aplica uma alteração ao rascunho de uma pergunta partindo do estado anterior, sem perder o que outro evento acabou de gravar. */
export function patchDraft(drafts: Record<string, AnswerDraft>, id: string, patch: Partial<AnswerDraft>): Record<string, AnswerDraft> {
  return { ...drafts, [id]: { ...draftOf(drafts, id), ...patch } };
}

export function buildAnswers(questions: QuestionView[], drafts: Record<string, AnswerDraft>): Answers | null {
  const entries: [string, string | string[]][] = [];
  for (const { id, multi } of questions) {
    const draft = Object.hasOwn(drafts, id) ? drafts[id] : undefined;
    if (!draft) return null;
    const other = draft.other.trim();
    let answer: string | string[] | undefined;
    if (multi) {
      // Em múltipla escolha, as opções marcadas e a "Outra resposta" valem juntas.
      if (!draft.selected.length) answer = other;
      else answer = other && !draft.selected.includes(other) ? [...draft.selected, other] : draft.selected;
    } else {
      answer = other || draft.selected[0];
    }
    if (!answer?.length) return null;
    entries.push([id, answer]);
  }
  return Object.fromEntries(entries);
}
