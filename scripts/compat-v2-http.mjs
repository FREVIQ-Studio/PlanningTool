// 원격 개발 PostgREST에서 v0.2 앱이 보내는 요청이 그대로 통하는지 확인한다 (서버 변경 전후 비교용).
// 조회만 하고, 저장은 "내용이 같아 새 리비전을 만들지 않는" 요청 한 번뿐이다.
//   node scripts/compat-v2-http.mjs
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { loadEnv } from './lib/env.mjs';

const env = loadEnv(fileURLToPath(new URL('..', import.meta.url)));
const sb = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const ok = ({ error, data }, what) => { assert.ok(!error, `${what} 실패 (${error?.code} ${error?.message ?? ''})`); return data; };
let n = 0;
const check = async (what, fn) => { await fn(); n++; };

try {
  ok(await sb.auth.signInWithPassword({ email: 'planner@planningtool.test', password: env.DEV_SEED_PASSWORD }), '개발 작성자 로그인');
  const builds = ok(await sb.from('builds').select('*').order('id'), 'builds');
  const buildId = builds.at(-1)?.id ?? null;
  await check('get_sync_state', async () => { const s = ok(await sb.rpc('get_sync_state', { p_since: 0 }), 'get_sync_state'); assert.ok(s && typeof s === 'object'); });
  await check('get_home', async () => { const h = ok(await sb.rpc('get_home'), 'get_home'); assert.ok(Array.isArray(h.recent_changes)); });
  await check('get_my_profile', async () => { ok(await sb.rpc('get_my_profile'), 'get_my_profile'); });
  await check('get_notifications', async () => { ok(await sb.rpc('get_notifications', { p_before: null, p_limit: 20 }), 'get_notifications'); });
  await check('get_issue_stats', async () => { ok(await sb.rpc('get_issue_stats', { p_build_id: buildId }), 'get_issue_stats'); });
  await check('get_dashboard_series', async () => { ok(await sb.rpc('get_dashboard_series', { p_build_id: buildId }), 'get_dashboard_series'); });
  await check('get_lane_a_counts', async () => { ok(await sb.rpc('get_lane_a_counts', { p_build_id: buildId }), 'get_lane_a_counts'); });
  await check('list_issues', async () => { assert.ok(Array.isArray(ok(await sb.rpc('list_issues', { p_filter: {}, p_cursor: null, p_limit: 20 }), 'list_issues'))); });
  await check('search', async () => { assert.ok(Array.isArray(ok(await sb.rpc('search', { p_q: '기획서' }), 'search'))); });
  // v0.2가 읽는 뷰·표: 열은 끝에만 더했으므로 * 조회와 이전 열 이름이 그대로여야 한다
  for (const [table, cols] of [
    ['v_documents', 'id,title,kind,discipline,head_rev_id,head_rev_no,publish_state,latest_version_no,updated_by_name,created_by_name'],
    ['v_issues', '*'], ['v_build_items', '*'], ['v_revisions', '*'], ['v_change_log', '*'], ['v_unassigned_items', '*'],
    ['v_unlinked_documents', '*'], ['v_issue_spec_links', '*'], ['v_edit_leases', '*'], ['profiles', 'id,display_name,role,status,discipline'],
    ['categories', '*'], ['comments', '*'], ['attachments', '*'], ['app_meta', '*'],
  ]) await check(table, async () => { ok(await sb.from(table).select(cols).limit(5), table); });
  await check('save_document 무변경', async () => {
    const [doc] = ok(await sb.from('v_documents').select('id,head_rev_id,head_rev_no').eq('kind', 'markdown').is('deleted_at', null).limit(1), 'v_documents');
    const rev = ok(await sb.from('doc_revisions').select('title,content').eq('id', doc.head_rev_id).single(), 'doc_revisions');
    const r = ok(await sb.rpc('save_document', { p_id: doc.id, p_base_rev_no: doc.head_rev_no, p_title: rev.title, p_content: rev.content, p_change_note: null }), 'save_document');
    assert.ok(r.unchanged && r.rev_no === doc.head_rev_no, '내용이 같으면 새 리비전을 만들지 않는다');
  });
  await check('delete_item 권한 검사', async () => {
    // 없는 항목 삭제: 기존 RPC가 그대로 있고 404로 답한다 (v0.2 앱의 삭제 버튼)
    const { error } = await sb.rpc('delete_item', { p_id: 999999999, p_reason: '호환성 확인' });
    assert.ok(error && ['PT404', 'PT403'].includes(error.code), `delete_item 응답 ${error?.code}`);
  });
  console.log(`원격 v0.2 HTTP 호환성 통과: ${n}개 요청`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally { await sb.auth.signOut({ scope: 'local' }).catch(() => {}); }
