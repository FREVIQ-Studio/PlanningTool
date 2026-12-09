// 빠른 버그 신고 (v0.4.0). Windows 전역 단축키(기본 Ctrl+Alt+N)를 누르면 창을 앞으로 가져와 버그 이슈 창을 연다.
// 단축키는 설정 > 단축키에서 바꾼다. 브라우저 실행에서는 앱 안에서만 같은 키로 연다.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { invoke } from '@tauri-apps/api/core';
import { useAuth } from '../auth/AuthProvider';
import { useBuilds } from '../lib/queries';
import { isTauri } from '../lib/native';
import { matchesCombo, useInputPrefs } from '../lib/inputPrefs';
import { IssueCreateDialog } from '../issues/IssueCreateDialog';
import { useToast } from '../components/ui';

export function quickBugCombo(prefs: { keys: { quickBug: string[] }; keysEnabled: { quickBug: boolean } }): string | null {
  return prefs.keysEnabled.quickBug ? prefs.keys.quickBug[0] ?? null : null;
}

export function QuickBugListener() {
  const { canParticipate, offline } = useAuth();
  const prefs = useInputPrefs();
  const combo = quickBugCombo(prefs);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const allowed = canParticipate && !offline;
  const lastError = useRef<string | null>(null);

  // 전역 단축키 등록·해제. 참여 권한이 없거나 오프라인이면 해제한다.
  useEffect(() => {
    if (!isTauri) return;
    const want = allowed ? combo : null;
    invoke('set_quick_bug_shortcut', { combo: want }).then(() => { lastError.current = null; }).catch((e) => {
      const msg = `빠른 버그 신고 단축키를 켜지 못했습니다: ${String((e as Error)?.message ?? e)}`;
      if (lastError.current !== msg) { lastError.current = msg; toast(msg, 'err'); }
    });
  }, [combo, allowed, toast]);
  useEffect(() => () => { if (isTauri) void invoke('set_quick_bug_shortcut', { combo: null }).catch(() => {}); }, []);

  useEffect(() => {
    if (!allowed) return;
    if (isTauri) {
      let stop: (() => void) | undefined;
      let gone = false;
      void import('@tauri-apps/api/event').then(({ listen }) => listen('quick-bug', () => setOpen(true))).then((un) => { if (gone) un(); else stop = un; });
      return () => { gone = true; stop?.(); };
    }
    if (!combo) return;
    const key = (e: KeyboardEvent) => { if (matchesCombo(e, [combo])) { e.preventDefault(); setOpen(true); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [allowed, combo]);

  if (!open || !allowed) return null;
  return <QuickBugDialog onClose={() => setOpen(false)} />;
}

function QuickBugDialog({ onClose }: { onClose: () => void }) {
  const builds = useBuilds();
  const nav = useNavigate();
  const active = (builds.data ?? []).find((b) => b.status === 'active');
  return <IssueCreateDialog title="빠른 버그 신고" defaultType="bug" defaultBuildId={active?.id ?? null}
    onClose={onClose} onCreated={(id) => nav(`/issues/${id}`)} />;
}
