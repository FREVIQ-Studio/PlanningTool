import { rpc, select } from '../../lib/api';
import { permissions } from '../../lib/perm';
import type { DocumentRow, Revision, MyProfile, BuildItem } from '../../lib/types';
import { empty, restore, wikiTitle, type Doc, type Pair } from './engine';
export type Ticket = { id: number; title: string; item_id: number };
export type Scope = { docs: Doc[]; items: BuildItem[]; tickets: Ticket[] };
export async function catalog(signal: AbortSignal) {
  const [profile] = await rpc<MyProfile[]>('get_my_profile');
  const rows = await select<DocumentRow[]>((s) =>
    s.from('v_documents').select('*').is('deleted_at', null).order('id').abortSignal(signal),
  );
  const wiki = rows.filter((d) => d.title === wikiTitle);
  const base = wiki.length === 1 ? await revision(wiki[0].id, wiki[0].head_rev_no, signal) : undefined;
  let book = empty();
  let warning = wiki.length > 1 ? '게임 위키가 여러 개입니다. 문서 목록에서 제목을 정리하세요.' : '';
  if (base) {
    try {
      book = restore(base.content);
    } catch {
      warning = '팀 위키가 수동 편집되어 읽을 수 없습니다. 문서 이력을 확인하세요.';
    }
  }
  return {
    base,
    book,
    warning,
    rows: rows.filter((d) => d.title !== wikiTitle && d.kind !== 'canvas'),
    canEdit: permissions(profile, false).canEdit,
  };
}
import {readable} from '../../scenario/model';
export async function revision(id: number, rev: number, signal: AbortSignal): Promise<Doc> {
  const row = await select<Revision>((s) =>
    s
      .from('doc_revisions')
      .select('document_id,rev_no,title,content')
      .eq('document_id', id)
      .eq('rev_no', rev)
      .abortSignal(signal)
      .single(),
  );
  return { id, rev, title: row.title, content: row.title === wikiTitle ? row.content : readable(row.content) };
}
export async function loadScope(rows: DocumentRow[], signal: AbortSignal): Promise<Scope> {
  if (!rows.length || rows.length > 30) throw Error('기획서를 1~30개 선택하세요.');
  const docs: Doc[] = [];
  for (const row of rows) {
    docs.push(await revision(row.id, row.head_rev_no, signal));
    if (docs.reduce((n, d) => n + d.content.length, 0) > 500000)
      throw Error(
        '50만 자를 초과해 새 분석을 중단했습니다. 현재 결과에 선택한 문서가 누락될 수 있으니 분석 범위를 줄이세요.',
      );
  }
  const items = await select<BuildItem[]>((s) =>
    s
      .from('v_build_items')
      .select('id,document_id,build_id,build_name,title,pinned_version_no')
      .in(
        'document_id',
        rows.map((d) => d.id),
      )
      .abortSignal(signal),
  );
  const tickets: Ticket[] = [];
  for (let i = 0; i < items.length; i += 100) {
    tickets.push(
      ...(await select<Ticket[]>((s) =>
        s
          .from('v_issues')
          .select('id,item_id,title')
          .is('deleted_at', null)
          .in(
            'item_id',
            items.slice(i, i + 100).map((t) => t.id),
          )
          .abortSignal(signal),
      )),
    );
  }
  return { docs, items, tickets };
}
export async function save(content: string, base?: Doc) {
  if (new TextEncoder().encode(content).length > 1024 * 1024)
    throw Error('위키가 1MB를 넘습니다. 설명을 줄여주세요.');
  if (base) {
    const r = await rpc<{ rev_no: number }>('save_document', {
      p_id: base.id,
      p_base_rev_no: base.rev,
      p_title: wikiTitle,
      p_content: content,
      p_change_note: '위키 및 충돌 검토 갱신',
    });
    return { ...base, rev: r.rev_no, content };
  }
  const found = await select<unknown[]>((s) =>
    s.from('v_documents').select('id').eq('title', wikiTitle).is('deleted_at', null),
  );
  if (found.length) throw Error('새 팀 위키가 있습니다. 다시 불러오세요.');
  const id = await rpc<number>('create_document', {
    p_parent_id: null,
    p_discipline: 'common',
    p_title: wikiTitle,
    p_content: content,
  });
  return { id, rev: 1, title: wikiTitle, content };
}
export function issueDraft(pair: Pair, item?: BuildItem) {
  const { a, b } = pair;
  return {
    title: ('[설정 검토] ' + a.subject + ' · ' + a.field).slice(0, 100),
    type: 'task',
    priority: 'p2',
    labels: ['위키'],
    build_id: item?.build_id ?? null,
    item_id: item?.build_id ? item.id : null,
    description: [a, b]
      .map(
        (f) =>
          'DOC-' + f.ref.docId + ' r' + f.ref.rev + ' L' + f.ref.line + '\n    ' + f.ref.text.slice(0, 900),
      )
      .join('\n\n'),
  };
}
export function convert(p: ReturnType<typeof issueDraft>) {
  return rpc<number>('create_issue', { p });
}
