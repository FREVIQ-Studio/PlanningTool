// 설정 → 알림 → 알림 멈추기(화면 공유 중, 조용한 시간)와 하루 요약
import { useState } from 'react';
import { BellOff, CalendarClock, Plus, X } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { isTauri } from '../lib/native';
import { fetchMyWork } from '../lib/queries/v3';
import { todayIso } from '../v3/MyTasks';
import { showDesktopToast } from '../v3/desktopNotify';
import { Button, Card, IconButton } from '../components/ui/index';
import { DEFAULT_RULE, saveGatePrefs, useGatePrefs, type DigestPrefs, type QuietPrefs } from './gatePrefs';
import { GateStatus } from './GateStatus';
import { useGate } from './gateStore';
import { digestToast, restartDigest } from './digest';
import { readDismissedDueAlarms } from './dueAlarm';
import { DAY_LABEL, DAY_ORDER, MAX_RULES, isOvernight, isTime, type QuietRule } from './quiet';
import './gate-settings.css';

function DayPicker({ label, value, disabled, onChange }: { label: string; value: number[]; disabled: boolean; onChange: (days: number[]) => void }) {
  return <div className="fn-days" role="group" aria-label={label}>
    {DAY_ORDER.map((d) => {
      const on = value.includes(d);
      return <button key={d} type="button" className="fn-day" aria-pressed={on} aria-label={`${DAY_LABEL[d]}요일`} title={`${DAY_LABEL[d]}요일`} disabled={disabled}
        onClick={() => onChange(DAY_ORDER.filter((x) => (x === d ? !on : value.includes(x))))}>{DAY_LABEL[d]}</button>;
    })}
  </div>;
}

function TimeInput({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange: (v: string) => void }) {
  return <input type="time" className="fn-time" aria-label={label} title={label} value={value} disabled={disabled} required
    onChange={(e) => { if (isTime(e.target.value)) onChange(e.target.value); }} />;
}

export function GateSettings() {
  const { profile } = useAuth();
  const uid = profile?.id;
  const { hideWhileSharing, quiet } = useGatePrefs(uid);
  if (!isTauri) return null;
  const set = (patch: Partial<QuietPrefs>) => { if (uid) saveGatePrefs(uid, { quiet: { ...quiet, ...patch } }); };
  const setRule = (i: number, patch: Partial<QuietRule>) => set({ rules: quiet.rules.map((r, n) => (n === i ? { ...r, ...patch } : r)) });
  const off = !uid || !quiet.enabled;
  return <Card className="fn-gate">
    <h3><BellOff size={16} aria-hidden /> 알림 멈추기 <small className="muted">이 PC·이 사용자</small></h3>
    <GateStatus uid={uid} />
    <label className="v3-check">
      <input type="checkbox" checked={hideWhileSharing} disabled={!uid}
        onChange={(e) => { if (uid) saveGatePrefs(uid, { hideWhileSharing: e.target.checked }); }} />
      <span>내가 화면을 공유하는 동안 알림 창과 소리 멈추기
        <small className="muted">떠 있던 알림도 내립니다. 안 읽은 표시는 그대로 남고, 공유가 끝나면 다시 옵니다. 걸려 온 전화는 벨 없이 창만 뜨고, 다른 프로그램의 알림은 막지 않습니다.</small></span>
    </label>
    <label className="v3-check">
      <input type="checkbox" checked={quiet.enabled} disabled={!uid} onChange={(e) => set({ enabled: e.target.checked })} />
      <span>조용한 시간 쓰기
        <small className="muted">정한 요일과 시간에는 알림 창과 소리를 멈춥니다. 그동안 온 알림은 알림함과 안 읽은 표시에 남습니다.</small></span>
    </label>
    {quiet.enabled && <div className="fn-quiet">
      <ul className="fn-rules">
        {quiet.rules.map((r, i) => <li key={i} className="fn-rule">
          <DayPicker label={`시간대 ${i + 1} 요일`} value={r.days} disabled={off} onChange={(days) => setRule(i, { days })} />
          <span className="fn-range">
            <TimeInput label={`시간대 ${i + 1} 시작`} value={r.start} disabled={off} onChange={(start) => setRule(i, { start })} />
            <span aria-hidden>~</span>
            <TimeInput label={`시간대 ${i + 1} 끝`} value={r.end} disabled={off} onChange={(end) => setRule(i, { end })} />
            <small className="muted fn-next">{isOvernight(r) ? '다음 날' : ''}</small>
          </span>
          <IconButton label={`시간대 ${i + 1} 지우기`} disabled={off} onClick={() => set({ rules: quiet.rules.filter((_, n) => n !== i) })}><X size={15} /></IconButton>
          {!r.days.length && <small className="warn-text">요일을 하나 이상 고르세요.</small>}
        </li>)}
      </ul>
      {!quiet.rules.length && <p className="small muted">시간대가 없습니다. 하나를 더하면 그때부터 멈춥니다.</p>}
      {quiet.rules.length < MAX_RULES && <Button disabled={off} onClick={() => set({ rules: [...quiet.rules, DEFAULT_RULE] })}><Plus size={14} /> 시간대 추가</Button>}
      <label className="v3-check">
        <input type="checkbox" checked={quiet.allowMentions} disabled={off} onChange={(e) => set({ allowMentions: e.target.checked })} />
        <span>조용한 시간에도 @멘션은 받기</span>
      </label>
      <label className="v3-check">
        <input type="checkbox" checked={quiet.allowCalls} disabled={off} onChange={(e) => set({ allowCalls: e.target.checked })} />
        <span>조용한 시간에도 DM 전화는 받기 <small className="muted">끄면 벨도 수신 창도 뜨지 않고 DM에 부재중 통화로 남습니다.</small></span>
      </label>
    </div>}
  </Card>;
}

