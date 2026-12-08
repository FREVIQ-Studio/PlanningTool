import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { templateOptions } from '../CreateDocumentModal';
import { MarkdownDiff } from '../../diff/MarkdownDiff';
import type { DocumentRow, Revision } from '../../lib/types';

afterEach(cleanup);

it('registers all five markdown templates in the create-document slot', () => {
  expect(templateOptions.map((option) => option.id)).toEqual(['system-feature', 'ui-screen', 'monster', 'asset-3d', 'balance']);
  for (const option of templateOptions) {
    expect(option.kind).toBe('markdown');
    expect(option.initialContent()).toMatch(/^#{1,6} /);
  }
  expect(templateOptions.find((option) => option.id === 'balance')?.initialContent()).toContain('|');
});

it('lets reviewers switch to table comparisons and highlights duplicate IDs and changed cells', () => {
  const table = (count: number) => `## Rates\n\n| ID | Count |\n| --- | ---: |\n| A | 3 |\n| A | ${count} |\n`;
  const from = { id: 1, rev_no: 1, version_no: 1, content: table(5) } as Revision;
  const to = { id: 2, rev_no: 2, version_no: null, content: table(8) } as Revision;
  render(<MarkdownDiff doc={{} as DocumentRow} from={from} to={to} />);
  fireEvent.click(screen.getByRole('button', { name: '표' }));
  expect(screen.getByText(/첫 열이 중복된 행/)).toBeTruthy();
  const changed = within(screen.getByRole('table')).getByText('8');
  expect(changed.tagName).toBe('INS');
  expect(changed.parentElement?.querySelector('del')?.textContent).toBe('5');
});
