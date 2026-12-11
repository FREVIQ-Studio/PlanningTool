// v0.3.4 설정: 앱 버전·업데이트 확인, Windows 알림, 제스처·단축키. 오른쪽 위 프로필 메뉴 → 설정으로 연다.
import { useState } from 'react';
import { Link } from 'react-router';
import { Keyboard, MousePointer2, RefreshCw, RotateCcw } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { isTauri } from '../lib/native';
import {
  GESTURE_ACTIONS, GESTURE_DISTANCE_RANGE, GESTURE_PATTERNS, KEY_ACTIONS, SWIPE_RANGE, comboFromEvent, comboLabel,
  keyConflict, patternLabel, resetInputPrefs, saveInputPrefs, useInputPrefs, type GestureAction, type InputPrefs, type KeyAction,
} from '../lib/inputPrefs';
import { DesktopNotificationSettings } from '../v3/DesktopNotifier';
import { checkForUpdatesNow, installUpdateNow, type ManualCheckResult } from '../v3/UpdateNotice';
import { Button, Card } from '../components/ui/index';
import { useAsk } from '../components/ui';
import { OfflinePrefetchCard } from '../v040/OfflinePrefetchCard';
import { CliSettings } from '../v050/CliSettings';
import { ChatNotificationSettings } from '../chat/ChatSettings';

export function SettingsPage() {
  return <div className="page settings-page">
    <h1>설정</h1>
    <p className="muted small">이름·비밀번호는 <Link to="/me">내 프로필</Link>에서 바꿉니다.</p>
    <div className="settings-grid">
      <UpdateSettings />
      <DesktopNotificationSettings />
      <ChatNotificationSettings />
      <InputSettings />
      <OfflinePrefetchCard />
      <CliSettings />
    </div>
  </div>;
}

type CheckState = { kind: 'idle' } | { kind: 'checking' } | ManualCheckResult;

export function UpdateSettings({ check = checkForUpdatesNow, install = installUpdateNow, desktop = isTauri }: {
  check?: () => Promise<ManualCheckResult>; install?: () => Promise<void>; desktop?: boolean;
}) {
  const { version } = useAuth();
  const [state, setState] = useState<CheckState>({ kind: 'idle' });
  const run = async () => {
    setState({ kind: 'checking' });
    setState(await check());
  };
  return <Card className="settings-update">
    <h3><RefreshCw size={16} /> 앱 버전</h3>
    <p>현재 버전 <strong data-testid="app-version">{version}</strong></p>
    <div className="row gap wrap">
      <Button variant="primary" disabled={state.kind === 'checking' || !desktop} onClick={() => void run()}>
        {state.kind === 'checking' ? '확인 중…' : '업데이트 확인'}
      </Button>
      {state.kind === 'available' && <Button onClick={() => void install()}>지금 업데이트</Button>}
    </div>
    <p className="small" role="status">
      {!desktop && '설치한 앱에서만 업데이트를 확인할 수 있습니다.'}
      {state.kind === 'latest' && '최신 버전입니다.'}
      {state.kind === 'available' && `새 버전 ${state.version}이 있습니다. "지금 업데이트"나 위쪽 배너에서 설치하면 앱이 다시 시작됩니다. 저장하지 않은 편집이 있으면 먼저 알려 줍니다.`}
      {state.kind === 'disabled' && desktop && '이 설치본은 자동 업데이트를 쓰지 않습니다. 최신 설치 파일을 받아 설치하세요.'}
      {state.kind === 'error' && `업데이트를 확인하지 못했습니다. 인터넷 연결을 확인하고 잠시 뒤 다시 시도하세요. (${state.message.slice(0, 120)})`}
    </p>
  </Card>;
}

function KeyRecorder({ prefs, action, onDone }: { prefs: InputPrefs; action: KeyAction; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  return <span className="settings-key-recorder">
    <input autoFocus readOnly aria-label="새 단축키 입력" placeholder="새 키를 누르세요 (Esc 취소)"
      onKeyDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') { onDone(); return; }
        const combo = comboFromEvent(e.nativeEvent);
        if (!combo) return;
        const problem = keyConflict(prefs, action, combo);
        if (problem) { setError(problem); return; }
        saveInputPrefs({ ...prefs, keys: { ...prefs.keys, [action]: [combo] }, keysEnabled: { ...prefs.keysEnabled, [action]: true } });
        onDone();
      }} onBlur={onDone} />
    {error && <span className="small settings-error" role="alert">{error}</span>}
  </span>;
}

