// This module is resolved only by the independent trial entry. No Supabase client.
const profile = { id: 'sample-1213', role: 'editor', status: 'active', must_change_password: false };
const auth = { profile, session: { user: profile }, canEdit: true, offline: false };
export const useAuth = () => auth;
const ask = async ({ message }: { message: string }) => confirm(message);
export const useAsk = () => ask;
const toast = (message: string) => alert(message);
export const useToast = () => toast;
export class ApiError extends Error {
  code = 'PT409';
}
export const emitAppEvent = () => {};
export const supabase = {
  auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
};
type Revision = {
  id: number;
  document_id: number;
  title: string;
  content: string;
  rev_no: number;
  version_no: number | null;
  created_by_name: string;
};
import { serialize } from '../app/src/ai-studio/story/model';
const scenario = serialize({
  before: '',
  after: '',
  existing: false,
  story: {
    scenes: [
      {
        id: 'pier',
        title: '첫 번째 밤',
        body: '나래는 부두에 앉아 젖은 지도를 펼쳤다.',
        memo: '바다 소리로 시작',
        lines: [{ speaker: '나래', text: '오늘 밤은 바람이 달라. 저 불빛이 돌아오면 섬이 보일 거야.' }],
      },
      {
        id: 'island',
        title: '안개 너머',
        body: '서윤은 별빛 나침반을 손에 쥐고 먼 바다를 바라보았다.',
        memo: '수평선 위로 섬이 드러난다.',
        lines: [{ speaker: '서윤', text: '지도에 없던 항로야.' }],
      },
    ],
    quests: [
      {
        id: 'map',
        title: '젖은 지도',
        scene: 'pier',
        requires: '항구 진입',
        branches: [{ condition: '지도 확인', to: 'sail' }],
      },
      { id: 'sail', title: '출항', scene: 'island', requires: '지도 확인', branches: [] },
    ],
    hints: [
      {
        id: 'light',
        title: '길을 여는 빛',
        status: '회수',
        setup: 'pier',
        payoff: 'island',
        memo: '불빛과 나침반이 연결된다.',
      },
    ],
  },
});
const seed = [
  [
    '별빛 항구 · 복구 규칙',
    '등대 복구에 필요한 달빛 조각은 12개입니다.\n\n항구의 수리공 나래는 매일 해 질 무렵 부두에 나타납니다.\n\n수리 보상은 별빛 나침반 1개입니다. 나침반을 사용하면 숨겨진 항로가 열립니다.',
  ],
  [
    '시나리오 · 첫 번째 밤',
    '나래는 부두에 앉아 젖은 지도를 펼쳤다.\n\n나래: “오늘 밤은 바람이 달라. 저 불빛이 돌아오면 섬이 보일 거야.”\n\n서윤은 별빛 나침반을 손에 쥐고 먼 바다를 바라보았다.',
  ],
  [
    '유리섬 · 탐험 안내',
    '유리섬으로 향하는 배는 매일 오전 8시에 출항합니다.\n\n선장 서윤이 운항을 맡습니다. 승선 비용은 은화 3개입니다.',
  ],
];
function revisions(): Revision[] {
  return (
    JSON.parse(localStorage.getItem('sample.docs') || 'null') ?? [
      ...seed.map(([title, content], i) => ({
        id: i + 1,
        document_id: i + 1,
        title,
        content,
        rev_no: 1,
        version_no: 1,
        created_by_name: '기획팀',
      })),
      {
        id: 4,
        document_id: 2,
        title: seed[1][0],
        content: scenario,
        rev_no: 2,
        version_no: null,
        created_by_name: '기획팀',
      },
    ]
  );
}
function docs() {
  const rows = revisions();
  return [...new Set(rows.map((r) => r.document_id))].map((id) => {
    const head = rows.findLast((r) => r.document_id === id)!;
    const pub = rows.find((r) => r.document_id === id && r.version_no);
    return {
      id,
      title: head.title,
      kind: 'markdown',
      deleted_at: null,
      head_rev_id: head.id,
      head_rev_no: head.rev_no,
      latest_published_rev_id: pub?.id,
      latest_version_no: pub?.version_no,
    };
  });
}
export const useDocuments = () => ({ data: docs() });
export const useRevisionList = (id: number) => ({ data: revisions().filter((r) => r.document_id === id) });
export const useRevision = (id: number) => ({ data: revisions().find((r) => r.id === id) });
export async function rpc(name: string, p: any) {
  switch (name) {
    case 'get_my_profile':
      return [profile];
    case 'get_sync_state':
      return { usage_level: 'ok' };
    case 'acquire_edit_lease':
      return { acquired: true, token: 'sample', generation: 1 };
    case 'renew_edit_lease':
      return { status: 'ok' };
    case 'release_edit_lease':
      return;
    case 'save_document':
    case 'create_document': {
      const rows = revisions(),
        id = p.p_id ?? docs().length + 1;
      const base = docs().find((d) => d.id === id);
      if (base?.head_rev_no !== p.p_base_rev_no) throw new ApiError();
      const rev_no = (base?.head_rev_no ?? 0) + 1;
      rows.push({
        id: rows.length + 1,
        document_id: id,
        title: p.p_title,
        content: p.p_content,
        rev_no,
        version_no: null,
        created_by_name: '체험판',
      });
      localStorage.setItem('sample.docs', JSON.stringify(rows));
      return base ? { rev_no } : id;
    }
    default:
      throw Error('체험판에서는 사용할 수 없습니다.');
  }
}
export async function select(fn: any) {
  const build = { id: 1, name: '별빛 항구 · 프롤로그', status: 'active' };
  const tables: Record<string, any[]> = {
    app_meta: [{ min_app_version: '0.0.1' }],
    builds: [build],
    v_documents: docs(),
    doc_revisions: revisions(),
    v_revisions: revisions(),
    v_issues: [],
    v_build_items: seed.map(([title], i) => ({
      id: i + 1,
      title,
      document_id: i + 1,
      build_id: 1,
      build_name: build.name,
      status: 'done',
      pinned_revision_id: i + 1,
      pinned_version_no: 1,
    })),
  };
  return fn({
    from(name: string) {
      let rows = tables[name].slice();
      const q = {
        select: () => q,
        order: (k: string, o: any) => {
          rows.sort((a, b) => (a[k] > b[k] ? 1 : -1) * (o?.ascending === false ? -1 : 1));
          return q;
        },
        limit: () => q,
        abortSignal: (s: AbortSignal) => {
          s.throwIfAborted();
          return q;
        },
        eq: (k: string, v: any) => {
          rows = rows.filter((r) => r[k] === v);
          return q;
        },
        is: (k: string, v: any) => q.eq(k, v),
        in: (k: string, v: any[]) => {
          rows = rows.filter((r) => v.includes(r[k]));
          return q;
        },
        gt: (k: string, v: number) => {
          rows = rows.filter((r) => r[k] > v);
          return q;
        },
        single: () => rows[0],
        then: (resolve: any) => resolve(rows),
      };
      return q;
    },
  });
}
