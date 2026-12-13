// 8.9 리비전 검토, 8.10 열람 확인, 8.12 댓글, 8.13 알림, 8.14 캘린더, 8.15 검색·이력, 8.16 첨부, 8.17 템플릿·직군
import { readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { filterCalendar, timelineRows, toIcs } from '../../../app/src/lib/schedule';
import type { CalendarEntry } from '../../../app/src/lib/types';
import { findQuote, makeAnchor, QUOTE_MAX, type TextAnchor } from '../../../app/src/lib/textAnchor';
import type { Ctx } from '../core/context';
import { PtError, usage } from '../core/errors';
import { buildRef, docId, docRow, issueId, itemId, plainId, revRow, userIdOf, userRef } from '../core/resolve';
import { paged } from '../registry/paging';
import { A, cmd } from '../registry/types';
import { plainText } from '../edit/plain';
import { uploadAttachment } from './attach';
import { studioSearch } from './studioSearch';

const revArg = z.union([z.string(), z.number()]).optional().describe('rev_no, vN, head, published');

// 댓글 대상: --doc(리비전, 기본 head) / --rev / --item / --issue
async function commentTarget(ctx: Ctx, a: { doc?: string; rev?: string | number; item?: string; issue?: string }): Promise<{ type: 'revision' | 'item' | 'issue'; id: number; label: string }> {
  const n = [a.doc, a.item, a.issue].filter(Boolean).length;
  if (n !== 1) throw usage('--doc, --item, --issue 중 하나만 주세요.');
  if (a.doc) { const d = await docRow(ctx, a.doc); const r = await revRow(ctx, d, a.rev ?? 'head'); return { type: 'revision', id: r.id, label: `DOC-${d.id} r${r.rev_no}` }; }
  if (a.item) { const id = itemId(a.item); return { type: 'item', id, label: `ITEM-${id}` }; }
  const id = issueId(a.issue!);
  return { type: 'issue', id, label: `ISSUE-${id}` };
}

// --quote: 리비전 본문에서 구절을 찾아 앱과 같은 위치 값으로 바꾼다
async function quoteAnchor(ctx: Ctx, revId: number, quote: string, occurrence: number | undefined): Promise<TextAnchor> {
  const rev = await ctx.api.one<{ content: string }>('doc_revisions', { select: 'content', id: `eq.${revId}` }, '리비전 본문');
  const text = plainText(rev.content);
  const hits = findQuote(text, quote);
  if (!hits.length) throw new PtError('NOT_FOUND', '본문에서 그 구절을 찾지 못했습니다. 화면에 보이는 글자 그대로(마크다운 기호 없이) 주세요.', { reason: 'quote_not_found' });
  if (hits.length > 1 && !occurrence) throw new PtError('AMBIGUOUS', `같은 구절이 ${hits.length}곳에 있습니다. --occurrence로 몇 번째인지 주세요.`, {
    details: { candidates: hits.map((h, i) => ({ occurrence: i + 1, around: text.slice(Math.max(0, h.start - 20), h.end + 20).replace(/\s+/g, ' ') })) },
  });
  const hit = hits[(occurrence ?? 1) - 1];
  if (!hit) throw usage(`--occurrence는 1~${hits.length}입니다.`);
  const anchor = makeAnchor(text, hit.start, hit.end);
  if (!anchor) throw usage(`--quote는 1~${QUOTE_MAX.toLocaleString('en-US')}자입니다.`);
  return anchor;
}

async function mentionText(ctx: Ctx, names: string[] | undefined): Promise<string> {
  if (!names?.length) return '';
  const parts: string[] = [];
  for (const n of names) { const u = await userRef(ctx, n); parts.push(`@[${u.display_name.replace(/[[\]]/g, '')}](${u.id})`); }
  return parts.join(' ');
}

function bodyOf(a: { body?: string; body_file?: string }): string {
  if (a.body_file) return readFileSync(a.body_file === '-' ? 0 : a.body_file, 'utf8');
  if (a.body !== undefined) return a.body;
  throw usage('--body 또는 --body-file이 필요합니다.');
}

export const collabCommands = [
  studioSearch,
  // ── 리비전 검토 ──
  cmd({
    name: 'review.list', summary: '검토 요청 목록', risk: 'R',
    args: z.object({ doc: A.optRef('DOC'), reviewer: z.string().optional().describe('me, 이름, UUID'), state: z.enum(['pending', 'approved', 'changes_requested', 'canceled']).optional(), limit: A.limit, cursor: A.cursor, all: A.all }),
    async run(ctx, a) {
      const reviewer = await userIdOf(ctx, a.reviewer);
      return paged(ctx, 'v_revision_reviews', { select: '*', desc: true, filters: { document_id: a.doc ? `eq.${docId(a.doc)}` : undefined, reviewer_id: reviewer && `eq.${reviewer}`, state: a.state && `eq.${a.state}` }, limit: a.limit, cursor: a.cursor, all: a.all });
    },
  }),
  cmd({
    name: 'review.request', summary: '리비전 검토 요청', risk: 'W', cap: 'review', human: 'editor', positional: ['doc'],
    args: z.object({ doc: A.ref('DOC-12'), rev: revArg, reviewers: A.list('검토자(이름, UUID)'), note: z.string().max(2000).optional(), due: A.date('마감일').optional() }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.doc);
      const r = await revRow(ctx, d, a.rev ?? 'head');
      const ids: string[] = [];
      for (const x of a.reviewers ?? []) ids.push((await userRef(ctx, x)).id);
      if (!ids.length) throw usage('--reviewers가 필요합니다.');
      const id = await ctx.write<number>('request_revision_review', { p: { revision_id: r.id, reviewer_ids: ids, note: a.note ?? null, due_date: a.due ?? null } });
      return { data: { result: id, document_id: d.id, rev_no: r.rev_no, reviewers: ids } };
    },
  }),
  cmd({
    name: 'review.cancel', summary: '검토 요청 취소', risk: 'W', cap: 'review', human: '요청자 또는 editor', positional: ['id'],
    args: z.object({ id: A.int('검토 요청 ID') }),
    async run(ctx, a) { await ctx.write('cancel_revision_review', { p_review_id: a.id }); return { data: { id: a.id, canceled: true } }; },
  }),
  cmd({
    name: 'review.decide', summary: '검토 결정(approved / changes_requested)', risk: 'D', cap: 'review', human: '지정 검토자', positional: ['id', 'state'],
    args: z.object({ id: A.int('검토 요청 ID'), state: z.enum(['approved', 'changes_requested']), note: z.string().max(2000).optional() }),
    async run(ctx, a) {
      if (a.state === 'changes_requested' && !a.note?.trim()) throw usage('수정 요청에는 --note가 필요합니다.');
      await ctx.write('decide_revision_review', { p_review_id: a.id, p_state: a.state, p_note: a.note ?? null }, { summary: `검토 #${a.id}: ${a.state}` });
      return { data: { id: a.id, state: a.state } };
    },
  }),
  // ── 열람 확인 ──
  cmd({
    name: 'ack.state', summary: '항목·리비전 열람 확인 상태', risk: 'R',
    args: z.object({ item: A.ref('ITEM-45'), rev: z.coerce.number().int().positive().describe('리비전 ID') }),
    async run(ctx, a) { return { data: await ctx.api.read('get_ack_state', { p_item_id: itemId(a.item), p_revision_id: a.rev }) }; },
  }),
  cmd({
    name: 'ack.roster', summary: '열람 확인 명단', risk: 'R',
    args: z.object({ item: A.ref('ITEM-45'), rev: z.coerce.number().int().positive().describe('리비전 ID') }),
    async run(ctx, a) { return { data: await ctx.api.read('get_ack_roster', { p_item_id: itemId(a.item), p_revision_id: a.rev }) }; },
  }),
  cmd({
    name: 'ack.request', summary: '열람 확인 요청', risk: 'W', cap: 'ack', human: 'editor',
    args: z.object({ item: A.ref('ITEM-45'), rev: z.coerce.number().int().positive().describe('리비전 ID') }),
    async run(ctx, a) { const id = itemId(a.item); await ctx.write('request_item_ack', { p_item_id: id, p_revision_id: a.rev }); return { data: { item_id: id, revision_id: a.rev, requested: true } }; },
  }),
  cmd({
    name: 'ack.doc', summary: '리비전을 읽었다고 확인', risk: 'D', cap: 'ack', human: '사람 멤버',
    args: z.object({ rev: z.coerce.number().int().positive().describe('리비전 ID') }),
    async run(ctx, a) { await ctx.write('ack_document', { p_revision_id: a.rev }, { summary: `리비전 ${a.rev}을(를) 읽었다고 기록합니다.` }); return { data: { revision_id: a.rev, acked: true } }; },
  }),
  cmd({
    name: 'ack.item', summary: '항목의 고정 리비전을 읽었다고 확인', risk: 'D', cap: 'ack', human: '사람 멤버',
    args: z.object({ item: A.ref('ITEM-45'), rev: z.coerce.number().int().positive().describe('리비전 ID') }),
    async run(ctx, a) { const id = itemId(a.item); await ctx.write('ack_item', { p_item_id: id, p_revision_id: a.rev }, { summary: `ITEM-${id} 리비전 ${a.rev} 열람 확인` }); return { data: { item_id: id, revision_id: a.rev, acked: true } }; },
  }),
  // ── 댓글 ──
  cmd({
    name: 'comment.list', summary: '댓글 목록(--doc [--rev] [--prior] / --item / --issue). 구절 댓글은 anchor.quote에 구절이 있다', risk: 'R', untrusted: true,
    args: z.object({ doc: A.optRef('DOC'), rev: revArg, item: A.optRef('ITEM'), issue: A.optRef('ISSUE'), open: A.bool('미해결 질문만'), prior: A.bool('그 리비전보다 앞선 리비전들의 댓글(--doc)'), limit: A.limit, cursor: A.cursor, all: A.all }),
    async run(ctx, a) {
      if (a.prior) {
        if (!a.doc || a.item || a.issue) throw usage('--prior는 --doc와 함께 씁니다.');
        const d = await docRow(ctx, a.doc);
        const r = await revRow(ctx, d, a.rev ?? 'head');
        return paged(ctx, 'v_doc_comments', { select: 'id,target_id,rev_no,version_no,parent_id,kind,body,anchor,resolved_at,created_at,created_by,author_name,edited_at', filters: {
          document_id: `eq.${d.id}`, rev_no: `lt.${r.rev_no}`, deleted_at: 'is.null', kind: a.open ? 'eq.question' : undefined, resolved_at: a.open ? 'is.null' : undefined,
        }, limit: a.limit, cursor: a.cursor, all: a.all });
      }
      const t = await commentTarget(ctx, a);
      return paged(ctx, 'comments', { select: 'id,parent_id,kind,body,anchor,resolved_at,created_at,created_by,edited_at,deleted_at', filters: {
        target_type: `eq.${t.type}`, target_id: `eq.${t.id}`, deleted_at: 'is.null', kind: a.open ? 'eq.question' : undefined, resolved_at: a.open ? 'is.null' : undefined,
      }, limit: a.limit, cursor: a.cursor, all: a.all });
    },
  }),
  cmd({
    name: 'comment.add', summary: '댓글·질문 쓰기(--mention으로 사람·AI 멘션, --reply-to로 답글, --quote로 기획서 구절에)', risk: 'W', cap: 'comment', human: 'viewer',
    args: z.object({ doc: A.optRef('DOC'), rev: revArg, item: A.optRef('ITEM'), issue: A.optRef('ISSUE'), body: z.string().optional(), body_file: z.string().optional(), question: A.bool('질문으로'), quote: z.string().optional().describe('댓글을 달 본문 구절(화면에 보이는 글자)'), occurrence: z.coerce.number().int().positive().optional().describe('같은 구절이 여럿일 때 몇 번째(1부터)'), reply_to: z.coerce.number().int().positive().optional(), mention: A.list('멘션할 사용자') }),
    async run(ctx, a) {
      const t = await commentTarget(ctx, a);
      if (a.quote !== undefined && (!a.doc || a.reply_to)) throw usage('--quote는 --doc의 새 댓글에만 씁니다(답글에는 쓰지 않습니다).');
      if (a.occurrence !== undefined && a.quote === undefined) throw usage('--occurrence는 --quote와 함께 씁니다.');
      const m = await mentionText(ctx, a.mention);
      const body = [bodyOf(a).trim(), m].filter(Boolean).join('\n\n');
      if (!body) throw usage('본문이 비었습니다.');
      const kind = a.question ? 'question' : 'comment';
      if (a.quote !== undefined) {
        const anchor = await quoteAnchor(ctx, t.id, a.quote, a.occurrence);
        const id = await ctx.write<number>('add_comment_v2', { p: { target_type: t.type, target_id: t.id, body, kind, anchor } }, { target: t.label });
        return { data: { id, target: t.label, quote: anchor.quote } };
      }
      const id = await ctx.write<number>('add_comment', { p_target_type: t.type, p_target_id: t.id, p_body: body, p_kind: kind, p_parent_id: a.reply_to ?? null, p_anchor: null }, { target: t.label });
      return { data: { id, target: t.label } };
    },
  }),
  cmd({
    name: 'comment.edit', summary: '내 댓글 고치기', risk: 'W', cap: 'comment', human: '작성자', positional: ['id'],
    args: z.object({ id: A.int('댓글 ID'), body: z.string().optional(), body_file: z.string().optional() }),
    async run(ctx, a) { await ctx.write('edit_comment', { p_id: a.id, p_body: bodyOf(a) }); return { data: { id: a.id, edited: true } }; },
  }),
  cmd({
    name: 'comment.delete', summary: '내 댓글 지우기', risk: 'W', cap: 'comment', human: '작성자', positional: ['id'],
    args: z.object({ id: A.int('댓글 ID') }),
    async run(ctx, a) { await ctx.write('delete_comment', { p_id: a.id }); return { data: { id: a.id, deleted: true } }; },
  }),
  cmd({
    name: 'comment.resolve', summary: '질문 해결 처리', risk: 'W', cap: 'comment', human: '관계별', positional: ['id'],
    args: z.object({ id: A.int('댓글 ID') }),
    async run(ctx, a) { await ctx.write('set_comment_resolved', { p_id: a.id, p_resolved: true }); return { data: { id: a.id, resolved: true } }; },
  }),
  cmd({
    name: 'comment.reopen', summary: '질문 다시 열기', risk: 'W', cap: 'comment', human: '관계별', positional: ['id'],
    args: z.object({ id: A.int('댓글 ID') }),
    async run(ctx, a) { await ctx.write('set_comment_resolved', { p_id: a.id, p_resolved: false }); return { data: { id: a.id, resolved: false } }; },
  }),
  // ── 알림·열람 기록 ──
  cmd({
    name: 'notify.list', summary: '알림(멘션·배정 등). --after로 새 알림만, --before로 이전', risk: 'R', untrusted: true,
    args: z.object({ after: z.coerce.number().int().min(0).optional(), before: z.coerce.number().int().positive().optional(), unread: A.bool('안 읽은 것만'), limit: z.coerce.number().int().min(1).max(100).default(25) }),
    async run(ctx, a) {
      const rows = a.before !== undefined
        ? await ctx.api.read<Array<{ id: number; seen?: boolean }>>('get_notifications', { p_before: a.before, p_limit: a.limit })
        : await ctx.api.read<Array<{ id: number; seen?: boolean }>>('get_notifications_v2', { p_after: a.after ?? null, p_limit: a.limit });
      const data = a.unread ? rows.filter((r) => r.seen === false) : rows;
      return { data, page: { next_cursor: null, limit: a.limit } };
    },
  }),
  cmd({
    name: 'notify.read', summary: '알림 하나 읽음', risk: 'W', cap: 'notify', human: '사람 멤버', positional: ['id'],
    args: z.object({ id: A.int('알림(이력) ID') }),
    async run(ctx, a) { await ctx.write('mark_notification_read', { p_id: a.id }, { receipt: false }); return { data: { id: a.id, read: true } }; },
  }),
  cmd({
    name: 'notify.seen', summary: '이 ID까지 모두 확인', risk: 'W', cap: 'notify', human: '사람 멤버', positional: ['last_id'],
    args: z.object({ last_id: A.int('마지막 알림 ID') }),
    async run(ctx, a) { await ctx.write('mark_notifications_seen', { p_last_id: a.last_id }, { receipt: false }); return { data: { last_id: a.last_id } }; },
  }),
  cmd({
    name: 'seen.mark', summary: '문서·항목 열람 기록(최근 본 항목)', risk: 'W', cap: 'notify', human: '멤버',
    args: z.object({ doc: A.optRef('DOC'), item: A.optRef('ITEM') }),
    async run(ctx, a) {
      if (!!a.doc === !!a.item) throw usage('--doc 또는 --item 하나를 주세요.');
      const [type, id] = a.doc ? ['document', docId(a.doc)] as const : ['item', itemId(a.item!)] as const;
      const at = await ctx.write('mark_entity_seen', { p_type: type, p_id: id }, { receipt: false });
      return { data: { type, id, seen_at: at } };
    },
  }),
  // ── 캘린더 ──
  cmd({
    name: 'calendar.list', summary: '기간의 일정·문서 마감·빌드·이슈 마감', risk: 'R', untrusted: true,
    args: z.object({ from: A.date('시작일'), to: A.date('끝일'), discipline: z.string().optional(), assignee: z.string().optional(), build: z.string().optional() }),
    async run(ctx, a) {
      const entries = (await ctx.api.read<CalendarEntry[]>('get_calendar', { p_from: a.from, p_to: a.to })) ?? [];
      const assignee = a.assignee ? await userIdOf(ctx, a.assignee) : undefined;
      return { data: filterCalendar(entries, { discipline: a.discipline, assignee, build: a.build }) };
    },
  }),
  cmd({
    name: 'calendar.timeline', summary: '타임라인 행(막대 시작 칸·길이·막힘)', risk: 'R', untrusted: true,
    args: z.object({ from: A.date('시작일'), to: A.date('끝일') }),
    async run(ctx, a) { return { data: timelineRows((await ctx.api.read<CalendarEntry[]>('get_calendar', { p_from: a.from, p_to: a.to })) ?? [], a.from, a.to) }; },
  }),
  cmd({
    name: 'calendar.export-ics', summary: 'iCalendar(.ics) 내보내기', risk: 'R', untrusted: true,
    args: z.object({ from: A.date('시작일'), to: A.date('끝일'), out: z.string().optional(), name: z.string().default('기획툴') }),
    async run(ctx, a) {
      const ics = toIcs((await ctx.api.read<CalendarEntry[]>('get_calendar', { p_from: a.from, p_to: a.to })) ?? [], a.name);
      if (a.out) { writeFileSync(a.out, ics, 'utf8'); return { data: { file: a.out, bytes: Buffer.byteLength(ics) } }; }
      return { data: { ics } };
    },
  }),
  cmd({
    name: 'calendar.create', summary: '일정 만들기', risk: 'W', cap: 'calendar', human: '사람 멤버', positional: ['title'],
    args: z.object({ title: z.string().trim().min(1).max(200), start: A.date('시작일'), end: A.date('끝일').optional(), description: z.string().optional(), color: z.enum(['teal', 'blue', 'violet', 'amber', 'rose', 'gray']).optional(), build: A.optRef('빌드') }),
    async run(ctx, a) {
      const p: Record<string, unknown> = { title: a.title, start_date: a.start, end_date: a.end ?? a.start };
      if (a.description !== undefined) p.description = a.description;
      if (a.color) p.color = a.color;
      if (a.build) p.build_id = (await buildRef(ctx, a.build)).id;
      const id = await ctx.write<number>('create_calendar_event', { p });
      return { data: { id, ...p } };
    },
  }),
  cmd({
    name: 'calendar.update', summary: '일정 고치기', risk: 'W', cap: 'calendar', human: '작성자 또는 editor', positional: ['id'],
    args: z.object({ id: A.int('일정 ID'), title: z.string().optional(), start: A.date('시작일').optional(), end: A.date('끝일').optional(), description: z.string().optional(), color: z.enum(['teal', 'blue', 'violet', 'amber', 'rose', 'gray']).optional(), build: z.string().optional().describe('빌드 또는 none') }),
    async run(ctx, a) {
      const p: Record<string, unknown> = {};
      if (a.title !== undefined) p.title = a.title;
      if (a.start) p.start_date = a.start;
      if (a.end) p.end_date = a.end;
      if (a.description !== undefined) p.description = a.description;
      if (a.color) p.color = a.color;
      if (a.build !== undefined) p.build_id = a.build === 'none' ? null : (await buildRef(ctx, a.build)).id;
      if (!Object.keys(p).length) throw usage('바꿀 필드를 주세요.');
      await ctx.write('update_calendar_event', { p_id: a.id, p });
      return { data: { id: a.id, ...p } };
    },
  }),
  cmd({
    name: 'calendar.delete', summary: '일정 지우기', risk: 'W', cap: 'calendar', human: '작성자 또는 editor', positional: ['id'],
    args: z.object({ id: A.int('일정 ID') }),
    async run(ctx, a) { await ctx.write('delete_calendar_event', { p_id: a.id }); return { data: { id: a.id, deleted: true } }; },
  }),
  // ── 검색·이력 ──
  cmd({
    name: 'search', summary: '빌드·항목·문서·이슈 검색', risk: 'R', untrusted: true, positional: ['query'],
    args: z.object({ query: z.string().trim().min(1).max(500), kinds: A.list('build,item,document,issue'), build: A.optRef('빌드'), discipline: z.string().optional(), doc_kind: z.enum(['markdown', 'canvas']).optional() }),
    async run(ctx, a) {
      const f: Record<string, unknown> = {};
      if (a.kinds?.length) f.kinds = a.kinds;
      if (a.build) f.build_id = (await buildRef(ctx, a.build)).id;
      if (a.discipline) f.discipline = a.discipline;
      if (a.doc_kind) f.doc_kind = a.doc_kind;
      return { data: await ctx.api.read('search_v2', { p_q: a.query, p_filter: f }) };
    },
  }),
  cmd({
    name: 'history', summary: '변경 이력(via·AI 표시 포함)', risk: 'R', untrusted: true,
    args: z.object({ actor: z.string().optional().describe('me, 이름, UUID'), entity: z.string().optional().describe('document, item, build, issue, comment …'), id: z.string().optional().describe('대상 ID'), build: A.optRef('빌드'), doc: A.optRef('DOC'), action: z.string().optional(), via: A.bool('CLI·MCP로 한 것만'), ai: A.bool('AI 행위만'), limit: A.limit, cursor: A.cursor, all: A.all }),
    async run(ctx, a) {
      const actor = await userIdOf(ctx, a.actor);
      return paged(ctx, 'v_change_log', { select: 'id,at,actor_id,actor_name,entity_type,entity_id,build_id,document_id,action,summary,reason,data', desc: true, filters: {
        actor_id: actor && `eq.${actor}`, entity_type: a.entity && `eq.${a.entity}`, entity_id: a.id && `eq.${a.id.replace(/^[A-Z]+-/i, '')}`,
        build_id: a.build ? `eq.${(await buildRef(ctx, a.build)).id}` : undefined, document_id: a.doc ? `eq.${docId(a.doc)}` : undefined, action: a.action && `eq.${a.action}`,
        'data->>via': a.via ? 'not.is.null' : undefined, 'data->>by_ai': a.ai ? 'eq.true' : undefined,
      }, limit: a.limit, cursor: a.cursor, all: a.all });
    },
  }),
  // ── 첨부 ──
  cmd({
    name: 'attach.upload', summary: '기획서 첨부 올리기(이미지·PDF·HTML) 후 att: 참조 반환', risk: 'W', cap: 'attachment', human: 'editor', positional: ['files'],
    args: z.object({ doc: A.ref('DOC-12'), files: A.list('파일') }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.doc);
      const out = [];
      for (const f of a.files ?? []) out.push(await uploadAttachment(ctx, 'docs', d.id, f));
      if (!out.length) throw usage('올릴 파일을 주세요.');
      return { data: out.map(({ id, name, bytes, markdown }) => ({ id, ref: `att:${id}`, name, bytes, markdown })) };
    },
  }),
  cmd({
    name: 'attach.list', summary: '첨부 목록(--doc, --issue, --playtest 중 하나)', risk: 'R',
    args: z.object({ doc: A.optRef('DOC'), issue: A.optRef('ISSUE'), playtest: A.optInt('플레이테스트 회차 ID'), limit: A.limit, cursor: A.cursor, all: A.all }),
    async run(ctx, a) {
      if ([a.doc, a.issue, a.playtest].filter((v) => v !== undefined).length !== 1) throw usage('--doc, --issue, --playtest 중 하나를 주세요.');
      return paged(ctx, 'attachments', { select: 'id,document_id,issue_id,original_name,mime,size_bytes,created_at,created_by', key: 'created_at', filters: {
        document_id: a.doc ? `eq.${docId(a.doc)}` : undefined, issue_id: a.issue ? `eq.${issueId(a.issue)}` : undefined,
        // 열이 없는 옛 서버에서도 다른 두 조회는 되게, 줄 때만 거른다
        playtest_id: a.playtest !== undefined ? `eq.${a.playtest}` : undefined, purging_at: 'is.null' }, limit: a.limit, cursor: a.cursor, all: a.all });
    },
  }),
  cmd({
    name: 'attach.get', summary: '첨부 내려받기(--out 파일)', risk: 'R', positional: ['id'],
    args: z.object({ id: z.string().regex(/^(att:)?[0-9a-f-]{36}$/i), out: z.string().describe('저장할 파일') }),
    async run(ctx, a) {
      const id = a.id.replace(/^att:/i, '').toLowerCase();
      const row = await ctx.api.one<{ storage_path: string; original_name: string; mime: string }>('attachments', { select: 'storage_path,original_name,mime', id: `eq.${id}` }, `첨부 ${id}`);
      const bytes = await ctx.api.download(row.storage_path);
      writeFileSync(a.out, bytes);
      return { data: { file: a.out, name: row.original_name, mime: row.mime, bytes: bytes.length } };
    },
  }),
  // ── 템플릿·직군 ──
  cmd({
    name: 'template.list', summary: '기획서 템플릿', risk: 'R', args: z.object({ body: A.bool('본문 포함') }),
    async run(ctx, a) { return { data: await ctx.api.select('doc_templates', { select: a.body ? '*' : 'id,name,icon,description,kind,default_discipline,sort_order,hidden,builtin_key', order: 'sort_order.asc,id.asc' }) }; },
  }),
  cmd({
    name: 'template.save', summary: '템플릿 만들기·고치기(admin)', risk: 'A', cap: 'admin.settings', human: 'admin',
    args: z.object({ id: z.coerce.number().int().positive().optional(), name: z.string().min(1), icon: z.string().optional(), description: z.string().optional(), kind: z.enum(['markdown', 'canvas']).default('markdown'), body_file: z.string().optional(), default_discipline: z.string().optional(), sort_order: z.coerce.number().int().optional(), hidden: A.bool('숨김'), reason: A.reason }),
    async run(ctx, a) {
      const p: Record<string, unknown> = { name: a.name, kind: a.kind };
      if (a.id) p.id = a.id;
      for (const k of ['icon', 'description', 'default_discipline', 'sort_order', 'hidden'] as const) if (a[k] !== undefined) p[k] = a[k];
      if (a.body_file) p.body = readFileSync(a.body_file === '-' ? 0 : a.body_file, 'utf8');
      const id = await ctx.write<number>('save_doc_template', { p });
      return { data: { id } };
    },
  }),
  cmd({
    name: 'template.delete', summary: '템플릿 지우기(admin)', risk: 'A', cap: 'admin.settings', human: 'admin', positional: ['id'],
    args: z.object({ id: A.int('템플릿 ID'), reason: A.reason }),
    async run(ctx, a) { await ctx.write('delete_doc_template', { p_id: a.id }, { summary: `템플릿 #${a.id} 삭제` }); return { data: { id: a.id, deleted: true } }; },
  }),
  cmd({
    name: 'template.reorder', summary: '템플릿 순서(admin)', risk: 'A', cap: 'admin.settings', human: 'admin', positional: ['ids'],
    args: z.object({ ids: A.list('템플릿 ID 순서'), reason: A.reason }),
    async run(ctx, a) { const ids = (a.ids ?? []).map((x) => plainId(x, '템플릿')); await ctx.write('reorder_doc_templates', { p_ids: ids }); return { data: { ids } }; },
  }),
  cmd({
    name: 'discipline.list', summary: '직군 표시 설정(dev, art3d, planning, common)', risk: 'R', args: z.object({}),
    async run(ctx) { return { data: await ctx.api.select('discipline_settings', { select: 'code,label,sort_order,hidden', order: 'sort_order.asc' }) }; },
  }),
  cmd({
    name: 'discipline.save', summary: '직군 이름·순서·숨김(admin)', risk: 'A', cap: 'admin.settings', human: 'admin', positional: ['code'],
    args: z.object({ code: z.enum(['dev', 'art3d', 'planning', 'common']), label: z.string().trim().min(1).max(20).optional(), sort_order: z.coerce.number().int().optional(), hidden: A.bool('숨김'), reason: A.reason }),
    async run(ctx, a) {
      const r: Record<string, unknown> = { code: a.code };
      if (a.label !== undefined) r.label = a.label;
      if (a.sort_order !== undefined) r.sort_order = a.sort_order;
      if (a.hidden !== undefined) r.hidden = a.hidden;
      if (Object.keys(r).length === 1) throw usage('바꿀 값을 주세요.');
      await ctx.write('save_discipline_settings', { p: [r] });
      return { data: r };
    },
  }),
];

