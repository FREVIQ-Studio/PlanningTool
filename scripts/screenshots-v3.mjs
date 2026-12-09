// v0.3 화면 캡처 (개발용): 반응형(최소 960×600, 2560×1440)과 v0.3 새 화면.
//
//   npm run web:dev   (다른 터미널)
//   node scripts/screenshots-v3.mjs [--base=http://127.0.0.1:1420] [--only=responsive|features]
//
// 관리자 시드 계정으로 로그인한다. 비밀번호는 .env.local의 DEV_SEED_PASSWORD를 브라우저 입력란에만 넣고 출력하지 않는다.
// 캔버스 편집 화면을 열면 편집 잠금을 잡았다가 화면을 떠날 때 놓는다.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openRemotePg } from './lib/pg.mjs';
import { loadEnv } from './lib/env.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnv(root);
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const base = arg('base') ?? 'http://127.0.0.1:1420';
const only = arg('only');
const outDir = join(root, 'docs', 'screenshots');
mkdirSync(outDir, { recursive: true });

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
if (!EDGE) { console.error('Microsoft Edge를 찾을 수 없습니다.'); process.exit(1); }

const db = await openRemotePg(env);
const one = async (sql) => (await db.query(sql)).rows[0]?.id;
const ids = {
  canvas: await one(`select id from public.documents where kind = 'canvas' and deleted_at is null order by id limit 1`),
  doc: await one(`select id from public.documents where kind = 'markdown' and deleted_at is null and title = '캐릭터 이동'`)
    ?? await one(`select id from public.documents where kind = 'markdown' and deleted_at is null order by id limit 1`),
};
await db.end();

const profile = mkdtempSync(join(tmpdir(), 'pt-edge-'));
const edge = spawn(EDGE, ['--headless=new', '--remote-debugging-port=9335', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let k = 0; k < 40; k++) {
  try { targets = await (await fetch('http://127.0.0.1:9335/json/list')).json(); if (targets.length) break; } catch { /* 기동 중 */ }
  await sleep(250);
}
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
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
const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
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
// 화면 요소의 폭(px)을 기록해 넓은 화면에서 꽉 차는지 숫자로도 확인한다
const widthOf = (sel) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? Math.round(el.getBoundingClientRect().width) : null; })()`);

await send('Page.enable');
await size(1440, 900);
await send('Page.navigate', { url: `${base}/#/login` });
await waitFor('form');
const fill = (sel, v) => `(() => { const el = document.querySelector(${JSON.stringify(sel)});
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); })()`;
await evaluate(fill('input[type=email]', 'admin@planningtool.test'));
await evaluate(fill('input[type=password]', env.DEV_SEED_PASSWORD));
await evaluate(`document.querySelector('form button[type=submit], form button.primary').click()`);
if (!(await waitFor('.shell', 20000))) { console.error('로그인 실패', await evaluate('document.body.innerText.slice(0, 300)')); edge.kill(); process.exit(1); }

const report = {};
if (!only || only === 'responsive') {
  for (const [w, h, tag] of [[2560, 1440, 'wide'], [960, 600, 'min']]) {
    await size(w, h);
    if (ids.canvas) {
      await go(`#/docs/${ids.canvas}/edit`, '.b-canvas-stage');
      await sleep(1500);
      report[`canvas-${tag}`] = { stage: await widthOf('.b-canvas-stage'), excalidraw: await widthOf('.b-canvas-stage canvas.excalidraw__canvas, .b-canvas-stage canvas') };
      await shot(`v3-r-${tag}-canvas`);
      // 패널 폭이 바뀌어도(창 크기 변경) 캔버스가 다시 맞춰지는지
      await size(w - 400, h);
      await sleep(800);
      report[`canvas-${tag}-shrunk`] = { stage: await widthOf('.b-canvas-stage'), excalidraw: await widthOf('.b-canvas-stage canvas.excalidraw__canvas, .b-canvas-stage canvas') };
      await size(w, h);
      await sleep(800);
      report[`canvas-${tag}-restored`] = { stage: await widthOf('.b-canvas-stage'), excalidraw: await widthOf('.b-canvas-stage canvas.excalidraw__canvas, .b-canvas-stage canvas') };
    }
    if (ids.doc) {
      await go(`#/docs/${ids.doc}/edit`, '.editor-page');
      report[`doc-edit-${tag}`] = await widthOf('.editor-page');
      await shot(`v3-r-${tag}-doc-edit`);
      await go(`#/docs/${ids.doc}`, '.markdown');
      report[`doc-read-${tag}`] = await widthOf('.markdown');
      await shot(`v3-r-${tag}-doc-read`);
    }
    await go('#/issues', '.page');
    report[`board-${tag}`] = await widthOf('.page');
    await shot(`v3-r-${tag}-board`);
    await go('#/calendar', '.page');
    report[`calendar-${tag}`] = await widthOf('.page');
    await shot(`v3-r-${tag}-calendar`);
    await go('#/', '.card');
    await shot(`v3-r-${tag}-home`);
  }
  await size(1440, 900);
}
if (!only || only === 'features') {
  await go('#/my-tasks', '.page');
  await shot('v3-f-my-tasks');
  await go('#/calendar', '.v3-cal-grid');
  await shot('v3-f-calendar-month');
  await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '주')?.click()`);
  await shot('v3-f-calendar-week');
  await go('#/docs', '.page');
  await evaluate(`[...document.querySelectorAll('button')].find(b => /새 기획서/.test(b.textContent))?.click()`);
  await waitFor('.v3-tpl');
  await evaluate(`[...document.querySelectorAll('.v3-tpl-card')].find(b => b.textContent.includes('몬스터'))?.click()`);
  await shot('v3-f-new-doc-modal');
  await evaluate(`document.querySelector('dialog[open] .ui-icon-button')?.click()`);
  await go('#/admin/templates', '.v3-tpl-admin-list');
  await shot('v3-f-admin-templates');
  if (ids.doc) {
    await go(`#/docs/${ids.doc}/edit`, '.v3-be');
    await shot('v3-f-block-editor');
  }
}
console.log(JSON.stringify(report, null, 2));
ws.close();
edge.kill();
process.exit(0);
