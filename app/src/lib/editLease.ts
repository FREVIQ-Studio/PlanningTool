// 기획서 편집 잠금 (v0.4.0). 캔버스가 쓰는 편집 임대(edit_leases) RPC를 마크다운 기획서 편집에도 쓴다.
// - 편집 화면을 열면 임대를 얻고, 60초마다·창으로 돌아올 때 갱신하고, 화면을 떠나면 해제한다.
// - 다른 사람이 편집 중이면 읽기 전용으로 보여 주고, 편집자 이상은 사유를 적고 인수할 수 있다.
// - 서버의 마크다운 저장은 임대를 검사하지 않는다(0.3.x 앱 호환). 저장 충돌은 기존 기준 리비전 검사가 막는다.
import { useCallback, useEffect, useRef, useState } from 'react';
import { rpc } from './api';

export const LEASE_RENEW_MS = 60_000;

export type LeaseStatus = 'pending' | 'held' | 'locked' | 'lost' | 'error';
export interface LeaseView {
  status: LeaseStatus;
  holderName: string | null;
  expiresAt: string | null;
  generation: number | null;
}
interface AcquireResult { acquired: boolean; token?: string; generation?: number; expires_at?: string; holder_name?: string }
interface RenewResult { status: 'ok' | 'lost'; expires_at?: string; holder_name?: string; generation?: number }

export function leaseFromAcquire(res: AcquireResult): LeaseView {
  return res.acquired
    ? { status: 'held', holderName: null, expiresAt: res.expires_at ?? null, generation: res.generation ?? null }
    : { status: 'locked', holderName: res.holder_name ?? null, expiresAt: res.expires_at ?? null, generation: res.generation ?? null };
}

export function useDocEditLease(docId: number, enabled: boolean, label = 'desktop') {
  const [lease, setLease] = useState<LeaseView>({ status: 'pending', holderName: null, expiresAt: null, generation: null });
  const token = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !Number.isSafeInteger(docId) || docId <= 0) return;
    let cancelled = false;
    const release = () => {
      const tok = token.current;
      token.current = null;
      if (tok) void rpc('release_edit_lease', { p_document_id: docId, p_token: tok }).catch(() => {});
    };
    void rpc<AcquireResult>('acquire_edit_lease', { p_document_id: docId, p_client_label: label }).then((res) => {
      if (cancelled) {
        if (res.acquired && res.token) void rpc('release_edit_lease', { p_document_id: docId, p_token: res.token }).catch(() => {});
        return;
      }
      token.current = res.acquired ? res.token ?? null : null;
      setLease(leaseFromAcquire(res));
    }).catch(() => { if (!cancelled) setLease((p) => ({ ...p, status: 'error' })); });

    const renew = async () => {
      const tok = token.current;
      if (!tok) return;
      try {
        const res = await rpc<RenewResult>('renew_edit_lease', { p_document_id: docId, p_token: tok });
        if (cancelled) return;
        if (res.status === 'lost') {
          token.current = null;
          setLease({ status: 'lost', holderName: res.holder_name ?? null, expiresAt: res.expires_at ?? null, generation: null });
        } else {
          setLease((p) => ({ ...p, expiresAt: res.expires_at ?? p.expiresAt }));
        }
      } catch { /* 네트워크 일시 실패는 다음 주기에 다시 */ }
    };
    const timer = window.setInterval(() => void renew(), LEASE_RENEW_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void renew(); };
    const onFocus = () => void renew();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    window.addEventListener('beforeunload', release);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('beforeunload', release);
      release();
    };
  }, [docId, enabled, label, attempt]);

  // 다시 시도: 상대가 편집을 끝냈으면 이번에는 얻는다
  const retry = useCallback(() => { setLease((p) => ({ ...p, status: 'pending' })); setAttempt((n) => n + 1); }, []);

  const takeOver = useCallback(async (reason: string) => {
    const res = await rpc<{ acquired: boolean; token: string; generation: number; expires_at: string }>(
      'take_over_edit_lease', { p_document_id: docId, p_reason: reason, p_client_label: label });
    if (res?.token) {
      token.current = res.token;
      setLease({ status: 'held', holderName: null, expiresAt: res.expires_at, generation: res.generation });
    }
    return res;
  }, [docId, label]);

  async function verify() {
    const current = token.current;
    if (!current) return false;
    const state = await rpc<RenewResult>('renew_edit_lease', { p_document_id: docId, p_token: current });
    return state.status === 'ok' && current === token.current;
  }
  return { lease, retry, takeOver, verify, held: lease.status === 'held' };
}
