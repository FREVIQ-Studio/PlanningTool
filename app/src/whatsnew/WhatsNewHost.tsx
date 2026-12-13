// 업데이트 뒤 처음 켰을 때 "새로운 기능" 창을 한 번 띄운다. Layout(로그인한 화면)에 하나 둔다.
// 트레이에 있거나, 통화·화면 공유 중이거나, 전화가 울리거나, 다른 대화상자가 열려 있거나, 글을 쓰는 중이면 기다린다.
import { useCallback, useEffect, useState } from 'react';
import { useChatController } from '../chat/ChatProvider';
import { callManager } from '../chat/CallHost';
import { voiceClient } from '../chat/voice';
import type { ReleaseNote } from './notes';
import { markSeen, RELEASE_NOTES, unseenNotes } from './seen';
import { WhatsNewDialog } from './WhatsNewDialog';

const POLL_MS = 400;
/** 이만큼 조용해야 띄운다. 글을 쓰던 Enter가 창을 바로 닫지 않게 한다 */
export const CALM_MS = 1600;

/** 음성 채널·통화(화면 공유 포함) 중이거나 전화가 오가는 중 */
function useInCall(): () => boolean {
  const ctl = useChatController();
  return useCallback(() => {
    if (!ctl) return false;
    const phase = voiceClient(ctl).get().phase;
    const calls = callManager(ctl);
    return (phase !== 'idle' && phase !== 'error') || calls.get().outgoing !== null || calls.incoming() !== null;
  }, [ctl]);
}

export function WhatsNewHost({ version }: { version: string }) {
  return <WhatsNewWindow version={version} inCall={useInCall()} />;
}

export function WhatsNewWindow({ version, inCall, notes = RELEASE_NOTES }: { version: string; inCall: () => boolean; notes?: ReleaseNote[] }) {
  const [pending, setPending] = useState<ReleaseNote[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (version === '0.0.0') return; // 아직 앱 버전을 읽는 중
    const list = unseenNotes(version, notes);
    setPending(list);
    if (!list.length) markSeen(version);
  }, [version, notes]);

  const waiting = pending.length > 0;
  useEffect(() => {
    if (!waiting) return;
    if (open) {
      // 보는 중에 통화가 시작되면 비켰다가 끝난 뒤 다시 띄운다
      const t = setInterval(() => { if (inCall()) setOpen(false); }, POLL_MS);
      return () => clearInterval(t);
    }
    let calmSince = Date.now();
    const disturb = () => { calmSince = Date.now(); };
    const t = setInterval(() => {
      if (document.hidden || inCall() || document.querySelector('dialog[open]')) disturb();
      else if (Date.now() - calmSince >= CALM_MS) setOpen(true);
    }, POLL_MS);
    window.addEventListener('keydown', disturb, true);
    return () => { clearInterval(t); window.removeEventListener('keydown', disturb, true); };
  }, [waiting, open, inCall]);

  if (!waiting || !open) return null;
  return <WhatsNewDialog notes={pending} onClose={() => { markSeen(version); setPending([]); setOpen(false); }} />;
}
