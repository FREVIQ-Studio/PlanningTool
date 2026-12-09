// v0.3.1 Windows 알림: 레이아웃에 하나 둔다. 화면에는 아무것도 그리지 않는다.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { isTauri } from '../lib/native';
import { useRun, useToast } from '../components/ui';
import { markNotificationRead } from '../lib/notificationReads';
import { Button, Card } from '../components/ui/index';
import {
  FETCH_LIMIT, NOTIF_KINDS, describeNotificationStatus, getAutostart, getNotificationStatus, listenToastOpen, normalizePrefs,
  openNotificationSettings, planToasts, readLastToastId, setAutostart, showDesktopToast, writeLastToastId,
  type DesktopPrefs, type DesktopRow, type NotificationStatus,
} from './desktopNotify';

export function useDesktopPrefs(uid: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['desktop-prefs', uid], enabled: !!uid && enabled, retry: false, staleTime: Infinity,
    queryFn: async () => normalizePrefs(await rpc<unknown>('get_my_notification_prefs')),
  });
}

export function DesktopNotifier() {
  const { profile, sync, offline } = useAuth();
  const nav = useNavigate();
  const uid = profile?.id;
  const prefs = useDesktopPrefs(uid, isTauri && !offline);
  const busy = useRef(false);
  const started = useRef<string | null>(null);
  const toast = useToast();
  const qc = useQueryClient();
  // Windows 알림을 누르면 그 알림을 읽음 처리한다(경로 → 알림 id). v0.3.4
  const toastIds = useRef(new Map<string, number>());

  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void listenToastOpen((path) => {
      const id = toastIds.current.get(path);
      if (id) { toastIds.current.delete(path); void markNotificationRead(qc, uid, id).catch(() => {}); }
      nav(path);
    }).then((f) => { if (gone) f(); else off = f; });
    return () => { gone = true; off?.(); };
  }, [nav, qc, uid]);

  const lastChange = sync?.last_change_id;
  const unread = sync?.unread_notifications;
  useEffect(() => {
    if (!isTauri || !uid || lastChange === undefined || unread === undefined || !prefs.data || busy.current) return;
    const startup = started.current !== uid;
    const last = readLastToastId(uid);
    // 이 PC에서 처음이면 지금까지의 알림은 이미 본 것으로 친다(한꺼번에 쏟지 않음)
    if (last === null || !prefs.data.enabled || unread === 0 || lastChange <= last) {
      if (last === null || lastChange > last) writeLastToastId(uid, Math.max(last ?? 0, lastChange));
      started.current = uid;
      return;
    }
    busy.current = true;
    void rpc<DesktopRow[]>('get_notifications_v2', { p_after: last, p_limit: FETCH_LIMIT })
      .then((rows) => {
        const plan = planToasts(rows, { lastId: last, prefs: prefs.data!, startup });
        writeLastToastId(uid, Math.max(plan.lastId, lastChange));
        // 실행 중에는 창을 보고 있으면 앱 안 알림만으로 충분하다. 시작 요약은 항상 띄운다.
        const watching = document.visibilityState === 'visible' && document.hasFocus();
        for (const t of plan.toasts) if (t.id) toastIds.current.set(t.path, t.id);
        if (startup || !watching) for (const t of plan.toasts) void showDesktopToast(t).catch(() => {});
        // 창을 보고 있을 때도 놓치지 않도록 앱 안 알림을 짧게 띄운다(v0.3.4)
        else for (const t of plan.toasts) toast(`${t.title} — ${t.body}`);
      })
      .catch(() => { /* 다음 폴링에서 다시 시도 */ })
      .finally(() => { busy.current = false; started.current = uid; });
  }, [uid, lastChange, unread, prefs.data, toast]);

  return null;
}

