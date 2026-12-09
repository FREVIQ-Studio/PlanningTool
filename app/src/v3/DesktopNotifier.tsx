// v0.3.1 Windows 알림: 레이아웃에 하나 둔다. 화면에는 아무것도 그리지 않는다.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { isTauri } from '../lib/native';
import { useRun } from '../components/ui';
import { Button, Card } from '../components/ui/index';
import {
  FETCH_LIMIT, NOTIF_KINDS, getAutostart, listenToastOpen, normalizePrefs, planToasts, readLastToastId,
  setAutostart, showDesktopToast, writeLastToastId, type DesktopPrefs, type DesktopRow,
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

  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void listenToastOpen((path) => nav(path)).then((f) => { if (gone) f(); else off = f; });
    return () => { gone = true; off?.(); };
  }, [nav]);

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
        if (startup || !watching) for (const t of plan.toasts) void showDesktopToast(t).catch(() => {});
      })
      .catch(() => { /* 다음 폴링에서 다시 시도 */ })
      .finally(() => { busy.current = false; started.current = uid; });
  }, [uid, lastChange, unread, prefs.data]);

  return null;
}

// 내 정보 화면의 Windows 알림 설정
export function DesktopNotificationSettings() {
  const { profile, canParticipate } = useAuth();
  const prefs = useDesktopPrefs(profile?.id);
  const qc = useQueryClient();
  const run = useRun();
  const [autostart, setAuto] = useState<boolean | null>(null);
  useEffect(() => { void getAutostart().then(setAuto); }, []);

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
      <Button disabled={!p.enabled} onClick={() => void run(() => showDesktopToast({ title: '기획툴 알림 테스트', body: '이렇게 표시됩니다. 누르면 알림함이 열립니다.', path: '/notifications' }))}>
        테스트 알림 보내기
      </Button>
    </>}
  </Card>;
}
