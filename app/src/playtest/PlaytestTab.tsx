// 빌드 화면의 플레이테스트 탭: 회차 고르기, 항목별 결과, 피드백. 완료·보관 빌드에서는 읽기만 한다.
import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { ErrorBox, Loading, useAsk, useReason, useRun } from '../components/ui';
import { Badge, Button, EmptyState, Segmented } from '../components/ui/index';
import { rpc } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { canWriteBuild } from '../lib/perm';
import { missingServerFeature } from '../lib/serverFeature';
import type { Build, BuildItem } from '../lib/types';
import { canRecord, RESULT, typedItems, usePlaytestFeedback, usePlaytestItems, usePlaytests, type Playtest, type PlaytestItem, type Result } from './api';
import { FeedbackBox } from './FeedbackBox';
import { ItemRow } from './ItemRow';
import { StartDialog } from './StartDialog';
import './playtest.css';

export function PlaytestTab({ build, items }: { build: Build; items: BuildItem[] }) {
  const { canEdit, canParticipate, isAdmin } = useAuth();
  const q = usePlaytests(build.id);
  const [pick, setPick] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const qc = useQueryClient();
  if (q.isLoading) return <Loading />;
  if (q.error) {
    return missingServerFeature(q.error) ? <EmptyState>플레이테스트 기록은 Folio 서버를 업데이트한 뒤에 쓸 수 있습니다.</EmptyState> : <ErrorBox error={q.error} />;
  }
  const rounds = q.data ?? [];
  const open = rounds.find((r) => r.status === 'open') ?? null;
  const cur = rounds.find((r) => r.id === pick) ?? open ?? rounds[0] ?? null;
  const writable = canWriteBuild(build, canEdit, isAdmin);
  const refresh = () => {
    for (const k of ['playtests', 'playtest-items', 'playtest-feedback']) void qc.invalidateQueries({ queryKey: [k] });
  };
  return <div className="pt">
    <div className="pt-rounds">
      <div className="pt-round-list" role="group" aria-label="회차">
        {rounds.map((r) => <button key={r.id} type="button" className="pt-round" aria-pressed={r.id === cur?.id} onClick={() => setPick(r.id)}
          title={`통과 ${r.items_pass} · 실패 ${r.items_fail} · 미확인 ${r.items_unchecked}`}>
          {r.round}회차{r.status === 'open' && <span className="pt-live"> 진행 중</span>}</button>)}
      </div>
      {writable && <Button variant={open ? 'ghost' : 'primary'} onClick={() => setStarting(true)}><Plus size={15} /> {rounds.length ? '다음 회차' : '첫 회차 시작'}</Button>}
    </div>
    {!cur && <EmptyState>아직 플레이테스트 기록이 없습니다.{writable && ' 이 빌드의 항목을 골라 첫 회차를 시작하세요.'}</EmptyState>}
    {cur && <Round key={cur.id} pt={cur} build={build} writable={writable} member={canRecord(build, canParticipate, isAdmin)} hasOther={!!open && open.id !== cur.id} refresh={refresh} />}
    {starting && <StartDialog build={build} items={items} last={rounds[0] ?? null} open={open} onClose={() => setStarting(false)}
      onStarted={(id) => { setStarting(false); setPick(id); refresh(); }} />}
  </div>;
}

type Filter = 'all' | Result;

