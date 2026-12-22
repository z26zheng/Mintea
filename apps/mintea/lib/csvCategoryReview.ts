import type { AccountRow, CsvCategorySuggestion, CsvImportApproval, CsvReviewedCategory } from '@mintea/core';

export type CategoryChoices = ReadonlyMap<string, CsvCategorySuggestion>;

/** Keep the row numbers and category identity the reader actually selected.
 * Adding a possible match later must never silently extend an earlier choice. */
export function toggleCsvCategory(choices: CategoryChoices, suggestion: CsvCategorySuggestion): CategoryChoices {
  const next = new Map(choices);
  const { category, group, lines } = suggestion;
  if (next.has(category.id)) next.delete(category.id);
  else next.set(category.id, { source: suggestion.source, lines: [...lines], category: { ...category }, group: { ...group } });
  return next;
}

function stillMatches(choice: CsvCategorySuggestion, current?: CsvCategorySuggestion): boolean {
  if (!current) return false;
  const { category, group, lines } = choice;
  return current.category.id === category.id && current.category.name === category.name
    && current.category.household_id === category.household_id && current.category.updated_at === category.updated_at
    && current.group.id === group.id && current.group.name === group.name && current.group.type === group.type
    && current.source === choice.source && current.lines.length === lines.length
    && lines.every((line, index) => line === current.lines[index]);
}

export function reviewedCsvCategories(choices: CategoryChoices, suggestions: readonly CsvCategorySuggestion[]) {
  const byLine = new Map<number, string>();
  const assignments: CsvReviewedCategory[] = [];
  const current = new Map(suggestions.map((entry) => [entry.category.id, entry]));
  for (const [id, choice] of choices) {
    if (!stillMatches(choice, current.get(id))) return null;
    const { category, group } = choice;
    for (const line of choice.lines) {
      if (byLine.has(line)) return null;
      byLine.set(line, category.name);
      assignments.push({ line, categoryId: id, name: category.name, updatedAt: category.updated_at,
        groupId: group.id, groupName: group.name, groupType: group.type });
    }
  }
  return { byLine, assignments: assignments.sort((a, b) => a.line - b.line) };
}

export function csvCategoryApproval(account: AccountRow,
  assignments: CsvReviewedCategory[]): Pick<CsvImportApproval, 'categoryReview'> {
  if (!assignments.length) return {};
  const { name, owner_user_id, household_id, visibility, type } = account;
  return { categoryReview: { destination: { name, owner_user_id, household_id, visibility, type }, assignments } };
}
