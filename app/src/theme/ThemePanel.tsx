// 설정 → 모양 → 테마 패널(독립 컴포넌트). 설정창 칸(slots/theme.tsx)이나 어디에든 그대로 넣을 수 있다.
// 바꾸면 바로 앱 전체(알림 창·플로팅 창 포함)에 적용되고 이 PC에 저장된다.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Check, Copy, Download, Monitor, Palette, Pencil, RotateCcw, Save, Trash2, Upload } from 'lucide-react';
import { Button, Card } from '../components/ui/index';
import { saveExport } from '../lib/native';
import { isHex, normalizeHex } from './color';
import {
  CONTRAST_RANGE, SATURATION_RANGE, baseRoles, buildTokens, contrastReport, hasTweaks, type ThemeTweaks,
} from './engine';
import { ACCENT_PRESETS, BUILTIN_THEMES, COLOR_ROLES, type ColorRole, type ThemeDef } from './presets';
import {
  activeTheme, addImported, deleteCustom, duplicateTheme, exportTheme, importTheme, loadSettings, renameCustom, saveAsCustom,
  saveSettings, selectTheme, setTweaks, subscribeTheme, systemPrefersDark, type ThemeSettings,
} from './store';
import './theme.css';

export const ROLE_LABEL: Record<ColorRole, string> = {
  bg: '배경', surface: '표면', text: '글자', line: '테두리', selection: '선택', accent: '강조색',
};

function useThemeSettings(): [ThemeSettings, boolean] {
  const [s, setS] = useState(loadSettings);
  const [dark, setDark] = useState(systemPrefersDark);
  useEffect(() => subscribeTheme((next) => { setS(next); setDark(systemPrefersDark()); }), []);
  return [s, dark];
}

export function ThemePanel() {
  const [s, systemDark] = useThemeSettings();
  const current = activeTheme(s, systemDark);
  const tweaks = s.tweaks[current.id] ?? {};
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const commit = (next: ThemeSettings) => { setError(null); saveSettings(next); };
  const setT = (t: ThemeTweaks) => commit(setTweaks(s, current.id, t));

  const pick = (def: ThemeDef) => commit(selectTheme(s, def));
  const custom = s.custom;
  const light = BUILTIN_THEMES.filter((t) => t.scheme === 'light');
  const dark = BUILTIN_THEMES.filter((t) => t.scheme === 'dark');
  const chosen = (def: ThemeDef) => (s.mode === 'system' ? def.id === s.lightId || def.id === s.darkId : def.id === s.themeId);

  return <Card className="th-panel">
    <h3><Palette size={16} /> 테마</h3>
    <p className="muted small">바꾸면 바로 모든 창(메신저·알림 창·플로팅 창)에 적용되고 이 PC에 저장됩니다.</p>

    <label className="th-follow">
      <input type="checkbox" checked={s.mode === 'system'}
        onChange={(e) => commit(e.target.checked
          ? { ...s, mode: 'system' }
          : { ...s, mode: 'manual', themeId: current.id })} />
      <Monitor size={15} /> 시스템 밝음/어두움 따라가기
    </label>
    {s.mode === 'system' && <p className="small muted th-follow-note">
      밝을 때 <strong>{nameOf(s, s.lightId)}</strong>, 어두울 때 <strong>{nameOf(s, s.darkId)}</strong>.
      테마를 누르면 그 밝기 자리에 들어갑니다. 지금은 {systemDark ? '어두움' : '밝음'}입니다.
    </p>}

    <ThemeGroup title="밝음" themes={light} s={s} chosen={chosen} active={current.id} onPick={pick} />
    <ThemeGroup title="어두움" themes={dark} s={s} chosen={chosen} active={current.id} onPick={pick} />
    {custom.length > 0 && <ThemeGroup title="내 테마" themes={custom} s={s} chosen={chosen} active={current.id} onPick={pick} />}

    <section className="th-edit" aria-label="테마 조정">
      <div className="th-edit-head">
        <h4>조정: {current.name}</h4>
        <Button disabled={!hasTweaks(tweaks)} onClick={() => setT({})}><RotateCcw size={14} /> 기본값으로 되돌리기</Button>
      </div>

      <AccentPicker def={current} tweaks={tweaks} onChange={setT} />

      <div className="th-roles">
        {COLOR_ROLES.filter((r) => r !== 'accent').map((role) =>
          <ColorRow key={role} role={role} def={current} tweaks={tweaks} onChange={setT} />)}
      </div>

      <div className="th-sliders">
        <Slider label="대비" value={tweaks.contrast ?? 0} min={CONTRAST_RANGE.min} max={CONTRAST_RANGE.max}
          onChange={(v) => setT({ ...tweaks, contrast: v })} />
        <Slider label="채도" value={tweaks.saturation ?? 0} min={SATURATION_RANGE.min} max={SATURATION_RANGE.max}
          onChange={(v) => setT({ ...tweaks, saturation: v })} />
      </div>

      <Preview def={current} tweaks={tweaks} />

      <ThemeActions s={s} def={current} commit={commit} setError={setError} setNote={setNote} />
      {error && <p className="small th-error" role="alert">{error}</p>}
      {note && !error && <p className="small muted" role="status">{note}</p>}
    </section>
  </Card>;
}

