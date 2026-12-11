// 진짜 LiveKit 서버와 브라우저(Edge, WebView2와 같은 엔진)로 음성 입장을 확인한다(선택 시험).
// FM_LIVEKIT_BIN=<livekit-server.exe 경로> FM_BROWSER=<msedge.exe 경로> 가 있을 때만 돈다.
// - 메신저가 준 토큰으로 두 사람이 들어가 한쪽 마이크(가짜 장치) 소리를 다른 쪽이 받는다
// - 카메라 발행은 토큰 권한(마이크만) 때문에 막힌다
// - LiveKit 웹훅(서명)이 메신저 참여자 목록을 채우고, 30초 맞추기 API(Twirp)가 진짜 서버와 통한다
// - 채널에서 나가면 LiveKit에서 내보내진다
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestServer, U } from './helpers';
import { reconcileVoice } from '../src/services/voice';

const BIN = process.env.FM_LIVEKIT_BIN;
const BROWSER = process.env.FM_BROWSER;
const KEY = 'APIfolio';
const SECRET = 'live-secret-0123456789abcdef0123456789abcdef';
const LK_PORT = 17880;

const PAGE = `<!doctype html><meta charset="utf-8"><script src="/lk.js"></script><script>
const q = new URLSearchParams(location.search);
const report = (o) => fetch('/report', { method: 'POST', body: JSON.stringify(o) });
(async () => {
  try {
    const { Room, RoomEvent } = LivekitClient;
    const a = new Room(); const b = new Room();
    const got = new Promise((res) => b.on(RoomEvent.TrackSubscribed, (t, pub, p) => { if (t.kind === 'audio') res(p.identity); }));
    await a.connect(q.get('url'), q.get('ta'));
    await b.connect(q.get('url'), q.get('tb'));
    await a.localParticipant.setMicrophoneEnabled(true);
    const who = await Promise.race([got, new Promise((_, rej) => setTimeout(() => rej(new Error('no audio in 20s')), 20000))]);
    let camDenied = false;
    try { await a.localParticipant.setCameraEnabled(true); await new Promise((r) => setTimeout(r, 1500)); camDenied = !a.localParticipant.isCameraEnabled; } catch { camDenied = true; }
    b.on(RoomEvent.Disconnected, (r) => report({ bDisconnected: String(r) }));
    await report({ ok: true, subscribedFrom: who, camDenied });
  } catch (e) { await report({ ok: false, error: String((e && e.message) || e) }); }
})();
</script>`;

describe.skipIf(!BIN || !BROWSER)('real LiveKit + browser', () => {
  let s: TestServer;
  let lk: ChildProcess;
  let browser: ChildProcess | null = null;
  let web: Server;
  let dir: string;
  const reports: any[] = [];
  const waitReport = async (pred: (r: any) => boolean, ms = 40000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const r = reports.find(pred);
      if (r) return r;
      await new Promise((x) => setTimeout(x, 200));
    }
    throw new Error(`no report; got ${JSON.stringify(reports)}`);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fm-lk-'));
    writeFileSync(join(dir, 'lk-secret'), SECRET);
    s = await TestServer.start({ dir, config: { voice: { api_key: KEY, api_secret_file: join(dir, 'lk-secret'), livekit_url: `http://127.0.0.1:${LK_PORT}` } } });
    writeFileSync(join(dir, 'livekit.yaml'), [
      `port: ${LK_PORT}`,
      'bind_addresses: ["127.0.0.1"]',
      'rtc:',
      '  tcp_port: 17881',
      '  udp_port: 17882',
      '  use_external_ip: false',
      `  node_ip: ${process.env.FM_LIVEKIT_NODE_IP ?? '127.0.0.1'}`,
      'keys:',
      `  ${KEY}: ${SECRET}`,
      'webhook:',
      `  api_key: ${KEY}`,
      `  urls: ["http://127.0.0.1:${s.port}/v1/voice/webhook"]`,
      'logging:',
      '  level: warn',
    ].join('\n'));
    lk = spawn(BIN!, ['--config', join(dir, 'livekit.yaml')], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${LK_PORT}/`)).ok) break;
      } catch { /* 아직 */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    const lkjs = readFileSync(resolve(__dirname, '../../../node_modules/livekit-client/dist/livekit-client.umd.js'));
    web = createServer((req, res) => {
      if (req.url === '/lk.js') return res.end(lkjs);
      if (req.url === '/report') {
        let b = '';
        req.on('data', (c) => (b += c));
        req.on('end', () => { reports.push(JSON.parse(b)); res.end('ok'); });
        return;
      }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(PAGE);
    });
    await new Promise<void>((r) => web.listen(0, '127.0.0.1', () => r()));
  }, 30000);

  afterAll(async () => {
    const gone = (p: ChildProcess | null) => (p && p.exitCode === null ? new Promise((r) => { p.once('exit', r); p.kill(); }) : null);
    await Promise.all([gone(browser), gone(lk)]);
    web?.close();
    await s?.stop(false);
    // 브라우저 하위 프로세스가 프로필을 잠깐 더 잡고 있을 수 있다
    for (let i = 0; i < 20; i++) {
      try { rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); }
    }
  });

  it('two people hear each other with messenger tokens; webhook, reconcile and kick work', async () => {
    const ed = (await s.login(U.editor)).token;
    const vw = (await s.login(U.viewer)).token;
    const c = await s.call('channelCreate', { token: ed, body: { kind: 'public', name: '진짜-음성', mode: 'voice' } });
    const id = c.body.channel.id as number;
    await s.call('channelJoin', { token: vw, params: { channel_id: id } });
    const ta = (await s.call('voiceJoin', { token: ed, params: { channel_id: id } })).body.token as string;
    const tb = (await s.call('voiceJoin', { token: vw, params: { channel_id: id } })).body.token as string;
    const port = (web.address() as { port: number }).port;
    const url = `http://127.0.0.1:${port}/?url=${encodeURIComponent(`ws://127.0.0.1:${LK_PORT}`)}&ta=${ta}&tb=${tb}`;
    browser = spawn(BROWSER!, ['--headless=new', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required', '--no-first-run', `--user-data-dir=${join(dir, 'browser')}`, url], { stdio: 'ignore' });

    const r = await waitReport((x) => 'ok' in x);
    expect(r).toMatchObject({ ok: true, subscribedFrom: U.editor, camDenied: true });

    // 웹훅이 메신저 참여자 목록을 채운다
    const end = Date.now() + 10000;
    let ids: string[] = [];
    while (Date.now() < end) {
      ids = (await s.call('channelGet', { token: ed, params: { channel_id: id } })).body.channel.voice_user_ids;
      if (ids.length === 2) break;
      await new Promise((x) => setTimeout(x, 200));
    }
    expect(ids).toEqual([U.editor, U.viewer].sort());
    // 맞추기(Twirp ListRooms·ListParticipants)가 진짜 서버와 통하고 결과가 같다
    await reconcileVoice(s.ctx);
    expect((await s.call('channelGet', { token: ed, params: { channel_id: id } })).body.channel.voice_user_ids).toEqual([U.editor, U.viewer].sort());
    // 채널에서 나가면 LiveKit에서 내보낸다(RemoveParticipant)
    await s.call('channelLeave', { token: vw, params: { channel_id: id } });
    const gone = await waitReport((x) => 'bDisconnected' in x, 15000);
    expect(gone.bDisconnected).toBeTruthy();
  }, 90000);
});
