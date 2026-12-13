// 새 이슈·빠른 버그 신고 창의 언리얼 재현 양식(선택). 펼친 상태와 환경 칸(맵·실행 방식·네트워크·버전)은 이 PC에 기억한다.
import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { EMPTY_REPRO, REPRO_NET_LABEL, REPRO_RUN_LABEL, type ReproForm, type ReproNet, type ReproRun } from '../lib/reproForm';
import './repro.css';

const KEY = 'folio.issue.repro';
type Saved = { open?: boolean; map?: string; run?: ReproForm['run']; net?: ReproForm['net']; version?: string };

function load(): Saved {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' ? v as Saved : {};
  } catch { return {}; }
}
function save(patch: Saved) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...load(), ...patch })); } catch { /* 기억하지 못해도 동작 */ }
}
const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 200) : '');

export function useReproForm() {
  const [open, setOpenState] = useState(() => load().open === true);
  const [form, setForm] = useState<ReproForm>(() => {
    const s = load();
    return {
      ...EMPTY_REPRO, map: str(s.map), version: str(s.version),
      run: s.run && s.run in REPRO_RUN_LABEL ? s.run : '', net: s.net && s.net in REPRO_NET_LABEL ? s.net : '',
    };
  });
  return {
    open, form,
    // 접혀 있으면 설명에 넣지 않는다(기억한 환경 칸만 든 양식이 모르게 붙지 않게)
    value: open ? form : EMPTY_REPRO,
    setOpen: (v: boolean) => { setOpenState(v); save({ open: v }); },
    set: (patch: Partial<ReproForm>) => setForm((f) => ({ ...f, ...patch })),
    remember: () => { if (open) save({ map: form.map.trim(), run: form.run, net: form.net, version: form.version.trim() }); },
  };
}

export function ReproFields({ repro }: { repro: ReturnType<typeof useReproForm> }) {
  const { open, form, set, setOpen } = repro;
  return <section className="repro">
    <button type="button" className="repro-toggle" aria-expanded={open}
      title={open ? '재현 양식 접기(접으면 설명에 넣지 않습니다)' : '맵·실행 방식·재현 순서를 칸에 나눠 적기'}
      onClick={() => setOpen(!open)}>
      {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />} 언리얼 재현 양식 <span className="muted small">선택 · 채운 칸만 설명에 붙습니다</span>
    </button>
    {open && <div className="repro-body">
      <div className="b-issue-fields repro-grid">
        <label className="field"><span>맵</span>
          <input value={form.map} maxLength={200} onChange={(e) => set({ map: e.target.value })} placeholder="예: L_Arena_01" /></label>
        <label className="field"><span>실행 파일 버전</span>
          <input value={form.version} maxLength={200} onChange={(e) => set({ version: e.target.value })} placeholder="예: 0.4.2-1834" /></label>
        <label className="field"><span>실행 방식</span>
          <select value={form.run} onChange={(e) => set({ run: e.target.value as ReproRun | '' })}>
            <option value="">고르지 않음</option>
            {Object.entries(REPRO_RUN_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select></label>
        <label className="field"><span>네트워크</span>
          <select value={form.net} onChange={(e) => set({ net: e.target.value as ReproNet | '' })}>
            <option value="">고르지 않음</option>
            {Object.entries(REPRO_NET_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select></label>
      </div>
      <label className="field"><span>재현 순서 (한 줄에 하나씩, 번호는 자동)</span>
        <textarea rows={3} value={form.steps} onChange={(e) => set({ steps: e.target.value })} placeholder={'방을 만들고 두 명이 들어간다\n클라이언트가 문 앞에서 E를 누른다'} /></label>
      <div className="b-issue-fields repro-grid">
        <label className="field"><span>기대 결과</span>
          <textarea rows={2} value={form.expected} onChange={(e) => set({ expected: e.target.value })} placeholder="두 사람 화면에서 문이 열린다" /></label>
        <label className="field"><span>실제 결과</span>
          <textarea rows={2} value={form.actual} onChange={(e) => set({ actual: e.target.value })} placeholder="호스트 화면에서만 열린다" /></label>
      </div>
    </div>}
  </section>;
}
