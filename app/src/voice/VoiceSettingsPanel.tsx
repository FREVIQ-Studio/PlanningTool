// 음성 설정 화면(설정창 '음성·비디오' 칸에 그대로 넣는다). 모든 값은 이 PC에만 저장된다.
// 장치, 입력·출력 음량, 마이크 시험, 입력 감도, 말하기 방식(음성 감지·푸시투톡), 음성 처리, 효과음, 사람별 음량 초기화.
import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { Button } from '../components/ui/index';
import { askMicPermission, useAudioDevices } from './devices';
import { dbToBar, MicPipeline, type MicLevel } from './micPipeline';
import { DEFAULT_PREFS, getUserVolumes, setUserVolume, setVoicePrefs, useVoicePrefs } from './prefs';
import { comboFromEvent, comboLabel, pttKeyProblem } from './ptt';
import './voice.css';

/** 소리 크기 막대. 감도 문턱을 세로선으로 보인다 */
export function LevelMeter({ level, threshold }: { level: MicLevel | null; threshold?: number | null }) {
  const db = level?.db ?? -100;
  const th = threshold ?? level?.thresholdDb ?? null;
  return <div className="voice-meter" role="meter" aria-label="마이크 소리 크기" aria-valuemin={-100} aria-valuemax={0} aria-valuenow={Math.round(db)}>
    <div className={`voice-meter-fill${level?.open ? ' open' : ''}`} style={{ width: `${dbToBar(db) * 100}%` }} />
    {th !== null && <div className="voice-meter-th" style={{ left: `${dbToBar(th) * 100}%` }} />}
  </div>;
}

/** 마이크 시험: 내 목소리를 고른 스피커로 들려주고 소리 크기를 보인다 */
function useMicTest() {
  const [on, setOn] = useState(false);
  const [level, setLevel] = useState<MicLevel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prefs = useVoicePrefs();
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    if (!on) return;
    let gone = false;
    let mic: MicPipeline | null = null;
    let stopLevel = () => {};
    let last = 0;
    void MicPipeline.create().then((m) => {
      if (gone) { m.stop(); return; }
      mic = m;
      const el = new Audio();
      el.srcObject = new MediaStream([m.track]);
      audio.current = el;
      void el.play().catch(() => {});
      stopLevel = m.onLevel((l) => {
        const now = performance.now();
        if (now - last < 50) return;
        last = now;
        setLevel(l);
      });
    }).catch((e) => { if (!gone) { setError(`마이크를 열지 못했습니다: ${e instanceof Error ? e.message : String(e)}`); setOn(false); } });
    return () => {
      gone = true;
      stopLevel();
      mic?.stop();
      if (audio.current) { audio.current.pause(); audio.current.srcObject = null; audio.current = null; }
      setLevel(null);
    };
  }, [on]);
  // 스피커·출력 음량은 시험 중에도 바로 따라간다(100%보다 크게는 시험에서 들려주지 않는다)
  useEffect(() => {
    const el = audio.current as (HTMLAudioElement & { setSinkId?(id: string): Promise<void> }) | null;
    if (!el) return;
    el.volume = Math.min(1, prefs.outputVolume / 100);
    void el.setSinkId?.(prefs.outputDeviceId).catch(() => {});
  }, [prefs.outputDeviceId, prefs.outputVolume, level !== null]);
  return { on, setOn: (v: boolean) => { setError(null); setOn(v); }, level, error };
}

function Slider({ label, value, min, max, step = 1, unit = '%', onChange, disabled }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void; disabled?: boolean;
}) {
  return <label className="voice-slider">
    <span>{label}</span>
    <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} aria-label={label}
      onChange={(e) => onChange(Number(e.target.value))} />
    <output>{value}{unit}</output>
  </label>;
}

function PttKeyField() {
  const p = useVoicePrefs();
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!recording) return;
    const down = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { setRecording(false); return; }
      const c = comboFromEvent(e);
      if (!c) return;
      const bad = pttKeyProblem(c);
      setProblem(bad);
      if (!bad) setVoicePrefs({ pttKey: c });
      setRecording(false);
    };
    window.addEventListener('keydown', down, true);
    return () => window.removeEventListener('keydown', down, true);
  }, [recording]);
  return <div className="voice-row">
    <span>푸시투톡 키</span>
    <kbd className="voice-key">{recording ? '키를 누르세요… (Esc 취소)' : comboLabel(p.pttKey)}</kbd>
    <Button onClick={() => { setProblem(null); setRecording(!recording); }}>{recording ? '취소' : '키 정하기'}</Button>
    {p.pttKey && !recording && <Button onClick={() => setVoicePrefs({ pttKey: null })}>지우기</Button>}
    {problem && <p className="voice-problem" role="alert">{problem}</p>}
  </div>;
}

