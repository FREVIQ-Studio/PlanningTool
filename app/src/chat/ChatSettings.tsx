// 설정 화면의 메신저 알림 칸(설계 8.1)과 운영 화면의 메신저 서버 칸(설계 4.3, 16.2 N-3).
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MessagesSquare } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { isTauri } from '../lib/native';
import { fmtDateTime } from '../lib/format';
import { useToast } from '../components/ui';
import { Button, Card } from '../components/ui/index';
import { useChatController, useChatData, useMessengerEnabled } from './ChatProvider';
import { setChatNotify, useChatNotify } from './notifyPrefs';
import { MessengerEndpoint } from './protocol';
import { chat, errorText } from './transport';

type PrefKey = 'enabled' | 'dm' | 'mention' | 'thread_reply';
const PREFS: { key: Exclude<PrefKey, 'enabled'>; label: string }[] = [
  { key: 'dm', label: 'DM' },
  { key: 'mention', label: '나·채널 멘션' },
  { key: 'thread_reply', label: '내 스레드의 새 답글' },
];

/** 설정 → 메신저 알림. 이 PC의 알림 창 켜기와 서버에 저장되는 알림 종류(소리는 위 데스크톱 알림 칸) */
export function ChatNotificationSettings() {
  const { enabled } = useMessengerEnabled();
  const ctl = useChatController();
  const data = useChatData();
  const toast = useToast();
  const { profile } = useAuth();
  const local = useChatNotify(profile?.id);
  if (!isTauri || !enabled) return null;
  const prefs = data.prefs;
  const setToasts = (on: boolean) => { if (profile?.id) setChatNotify(profile.id, on); };
  const update = (key: PrefKey, on: boolean) => {
    if (!ctl) return;
    void ctl.updatePrefs({ [key]: on }).catch((e) => toast(errorText(e), 'err'));
  };
  return <Card className="chat-settings">
    <h3><MessagesSquare size={16} /> 메신저 알림</h3>
    <label className="chat-check"><input type="checkbox" checked={local} onChange={(e) => setToasts(e.target.checked)} /> 메신저 알림 켜기 (이 PC·이 사용자: 알림 창·소리·트레이 배지)</label>
    {!prefs ? <p className="muted small">메신저에 연결되면 알림 종류를 바꿀 수 있습니다.</p> : <>
      <label className="chat-check"><input type="checkbox" checked={prefs.enabled} onChange={(e) => update('enabled', e.target.checked)} /> 메신저 알림 받기 (모든 PC)</label>
      {PREFS.map(({ key, label }) => <label key={key} className="chat-check">
        <input type="checkbox" checked={prefs[key]} disabled={!prefs.enabled} onChange={(e) => update(key, e.target.checked)} /> {label}
      </label>)}
    </>}
    <LanSetting />
    <p className="muted small">메신저 화면 왼쪽 위 종 단추로도 바로 켜고 끄고, 옆의 음표 단추로 소리를 고릅니다. 채널별 알림은 채널을 오른쪽 클릭하거나 채널 머리의 종 단추로 바꿉니다. 앱을 완전히 끄면 알림이 오지 않고, 다음에 켤 때 요약 한 건으로 알립니다.</p>
  </Card>;
}

/** 이 PC의 같은 망 주소(설계 4.3, 0단계 결과 2). 사무실 안에서 공인 주소로 붙지 못할 때만 넣는다 */
function LanSetting() {
  const toast = useToast();
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void chat.getLan().then((v) => { setSaved(v); setText(v ?? ''); }).catch(() => {});
  }, []);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const v = await chat.setLan(text.trim() || null);
      setSaved(v);
      setText(v ?? '');
      toast(v ? `같은 망 주소를 ${v}로 정했습니다.` : '같은 망 주소를 지웠습니다.');
    } catch (err) {
      toast(errorText(err), 'err');
    } finally { setBusy(false); }
  };
  return <form className="chat-lan" onSubmit={(e) => void save(e)}>
    <label className="chat-field">같은 망 주소 (이 PC, 선택)
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 172.30.1.58" maxLength={200} />
    </label>
    <Button type="submit" disabled={busy || text.trim() === (saved ?? '')}>저장</Button>
    <p className="muted small">사무실 안에서 메신저가 붙지 않을 때 서버 PC의 내부 주소를 넣습니다. 연결만 이 주소로 하고 인증서 확인은 등록된 공인 주소로 합니다. 포트를 빼면 공인 주소의 포트를 씁니다.</p>
  </form>;
}

