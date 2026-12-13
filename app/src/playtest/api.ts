// 플레이테스트 회차(20261214100101) 조회와 스크린샷 올리기. 쓰기는 모두 RPC다.
import { useQuery } from '@tanstack/react-query';
import { rpc, select } from '../lib/api';
import { prepareUpload } from '../lib/image';
import { imageMarkdown, stripImageRefs } from '../lib/issueAttachments';
import { supabase } from '../lib/supabase';
import type { Build, Discipline, IssueStatus } from '../lib/types';

export type Result = 'pass' | 'fail' | 'unchecked';
export const RESULT: Record<Result, string> = { pass: '통과', fail: '실패', unchecked: '미확인' };

export interface Playtest {
  id: number; build_id: number; round: number; exe_version: string; note: string; status: 'open' | 'closed'; from_round: number | null;
  created_at: string; created_by: string; created_by_name: string | null; closed_at: string | null; closed_by_name: string | null;
  items_total: number; items_pass: number; items_fail: number; items_unchecked: number; feedback_count: number;
}
interface IssueLink { issue_id: number | null; issue_title: string | null; issue_status: IssueStatus | null; issue_deleted: boolean | null }
export interface PlaytestItem extends IssueLink {
  id: number; playtest_id: number; sort_order: number; item_id: number | null; title: string; result: Result; note: string;
  checked_at: string | null; checked_by_name: string | null; discipline: Discipline | null;
  previous_result: Result | null; previous_note: string | null;
}
export interface PlaytestFeedback extends IssueLink {
  id: number; playtest_id: number; playtest_item_id: number | null; item_title: string | null; body: string;
  created_at: string; created_by: string; created_by_name: string | null;
}

/** 여럿이 동시에 결과를 적는다. 사람의 결과 입력은 변경 이력(=실시간 신호)을 만들지 않으므로 진행 중인 회차만 짧게 다시 읽는다 */
const LIVE_MS = 10_000;

export function usePlaytests(buildId: number) {
  return useQuery({ queryKey: ['playtests', buildId], retry: false,
    queryFn: () => select<Playtest[]>((s) => s.from('v_playtests').select('*').eq('build_id', buildId).order('round', { ascending: false })) });
}
export function usePlaytestItems(id: number, live: boolean) {
  return useQuery({ queryKey: ['playtest-items', id], refetchInterval: live ? LIVE_MS : false,
    queryFn: () => select<PlaytestItem[]>((s) => s.from('v_playtest_items').select('*').eq('playtest_id', id).order('sort_order').order('id')) });
}
export function usePlaytestFeedback(id: number, live: boolean) {
  return useQuery({ queryKey: ['playtest-feedback', id], refetchInterval: live ? LIVE_MS : false,
    queryFn: () => select<PlaytestFeedback[]>((s) => s.from('v_playtest_feedback').select('*').eq('playtest_id', id).order('id', { ascending: false })) });
}

/** 완료·보관 빌드는 읽기만, 되돌린 빌드는 관리자만(서버 lock_build_for_write와 같다) */
export function canRecord(b: Pick<Build, 'status' | 'first_done_at'>, member: boolean, isAdmin: boolean): boolean {
  return member && b.status !== 'done' && b.status !== 'archived' && (!b.first_done_at || isAdmin);
}

export async function uploadPlaytestImage(playtestId: number, file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) throw new Error('플레이테스트에는 이미지(PNG·JPEG·WebP·GIF)만 붙일 수 있습니다.');
  const { blob, ext, mime } = await prepareUpload(file);
  const path = `playtests/${playtestId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from('attachments').upload(path, blob, { contentType: mime, upsert: false });
  if (error) throw new Error(`업로드 실패: ${error.message}`);
  const name = file.name && file.name !== 'image.png' ? file.name : `스크린샷.${ext}`;
  return imageMarkdown(name, await rpc<string>('register_playtest_attachment', { p_playtest_id: playtestId, p_storage_path: path, p_original_name: name }));
}

/** 한 줄 글과 스크린샷을 합친 본문. 번호 설명이 딸린 스크린샷은 글 뒤에 줄을 바꿔 붙는다 */
export function feedbackBody(text: string, refs: string[]): string {
  return [text.trim(), ...refs].filter(Boolean).join('\n\n');
}
export const feedbackText = stripImageRefs;

/** 직접 적은 항목: 한 줄에 하나 */
export function typedItems(raw: string): { title: string }[] {
  return raw.split('\n').map((s) => s.trim().slice(0, 200)).filter(Boolean).map((title) => ({ title }));
}
