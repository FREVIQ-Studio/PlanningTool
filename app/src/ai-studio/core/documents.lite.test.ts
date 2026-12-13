// @vitest-environment node
import { createClient } from '@supabase/supabase-js';
import { it, expect, vi } from 'vitest';
// @ts-expect-error The repository's offline PostgREST harness is JavaScript.
import { startLite } from '../../../../scripts/lite/postgrest-lite.mjs';
import { lookup, saveEdit, undoEdit, type Snapshot } from './documents';
const ctx = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../lib/supabase', () => ({
  get supabase() {
    return ctx.db;
  },
}));

it('edits and undoes a draft through the real Folio RPCs without publishing', async () => {
  const lite = await startLite();
  try {
    const me = await lite.createUser('chat_editor', { role: 'editor' });
    const db = createClient(lite.url, lite.key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input, options) => {
          // The lite adapter always returns an array, even for PostgREST object requests.
          const res = await fetch(input, options);
          if (res.ok && new Headers(options?.headers).get('accept')?.includes('pgrst.object')) {
            const rows = await res.json();
            return Response.json(rows[0] ?? null);
          }
          return res;
        },
      },
    });
    ctx.db = db;
    const session = await db.auth.signInWithPassword({ email: me.email, password: me.password });
    expect(session.error).toBeNull();
    const doc = await db.rpc('create_document', {
      p_parent_id: null,
      p_title: '예시 등대',
      p_discipline: 'dev',
      p_content: '파란 등대',
    });
    expect(doc.error).toBeNull();
    const id = Number(doc.data);
    const seen = new Map<number, Snapshot>();
    const read = () => lookup({ action: 'read', id }, seen, vi.fn(), vi.fn());
    await read();
    const change = await saveEdit(
      me.id,
      '시험 AI',
      { id, before: '파란', after: '노란' },
      seen.get(id)!,
      vi.fn(),
    );
    expect(await read()).toMatchObject({ content: '노란 등대', rev: 2 });
    await undoEdit(me.id, '시험 AI', change, vi.fn());
    expect(await read()).toMatchObject({ content: '파란 등대', rev: 3 });
    const rows = await db
      .from('doc_revisions')
      .select('version_no,change_note')
      .eq('document_id', id)
      .order('rev_no');
    expect(rows.data?.every((r) => r.version_no === null)).toBe(true);
    expect(rows.data?.[1].change_note).toContain('시험 AI');
  } finally {
    await lite.close();
  }
}, 30000);