function nameOf(s: ThemeSettings, id: string) {
  return BUILTIN_THEMES.find((t) => t.id === id)?.name ?? s.custom.find((t) => t.id === id)?.name ?? id;
}

function ThemeGroup({ title, themes, s, chosen, active, onPick }: {
  title: string; themes: ThemeDef[]; s: ThemeSettings; chosen: (d: ThemeDef) => boolean; active: string; onPick: (d: ThemeDef) => void;
}) {
  return <div className="th-group">
    <h4>{title}</h4>
    <div className="th-grid" role="radiogroup" aria-label={`${title} 테마`}>
      {themes.map((def) => <ThemeCard key={def.id} def={def} tweaks={s.tweaks[def.id]} selected={chosen(def)}
        showing={def.id === active} onPick={() => onPick(def)} />)}
    </div>
  </div>;
}

/** 테마 카드의 작은 미리보기. 색은 테마 엔진이 계산한 값을 그대로 쓴다 */
function ThemeCard({ def, tweaks, selected, showing, onPick }: {
  def: ThemeDef; tweaks?: ThemeTweaks; selected: boolean; showing: boolean; onPick: () => void;
}) {
  const t = useMemo(() => buildTokens(def, tweaks), [def, tweaks]);
  const v = (k: string) => t[k];
  return <button type="button" role="radio" aria-checked={selected} className={`th-card${selected ? ' is-on' : ''}`}
    onClick={onPick} title={def.name}>
    <span className="th-mini" style={{ background: v('--bg'), borderColor: v('--line') } as CSSProperties} aria-hidden="true">
      <span className="th-mini-side" style={{ background: v('--surface-2') }} />
      <span className="th-mini-main" style={{ background: v('--surface'), borderColor: v('--line') }}>
        <span className="th-mini-line" style={{ background: v('--text') }} />
        <span className="th-mini-line short" style={{ background: v('--muted') }} />
        <span className="th-mini-sel" style={{ background: v('--selection') }} />
        <span className="th-mini-btn" style={{ background: v('--primary-bg') }} />
      </span>
    </span>
    <span className="th-card-name">
      {selected && <Check size={13} aria-hidden="true" />}{def.name}{showing && <span className="th-now">사용 중</span>}
    </span>
  </button>;
}

