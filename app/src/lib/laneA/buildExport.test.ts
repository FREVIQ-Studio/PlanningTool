import { expect, it, vi } from 'vitest';
import type { Build, Revision } from '../types';
import { composeBuildExport, EXPORT_LIMIT, ExportTooLarge, type ExportSnapshot } from './buildExport';

const att = '550e8400-e29b-41d4-a716-446655440000';
const snapshot: ExportSnapshot = {
  build: { id: 2, name: '1.0.0', title: 'Demo', description: 'Pinned scope' } as Build,
  items: [
    { id: 2, title: 'Source', category_name: 'UI', scope_note: '', status: 'done', document_id: 4, document_kind: 'markdown',
      pinned_revision_id: 14, pinned_version_no: 2 },
    { id: 3, title: 'Canvas', category_name: null, scope_note: '', status: 'in_progress', document_id: 5, document_kind: 'canvas',
      pinned_revision_id: 40, pinned_version_no: 1 },
  ],
};
const pinned = (content: string) => ({ id: 14, document_id: 4, version_no: 2, content }) as Revision;

it('uses snapshot revision IDs and renders a safe link for the pinned canvas', async () => {
  const revision = vi.fn(async () => pinned('Pinned content'));
  const result = await composeBuildExport(snapshot, 'md', { revision, attachment: async () => null });
  expect(revision.mock.calls).toEqual([[14]]);
  expect(result.content).toContain('Pinned content');
  expect(result.content).toContain('planningtool://open/DOC-5@v1');
});

it('embeds the pinned canvas PNG in HTML and falls back to a link if rendering fails', async () => {
  const canvas = { id: 40, document_id: 5, version_no: 1, content: 'pinned scene' } as Revision;
  const revision = vi.fn(async (id: number) => id === 40 ? canvas : pinned('Pinned content'));
  const canvasPng = vi.fn<(_: Revision) => Promise<Blob | null>>()
    .mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }))
    .mockRejectedValueOnce(new Error('render failed'));
  const readers = { revision, attachment: async () => null, canvasPng };
  const result = await composeBuildExport(snapshot, 'html', readers);
  expect(revision.mock.calls).toEqual([[14], [40]]);
  expect(canvasPng).toHaveBeenCalledWith(canvas);
  expect(result.content).toContain('src="data:image/png;base64,cG5n"');
  expect((await composeBuildExport(snapshot, 'md', readers)).content).toContain('planningtool://open/DOC-5@v1');
});

it('embeds allowed attachments in sanitized HTML and reports missing ones', async () => {
  const content = `![Diagram](att:${att})\n\n<script>bad()</script>\n\n[Report](att:6ebfa2fe-7313-4512-a13a-64436eed67df)`;
  const attachment = vi.fn(async (_rev: number, id: string) => id === att ? new Blob(['png'], { type: 'image/png' }) : null);
  const result = await composeBuildExport(snapshot, 'html', { revision: async () => pinned(content), attachment });
  expect(attachment).toHaveBeenCalledWith(14, att);
  expect(result.content).toContain('src="data:image/png;base64,cG5n"');
  expect(result.content).toContain('[첨부 누락] Report');
  expect(result.content).not.toContain('<script>');
  expect(result.missingAttachments).toBe(1);
});

it('enforces the export limit and can reuse the same snapshot without attachments', async () => {
  const blob = new Blob([], { type: 'image/png' });
  Object.defineProperty(blob, 'size', { value: EXPORT_LIMIT });
  const attachment = vi.fn(async () => blob);
  const readers = { revision: async () => pinned(`![Asset](att:${att})`), attachment };
  await expect(composeBuildExport(snapshot, 'md', readers)).rejects.toBeInstanceOf(ExportTooLarge);
  const result = await composeBuildExport(snapshot, 'md', readers, false);
  expect(attachment).toHaveBeenCalledOnce();
  expect(result.content).toContain('[첨부 누락] Asset');
  expect(result.content).toContain('첨부 1개 누락');
});
