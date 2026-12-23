import { runsToPlainText, type TextRun } from '../library/TextRuns';

export interface CompactChoiceCandidate {
  content?: TextRun[] | null;
  images?: readonly unknown[] | null;
}

const COMPACT_CHOICE_MAX_LENGTH = 45;

export function isCompactChoiceGrid(choices: readonly CompactChoiceCandidate[]): boolean {
  if (choices.length < 2) return false;
  return choices.every((choice) => {
    if (choice.images?.length) return false;
    const text = runsToPlainText(choice.content).trim();
    if (text.length > COMPACT_CHOICE_MAX_LENGTH) return false;
    if (text.includes('\n')) return false;
    if (text.includes('$$') || text.includes('\\begin{')) return false;
    return true;
  });
}