function AccentPicker({ def, tweaks, onChange }: { def: ThemeDef; tweaks: ThemeTweaks; onChange: (t: ThemeTweaks) => void }) {
  const value = tweaks.colors?.accent ?? baseRoles(def).accent;
  const swatches = [...new Set([...(def.swatches ?? []), def.palette.accent, ...ACCENT_PRESETS].map((c) => normalizeHex(c)))];
  const set = (c: string | null) => {
    const colors = { ...(tweaks.colors ?? {}) };
    if (c && normalizeHex(c) !== normalizeHex(def.palette.accent)) colors.accent = normalizeHex(c); else delete colors.accent;
    onChange({ ...tweaks, colors });
  };
  return <div className="th-accent">
    <span className="th-label">강조색</span>
    <div className="th-swatches" role="radiogroup" aria-label="강조색 고르기">
      {swatches.map((c) => <button key={c} type="button" role="radio" aria-checked={c === normalizeHex(value)} aria-label={c}
        title={c} className="th-swatch" style={{ background: c }} onClick={() => set(c)} />)}
    </div>
    <ColorInputs label="강조색" value={value} onChange={set} />
  </div>;
}

function ColorRow({ role, def, tweaks, onChange }: { role: ColorRole; def: ThemeDef; tweaks: ThemeTweaks; onChange: (t: ThemeTweaks) => void }) {
  const base = baseRoles(def)[role];
  const value = tweaks.colors?.[role] ?? base;
  const changed = !!tweaks.colors?.[role];
  const set = (c: string | null) => {
    const colors = { ...(tweaks.colors ?? {}) };
    if (c && normalizeHex(c) !== base) colors[role] = normalizeHex(c); else delete colors[role];
    onChange({ ...tweaks, colors });
  };
  return <div className="th-role">
    <span className="th-label">{ROLE_LABEL[role]}</span>
    <ColorInputs label={ROLE_LABEL[role]} value={value} onChange={set} />
    <button type="button" className="th-reset" disabled={!changed} onClick={() => set(null)}
      aria-label={`${ROLE_LABEL[role]} 기본값`} title="기본값"><RotateCcw size={13} /></button>
  </div>;
}