export function InputSettings() {
  const prefs = useInputPrefs();
  const ask = useAsk();
  const [recording, setRecording] = useState<KeyAction | null>(null);
  const set = (patch: Partial<InputPrefs>) => saveInputPrefs({ ...prefs, ...patch });
  const check = (label: string, value: boolean, onChange: (v: boolean) => void, hint?: string) =>
    <label className="v3-check"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}{hint && <small className="muted"> {hint}</small>}</span></label>;

  return <Card className="settings-input">
    <h3><MousePointer2 size={16} /> 제스처·단축키</h3>
    <p className="small muted">이 PC에만 저장됩니다(사용자별). 도움말(? 또는 F1) 목록도 이 설정을 따릅니다.</p>

    <section aria-label="마우스 제스처">
      <h4>마우스 제스처</h4>
      {check('오른쪽 버튼을 누른 채 끌어 그리면 동작 실행', prefs.gestures, (v) => set({ gestures: v }), '그냥 오른쪽 클릭은 기존 메뉴 그대로, 캔버스 위에서는 동작 안 함')}
      <fieldset disabled={!prefs.gestures} className="settings-fieldset">
        {check('그리는 동안 궤적과 동작 이름 표시', prefs.gestureTrail, (v) => set({ gestureTrail: v }))}
        <label className="field settings-range">
          <span>최소 이동 거리 {prefs.gestureMinDistance}px <small className="muted">작을수록 짧게 끌어도 인식</small></span>
          <input type="range" min={GESTURE_DISTANCE_RANGE.min} max={GESTURE_DISTANCE_RANGE.max} step={GESTURE_DISTANCE_RANGE.step}
            value={prefs.gestureMinDistance} onChange={(e) => set({ gestureMinDistance: Number(e.target.value) })} />
        </label>
        <table className="table settings-gesture-table">
          <thead><tr><th scope="col">방향</th><th scope="col">동작</th></tr></thead>
          <tbody>{GESTURE_PATTERNS.map((pattern) => <tr key={pattern}>
            <th scope="row"><kbd aria-label={`제스처 ${patternLabel(pattern)}`}>{patternLabel(pattern)}</kbd></th>
            <td><select aria-label={`${patternLabel(pattern)} 동작`} value={prefs.gestureMap[pattern]}
              onChange={(e) => set({ gestureMap: { ...prefs.gestureMap, [pattern]: e.target.value as GestureAction } })}>
              {GESTURE_ACTIONS.map((a) => <option key={a.action} value={a.action}>{a.label}</option>)}
            </select></td>
          </tr>)}</tbody>
        </table>
      </fieldset>
    </section>

    <section aria-label="뒤로·앞으로">
      <h4>뒤로·앞으로</h4>
      {check('마우스 뒤로·앞으로 버튼', prefs.mouseButtons, (v) => set({ mouseButtons: v }))}
      {check('터치패드 두 손가락 좌우 스와이프', prefs.swipe, (v) => set({ swipe: v }))}
      <label className="field settings-range">
        <span>스와이프 민감도: 이동 거리 {prefs.swipeThreshold}px <small className="muted">작을수록 민감</small></span>
        <input type="range" disabled={!prefs.swipe} min={SWIPE_RANGE.min} max={SWIPE_RANGE.max} step={SWIPE_RANGE.step}
          value={prefs.swipeThreshold} onChange={(e) => set({ swipeThreshold: Number(e.target.value) })} />
      </label>
      {check('Ctrl+1~6으로 화면 이동', prefs.tabKeys, (v) => set({ tabKeys: v }))}
    </section>

    <section aria-label="단축키">
      <h4><Keyboard size={14} /> 단축키</h4>
      <table className="table settings-key-table"><tbody>
        {KEY_ACTIONS.map(({ action, label }) => <tr key={action}>
          <th scope="row">
            <label className="v3-check"><input type="checkbox" aria-label={`${label} 단축키 사용`} checked={prefs.keysEnabled[action]}
              onChange={(e) => set({ keysEnabled: { ...prefs.keysEnabled, [action]: e.target.checked } })} /><span>{label}</span></label>
          </th>
          <td>{recording === action
            ? <KeyRecorder prefs={prefs} action={action} onDone={() => setRecording(null)} />
            : <><kbd>{prefs.keys[action].map(comboLabel).join(' / ')}</kbd> <Button aria-label={`${label} 단축키 바꾸기`} onClick={() => setRecording(action)}>바꾸기</Button></>}</td>
        </tr>)}
        <tr><th scope="row">닫기</th><td><kbd>Esc</kbd> <small className="muted">바꿀 수 없음</small></td></tr>
        <tr><th scope="row">기획서 저장 후 확정</th><td><kbd>Ctrl + Shift + S</kbd> <small className="muted">편집 화면, 바꿀 수 없음</small></td></tr>
      </tbody></table>
    </section>

    <Button onClick={async () => {
      if (await ask({ title: '기본값 복원', message: '제스처·단축키 설정을 처음 상태로 되돌립니다.', confirm: '복원' })) resetInputPrefs();
    }}><RotateCcw size={14} /> 기본값 복원</Button>
  </Card>;
}
