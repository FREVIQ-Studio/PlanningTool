// 새 기획서 템플릿: 서버 표(doc_templates) → 만들기 선택지. 서버 표가 없으면 앱 기본 템플릿으로 대신한다.
import {
  BookOpen, Box, ClipboardList, FileText, Frame, Gamepad2, Image, LayoutTemplate, ListChecks, Map, Monitor,
  Music, PenTool, Scale, Settings2, Skull, Sparkles, Swords, Users, Workflow, type LucideIcon,
} from 'lucide-react';
import type { CreateDocOption, Discipline, DocKind, DocTemplate } from '../lib/types';

export const TEMPLATE_ICONS: Record<string, { Icon: LucideIcon; label: string }> = {
  'file-text': { Icon: FileText, label: '문서' },
  settings: { Icon: Settings2, label: '시스템' },
  monitor: { Icon: Monitor, label: '화면' },
  skull: { Icon: Skull, label: '몬스터' },
  box: { Icon: Box, label: '3D' },
  scale: { Icon: Scale, label: '밸런스' },
  frame: { Icon: Frame, label: '캔버스' },
  layout: { Icon: LayoutTemplate, label: '레이아웃' },
  map: { Icon: Map, label: '맵·퀘스트' },
  swords: { Icon: Swords, label: '전투' },
  users: { Icon: Users, label: '캐릭터' },
  sparkles: { Icon: Sparkles, label: '연출' },
  book: { Icon: BookOpen, label: '스토리' },
  'list-checks': { Icon: ListChecks, label: '체크리스트' },
  clipboard: { Icon: ClipboardList, label: '회의' },
  gamepad: { Icon: Gamepad2, label: '조작' },
  music: { Icon: Music, label: '사운드' },
  image: { Icon: Image, label: '이미지' },
  'pen-tool': { Icon: PenTool, label: '아트' },
  workflow: { Icon: Workflow, label: '흐름' },
};

export function templateIcon(name: string | undefined): LucideIcon {
  return TEMPLATE_ICONS[name ?? '']?.Icon ?? FileText;
}

export type OutlineEntry = { level: number; text: string };

// 마크다운 제목(#, ##, ###) 목차. 코드 블록 안은 건너뛴다
export function outlineOf(body: string, max = 40): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  let fence: string | null = null;
  for (const line of (body ?? '').split(/\r?\n/)) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) { if (f && f[1][0] === fence[0]) fence = null; continue; }
    if (f) { fence = f[1]; continue; }
    const m = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) out.push({ level: m[1].length, text: m[2] });
    if (out.length >= max) break;
  }
  return out;
}

export interface TemplateChoice extends CreateDocOption {
  icon: string;
  description: string;
  defaultDiscipline: Discipline | null;
  body: string;
}

export const BLANK_CHOICE: TemplateChoice = {
  id: 'empty', label: '빈 기획서', kind: 'markdown', icon: 'file-text', description: '아무것도 없는 문서에서 시작합니다.',
  defaultDiscipline: null, body: '', initialContent: () => '',
};

// 서버 표가 없을 때(이전 DB) 쓰는 기본 설명·아이콘
const BUNDLED_META: Record<string, { icon: string; description: string; defaultDiscipline?: Discipline }> = {
  'system-feature': { icon: 'settings', description: '기능의 목적, 흐름, 규칙과 예외를 정리합니다.' },
  'ui-screen': { icon: 'monitor', description: '화면 구성, 상태, 입력과 전환을 정리합니다.' },
  monster: { icon: 'skull', description: '행동 전이, 패턴, 수치를 한 장에 정리합니다.' },
  'asset-3d': { icon: 'box', description: '모델·텍스처·애니메이션 발주 사양을 정리합니다.', defaultDiscipline: 'art3d' },
  balance: { icon: 'scale', description: '수치 표와 조정 근거를 함께 남깁니다.' },
  'canvas-empty': { icon: 'frame', description: '자유롭게 그리는 화이트보드입니다.' },
  'canvas-wireframe': { icon: 'layout', description: '화면 틀이 그려진 캔버스로 시작합니다.' },
};

export function bundledChoices(options: CreateDocOption[]): TemplateChoice[] {
  return options.map((o) => {
    const meta = BUNDLED_META[o.id];
    const body = o.kind === 'markdown' ? o.initialContent() : '';
    return { ...o, icon: meta?.icon ?? (o.kind === 'canvas' ? 'frame' : 'file-text'), description: meta?.description ?? '',
      defaultDiscipline: meta?.defaultDiscipline ?? null, body };
  });
}

// 서버 템플릿 → 선택지. 캔버스 본문이 비어 있으면 앱이 만든 캔버스(기본 이름표가 같은 것, 없으면 빈 캔버스)를 쓴다.
// 캔버스를 만들 수 없는 환경(kindOptions 없음)이면 캔버스 템플릿은 뺀다.
export function serverChoices(rows: DocTemplate[], kindOptions: CreateDocOption[]): TemplateChoice[] {
  const out: TemplateChoice[] = [];
  for (const t of rows) {
    if (t.hidden) continue;
    let initialContent: () => string;
    let initialTitle: string | undefined;
    if (t.kind === 'canvas') {
      const code = kindOptions.find((o) => o.id === t.builtin_key) ?? kindOptions.find((o) => o.id === 'canvas-empty');
      if (!t.body && !code) continue;
      initialContent = t.body ? () => t.body : code!.initialContent;
      initialTitle = code?.id === t.builtin_key ? code?.initialTitle : undefined;
    } else {
      initialContent = () => t.body;
    }
    out.push({ id: `tpl:${t.id}`, label: t.name, kind: t.kind as DocKind, icon: t.icon, description: t.description,
      defaultDiscipline: t.default_discipline, body: t.kind === 'markdown' ? t.body : '', initialContent, initialTitle });
  }
  return out;
}
