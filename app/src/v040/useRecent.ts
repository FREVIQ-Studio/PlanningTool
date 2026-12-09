// 최근 본 항목 기록 (v0.4.0): 화면을 열면 Ctrl+K 빈 입력에 보이도록 남긴다.
import { useEffect } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { pushRecent, type RecentEntry } from '../lib/search';

export function useRecordRecent(entry: Omit<RecentEntry, 'at'> | null) {
  const { profile } = useAuth();
  const uid = profile?.id ?? null;
  const key = entry ? `${entry.path}|${entry.title}` : '';
  useEffect(() => {
    if (entry) pushRecent(uid, entry);
    // entry는 key로 비교한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, uid]);
}
