// 가벼운 피드백: 한 줄 쓰고 스크린샷을 붙여넣고 Enter. 올리기 전에는 이 PC에만 있다.
import { useState, type RefObject } from 'react';
import { Trash2 } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useAsk, useRun, useToast } from '../components/ui';
import { Button, IconButton } from '../components/ui/index';
import { rpc } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { useIssueImageDrop } from '../lib/issueAttachments';
import { ShotTray } from '../shots/ShotTray';
import { addShots, keepUploaded, uploadShots, type Shot } from '../shots/shots';
import { AttachmentThumbs } from '../v040/AttachmentThumbs';
import { feedbackBody, feedbackText, uploadPlaytestImage, type Playtest, type PlaytestFeedback, type PlaytestItem } from './api';
import { IssueChip } from './IssueChip';

export function FeedbackBox({ pt, items, rows, target, onTarget, inputRef, canWrite, canIssue, onChanged }: {
  pt: Playtest; items: PlaytestItem[]; rows: PlaytestFeedback[]; target: number | null; onTarget: (id: number | null) => void;
  inputRef: RefObject<HTMLInputElement | null>; canWrite: boolean; canIssue: boolean; onChanged: () => void;
}) {
  const { profile, isAdmin } = useAuth();
  const [text, setText] = useState('');
  const [shots, setShots] = useState<Shot[]>([]);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const run = useRun();
  const ask = useAsk();
  const drop = useIssueImageDrop({ issueId: null, onError: (m) => toast(m, 'err'), onFiles: (files) => {
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (images.length < files.length) toast('플레이테스트에는 이미지만 붙일 수 있습니다.', 'err');
    setShots((s) => addShots(s, images));
  } });
  const send = async () => {
    if (busy || (!text.trim() && !shots.length)) return;
    setBusy(true);
    const ok = await run(async () => {
      const refs = await uploadShots(shots, (f) => uploadPlaytestImage(pt.id, f), (key, md) => setShots((s) => keepUploaded(s, key, md)));
      return rpc('add_playtest_feedback', { p: { playtest_id: pt.id, playtest_item_id: target, body: feedbackBody(text, refs) } });
    });
    setBusy(false);
    if (ok === undefined) return;
    setText(''); setShots([]); onTarget(null); onChanged();
    inputRef.current?.focus();
  };
  const remove = async (id: number) => {
    if (!await ask({ title: '피드백 삭제', message: '이 피드백을 지웁니다. 이미 올린 이슈는 그대로 남습니다.', danger: true, confirm: '삭제' })) return;
    await run(() => rpc('delete_playtest_feedback', { p_id: id }));
    onChanged();
  };
  return <section className="pt-feedback" aria-label="피드백">
    <h3>피드백 <span className="muted small">{rows.length}개</span></h3>
    {canWrite && <div className={`pt-compose${drop.over ? ' over' : ''}`} {...drop.bind}>
      <select value={target ?? ''} aria-label="피드백 대상" title="어느 항목에 대한 피드백인가요?" onChange={(e) => onTarget(e.target.value ? Number(e.target.value) : null)}>
        <option value="">회차 전체</option>
        {items.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
      </select>
      <input ref={inputRef} value={text} maxLength={1000} disabled={busy} aria-label="피드백" placeholder="한 줄로 적고 Enter. 스크린샷은 Ctrl+V"
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
      <Button variant="primary" disabled={busy || (!text.trim() && !shots.length)} onClick={() => void send()}>{busy ? '올리는 중…' : '남기기'}</Button>
      {shots.length > 0 && <div className="pt-tray"><ShotTray shots={shots} onChange={setShots} busy={busy} label="올릴 스크린샷" /></div>}
    </div>}
    {!rows.length && <p className="muted small">아직 피드백이 없습니다.</p>}
    <ul className="pt-fb-list">{rows.map((f) => {
      const t = feedbackText(f.body);
      return <li key={f.id}>
        <div className="pt-fb-head"><b>{f.created_by_name ?? '팀원'}</b><span className="muted small">{fmtDateTime(f.created_at)}</span>
          {f.item_title && <span className="ui-chip">{f.item_title}</span>}
          <span className="pt-fb-acts">
            <IssueChip target={{ feedback_id: f.id }} label="이 피드백" issueId={f.issue_id} title={f.issue_title} status={f.issue_status} deleted={f.issue_deleted}
              canRaise canWrite={canIssue} onDone={onChanged} />
            {canIssue && (f.created_by === profile?.id || isAdmin) && <IconButton label="피드백 삭제" onClick={() => void remove(f.id)}><Trash2 size={14} /></IconButton>}
          </span></div>
        {t && <p className="pt-fb-text">{t}</p>}
        <AttachmentThumbs body={f.body} />
      </li>;
    })}</ul>
  </section>;
}
