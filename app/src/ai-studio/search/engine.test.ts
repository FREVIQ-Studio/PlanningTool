import { describe, expect, it, vi } from 'vitest';
import { manifest, targets, split, rank, refresh, verify, type Reader, type Doc, type Pin } from './engine';
const doc: Doc = { id: 1, deleted_at: null, latest_published_rev_id: 12, latest_version_no: 2 };
const pin: Pin = {
  document_id: 1,
  pinned_revision_id: 11,
  pinned_version_no: 1,
  build_id: 7,
  status: 'done',
};
const latest = targets([doc], [], 0);
const pinned = targets([doc], [pin], 7);
const r = { id: 11, document_id: 1, version_no: 1, title: '상점', content: '판매 조건\n\n가격은 10골드' };
const read = vi.fn(async () => [
  r,
  { ...r, id: 12, version_no: 2, content: '가격은 20골드' },
]) as unknown as Reader;
describe('확정본 색인', () => {
  it('빌드와 최신 버전의 문단을 분리하고 변경되지 않은 본문은 다시 조회하지 않는다', async () => {
    const index = await refresh(read, [latest, pinned], new Map());
    expect(rank(index, latest, '가격')[0].text).toBe('가격은 20골드');
    expect(rank(index, pinned, '가격')[0]).toMatchObject({
      text: '가격은 10골드',
      blockId: 'p2',
      revision: '1',
    });
    const next = await refresh(read, [pinned], index);
    expect(next.has(12)).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    expect((await refresh(read, [[]], next)).size).toBe(0);
  });
  it('폐기, 삭제, 이관, 권한 밖 문서, 초안과 잘못 연결된 버전을 거부한다', () => {
    for (const status of ['dropped', 'carried_over'] as const)
      expect(targets([doc], [{ ...pin, status }], 7)).toEqual([]);
    expect(targets([], [pin], 7)).toEqual([]);
    expect(targets([{ ...doc, deleted_at: 'today' }], [pin], 7)).toEqual([]);
    expect(targets([doc], [pin], 8)).toEqual([]);
    expect(split(pinned[0], { ...r, version_no: null })).toEqual([]);
    expect(split(pinned[0], { ...r, document_id: 2 })).toEqual([]);
    expect(split(pinned[0], { ...r, version_no: 2 })).toEqual([]);
  });
  it('캔버스에서 삭제된 요소와 파일을 제외한다', () => {
    const content = JSON.stringify({
      elements: [{ text: '삭제', isDeleted: true }, { text: '유지' }],
      files: { abc: '비공개' },
    });
    expect(split({ ...pinned[0], canvas: true }, { ...r, content }).map((x) => x.text)).toEqual(['유지']);
  });
  it('코사인 유사도와 키워드 대체를 구분한다', () => {
    const index = new Map([[11, split(pinned[0], r).map((p) => ({ ...p, vector: [1, 0] }))]]);
    expect(rank(index, pinned, '비용')).toEqual([]);
    expect(rank(index, pinned, '비용', [1, 0])).toHaveLength(2);
  });
  it('잘못된 출처 또는 원문에 없는 인용이 하나라도 있으면 미정 처리한다', () => {
    const hits = rank(new Map([[11, split(pinned[0], r)]]), pinned, '골드');
    const source = { docId: '1', revision: '1', blockId: 'p2', quote: '가격은 10골드' };
    const check = (change: object) =>
      verify(JSON.stringify({ answer: '10골드', sources: [source, { ...source, ...change }] }), hits);
    expect(check({})?.answer).toBe('10골드');
    for (const invalid of [{ docId: '2' }, { revision: '2' }, { blockId: 'p1' }, { quote: '가격은 20골드' }])
      expect(check(invalid)).toBeUndefined();
    expect(verify('분석 실패', hits)).toBeUndefined();
  });
});
it('확정본이 없는 문서는 현재 리비전 선택이 필요하고 버전 변경과 빌드 혼합을 차단한다', async () => {
  const draft = { ...r, rev_no: 3, version_no: null };
  const row = {
    ...doc,
    head_rev_id: 11,
    head_rev_no: 3,
    latest_published_rev_id: null,
    latest_version_no: null,
  };
  const reader = (async (table: string) => (table === 'v_documents' ? [row] : [draft])) as Reader;
  expect(await manifest(reader, [0], { id: 1, current: false })).toEqual([[]]);
  const choice = { id: 1, current: true, expected: 11 };
  const groups = await manifest(reader, [0], choice);
  const index = await refresh(reader, groups, new Map());
  expect(index.get(11)?.[1]).toMatchObject({ revision: 'r3', blockId: 'p2' });
  await expect(manifest(reader, [7], choice)).rejects.toThrow();
  await expect(manifest(reader, [0], { ...choice, expected: 10 })).rejects.toThrow();
  draft.rev_no++;
  await expect(manifest(reader, [0], choice)).rejects.toThrow();
});
