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
    // Compare one query per document with paginated batch reads on the same RLS-backed fixture.
    for (let i = 1; i < 300; i++) {
      const { error } = await db.rpc('create_document', {
        p_parent_id: null,
        p_title: '별빛 항구 ' + i,
        p_discipline: 'dev',
        p_content: '파도와 바람 '.repeat(150) + (i === 299 ? '은색유리병' : ''),
      });
      expect(error).toBeNull();
    }
    const start = performance.now();
    const heads = await db.from('v_documents').select('head_rev_id').order('id');
    expect(heads.data).toHaveLength(300);
    let count = 0;
    for (const d of heads.data!) {
      const { data } = await db.from('doc_revisions').select('content').eq('id', d.head_rev_id).single();
      if (data?.content.includes('은색유리병')) count++;
    }
    expect(count).toBe(1);
    const split = performance.now();
    let offset: number | null = 0;
    const hits = [];
    while (offset !== null) {
      const page = await lookup({ action: 'search', query: '은색유리병', offset }, seen, vi.fn(), vi.fn());
      if (!page.items) throw Error('unexpected page');
      hits.push(...page.items);
      if (page.next !== null && page.next <= offset) throw Error('cursor');
      offset = page.next;
    }
    console.info(
      '300 docs ms (individual,batched)',
      Math.round(split - start),
      Math.round(performance.now() - split),
    );
    expect(hits).toHaveLength(1);
  } finally {
    await lite.close();
  }
}, 90000);
