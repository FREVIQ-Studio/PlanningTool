// 마지막 복구 시험 결과. 서버 PC의 복구 시험 스크립트가 남긴 요약을 보여 주기만 한다(앱에서 복구를 실행하지 않는다).
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthProvider';
import { rpc } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { missingServerFeature } from '../../lib/serverFeature';
import { ErrorBox } from '../ui';
import { Badge, Card } from '../ui/index';

export interface RestoreDrill {
  drilled_at: string; ok: boolean; backup_stamp: string | null; tables: number | null; total_rows: number | null;
  changed_tables: number | null; files: number | null; file_rows: number | null; failed: string[];
}

/** yyyy-MM-dd.HHmmss(-n) → "yyyy-MM-dd HH:mm 백업". 시각이 없는 이름은 그날의 첫 백업이다 */
export function backupLabel(stamp: string | null): string {
  const m = /^(\d{4}-\d{2}-\d{2})(?:\.(\d{2})(\d{2})\d{2}(?:-\d+)?)?$/.exec(stamp ?? '');
  if (!m) return '고르기 전에 멈춤';
  return m[2] ? `${m[1]} ${m[2]}:${m[3]} 백업` : `${m[1]} 첫 백업`;
}

const n = (v: number) => v.toLocaleString('ko-KR');

export function RestoreDrillCard() {
  const { isAdminRole, offline } = useAuth();
  const q = useQuery({ queryKey: ['restore-drills'], enabled: isAdminRole && !offline, retry: false,
    queryFn: () => rpc<{ drills: RestoreDrill[] }>('get_restore_drills_admin') });
  if (!isAdminRole || offline) return null;
  const [last, ...older] = q.data?.drills ?? [];
  return <Card>
    <h3 className="row gap">복구 시험 {last && <Badge tone={last.ok ? 'ok' : 'danger'}>{last.ok ? '통과' : '실패'}</Badge>}</h3>
    {q.error ? missingServerFeature(q.error)
      ? <p className="muted">Folio 서버를 업데이트하면 복구 시험 결과가 여기에 표시됩니다.</p>
      : <ErrorBox error={q.error} />
      : q.isLoading ? <p className="muted">불러오는 중…</p>
        : !last ? <p className="muted">기록된 복구 시험이 없습니다.</p>
          : <>
            <dl className="kv">
              <dt>시험 시각</dt><dd>{fmtDateTime(last.drilled_at)}</dd>
              <dt>시험한 백업</dt><dd>{backupLabel(last.backup_stamp)}</dd>
              <dt>DB 대조</dt><dd>{last.tables === null || last.total_rows === null ? '하지 못함'
                : `표 ${n(last.tables)}개 · ${n(last.total_rows)}행${last.changed_tables ? ` · 백업 뒤 바뀐 표 ${n(last.changed_tables)}개` : ''}`}</dd>
              <dt>첨부 대조</dt><dd>{last.files === null || last.file_rows === null ? '하지 못함'
                : last.files === last.file_rows ? `파일 ${n(last.files)}개 일치` : `파일 ${n(last.files)}개 / 기록 ${n(last.file_rows)}개`}</dd>
              {last.failed.length > 0 && <><dt>실패한 점검</dt><dd className="warn-text">{last.failed.join(', ')}</dd></>}
            </dl>
            {older.length > 0 && <p className="muted small">이전 시험: {older.map((d) => `${fmtDateTime(d.drilled_at)} ${d.ok ? '통과' : '실패'}`).join(' · ')}</p>}
          </>}
    <p className="muted small">통과는 시험한 그 백업을 되살렸다는 뜻입니다. 이후 백업까지 보증하지는 않으니 분기마다 서버 PC에서 다시 시험하세요.</p>
  </Card>;
}
