// 회차 시작: 앞 회차의 실패·미확인만 가져오거나, 이 빌드의 항목을 골라 시작한다.
import { useState } from 'react';
import { Button, Dialog } from '../components/ui/index';
import { useRun } from '../components/ui';
import { rpc } from '../lib/api';
import { ITEM_STATUS } from '../lib/format';
import type { Build, BuildItem } from '../lib/types';
import { typedItems, type Playtest } from './api';

export function StartDialog({ build, items, last, open, onClose, onStarted }: {
  build: Build; items: BuildItem[]; last: Playtest | null; open: Playtest | null; onClose: () => void; onStarted: (id: number) => void;
}) {
  const left = last ? last.items_fail + last.items_unchecked : 0;
  const pool = items.filter((i) => i.status !== 'dropped' && i.status !== 'carried_over');
  const [carry, setCarry] = useState(left > 0);
  const [picked, setPicked] = useState<Set<number>>(() => new Set(pool.map((i) => i.id)));
  const [extra, setExtra] = useState('');
  const [exe, setExe] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const run = useRun();
  const typed = typedItems(extra);
  const count = (carry ? left : picked.size) + typed.length;
  const start = async () => {
    if (!count || busy) return;
    setBusy(true);
    const id = await run(() => rpc<number>('create_playtest', { p: {
      build_id: build.id, exe_version: exe, note, close_open: !!open,
      ...(carry ? { from_playtest_id: last!.id } : {}),
      items: [...(carry ? [] : pool.filter((i) => picked.has(i.id)).map((i) => ({ item_id: i.id }))), ...typed],
    } }), '회차를 시작했습니다.');
    setBusy(false);
    if (id !== undefined) onStarted(id);
  };
  const toggle = (id: number) => setPicked((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  return <Dialog title={`Build ${build.name} 플레이테스트 시작`} onClose={onClose} footer={<>
    <Button onClick={onClose}>취소</Button>
    <Button variant="primary" disabled={!count || busy} onClick={() => void start()}>{busy ? '시작하는 중…' : `항목 ${count}개로 시작`}</Button>
  </>}>
    {open && <p className="pt-note">진행 중인 {open.round}회차는 종료됩니다. 적어 둔 결과는 그대로 남습니다.</p>}
    <label className="field"><span>실행 파일 버전</span><input value={exe} maxLength={80} placeholder="예: 0.4.2-1834" onChange={(e) => setExe(e.target.value)} /></label>
    <fieldset className="pt-source">
      <legend>시험할 항목</legend>
      {last && <label className="pt-radio"><input type="radio" name="pt-source" checked={carry} disabled={!left} onChange={() => setCarry(true)} />
        {last.round}회차의 실패 {last.items_fail}개 · 미확인 {last.items_unchecked}개만</label>}
      {last && <label className="pt-radio"><input type="radio" name="pt-source" checked={!carry} onChange={() => setCarry(false)} />빌드 항목에서 고르기</label>}
      {!carry && (pool.length ? <>
        <div className="pt-pick-head"><span className="muted small">{picked.size} / {pool.length}개</span>
          <button type="button" className="link" onClick={() => setPicked(new Set(picked.size === pool.length ? [] : pool.map((i) => i.id)))}>
            {picked.size === pool.length ? '모두 해제' : '모두 선택'}</button></div>
        <ul className="pt-pick">{pool.map((i) => <li key={i.id}><label><input type="checkbox" checked={picked.has(i.id)} onChange={() => toggle(i.id)} />
          <span>{i.title}</span><span className="muted small">{ITEM_STATUS[i.status]}</span></label></li>)}</ul>
      </> : <p className="muted small">이 빌드에 항목이 없습니다. 아래에 직접 적으세요.</p>)}
    </fieldset>
    <label className="field"><span>직접 적는 항목 (한 줄에 하나)</span>
      <textarea rows={2} value={extra} placeholder="예: 4인 접속 30분 유지" onChange={(e) => setExtra(e.target.value)} /></label>
    <label className="field"><span>메모</span><input value={note} maxLength={2000} placeholder="참여자, 중점 확인 사항 등" onChange={(e) => setNote(e.target.value)} /></label>
  </Dialog>;
}
