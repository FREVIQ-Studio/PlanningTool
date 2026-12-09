// v0.3 캘린더: 월/주 보기. 기획서 마감·빌드(스프린트) 기간·이슈 마감과 직접 만든 일정을 함께 보여 준다.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { useBuilds } from '../lib/queries';
import { useCalendar } from '../lib/queries/v3';
import type { CalendarColor, CalendarEntry, CalendarKind } from '../lib/types';
import { ErrorBox, Loading, useAsk, useRun } from '../components/ui';
import { Button, Card, IconButton, Segmented } from '../components/ui/index';
import { covers, iso, monthGrid, shift, weekGrid, WEEKDAYS } from './calendarDates';
import '../styles/v3/v3.css';

const KIND_LABEL: Record<CalendarKind, string> = { event: '일정', doc_due: '기획서 마감', build: '빌드 기간', issue_due: '이슈 마감' };
const COLORS: { value: CalendarColor; label: string }[] = [
  { value: 'teal', label: '청록' }, { value: 'blue', label: '파랑' }, { value: 'violet', label: '보라' },
  { value: 'amber', label: '주황' }, { value: 'rose', label: '빨강' }, { value: 'gray', label: '회색' },
];

function entryClass(e: CalendarEntry) {
  if (e.kind === 'event') return `v3-cal-chip v3-color-${e.color ?? 'teal'}`;
  return `v3-cal-chip v3-kind-${e.kind}`;
}