// 내 정보 화면의 Windows 알림 설정
export function DesktopNotificationSettings() {
  const { profile, canParticipate } = useAuth();
  const prefs = useDesktopPrefs(profile?.id);
  const qc = useQueryClient();
  const run = useRun();
  const [autostart, setAuto] = useState<boolean | null>(null);
  const [status, setStatus] = useState<NotificationStatus | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);
  const recheck = async () => { const s = await getNotificationStatus(); setStatus(s); return s; };
  useEffect(() => { void getAutostart().then(setAuto); void recheck(); }, []);
  const diag = status ? describeNotificationStatus(status) : null;

  const save = async (next: DesktopPrefs) => {
    qc.setQueryData(['desktop-prefs', profile?.id], next);
    await run(() => rpc('save_my_notification_prefs', { p: next }), '알림 설정을 저장했습니다.');
    void qc.invalidateQueries({ queryKey: ['desktop-prefs', profile?.id] });
  };
  const p = prefs.data ?? normalizePrefs(null);
  const disabled = !prefs.isSuccess || !canParticipate;

  return <Card className="v3-desktop-notify">
    <h3><Bell size={16} /> Windows 알림</h3>
    <label className="v3-check">
      <input type="checkbox" checked={p.enabled} disabled={disabled}
        onChange={(e) => void save({ ...p, enabled: e.target.checked })} />
      <span>새 알림을 Windows 알림으로도 받기</span>
    </label>
    <fieldset className="v3-notify-kinds" disabled={disabled || !p.enabled}>
      <legend className="small muted">받을 종류</legend>
      {NOTIF_KINDS.map(({ kind, label, hint }) => <label key={kind} className="v3-check" title={hint}>
        <input type="checkbox" checked={p.kinds[kind]}
          onChange={(e) => void save({ ...p, kinds: { ...p.kinds, [kind]: e.target.checked } })} />
        <span>{label} <small className="muted">{hint}</small></span>
      </label>)}
    </fieldset>
    <p className="small muted">설정은 계정에 저장됩니다. 앱 창을 닫아도 트레이에서 알림을 받습니다. 완전히 끄려면 트레이 아이콘 메뉴에서 종료하세요.</p>
    {isTauri && <>
      <label className="v3-check">
        <input type="checkbox" checked={!!autostart} disabled={autostart === null}
          onChange={async (e) => {
            const on = e.target.checked;
            await run(async () => { await setAutostart(on); setAuto(await getAutostart()); }, on ? '이 PC에서 Windows 시작 시 자동 실행합니다.' : '자동 실행을 껐습니다.');
          }} />
        <span>Windows 시작 시 자동 실행 <small className="muted">이 PC에만 적용, 트레이로 시작</small></span>
      </label>
      <div className="v3-notify-diag" role="status">
        <strong>이 PC의 Windows 알림 상태</strong>
        {diag ? <ul>
          {diag.lines.map((line) => <li key={line.text} data-tone={line.ok ? 'ok' : 'warn'}>{line.ok ? '✓' : '!'} {line.text}</li>)}
        </ul> : <p className="small muted">확인 중…</p>}
        <div className="row gap wrap">
          <Button onClick={async () => {
            setTestResult(null);
            const s = await recheck();
            const d = describeNotificationStatus(s);
            try {
              await showDesktopToast({ title: 'Folio 알림 테스트', body: '이렇게 표시됩니다. 누르면 알림함이 열립니다.', path: '/notifications' });
              setTestResult(d.blocked
                ? `테스트 알림을 보냈지만 Windows가 막고 있어 표시되지 않습니다. ${d.fix}`
                : '테스트 알림을 보냈습니다. 화면 오른쪽 아래에 보이지 않으면 방해 금지·집중 모드와 Windows 설정의 "Folio" 알림을 확인하세요.');
            } catch (e) {
              setTestResult(`테스트 알림을 보내지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
            }
          }}>
            테스트 알림 보내기
          </Button>
          <Button onClick={() => void openNotificationSettings()}>Windows 알림 설정 열기</Button>
          <Button onClick={() => void recheck()}>다시 확인</Button>
        </div>
        {testResult && <p className="small">{testResult}</p>}
        {!p.enabled && <p className="small muted">위의 "새 알림을 Windows 알림으로도 받기"가 꺼져 있으면 새 알림은 앱 안 알림함에만 옵니다.</p>}
      </div>
    </>}
  </Card>;
}
