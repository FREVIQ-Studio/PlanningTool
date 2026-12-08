// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bridge } from './core.mjs';

const root = new URL('../../', import.meta.url);
const load = (name) => readFile(new URL(name, root), 'utf8');
const delegate = randomUUID();
const ai = randomUUID();
const allowedRpc = new Set(['create_document_v2', 'save_document_v2']);
let db;

beforeAll(async () => {
  db = new PGlite({ extensions: { pg_trgm } });
  await db.exec(await load('scripts/lite/supabase-stub.sql'));
  const files = await readdir(new URL('supabase/migrations/', root));
  for (const file of files.filter((name) => name.endsWith('.sql')).sort()) await db.exec(await load(`supabase/migrations/${file}`));
  for (const [id, name] of [[delegate, 'delegate'], [ai, 'contract-ai']]) {
    await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, jsonb_build_object('display_name', $3::text))",
      [id, `${name}@example.test`, name]);
  }
  await db.query("update public.profiles set role = 'editor', status = 'active' where id = $1", [delegate]);
  await db.query("update public.profiles set role = 'ai_drafter', status = 'active', delegate_of = $1, is_ai = true where id = $2", [delegate, ai]);
}, 20000);
afterAll(async () => { await db?.close(); });

function localPostgrest() {
  return createClient('https://contract.example.test', 'sb_publishable_fixture', {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: {
      fetch: async (url, init) => {
        const rpc = new URL(url).pathname.split('/').at(-1);
        if (!allowedRpc.has(rpc)) return Response.json({ message: 'Unexpected RPC' }, { status: 404 });
        const args = JSON.parse(init.body);
        expect(Object.keys(args)).toEqual(['p']);
        try {
          const result = await db.transaction(async (tx) => {
            await tx.exec('set local role authenticated;');
            await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [ai]);
            return tx.query(`select public.${rpc}($1::jsonb) as response`, [JSON.stringify(args.p)]);
          });
          return Response.json(result.rows[0].response);
        } catch (error) {
          const status = /^PT[45]\d\d$/.test(error.code) ? Number(error.code.slice(2)) : 500;
          return Response.json({ code: error.code, details: error.detail, message: error.message }, { status });
        }
      },
    },
  });
}

it('executes the bridge create and save payloads against migrated Postgres functions under the AI role', async () => {
  const api = localPostgrest();
  const { call } = bridge({ get: async () => ({ api, secrets: [] }) });
  const draft = { title: 'AI contract draft', content: 'Initial', reason: 'Create reason', discipline: 'dev', request_id: randomUUID() };
  const created = await call('create_draft_document', draft);
  expect(created).toMatchObject({ rev_no: 1, duplicate: false });
  expect(await call('create_draft_document', draft)).toMatchObject({ id: created.id, duplicate: true });
  const stored = (await db.query('select change_note, ai_delegator from public.doc_revisions where document_id = $1', [created.id])).rows[0];
  expect(stored).toEqual({ change_note: draft.reason, ai_delegator: delegate });

  const save = { id: created.id, base_rev_no: 1, title: draft.title, content: 'Second', reason: 'Save reason', request_id: randomUUID() };
  expect(await call('save_draft', save)).toMatchObject({ rev_no: 2, duplicate: false });
  expect(await call('save_draft', save)).toMatchObject({ rev_no: 2, duplicate: true });
  await expect(call('save_draft', { ...save, request_id: randomUUID() })).rejects.toMatchObject({
    code: 'PT409', details: { reason: 'stale_base', head_rev_no: 2, by: 'contract-ai' },
  });
});
