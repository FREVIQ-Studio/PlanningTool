// 본문 처리 (설계 6.2, 6.4): 멘션·공유 코드 추출, 검색용 글, 두 글자 조각. 모두 순수 함수다.
import { UUID_RE } from '@folio/messenger-protocol';

// 저장 형식: @[이름](uuid), @[채널](channel), @[여기](here), #[이름](c:12)
const MENTION_RE = /@\[([^\]\n]{1,80})\]\(([0-9a-fA-F-]{36}|channel|here)\)/g;
const CHANNEL_REF_RE = /#\[([^\]\n]{1,80})\]\(c:(\d{1,15})\)/g;

export interface ParsedMentions {
  users: string[];
  channel: boolean;
  here: boolean;
}

export function extractMentions(body: string): ParsedMentions {
  const users = new Set<string>();
  let channel = false;
  let here = false;
  for (const m of body.matchAll(MENTION_RE)) {
    const t = m[2]!;
    if (t === 'channel') channel = true;
    else if (t === 'here') here = true;
    else if (UUID_RE.test(t)) users.add(t.toLowerCase());
  }
  return { users: [...users].sort(), channel, here };
}

/** 멘션·채널 참조의 ID를 빼고 이름만 남긴 글(UUID 조각이 검색에 걸리지 않게) */
export function toSearchText(body: string): string {
  return body.replace(MENTION_RE, (_, name: string) => name).replace(CHANNEL_REF_RE, (_, name: string) => name);
}

/** 알림 미리보기: 멘션을 이름으로 바꾼 글 앞 200자 */
export function preview(body: string, max = 200): string {
  const s = toSearchText(body).replace(/\s+/g, ' ').trim();
  return [...s].slice(0, max).join('');
}

export interface Ref {
  kind: 'doc' | 'item' | 'issue' | 'build' | 'msg';
  target: string;
  version: number;
}

// app/src/lib/shareCode.ts와 같은 모양: DOC-12, DOC-12@v3, ITEM-45, ITEM-45@DOC-12@v2, ISSUE-311, BUILD-0.0.3
const SHARE_RE = /(?<![\w@-])(ITEM-([1-9]\d{0,17})(?:@DOC-[1-9]\d{0,17})?(?:@v([1-9]\d{0,8}))?|DOC-([1-9]\d{0,17})(?:@v([1-9]\d{0,8}))?|ISSUE-([1-9]\d{0,17})|BUILD-((?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})(?:-[A-Za-z0-9]{1,20})?)|MSG-([1-9]\d{0,15}))(?![\w@-])/gi;

export function extractRefs(body: string): Ref[] {
  const out = new Map<string, Ref>();
  for (const m of body.matchAll(SHARE_RE)) {
    let r: Ref | null = null;
    if (m[2]) r = { kind: 'item', target: m[2], version: m[3] ? Number(m[3]) : 0 };
    else if (m[4]) r = { kind: 'doc', target: m[4], version: m[5] ? Number(m[5]) : 0 };
    else if (m[6]) r = { kind: 'issue', target: m[6], version: 0 };
    else if (m[7]) r = { kind: 'build', target: m[7].toLowerCase(), version: 0 };
    else if (m[8]) r = { kind: 'msg', target: m[8], version: 0 };
    if (r) out.set(`${r.kind}:${r.target}:${r.version}`, r);
  }
  return [...out.values()];
}

const RUN_RE = /[\p{L}\p{N}]+/gu;

function normalize(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}

/** 덩어리 하나 → 겹치는 두 글자 조각. 한 글자 덩어리는 그 글자 하나 */
function bigrams(run: string): string[] {
  const cs = [...run];
  if (cs.length === 1) return [cs[0]!];
  const out: string[] = [];
  for (let i = 0; i + 1 < cs.length; i++) out.push(cs[i]! + cs[i + 1]!);
  return out;
}

/** 색인할 조각 열(공백으로 이음). 전투시스템 → 전투 투시 시스 스템 */
export function indexTokens(text: string): string {
  const out: string[] = [];
  for (const m of normalize(text).matchAll(RUN_RE)) out.push(...bigrams(m[0]));
  return out.join(' ');
}

export interface SearchPlan {
  /** FTS5 MATCH 식. 없으면 null */
  match: string | null;
  /** 한 글자 낱말: LIKE로 훑는다 */
  likes: string[];
}

/**
 * 검색어 → 질의 (설계 6.4). 공백으로 낱말을 나누고, 낱말마다 덩어리를 두 글자 조각 구문으로 묶는다.
 * 낱말끼리·덩어리끼리는 AND. FTS 문법 글자는 조각을 만들 때 사라지고 조각은 큰따옴표로 감싼다.
 */
export function planSearch(q: string): SearchPlan {
  const phrases: string[] = [];
  const likes: string[] = [];
  for (const word of normalize(q).split(/\s+/)) {
    for (const m of word.matchAll(RUN_RE)) {
      const run = m[0];
      if ([...run].length === 1) likes.push(run);
      else phrases.push(bigrams(run).map((t) => `"${t.replace(/"/g, '""')}"`).join(' '));
    }
  }
  const uniq = [...new Set(phrases)];
  return {
    match: uniq.length ? uniq.map((p) => (p.includes(' ') ? `(${p.split(' ').join(' + ')})` : p)).join(' AND ') : null,
    likes: [...new Set(likes)],
  };
}

/** LIKE 이스케이프(ESCAPE '\') */
export function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

const BIDI_CTRL = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩؜﻿]/g;

/** 파일 이름 정리 (설계 11.4): 제어·방향 바꿈 문자 제거, 경로 글자 치환, 끝의 점·공백 제거 */
export function sanitizeFileName(name: string): string {
  let s = name.normalize('NFC').replace(BIDI_CTRL, '').replace(/[\\/:*?"<>|]/g, '_').trim();
  s = s.replace(/[. ]+$/g, '');
  if (!s || s === '.' || s === '..') s = 'file';
  const cs = [...s];
  if (cs.length > 200) {
    const ext = /\.[^.]{1,16}$/.exec(s)?.[0] ?? '';
    s = cs.slice(0, 200 - ext.length).join('') + ext;
  }
  return s;
}
