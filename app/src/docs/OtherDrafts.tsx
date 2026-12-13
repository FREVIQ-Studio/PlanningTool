// 편집 화면 안내: 이 기획서에 편집기가 스스로 불러오지 않는 초안이 남아 있으면 복구함으로 이어 준다.
import { useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { listDrafts } from '../lib/drafts';

/** offeredBase: 편집기가 직접 불러올지 묻는 기준 리비전(있으면 세지 않는다) */
export function OtherDrafts({ docId, offeredBase }: { docId: number; offeredBase?: number }) {
  const uid = useAuth().profile?.id;
  // 여는 순간에 남아 있던 것만 센다. 지금 고치는 내용의 임시 저장은 세지 않는다.
  const [count] = useState(() => listDrafts(uid).filter((d) => d.docId === docId && d.baseRev !== offeredBase).length);
  const [hidden, setHidden] = useState(false);
  if (!count || hidden) return null;
  return <div className="banner info" role="status">이 기획서에 전에 고치다 저장하지 않은 초안이 {count}건 있습니다.
    <Link className="btn small-btn" to="/drafts">복구함에서 보기</Link>
    <button type="button" className="small-btn" onClick={() => setHidden(true)}>닫기</button></div>;
}
