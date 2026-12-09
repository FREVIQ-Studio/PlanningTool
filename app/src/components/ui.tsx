import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import type { BuildStatus, Discipline, ItemStatus, PublishState } from '../lib/types';
import { BUILD_STATUS, DISCIPLINE, ITEM_STATUS, PUBLISH_STATE } from '../lib/format';
import { ApiError } from '../lib/api';
import { Dialog, ToastSurface } from './ui/index';

// ── 배지 ──────────────────────────────────────────────
export function DisciplineDot({ d }: { d: Discipline }) {
  return <span className={`dot dot-${d}`} title={DISCIPLINE[d]} />;
}
export function DisciplineBadge({ d }: { d: Discipline }) {
  return <span className={`badge disc-${d}`}><DisciplineDot d={d} />{DISCIPLINE[d]}</span>;
}
export function BuildStatusBadge({ s }: { s: BuildStatus }) {
  return <span className={`badge bs-${s}`}>{BUILD_STATUS[s]}</span>;
}
export function ItemStatusBadge({ s }: { s: ItemStatus }) {
  return <span className={`badge is-${s}`}>{ITEM_STATUS[s]}</span>;
}
export function PublishBadge({ s }: { s: PublishState }) {
  return <span className={`badge ps-${s}`}>{PUBLISH_STATE[s]}</span>;
}
export function VersionBadge({ v, draft }: { v: number | null | undefined; draft?: boolean }) {
  if (!v) return <span className="badge ver ver-none">{draft ? '초안' : '버전 없음'}</span>;
  return <span className="badge ver">v{v}</span>;
}

export function Loading({ label = '불러오는 중…' }: { label?: string }) {
  return <div className="loading">{label}</div>;
}
export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : String(error);
  return <div className="error-box">{msg}</div>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

// ── 모달 ──────────────────────────────────────────────
export const Modal = Dialog;

// ── 토스트 ─────────────────────────────────────────────
// action: 토스트 안의 버튼(예: 실행 취소). 누르면 토스트를 닫고 run을 부른다. 버튼이 있으면 더 오래 보인다.
export interface ToastAction { label: string; run: () => void }
type Toast = { id: number; text: string; kind: 'ok' | 'err'; action?: ToastAction };
const ToastCtx = createContext<(text: string, kind?: 'ok' | 'err', action?: ToastAction) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const seq = useRef(0);
  const drop = useCallback((id: number) => setList((l) => l.filter((t) => t.id !== id)), []);
  const push = useCallback((text: string, kind: 'ok' | 'err' = 'ok', action?: ToastAction) => {
    const id = ++seq.current;
    setList((l) => [...l, { id, text, kind, action }]);
    setTimeout(() => drop(id), action ? 10000 : kind === 'err' ? 6000 : 3000);
  }, [drop]);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts">{list.map((t) => <ToastSurface key={t.id} kind={t.kind}>{t.text}
        {t.action && <button type="button" className="toast-action" onClick={() => { drop(t.id); t.action!.run(); }}>{t.action.label}</button>}
      </ToastSurface>)}</div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ── 입력 대화상자 (사유 입력 등) ──────────────────────────
export interface AskField {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'select' | 'checkbox' | 'date';
  required?: boolean;
  options?: { value: string; label: string }[];
  initial?: string | boolean;
  placeholder?: string;
  help?: string;
}
interface AskOpts { title: string; message?: ReactNode; fields?: AskField[]; confirm?: string; danger?: boolean }
type AskResult = Record<string, string | boolean>;
const AskCtx = createContext<(o: AskOpts) => Promise<AskResult | null>>(async () => null);

export function AskProvider({ children }: { children: ReactNode }) {
  const [cur, setCur] = useState<{ o: AskOpts; resolve: (v: AskResult | null) => void } | null>(null);
  const ask = useCallback((o: AskOpts) => new Promise<AskResult | null>((resolve) => setCur({ o, resolve })), []);
  return (
    <AskCtx.Provider value={ask}>
      {children}
      {cur && <AskDialog o={cur.o} done={(v) => { cur.resolve(v); setCur(null); }} />}
    </AskCtx.Provider>
  );
}
export const useAsk = () => useContext(AskCtx);

// 사유 하나만 받는 경우
export function useReason() {
  const ask = useAsk();
  return useCallback(async (title: string, message?: ReactNode, label = '사유') => {
    const r = await ask({ title, message, fields: [{ name: 'reason', label, type: 'textarea', required: true }] });
    return r ? String(r.reason) : null;
  }, [ask]);
}

function AskDialog({ o, done }: { o: AskOpts; done: (v: AskResult | null) => void }) {
  const fields = o.fields ?? [];
  const [vals, setVals] = useState<AskResult>(() =>
    Object.fromEntries(fields.map((f) => [f.name, f.initial ?? (f.type === 'checkbox' ? false : f.options?.[0]?.value ?? '')])));
  const missing = fields.some((f) => f.required && (f.type === 'checkbox' ? !vals[f.name] : !String(vals[f.name] ?? '').trim()));
  const submit = () => { if (!missing) done(vals); };
  return (
    <Modal title={o.title} onClose={() => done(null)} footer={<>
      <button onClick={() => done(null)}>취소</button>
      <button className={o.danger ? 'danger' : 'primary'} disabled={missing} onClick={submit}>{o.confirm ?? '확인'}</button>
    </>}>
      {o.message && <div className="ask-msg">{o.message}</div>}
      <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {fields.map((f, i) => (
          <label key={f.name} className={`field${f.type === 'checkbox' ? ' check' : ''}`}>
            {f.type === 'checkbox' ? (
              <><input type="checkbox" checked={!!vals[f.name]} onChange={(e) => setVals({ ...vals, [f.name]: e.target.checked })} /> {f.label}</>
            ) : (
              <>
                <span>{f.label}{f.required && <em className="req">*</em>}</span>
                {f.type === 'textarea' ? (
                  <textarea autoFocus={i === 0} rows={3} value={String(vals[f.name])} placeholder={f.placeholder}
                    onChange={(e) => setVals({ ...vals, [f.name]: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(); }} />
                ) : f.type === 'select' ? (
                  <select value={String(vals[f.name])} onChange={(e) => setVals({ ...vals, [f.name]: e.target.value })}>
                    {f.options?.map((op) => <option key={op.value} value={op.value}>{op.label}</option>)}
                  </select>
                ) : (
                  <input autoFocus={i === 0} type={f.type === 'date' ? 'date' : 'text'} value={String(vals[f.name])} placeholder={f.placeholder}
                    onChange={(e) => setVals({ ...vals, [f.name]: e.target.value })} />
                )}
              </>
            )}
            {f.help && <small>{f.help}</small>}
          </label>
        ))}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// 쓰기 동작 공통 처리: 실행 → 성공 토스트 / 오류 토스트
export function useRun() {
  const toast = useToast();
  return useCallback(async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> => {
    try {
      const v = await fn();
      if (ok) toast(ok);
      return v;
    } catch (e) {
      toast(e instanceof ApiError || e instanceof Error ? e.message : String(e), 'err');
      return undefined;
    }
  }, [toast]);
}