function Round({ pt, build, writable, member, hasOther, refresh }: {
  pt: Playtest; build: Build; writable: boolean; member: boolean; hasOther: boolean; refresh: () => void;
}) {
  const { profile, isAdmin } = useAuth();
  const live = pt.status === 'open' && member;
  const itemsQ = usePlaytestItems(pt.id, live);
  const fbQ = usePlaytestFeedback(pt.id, live);
  const [filter, setFilter] = useState<Filter>('all');
  const [target, setTarget] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const run = useRun();
  const ask = useAsk();
  const reason = useReason();
  const all = useMemo(() => itemsQ.data ?? [], [itemsQ.data]);
  const n = (r: Result) => all.filter((i) => i.result === r).length;
  const shown = filter === 'all' ? all : all.filter((i) => i.result === filter);
  const act = async (fn: () => Promise<unknown>, ok?: string) => { await run(fn, ok); refresh(); };

  // 누르는 즉시 화면에 보이고, 실패하면 다시 읽어 되돌린다
  const save = (item: PlaytestItem, patch: { result?: Result; note?: string }) => {
    const key = ['playtest-items', pt.id];
    void qc.cancelQueries({ queryKey: key });
    qc.setQueryData<PlaytestItem[]>(key, (rows) => rows?.map((r) => (r.id === item.id ? { ...r, ...patch } : r)));
    void act(() => rpc('set_playtest_results', { p_id: pt.id, p_results: [{ id: item.id, ...patch }] }));
  };
  const edit = async () => {
    const r = await ask({ title: `${pt.round}회차 정보`, fields: [
      { name: 'exe', label: '실행 파일 버전', initial: pt.exe_version, placeholder: '예: 0.4.2-1834' },
      { name: 'note', label: '메모', type: 'textarea', initial: pt.note }] });
    if (r) await act(() => rpc('update_playtest', { p_id: pt.id, p_patch: { exe_version: r.exe, note: r.note } }), '저장했습니다.');
  };
  const setStatus = async (status: 'open' | 'closed') => {
    if (status === 'closed' && n('unchecked') > 0 && !await ask({ title: `${pt.round}회차 종료`, confirm: '종료',
      message: `미확인 항목이 ${n('unchecked')}개 남아 있습니다. 다음 회차에서 실패·미확인만 가져올 수 있습니다.` })) return;
    await act(() => rpc('update_playtest', { p_id: pt.id, p_patch: { status } }), status === 'closed' ? '회차를 종료했습니다.' : '회차를 다시 열었습니다.');
  };
  const remove = async () => {
    const r = await reason(`${pt.round}회차 삭제`, '이 회차의 결과와 피드백이 화면에서 사라집니다. 올린 이슈는 그대로 남습니다.', '삭제 사유');
    if (r) await act(() => rpc('delete_playtest', { p_id: pt.id, p_reason: r }), '회차를 지웠습니다.');
  };
  const addItems = async () => {
    const r = await ask({ title: '항목 추가', confirm: '추가', fields: [{ name: 'titles', label: '항목 (한 줄에 하나)', type: 'textarea', required: true }] });
    if (r) await act(() => rpc('add_playtest_items', { p_id: pt.id, p_items: typedItems(String(r.titles)) }), '항목을 추가했습니다.');
  };
  const removeItem = async (i: PlaytestItem) => {
    if (i.result !== 'unchecked' && !await ask({ title: '항목 빼기', message: `'${i.title}'의 결과(${RESULT[i.result]})도 함께 사라집니다.`, danger: true, confirm: '빼기' })) return;
    await act(() => rpc('remove_playtest_item', { p_item_id: i.id }));
  };
  const total = Math.max(1, all.length);
  return <>
    <section className="pt-head" aria-label={`${pt.round}회차`}>
      <div className="pt-head-info">
        <h3>{pt.round}회차 {pt.status === 'open' ? <Badge tone="info">진행 중</Badge> : <Badge>종료</Badge>}{pt.exe_version && <span className="ui-chip">{pt.exe_version}</span>}</h3>
        <p className="muted small">{pt.created_by_name ?? '팀원'} 시작 {fmtDateTime(pt.created_at)}{pt.closed_at && ` · ${pt.closed_by_name ?? '팀원'} 종료 ${fmtDateTime(pt.closed_at)}`}
          {pt.from_round && ` · ${pt.from_round}회차에서 이어짐`}</p>
        {pt.note && <p className="pt-head-note">{pt.note}</p>}
      </div>
      {writable && <div className="actions">
        {pt.status === 'open' && <Button onClick={() => void addItems()}>항목 추가</Button>}
        <Button onClick={() => void edit()}>정보 수정</Button>
        {pt.status === 'open' ? <Button onClick={() => void setStatus('closed')}>회차 종료</Button>
          : !hasOther && <Button onClick={() => void setStatus('open')}>다시 열기</Button>}
        {(pt.created_by === profile?.id || isAdmin) && <Button variant="danger" onClick={() => void remove()}>삭제</Button>}
      </div>}
    </section>
    <div className="pt-bar" role="img" aria-label={`통과 ${n('pass')}, 실패 ${n('fail')}, 미확인 ${n('unchecked')}`}>
      <span className="pt-bar-pass" style={{ width: `${(n('pass') / total) * 100}%` }} /><span className="pt-bar-fail" style={{ width: `${(n('fail') / total) * 100}%` }} />
    </div>
    <div className="pt-filter"><Segmented<Filter> label="결과로 거르기" value={filter} onChange={setFilter} options={[
      { value: 'all', label: `전체 ${all.length}` }, { value: 'fail', label: `실패 ${n('fail')}` },
      { value: 'unchecked', label: `미확인 ${n('unchecked')}` }, { value: 'pass', label: `통과 ${n('pass')}` }]} /></div>
    {itemsQ.error ? <ErrorBox error={itemsQ.error} /> : itemsQ.isLoading ? <Loading />
      : shown.length ? <ul className="pt-items">{shown.map((i) => <ItemRow key={i.id} item={i} canWrite={live} canEdit={writable && pt.status === 'open'} canIssue={member}
        onSave={(patch) => save(i, patch)} onIssue={refresh} onRemove={() => void removeItem(i)}
        onFeedback={() => { setTarget(i.id); input.current?.focus(); input.current?.scrollIntoView?.({ block: 'nearest' }); }} />)}</ul>
        : <EmptyState>{filter === 'all' ? '항목이 없습니다.' : `${RESULT[filter]} 항목이 없습니다.`}</EmptyState>}
    {fbQ.error ? <ErrorBox error={fbQ.error} /> : <FeedbackBox pt={pt} items={all} rows={fbQ.data ?? []} target={target} onTarget={setTarget} inputRef={input}
      canWrite={live} canIssue={member} onChanged={refresh} />}
    {!member && build.status !== 'planned' && build.status !== 'active' && <p className="muted small">완료되거나 보관된 빌드라 기록을 바꿀 수 없습니다.</p>}
  </>;
}
