// 원격 개발 PostgREST에서 v1의 요청 키와 반환 형식을 확인한다.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { loadEnv } from './lib/env.mjs';

const env = loadEnv(fileURLToPath(new URL('..', import.meta.url)));
const sb = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const payload = ({ error, data }, description) => { assert.ok(!error, `${description} 실패 (${error?.code})`); return data; };

try {
  payload(await sb.auth.signInWithPassword({ email: 'planner@planningtool.test', password: env.DEV_SEED_PASSWORD }), '개발 작성자 로그인');
  const home = payload(await sb.rpc('get_home'), 'get_home');
  assert.ok(Array.isArray(home.recent_changes), 'v1 홈 이력 배열');
  assert.ok(Array.isArray(payload(await sb.rpc('search', { p_q: '기획서' }), 'search')), 'v1 검색 배열');
  const docs = payload(await sb.from('v_documents').select('id,title,head_rev_id,head_rev_no,publish_state').is('deleted_at', null).limit(1), 'v_documents');
  assert.ok(docs.length > 0, '기존 개발 문서가 있어야 합니다.');
  const [doc] = docs;
  const rev = payload(await sb.from('doc_revisions').select('id,title,content').eq('id', doc.head_rev_id).single(), 'doc_revisions');
  const same = payload(await sb.rpc('save_document', {
    p_id: doc.id, p_base_rev_no: doc.head_rev_no, p_title: rev.title, p_content: rev.content, p_change_note: null,
  }), 'v1 저장');
  assert.ok(same.unchanged && same.rev_no === doc.head_rev_no, '내용이 같으면 새 리비전을 만들지 않는다');
  const stale = await sb.rpc('publish_document', { p_id: doc.id, p_rev_no: 0, p_publish_note: 'v1 HTTP 호환성 확인' });
  assert.equal(stale.error?.code, 'PT409', 'v1 확정 요청은 기준 리비전을 검사한다');
  console.log('원격 v1 HTTP 검증 통과: 조회 4개, 동일 내용 저장과 확정 충돌.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally { await sb.auth.signOut({ scope: 'local' }).catch(() => {}); }