/** 색 선택기 + HEX 입력. HEX는 올바른 값이 되었을 때만 반영한다 */
export function ColorInputs({ label, value, onChange }: { label: string; value: string; onChange: (c: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  return <span className="th-color">
    <input type="color" aria-label={`${label} 색 선택`} value={normalizeHex(value).toLowerCase()}
      onChange={(e) => onChange(e.target.value)} />
    <input type="text" className="th-hex" aria-label={`${label} HEX`} value={text} maxLength={7} spellCheck={false}
      onChange={(e) => {
        const v = e.target.value.trim();
        setText(v);
        if (isHex(v) && (v.replace('#', '').length === 6)) onChange(normalizeHex(v));
      }}
      onBlur={() => { if (isHex(text)) onChange(normalizeHex(text)); else setText(value); }} />
  </span>;
}

function Slider({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return <label className="th-slider">
    <span className="th-label">{label}</span>
    <input type="range" min={min} max={max} step={1} value={value} aria-label={label}
      onChange={(e) => onChange(Number(e.target.value))} />
    <output>{value > 0 ? `+${value}` : value}</output>
    <button type="button" className="th-reset" disabled={!value} onClick={() => onChange(0)} aria-label={`${label} 기본값`} title="기본값">
      <RotateCcw size={13} />
    </button>
  </label>;
}

/** 실시간 미리보기: 지금 적용된 토큰으로 그린다 + 글자 대비 점검 */
function Preview({ def, tweaks }: { def: ThemeDef; tweaks: ThemeTweaks }) {
  const report = useMemo(() => contrastReport(buildTokens(def, tweaks)), [def, tweaks]);
  return <div className="th-preview" aria-label="미리보기">
    <div className="th-pv-app">
      <div className="th-pv-side">
        <span className="th-pv-item">문서</span>
        <span className="th-pv-item is-sel">메신저</span>
        <span className="th-pv-item">빌드</span>
      </div>
      <div className="th-pv-main">
        <strong>미리보기</strong>
        <p>본문 글자입니다. <a href="#th-preview" onClick={(e) => e.preventDefault()}>링크</a>와 <span className="muted">보조 글자</span>.</p>
        <div className="th-pv-row">
          <span className="th-pv-btn">확정</span>
          <span className="th-pv-badge ok">완료</span>
          <span className="th-pv-badge warn">대기</span>
          <span className="th-pv-badge danger">오류</span>
        </div>
        <input className="th-pv-input" readOnly value="입력칸" aria-label="미리보기 입력칸" tabIndex={-1} />
      </div>
    </div>
    <ul className="th-contrast" aria-label="글자 대비">
      {report.map((r) => <li key={r.label} className={r.ratio >= r.min ? 'ok' : 'bad'}>
        {r.label} <strong>{r.ratio.toFixed(1)}:1</strong> {r.ratio >= r.min ? 'AA' : '부족'}
      </li>)}
    </ul>
  </div>;
}

function ThemeActions({ s, def, commit, setError, setNote }: {
  s: ThemeSettings; def: ThemeDef; commit: (s: ThemeSettings) => void;
  setError: (e: string | null) => void; setNote: (n: string | null) => void;
}) {
  const [naming, setNaming] = useState<null | { kind: 'save' | 'rename'; value: string }>(null);
  const file = useRef<HTMLInputElement>(null);
  const isCustom = s.custom.some((c) => c.id === def.id);

  const finishName = () => {
    if (!naming) return;
    const name = naming.value.trim();
    if (!name) { setError('이름을 적어 주세요.'); return; }
    if (naming.kind === 'save') {
      commit(saveAsCustom(s, def, name).settings);
      setNote(`"${name}"을(를) 내 테마로 저장했습니다.`);
    } else {
      commit(renameCustom(s, def.id, name));
      setNote('이름을 바꿨습니다.');
    }
    setNaming(null);
  };

  const doExport = async () => {
    try {
      const safe = def.name.replace(/[^\p{L}\p{N}_ -]/gu, '_').slice(0, 40) || 'theme';
      const path = await saveExport(`folio-theme-${safe}.json`, exportTheme(def, s.tweaks[def.id]), 'application/json');
      setNote(path ? `내보냈습니다: ${path}` : '테마 파일을 내려받았습니다.');
    } catch (e) {
      setError(`내보내지 못했습니다. ${String((e as Error)?.message ?? e).slice(0, 120)}`);
    }
  };

  const doImport = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 64 * 1024) { setError('테마 파일이 너무 큽니다(64KB까지).'); return; }
    try {
      const imported = importTheme(await f.text());
      commit(addImported(s, imported));
      setNote(`"${imported.name}"을(를) 가져왔습니다.`);
    } catch (e) {
      setError(`가져오지 못했습니다. ${(e as Error).message}`);
    }
  };

  return <div className="th-actions">
    {naming
      ? <form className="th-name-form" onSubmit={(e) => { e.preventDefault(); finishName(); }}>
        <input autoFocus aria-label="테마 이름" maxLength={40} value={naming.value}
          onChange={(e) => setNaming({ ...naming, value: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setNaming(null); } }} />
        <Button type="submit" variant="primary">{naming.kind === 'save' ? '저장' : '바꾸기'}</Button>
        <Button onClick={() => setNaming(null)}>취소</Button>
      </form>
      : <>
        <Button variant="primary" onClick={() => setNaming({ kind: 'save', value: `${def.name} (내 테마)` })}><Save size={14} /> 내 테마로 저장</Button>
        <Button onClick={() => { const r = duplicateTheme(s, def); commit(r.settings); setNote('복제했습니다.'); }}><Copy size={14} /> 복제</Button>
        {isCustom && <Button onClick={() => setNaming({ kind: 'rename', value: def.name })}><Pencil size={14} /> 이름 바꾸기</Button>}
        {isCustom && <Button variant="danger" onClick={() => { commit(deleteCustom(s, def.id)); setNote('내 테마를 지웠습니다.'); }}><Trash2 size={14} /> 지우기</Button>}
        <Button onClick={() => void doExport()}><Download size={14} /> 내보내기(JSON)</Button>
        <Button onClick={() => file.current?.click()}><Upload size={14} /> 가져오기</Button>
        <input ref={file} type="file" accept=".json,application/json" hidden aria-label="테마 파일 가져오기"
          onChange={(e) => { void doImport(e.target.files?.[0]); e.target.value = ''; }} />
      </>}
  </div>;
}
