// 시험 항목 한 줄: 결과 세 단추, 지난 결과, 메모, 이슈
import { useEffect, useState } from 'react';
import { Check, MessageSquarePlus, Minus, X, Trash2 } from 'lucide-react';
import { Link } from 'react-router';
import { IconButton } from '../components/ui/index';
import { fmtDateTime } from '../lib/format';
import { RESULT, type PlaytestItem, type Result } from './api';
import { IssueChip } from './IssueChip';

const ICON = { pass: Check, fail: X, unchecked: Minus } as const;

export function ItemRow({ item, canWrite, canEdit, canIssue, onSave, onFeedback, onRemove, onIssue }: {
  item: PlaytestItem; canWrite: boolean; canEdit: boolean; canIssue: boolean;
  onSave: (patch: { result?: Result; note?: string }) => void; onFeedback: () => void; onRemove: () => void; onIssue: () => void;
}) {
  const [note, setNote] = useState(item.note);
  const [typing, setTyping] = useState(false);
  // 입력하는 동안에는 10초마다 다시 읽은 값으로 덮지 않는다
  useEffect(() => { if (!typing) setNote(item.note); }, [item.note, typing]);
  const saveNote = () => { setTyping(false); if (note.trim() !== item.note) onSave({ note: note.trim() }); };
  return <li className={`pt-item pt-${item.result}`}>
    <div className="pt-results" role="group" aria-label={`${item.title} 결과`}>
      {(Object.keys(RESULT) as Result[]).map((r) => {
        const Icon = ICON[r];
        return <button key={r} type="button" className={`pt-r pt-r-${r}`} disabled={!canWrite} aria-pressed={item.result === r} aria-label={RESULT[r]} title={RESULT[r]}
          onClick={() => { if (item.result !== r) onSave({ result: r }); }}><Icon size={15} /></button>;
      })}
    </div>
    <div className="pt-main">
      <div className="pt-title">{item.item_id ? <Link to={`/items/${item.item_id}`}>{item.title}</Link> : <span>{item.title}</span>}
        {item.previous_result && <span className="pt-prev">지난 회차 {RESULT[item.previous_result]}{item.previous_note && `: ${item.previous_note}`}</span>}</div>
      {(canWrite && (item.result !== 'unchecked' || note)) ? <input className="pt-memo" value={note} maxLength={1000} aria-label={`${item.title} 메모`}
        placeholder={item.result === 'fail' ? '무엇이 잘못됐나요? (Enter로 저장)' : '메모'}
        onFocus={() => setTyping(true)} onChange={(e) => setNote(e.target.value)} onBlur={saveNote}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur(); }} />
        : item.note && <p className="pt-memo-read">{item.note}</p>}
      {item.checked_by_name && item.checked_at && <span className="muted small">{item.checked_by_name} · {fmtDateTime(item.checked_at)}</span>}
    </div>
    <div className="pt-side">
      <IssueChip target={{ playtest_item_id: item.id }} label={item.title} issueId={item.issue_id} title={item.issue_title} status={item.issue_status}
        deleted={item.issue_deleted} canRaise={item.result === 'fail'} canWrite={canIssue && (item.result === 'fail' || !!item.issue_id)} onDone={onIssue} />
      {canWrite && <IconButton label={`${item.title}에 피드백 쓰기`} onClick={onFeedback}><MessageSquarePlus size={15} /></IconButton>}
      {canEdit && <IconButton label={`${item.title} 회차에서 빼기`} onClick={onRemove}><Trash2 size={14} /></IconButton>}
    </div>
  </li>;
}
