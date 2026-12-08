// 화면 캡처 (개발용): 실행 중인 웹 개발 서버(npm run web:dev)를 Windows 기본 Edge(헤드리스)로 열어
// 시드 계정으로 로그인한 뒤 주요 화면을 docs/screenshots/에 PNG로 저장한다. 별도 설치가 필요 없다(CDP 직접 사용).
//
//   npm run web:dev   (다른 터미널)
//   node scripts/screenshots.mjs [--base=http://127.0.0.1:1420]
//
// 비밀번호는 .env.local의 DEV_SEED_PASSWORD를 브라우저 입력란에만 넣고 출력하지 않는다.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadEnv } from './lib/env.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnv(root);
const base = (process.argv.find((a) => a.startsWith('--base='))?.slice(7)) ?? 'http://127.0.0.1:1420';
const outDir = join(root, 'docs', 'screenshots');
mkdirSync(outDir, { recursive: true });

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
if (!EDGE) { console.error('Microsoft Edge를 찾을 수 없습니다.'); process.exit(1); }

// 캡처할 대상 id (시드 데이터)
const db = new pg.Client({ connectionString: env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
const one = async (sql) => (await db.query(sql)).rows[0]?.id;
const ids = {
  b1: await one(`select id from public.builds where name = '0.0.1'`),
  b2: await one(`select id from public.builds where name = '0.0.2'`),
  itemOutdated: await one(`select i.id from public.build_items i join public.documents d on d.id = i.document_id where i.pinned_revision_id <> d.latest_published_rev_id order by i.id limit 1`),
  itemCarried: await one(`select id from public.build_items where carried_from_item_id is not null limit 1`),
  docDraft: await one(`select id from public.documents where latest_published_rev_id is not null and latest_published_rev_id <> head_rev_id limit 1`),
  docMove: await one(`select d.id from public.documents d where d.title = '캐릭터 이동'`),
  docGlossary: await one(`select d.id from public.documents d where d.title = '용어집'`),
};
const revs = (await db.query(`select id from public.doc_revisions where document_id = $1 and version_no is not null order by version_no`, [ids.docMove])).rows.map((r) => r.id);
await db.end();

const profile = mkdtempSync(join(tmpdir(), 'pt-edge-'));
const edge = spawn(EDGE, ['--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let targets;
for (let k = 0; k < 40; k++) {
  try { targets = await (await fetch('http://127.0.0.1:9333/json/list')).json(); if (targets.length) break; } catch { /* 기동 중 */ }
  await sleep(250);
}
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value;
const waitFor = async (sel, ms = 15000) => {
  for (let t = 0; t < ms; t += 200) { if (await evaluate(`!!document.querySelector(${JSON.stringify(sel)})`)) return true; await sleep(200); }
  return false;
};
const shot = async (name) => {
  await sleep(1200);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(data, 'base64'));
  console.log(`저장: docs/screenshots/${name}.png`);
};
const go = async (hash, waitSel = '.page') => {
  await evaluate(`location.hash = ${JSON.stringify(hash)}`);
  await sleep(400);
  await waitFor(waitSel);
  await evaluate(`new Promise(r => { const t = Date.now(); const f = () => (!document.querySelector('.loading') || Date.now() - t > 8000) ? r() : setTimeout(f, 150); f(); })`);
};

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `${base}/#/login` });
await waitFor('form');
await shot('01-login');

const fill = (sel, v) => `(() => { const el = document.querySelector(${JSON.stringify(sel)});
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); })()`;
await evaluate(fill('input[type=email]', 'planner@planningtool.test'));
await evaluate(fill('input[type=password]', env.DEV_SEED_PASSWORD));
await evaluate(`document.querySelector('form button.primary').click()`);
if (!(await waitFor('.shell', 20000))) { console.error('로그인 실패'); edge.kill(); process.exit(1); }

await go('#/', '.card');
await shot('02-home');
await go(`#/builds/${ids.b2}`, '.cat-block');
await shot('03-build-active');
await go(`#/builds/${ids.b1}`, '.cat-block');
await shot('04-build-done');
await evaluate(`[...document.querySelectorAll('.tabs button')].find(b => b.textContent.includes('완료 스냅샷')).click()`);
await shot('05-build-snapshot');
await go(`#/items/${ids.itemOutdated}`, '.markdown');
await shot('06-item-pinned-outdated');
await go(`#/docs/${ids.docMove}/diff?a=${revs[0]}&b=${revs[1]}`, '.diff');
await shot('07-diff-v1-v2');
await go('#/docs', '.table');
await shot('08-library');
await go(`#/docs/${ids.docDraft}`, '.markdown');
await evaluate(`[...document.querySelectorAll('.tabs button')].find(b => b.textContent.includes('초안')).click()`);
await shot('09-doc-draft-tab');
await go(`#/docs/${ids.docDraft}/edit`, '.editor');
await shot('10-doc-editor');
await go(`#/docs/${ids.docGlossary}`, '.markdown');
await shot('10b-doc-attachment');
await go('#/unassigned', '.card');
await shot('11-unassigned');
await go('#/history', '.changes');
await shot('12-history');
await go(`#/items/${ids.itemCarried}`, '.pinbox');
await shot('13-item-carried');
await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))`);
await waitFor('.palette input');
await evaluate(`(() => { const el = document.querySelector('.palette input');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '조사');
  el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await sleep(1500);
await shot('14-search');

// 관리자 화면: 로그아웃 → 관리자 로그인
await evaluate(`document.querySelector('.modal-back')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
await evaluate(`document.querySelector('.user-btn').click()`);
await sleep(300);
await evaluate(`[...document.querySelectorAll('.menu button')].find(b => b.textContent.includes('로그아웃')).click()`);
await waitFor('form', 15000);
await evaluate(fill('input[type=email]', 'admin@planningtool.test'));
await evaluate(fill('input[type=password]', env.DEV_SEED_PASSWORD));
await evaluate(`document.querySelector('form button.primary').click()`);
await waitFor('.shell', 20000);
await go('#/admin/users', '.table');
await shot('15-admin-users');
await go('#/admin/ops', '.card');
await shot('16-admin-ops');

ws.close();
edge.kill();
await sleep(500);
try { rmSync(profile, { recursive: true, force: true }); } catch { /* Edge가 늦게 닫히면 남을 수 있음 */ }