export function DigestSettings() {
  const { profile, offline } = useAuth();
  const uid = profile?.id;
  const { digest } = useGatePrefs(uid);
  const gate = useGate();
  const [note, setNote] = useState<string | null>(null);
  if (!isTauri) return null;
  const set = (patch: Partial<DigestPrefs>) => {
    if (!uid) return;
    saveGatePrefs(uid, { digest: { ...digest, ...patch } });
    restartDigest(uid);
  };
  const preview = async () => {
    if (!uid) return;
    setNote(null);
    try {
      const t = digestToast(await fetchMyWork(uid), todayIso(), readDismissedDueAlarms(uid));
      if (!t) { setNote('지금은 오늘 마감·지남·검토 대기가 없습니다. 이런 날에는 요약이 뜨지 않습니다.'); return; }
      if (!gate.popup) { setNote(`지금은 알림을 멈춘 때라 창은 띄우지 않았습니다: ${t.body}`); return; }
      await showDesktopToast(t);
    } catch (e) { setNote(`요약을 만들지 못했습니다: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const off = !uid || !digest.enabled;
  return <Card className="fn-gate">
    <h3><CalendarClock size={16} aria-hidden /> 하루 요약 <small className="muted">이 PC·이 사용자</small></h3>
    <label className="v3-check">
      <input type="checkbox" checked={digest.enabled} disabled={!uid} onChange={(e) => set({ enabled: e.target.checked })} />
      <span>하루 한 번 오늘 마감·지남·검토 대기 알려 주기
        <small className="muted">챙길 일이 있을 때만 알림 한 장으로 뜹니다. 그 시각에 앱이 꺼져 있었으면 다음에 켤 때, 알림을 멈춘 때였으면 풀린 뒤에 한 번 뜹니다.</small></span>
    </label>
    <div className="fn-rule">
      <DayPicker label="요약 요일" value={digest.days} disabled={off} onChange={(days) => set({ days })} />
      <TimeInput label="요약 시각" value={digest.time} disabled={off} onChange={(time) => set({ time })} />
      <Button disabled={!uid || offline} onClick={() => void preview()}>지금 요약 보기</Button>
      {digest.enabled && !digest.days.length && <small className="warn-text">요일을 하나 이상 고르세요.</small>}
    </div>
    {note && <p className="small" role="status">{note}</p>}
  </Card>;
}