export function CalendarPage() {
  const { profile, canEdit, canParticipate } = useAuth();
  const [mode, setMode] = useState<'month' | 'week'>('month');
  const [anchor, setAnchor] = useState(() => new Date());
  const [hidden, setHidden] = useState<Set<CalendarKind>>(new Set());
  const days = mode === 'month' ? monthGrid(anchor) : weekGrid(anchor);
  const from = iso(days[0]);
  const to = iso(days[days.length - 1]);
  const cal = useCalendar(from, to);
  const builds = useBuilds();
  const ask = useAsk();
  const run = useRun();
  const qc = useQueryClient();
  const nav = useNavigate();
  const today = iso(new Date());
  const entries = useMemo(() => (cal.data ?? []).filter((e) => !hidden.has(e.kind)), [cal.data, hidden]);

  const reload = () => void qc.invalidateQueries({ queryKey: ['calendar'] });
  const buildOptions = [{ value: '', label: '(없음)' }, ...(builds.data ?? []).filter((b) => b.status !== 'archived')
    .map((b) => ({ value: String(b.id), label: `Build ${b.name}` }))];

  const editEvent = async (e?: CalendarEntry, date?: string) => {
    if (!canParticipate) return;
    const r = await ask({
      title: e ? '일정 수정' : '일정 추가',
      fields: [
        { name: 'title', label: '제목', required: true, initial: e?.title ?? '' },
        { name: 'start', label: '시작일', type: 'date', required: true, initial: e?.start ?? date ?? today },
        { name: 'end', label: '종료일', type: 'date', initial: e?.end ?? e?.start ?? date ?? today },
        { name: 'color', label: '색', type: 'select', initial: e?.color ?? 'teal', options: COLORS },
        { name: 'build', label: '관련 빌드', type: 'select', initial: e?.build_id ? String(e.build_id) : '', options: buildOptions },
        { name: 'description', label: '메모', type: 'textarea', initial: e?.description ?? '' },
      ],
      confirm: e ? '저장' : '추가',
    });
    if (!r) return;
    const p = {
      title: String(r.title), start_date: String(r.start), end_date: String(r.end || r.start), color: String(r.color),
      build_id: r.build ? Number(r.build) : null, description: String(r.description ?? ''),
    };
    const ok = e
      ? await run(() => rpc('update_calendar_event', { p_id: e.id, p }), '일정을 저장했습니다.')
      : await run(() => rpc('create_calendar_event', { p }), '일정을 추가했습니다.');
    if (ok !== undefined) reload();
  };

  const removeEvent = async (e: CalendarEntry) => {
    if (!await ask({ title: `일정 "${e.title}" 삭제`, message: '이 일정을 삭제할까요?', danger: true, confirm: '삭제' })) return;
    if (await run(() => rpc('delete_calendar_event', { p_id: e.id }), '삭제했습니다.') !== undefined) reload();
  };

  const open = async (e: CalendarEntry) => {
    if (e.kind === 'doc_due') nav(`/docs/${e.id}`);
    else if (e.kind === 'build') nav(`/builds/${e.id}`);
    else if (e.kind === 'issue_due') nav(`/issues/${e.id}`);
    else {
      const mine = e.created_by === profile?.id || canEdit;
      if (!mine) return;
      const r = await ask({ title: e.title, message: <div className="v3-cal-detail">
        <p>{e.start}{e.end && e.end !== e.start ? ` ~ ${e.end}` : ''}{e.created_by_name ? ` · ${e.created_by_name}` : ''}</p>
        {e.description && <p className="small">{e.description}</p>}
      </div>, fields: [{ name: 'action', label: '동작', type: 'select', initial: 'edit',
        options: [{ value: 'edit', label: '수정' }, { value: 'delete', label: '삭제' }] }], confirm: '계속' });
      if (!r) return;
      if (r.action === 'delete') await removeEvent(e); else await editEvent(e);
    }
  };

  const title = mode === 'month' ? `${anchor.getFullYear()}년 ${anchor.getMonth() + 1}월`
    : `${from.replace(/-/g, '.')} – ${to.slice(5).replace('-', '.')}`;
  const toggleKind = (k: CalendarKind) => setHidden((prev) => {
    const next = new Set(prev);
    if (next.has(k)) next.delete(k); else next.add(k);
    return next;
  });

  return <div className="page page-full v3-calendar">
    <div className="page-head">
      <div><h1 className="row gap"><CalendarDays size={22} /> 캘린더</h1>
        <p className="muted small">기획서 마감, 빌드 기간, 이슈 마감과 팀 일정을 한눈에 봅니다. 빈 날짜를 누르면 일정을 추가합니다.</p></div>
      <div className="actions">
        <Segmented label="보기" options={[{ value: 'month', label: '월' }, { value: 'week', label: '주' }]} value={mode} onChange={setMode} />
        {canParticipate && <Button variant="primary" onClick={() => void editEvent()}><Plus size={16} /> 일정 추가</Button>}
      </div>
    </div>
    <Card className="v3-cal-card">
      <div className="v3-cal-toolbar">
        <div className="row gap">
          <IconButton label={mode === 'month' ? '이전 달' : '이전 주'} onClick={() => setAnchor(shift(anchor, mode, -1))}><ChevronLeft size={18} /></IconButton>
          <strong className="v3-cal-title" aria-live="polite">{title}</strong>
          <IconButton label={mode === 'month' ? '다음 달' : '다음 주'} onClick={() => setAnchor(shift(anchor, mode, 1))}><ChevronRight size={18} /></IconButton>
          <Button onClick={() => setAnchor(new Date())}>오늘</Button>
        </div>
        <div className="row gap wrap v3-cal-legend" role="group" aria-label="표시할 종류">
          {(Object.keys(KIND_LABEL) as CalendarKind[]).map((k) => <label key={k} className="check small">
            <input type="checkbox" checked={!hidden.has(k)} onChange={() => toggleKind(k)} />
            <span className={`v3-legend-dot v3-kind-${k}`} aria-hidden="true" /> {KIND_LABEL[k]}
          </label>)}
        </div>
      </div>
      {cal.error && <ErrorBox error={cal.error} />}
      {cal.isLoading && <Loading />}
      <div className={`v3-cal-grid v3-cal-${mode}`} role="grid" aria-label={title}>
        {WEEKDAYS.map((w, i) => <div key={w} role="columnheader" className={`v3-cal-weekday${i === 0 ? ' v3-sun' : i === 6 ? ' v3-sat' : ''}`}>{w}</div>)}
        {days.map((d) => {
          const key = iso(d);
          const inMonth = mode === 'week' || d.getMonth() === anchor.getMonth();
          const dayEntries = entries.filter((e) => covers(e, key));
          const limit = mode === 'month' ? 4 : 50;
          return <div key={key} role="gridcell" aria-label={`${key} 항목 ${dayEntries.length}개`}
            className={`v3-cal-day${inMonth ? '' : ' v3-out'}${key === today ? ' v3-today' : ''}`}
            onClick={(ev) => { if (ev.target === ev.currentTarget) void editEvent(undefined, key); }}>
            <button type="button" className="v3-cal-date" onClick={() => void editEvent(undefined, key)}
              aria-label={`${key}에 일정 추가`} disabled={!canParticipate}>{d.getDate()}</button>
            {dayEntries.slice(0, limit).map((e) => <button type="button" key={`${e.kind}-${e.id}`} className={entryClass(e)}
              title={`${KIND_LABEL[e.kind]} · ${e.title}${e.assignee_name ? ` · ${e.assignee_name}` : ''}`}
              onClick={() => void open(e)}>
              {e.kind === 'build' && key !== e.start && d.getDay() !== 0 ? ' ' : e.title}
            </button>)}
            {dayEntries.length > limit && <button type="button" className="v3-cal-more" onClick={() => { setMode('week'); setAnchor(d); }}>
              +{dayEntries.length - limit}개 더</button>}
          </div>;
        })}
      </div>
    </Card>
  </div>;
}