/** endpoint.json 내용을 읽어 검사한다. 틀리면 사람이 읽을 이유를 던진다 */
export function parseEndpointFile(text: string): MessengerEndpoint {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('JSON 파일이 아닙니다.'); }
  const r = MessengerEndpoint.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new Error(`endpoint.json 형식이 틀립니다: ${first ? `${first.path.join('.') || '(전체)'} ${first.message}` : ''}`.trim());
  }
  return r.data;
}

/** 운영 → 메신저 서버. 서버 PC가 만든 endpoint.json을 가져와 접속을 시험하고 등록한다 */
export function ChatAdminOps() {
  const { meta, isAdmin } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<MessengerEndpoint | null>(null);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const current = MessengerEndpoint.safeParse((meta as { messenger_endpoint?: unknown } | null)?.messenger_endpoint);
  const on = !!meta?.features?.messenger;

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setTest(null);
    try {
      if (f.size > 64 * 1024) throw new Error('파일이 너무 큽니다. 서버 PC의 endpoint.json을 고르세요.');
      setPicked(parseEndpointFile(await f.text()));
    } catch (err) {
      setPicked(null);
      toast(errorText(err), 'err');
    }
  };
  const runTest = async (ep: MessengerEndpoint) => {
    setBusy(true);
    try {
      const m = await chat.testEndpoint(ep);
      setTest({ ok: true, text: `접속됨 · 서버 ${m.server_version} · 프로토콜 ${m.protocol_version}` });
      return true;
    } catch (err) {
      setTest({ ok: false, text: errorText(err) });
      return false;
    } finally { setBusy(false); }
  };
  const register = async () => {
    if (!picked) return;
    if (!await runTest(picked)) return;
    setBusy(true);
    try {
      await rpc('set_messenger_endpoint', { p_endpoint: picked });
      toast('메신저 서버를 등록했습니다.');
      setPicked(null);
      void qc.invalidateQueries({ queryKey: ['app_meta'] });
    } catch (err) {
      toast(errorText(err), 'err');
    } finally { setBusy(false); }
  };

  const toggleFeature = async () => {
    setBusy(true);
    try {
      await rpc('update_app_meta_v2', { p: { features: { messenger: !on } } });
      toast(on ? '메신저 탭을 껐습니다.' : '메신저 탭을 켰습니다.');
      void qc.invalidateQueries({ queryKey: ['app_meta'] });
    } catch (err) {
      toast(errorText(err), 'err');
    } finally { setBusy(false); }
  };

  return <Card className="chat-admin">
    <h3><MessagesSquare size={16} /> 메신저 서버</h3>
    {current.success ? <dl className="kv">
      <dt>주소</dt><dd>{current.data.urls.join(' · ')}</dd>
      <dt>인증서</dt><dd>{current.data.tls.mode === 'pinned' ? `사설 루트 고정 (${current.data.tls.ca_pem.length}개)` : '공인 인증서'}</dd>
      <dt>등록</dt><dd>{fmtDateTime(current.data.updated_at)}</dd>
      <dt>탭</dt><dd>{on ? '켜짐' : '꺼짐 (app_meta.features.messenger)'}</dd>
    </dl> : <p className="muted">등록된 메신저 서버가 없습니다.</p>}
    {isTauri && current.success && <Button disabled={busy} onClick={() => void runTest(current.data)}>지금 주소로 접속 시험</Button>}
    {isAdmin && (current.success || on) && <Button disabled={busy} onClick={() => void toggleFeature()}>{on ? '메신저 탭 끄기' : '메신저 탭 켜기'}</Button>}
    {isTauri && isAdmin && <>
      <p className="muted small">서버 PC 설치가 만든 <code>C:\FolioMessenger\endpoint.json</code>을 가져옵니다. 주소와 루트 인증서만 담긴 공개 값입니다.</p>
      <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => void onFile(e)} />
      <Button onClick={() => file.current?.click()}>endpoint.json 가져오기</Button>
      {picked && <div className="chat-admin-picked">
        <p>{picked.urls.join(' · ')} · {picked.tls.mode === 'pinned' ? '사설 루트 고정' : '공인 인증서'}</p>
        <Button disabled={busy} onClick={() => void runTest(picked)}>접속 시험</Button>
        <Button variant="primary" disabled={busy} onClick={() => void register()}>시험 후 등록</Button>
      </div>}
    </>}
    {test && <p className={test.ok ? "chat-ok-text" : "warn-text"} role="status">{test.text}</p>}
  </Card>;
}