/** 음성·비디오 설정. 설정창이나 대화상자 어디에든 넣을 수 있다 */
export function VoiceSettingsPanel() {
  const p = useVoicePrefs();
  const [devices, reload] = useAudioDevices();
  const test = useMicTest();
  const [userCount, setUserCount] = useState(() => Object.keys(getUserVolumes()).length);
  const hasOutputSelect = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
  const devicePick = (kind: 'input' | 'output') => {
    const list = kind === 'input' ? devices.inputs : devices.outputs;
    const value = kind === 'input' ? p.inputDeviceId : p.outputDeviceId;
    const missing = value && !list.some((d) => d.deviceId === value);
    return <select value={value} aria-label={kind === 'input' ? '마이크' : '스피커'} disabled={kind === 'output' && !hasOutputSelect}
      onChange={(e) => setVoicePrefs(kind === 'input' ? { inputDeviceId: e.target.value } : { outputDeviceId: e.target.value })}>
      <option value="">Windows 기본 장치</option>
      {list.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
      {missing && <option value={value}>(빠진 장치)</option>}
    </select>;
  };
  return <div className="voice-settings">
    <section>
      <h4>장치</h4>
      <div className="voice-grid">
        <label><span>마이크</span>{devicePick('input')}</label>
        <label><span>스피커</span>{devicePick('output')}</label>
      </div>
      {!devices.named && <p className="muted small">장치 이름이 보이지 않으면 <Button onClick={() => void askMicPermission().then(reload).catch(() => {})}>마이크 권한 주기</Button></p>}
      <Slider label="입력 음량" value={p.inputVolume} min={0} max={200} onChange={(v) => setVoicePrefs({ inputVolume: v })} />
      <Slider label="출력 음량" value={p.outputVolume} min={0} max={200} onChange={(v) => setVoicePrefs({ outputVolume: v })} />
    </section>

    <section>
      <h4>마이크 시험</h4>
      <div className="voice-row">
        <Button onClick={() => test.setOn(!test.on)} aria-pressed={test.on}>{test.on ? <><Square size={14} /> 멈추기</> : <><Mic size={14} /> 시험하기</>}</Button>
        <span className="muted small">{test.on ? '말해 보세요. 내 목소리가 들립니다. 막대가 초록이면 상대에게 들리는 소리입니다.' : '내 목소리를 직접 들어 봅니다. 헤드셋을 쓰면 울림이 없습니다.'}</span>
      </div>
      <LevelMeter level={test.level} threshold={p.talkMode === 'voice' ? undefined : null} />
      {test.error && <p className="voice-problem" role="alert">{test.error}</p>}
    </section>

    <section>
      <h4>말하기 방식</h4>
      <div className="voice-row" role="radiogroup" aria-label="말하기 방식">
        <label className="chat-check"><input type="radio" name="voice-talk" checked={p.talkMode === 'voice'} onChange={() => setVoicePrefs({ talkMode: 'voice' })} /> 음성 감지</label>
        <label className="chat-check"><input type="radio" name="voice-talk" checked={p.talkMode === 'ptt'} onChange={() => setVoicePrefs({ talkMode: 'ptt' })} /> 푸시투톡</label>
      </div>
      {p.talkMode === 'voice' ? <>
        <label className="chat-check"><input type="checkbox" checked={p.sensitivityAuto} onChange={(e) => setVoicePrefs({ sensitivityAuto: e.target.checked })} /> 입력 감도 자동으로 정하기</label>
        {!p.sensitivityAuto && <Slider label="입력 감도" value={p.sensitivityDb} min={-100} max={0} unit="dB" onChange={(v) => setVoicePrefs({ sensitivityDb: v })} />}
        <p className="muted small">감도보다 작은 소리(키보드, 숨소리)는 보내지 않습니다. 마이크 시험을 켜고 막대의 세로선을 보며 맞추세요.</p>
      </> : <>
        <PttKeyField />
        <Slider label="뗀 뒤 끊기까지" value={p.pttReleaseMs} min={0} max={1000} step={20} unit="ms" onChange={(v) => setVoicePrefs({ pttReleaseMs: v })} />
        <p className="muted small">다른 프로그램을 쓰는 중에도 키를 누르는 동안 말할 수 있습니다(Windows 전역 단축키). 그 키는 다른 프로그램에 전해지지 않습니다.</p>
      </>}
    </section>

    <section>
      <h4>음성 처리</h4>
      <label className="chat-check"><input type="checkbox" checked={p.noiseSuppression} onChange={(e) => setVoicePrefs({ noiseSuppression: e.target.checked })} /> 노이즈 억제</label>
      <label className="chat-check"><input type="checkbox" checked={p.echoCancellation} onChange={(e) => setVoicePrefs({ echoCancellation: e.target.checked })} /> 에코 제거</label>
      <label className="chat-check"><input type="checkbox" checked={p.autoGainControl} onChange={(e) => setVoicePrefs({ autoGainControl: e.target.checked })} /> 자동 음량 조절</label>
    </section>

    <section>
      <h4>소리와 사람별 음량</h4>
      <label className="chat-check"><input type="checkbox" checked={p.sounds} onChange={(e) => setVoicePrefs({ sounds: e.target.checked })} /> 입장·퇴장·음소거 소리</label>
      <div className="voice-row">
        <span className="muted small">사람별 음량·음소거 {userCount}명 저장됨 (참여자를 오른쪽 클릭해 바꿉니다)</span>
        <Button disabled={!userCount} onClick={() => { for (const id of Object.keys(getUserVolumes())) setUserVolume(id, { volume: 100, muted: false }); setUserCount(0); }}>모두 되돌리기</Button>
      </div>
      <Button onClick={() => setVoicePrefs({ ...DEFAULT_PREFS, inputDeviceId: p.inputDeviceId, outputDeviceId: p.outputDeviceId, pttKey: p.pttKey })}>기본값으로</Button>
    </section>
  </div>;
}
