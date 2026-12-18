import { describe, expect, it, vi } from 'vitest';
import { classifyDroppedFile, importDroppedFiles, titleFromFileName } from './docDrop';

describe('docDrop', () => {
  it('파일 형식을 텍스트·첨부·미지원으로 분류한다', () => {
    expect(classifyDroppedFile({ name: '전투.md', type: '' })).toBe('text');
    expect(classifyDroppedFile({ name: 'memo.txt', type: 'text/plain' })).toBe('text');
    expect(classifyDroppedFile({ name: 'shot.png', type: 'image/png' })).toBe('attachment');
    expect(classifyDroppedFile({ name: 'spec.pdf', type: 'application/pdf' })).toBe('attachment');
    expect(classifyDroppedFile({ name: 'mockup.htm', type: '' })).toBe('attachment');
    expect(classifyDroppedFile({ name: 'archive.zip', type: 'application/zip' })).toBe('unsupported');
  });

  it('파일명에서 확장자를 떼고 기획서 제목을 만든다', () => {
    expect(titleFromFileName('전투 시스템.md')).toBe('전투 시스템');
    expect(titleFromFileName('C:\\docs\\보스_패턴.pdf')).toBe('보스_패턴');
    expect(titleFromFileName('  다중   공백.txt ')).toBe('다중 공백');
    expect(titleFromFileName('.md')).toBe('.md');
  });

  it('마크다운 파일을 지정한 상위 폴더 아래 새 기획서로 추가한다', async () => {
    const rpcCall = vi.fn(async () => 42) as unknown as typeof import('./api').rpc;
    const file = new File(['# 제목\n본문'], '전투_설계.md', { type: 'text/markdown' });
    const res = await importDroppedFiles([file], 10, 'planning', { rpcCall });
    expect(res).toEqual({ addedIds: [42], failed: [] });
    expect(rpcCall).toHaveBeenCalledWith('create_document', {
      p_parent_id: 10,
      p_discipline: 'planning',
      p_title: '전투_설계',
      p_content: '# 제목\n본문',
    });
  });

  it('이미지·PDF 파일은 검증 후 기획서를 만들고 첨부를 올려 본문에 연결한다', async () => {
    const calls: [string, unknown][] = [];
    const rpcCall = vi.fn(async (name: string, args?: unknown) => {
      calls.push([name, args]);
      if (name === 'create_document') return 77;
      if (name === 'register_attachment') return '11111111-1111-4111-8111-111111111111';
      return { rev_no: 2 };
    }) as unknown as typeof import('./api').rpc;
    const prepare = vi.fn(async () => ({ blob: new Blob(['x']), ext: 'pdf', mime: 'application/pdf' }));
    const uploadBlob = vi.fn(async () => {});
    const file = new File(['%PDF'], '리포트.pdf', { type: 'application/pdf' });

    const res = await importDroppedFiles([file], 5, 'common', {
      rpcCall,
      prepare,
      uploadBlob,
      uuid: () => '11111111-1111-4111-8111-111111111111',
    });

    expect(res).toEqual({ addedIds: [77], failed: [] });
    expect(uploadBlob).toHaveBeenCalledWith('docs/77/11111111-1111-4111-8111-111111111111.pdf', expect.any(Blob), 'application/pdf');
    expect(calls[0]).toEqual(['create_document', { p_parent_id: 5, p_discipline: 'common', p_title: '리포트', p_content: '' }]);
    expect(calls[1]).toEqual(['register_attachment', {
      p_document_id: 77,
      p_storage_path: 'docs/77/11111111-1111-4111-8111-111111111111.pdf',
      p_original_name: '리포트.pdf',
    }]);
    expect(calls[2]).toEqual(['save_document', {
      p_id: 77,
      p_base_rev_no: 1,
      p_title: '리포트',
      p_content: '# 리포트\n\n[리포트.pdf](att:11111111-1111-4111-8111-111111111111)\n',
      p_change_note: '파일 드래그 앤 드롭 추가',
    }]);
  });

  it('미지원 파일과 저장 공간 제한 시 빈 문서를 만들지 않고 실패로 돌려준다', async () => {
    const rpcCall = vi.fn() as unknown as typeof import('./api').rpc;
    const bad = new File(['bin'], 'game.exe', { type: 'application/octet-stream' });
    const img = new File(['img'], 'a.png', { type: 'image/png' });
    const res = await importDroppedFiles([bad, img], 10, 'common', { rpcCall, storageBlocked: true });
    expect(res.addedIds).toEqual([]);
    expect(res.failed).toHaveLength(2);
    expect(rpcCall).not.toHaveBeenCalled();
  });
});
