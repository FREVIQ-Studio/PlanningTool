import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

afterEach(cleanup);
import { renderMarkdown } from '../lib/markdown';
import { changeUnits, markChanges } from './changeMarks';
import { baselineRevId, changeCountText } from './changeHighlight';
import { checkView, descendantIds, docCheckInfo, treeCheck, treeLabel, type DocCheckRow } from '../v053/docChecks';
import { HtmlPreview } from '../components/HtmlPreview';

// 지금 본문을 그린 뒤 예전 본문과 비교한다(MarkdownView와 같은 순서)
function marked(before: string, after: string) {
  const root = document.createElement('div');
  root.innerHTML = renderMarkdown(after);
  const sum = markChanges(root, renderMarkdown(before));
  const cls = (sel: string) => Array.from(root.querySelectorAll(sel)).map((e) => e.textContent?.trim());
  return { root, sum, cls };
}

describe('확인 이후 바뀐 블록 강조', () => {
  it('같은 본문이면 아무것도 칠하지 않는다', () => {
    const src = '# 제목\n\n문단 하나\n\n- 가\n- 나\n';
    const { sum, root } = marked(src, src);
    expect(sum).toEqual({ hunks: 0, added: 0, changed: 0, removed: 0 });
    expect(root.querySelector('.v054-chg, .v054-del')).toBeNull();
  });

  it('바뀐 문단·추가된 제목만 노란 블록이 된다', () => {
    const { sum, cls, root } = marked('# 제목\n\n첫 문단\n\n둘째 문단\n', '# 제목\n\n첫 문단 수정\n\n둘째 문단\n\n## 새 절\n');
    expect(cls('.v054-chg')).toEqual(['첫 문단 수정', '새 절']);
    expect(cls('.v054-chg-mod')).toEqual(['첫 문단 수정']);
    expect(cls('.v054-chg-add')).toEqual(['새 절']);
    expect(root.querySelector('.v054-chg-mod')?.getAttribute('title')).toContain('이전: 첫 문단');
    expect(sum).toMatchObject({ hunks: 2, changed: 1, added: 1, removed: 0 });
  });

  it('표는 행 단위, 목록은 항목 단위로 비교한다', () => {
    const before = '| 키 | 값 |\n| --- | --- |\n| a | 1 |\n| b | 2 |\n\n- 하나\n- 둘\n  - 둘-하위\n';
    const after = '| 키 | 값 |\n| --- | --- |\n| a | 1 |\n| b | 3 |\n\n- 하나\n- 둘\n  - 둘-하위 고침\n';
    const { cls, sum } = marked(before, after);
    expect(cls('tr.v054-chg')[0]).toMatch(/b\s*3/);
    // 상위 항목 "둘"은 하위 글자를 빼고 비교하므로 그대로, 하위 항목만 바뀐다
    expect(cls('li.v054-chg')).toEqual(['둘-하위 고침']);
    expect(sum.hunks).toBe(2);
  });

  it('삭제된 블록 자리에 취소선 표시를 넣고, 표 안에서는 행으로 넣는다', () => {
    const before = '머리\n\n지울 문단\n\n꼬리\n\n| 키 | 값 |\n| --- | --- |\n| a | 1 |\n| x | 9 |\n| b | 2 |\n';
    const after = '머리\n\n꼬리\n\n| 키 | 값 |\n| --- | --- |\n| a | 1 |\n| b | 2 |\n';
    const { root, sum } = marked(before, after);
    const dels = root.querySelectorAll('.v054-del');
    expect(dels).toHaveLength(2);
    expect(dels[0].tagName).toBe('DIV');
    expect(dels[0].querySelector('del')?.textContent).toBe('지울 문단');
    expect(dels[0].nextElementSibling?.textContent).toBe('꼬리');
    expect(dels[1].tagName).toBe('TD');
    expect(dels[1].closest('tr')?.classList.contains('v054-del-row')).toBe(true);
    expect(sum).toMatchObject({ hunks: 2, removed: 2, added: 0, changed: 0 });
    expect(root.querySelectorAll('.v054-hunk')).toHaveLength(2);
  });

  it('끝에서 지운 내용도 표시하고, 표시 글은 textContent로만 넣는다', () => {
    const { root } = marked('a\n\n<img src=x onerror=alert(1)> 끝 문단\n', 'a\n');
    const del = root.querySelector('.v054-del')!;
    expect(del).not.toBeNull();
    expect(del.querySelector('img')).toBeNull();
    expect(root.lastElementChild).toBe(del);
  });

  it('CSV 버튼·삭제 표시는 비교 단위에서 뺀다', () => {
    const root = document.createElement('div');
    root.innerHTML = renderMarkdown('| a |\n| - |\n| 1 |\n\n문단');
    const btn = document.createElement('button');
    btn.className = 'table-csv';
    root.querySelector('table')!.before(btn);
    expect(changeUnits(root).map((e) => e.tagName)).toEqual(['TR', 'TR', 'P']);
  });

  it('요약 글과 기준 리비전 선택', () => {
    expect(changeCountText({ hunks: 3, added: 1, changed: 2, removed: 0 })).toBe('추가 1 · 변경 2');
    const mine = { head_rev_id: 10, published_rev_id: 7, checked_at: '' };
    expect(baselineRevId(mine, 'draft')).toBe(10);
    expect(baselineRevId(mine, 'published')).toBe(7);
    expect(baselineRevId({ ...mine, published_rev_id: null }, 'published')).toBe(10);
    expect(baselineRevId(null, 'draft')).toBeNull();
  });
});

describe('상위 기획서 확인(하위 포함)', () => {
  const docs = [
    { id: 1, parent_id: null, deleted_at: null },
    { id: 2, parent_id: 1, deleted_at: null },
    { id: 3, parent_id: 2, deleted_at: null },
    { id: 4, parent_id: 2, deleted_at: null },
    { id: 5, parent_id: 1, deleted_at: '2026-12-01' },
    { id: 6, parent_id: 5, deleted_at: null },
    { id: 7, parent_id: null, deleted_at: null },
  ];
  const row = (document_id: number, stale = false): DocCheckRow => ({ document_id, user_id: 'me', display_name: '나', checked_at: '', stale });

  it('손자까지 모으고 삭제된 하위는 뺀다', () => {
    expect(descendantIds(docs, 1).sort()).toEqual([2, 3, 4]);
    expect(descendantIds(docs, 2).sort()).toEqual([3, 4]);
    expect(descendantIds(docs, 7)).toEqual([]);
    expect(descendantIds(undefined, 1)).toEqual([]);
  });

  it('전부·일부·없음과 수정됨 표시', () => {
    const map = new Map([[1, [row(1)]], [2, [row(2)]], [3, [row(3)]], [4, [row(4, true)]]]);
    const tree = treeCheck(map, [2, 3, 4], 'me');
    expect(tree).toEqual({ total: 3, checked: 2 });
    expect(treeLabel(tree)).toBe('하위 2/3 확인');
    expect(checkView(docCheckInfo(map, 1, 'me'), tree)).toBe('partial');
    expect(checkView(docCheckInfo(map, 1, 'me'), { total: 3, checked: 3 })).toBe('checked');
    expect(checkView(docCheckInfo(map, 7, 'me'), { total: 3, checked: 1 })).toBe('partial');
    expect(checkView(docCheckInfo(map, 7, 'me'), { total: 3, checked: 0 })).toBe('none');
    expect(checkView(docCheckInfo(map, 4, 'me'), { total: 3, checked: 3 })).toBe('stale');
    expect(checkView(docCheckInfo(map, 3, 'me'))).toBe('checked');
  });
});

describe('HTML 미리보기 창', () => {
  const setup = () => {
    if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = vi.fn();
    if (!HTMLDialogElement.prototype.close) HTMLDialogElement.prototype.close = vi.fn();
  };
  it('헤더에 기획서 제목·파일 이름·안전 보기 배지, 원본 HTML 탭은 글자로만 보인다', () => {
    setup();
    const html = '<p onclick="x()">안녕</p>';
    const { getByText, getByRole, container } = render(<HtmlPreview attId="0f8fad5b-d9cb-469f-a165-70867728950e" name="r.html" html={html} docTitle="타겟층 조사" onClose={() => {}} />);
    const doc = container.ownerDocument;
    expect(getByText('타겟층 조사')).not.toBeNull();
    expect(getByText('r.html')).not.toBeNull();
    expect(getByText('안전 보기')).not.toBeNull();
    fireEvent.click(getByRole('tab', { name: /원본 HTML/, hidden: true }));
    expect(doc.querySelector('iframe')).toBeNull();
    const code = doc.querySelector('.hp-source code')!;
    expect(code.textContent).toBe(html);
    expect(code.querySelector('p')).toBeNull();
    fireEvent.click(getByRole('tab', { name: '미리보기', hidden: true }));
    expect(doc.querySelector('iframe.html-preview-frame')).not.toBeNull();
  });
  it('최대화 토글과 Esc·X로 닫기', () => {
    setup();
    const onClose = vi.fn();
    const { getByLabelText, container } = render(<HtmlPreview attId="0f8fad5b-d9cb-469f-a165-70867728950e" name="r.html" html="<p>x</p>" onClose={onClose} />);
    const dialog = container.ownerDocument.querySelector('dialog.hp-dialog')!;
    fireEvent.click(getByLabelText('최대화'));
    expect(dialog.classList.contains('hp-max')).toBe(true);
    fireEvent.click(getByLabelText('창 크기 되돌리기'));
    expect(dialog.classList.contains('hp-max')).toBe(false);
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(getByLabelText('닫기 (Esc)'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
  it('Esc는 확인 띠가 열려 있으면 띠만 닫는다', () => {
    setup();
    const onClose = vi.fn();
    const { getByLabelText, queryByRole, container } = render(<HtmlPreview attId="0f8fad5b-d9cb-469f-a165-70867728950e" name="r.html" html="<p>x</p>" onClose={onClose} />);
    fireEvent.click(getByLabelText('외부 브라우저로 열기'));
    expect(queryByRole('alertdialog', { hidden: true })).not.toBeNull();
    fireEvent(container.ownerDocument.querySelector('dialog')!, new Event('cancel', { cancelable: true }));
    expect(queryByRole('alertdialog', { hidden: true })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('화면 배율', () => {
  it('단계·범위·단축키', async () => {
    const { stepZoom, clampZoom, zoomKey, wheelStepper, loadZoom } = await import('./zoom');
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(2, 1)).toBe(2);
    expect(stepZoom(0.5, -1)).toBe(0.5);
    expect(stepZoom(1.05, 1)).toBe(1.1);
    expect(clampZoom(5)).toBe(2);
    expect(clampZoom(Number.NaN)).toBe(1);
    const k = (key: string, extra: Partial<KeyboardEvent> = {}) => zoomKey({ key, code: '', ctrlKey: true, metaKey: false, altKey: false, ...extra });
    expect(k('=')).toBe('in');
    expect(k('+')).toBe('in');
    expect(k('-')).toBe('out');
    expect(k('0')).toBe('reset');
    expect(k('s')).toBeNull();
    expect(k('=', { ctrlKey: false })).toBeNull();
    expect(k('=', { altKey: true })).toBeNull();
    const step = wheelStepper(40);
    expect(step(-100, 0, 0)).toBe(1);
    expect(step(10, 0, 10)).toBe(0);
    expect(step(35, 0, 20)).toBe(-1);
    expect(step(1, 1, 2000)).toBe(-1);
    expect(loadZoom({ getItem: () => '1.25' })).toBe(1.25);
    expect(loadZoom({ getItem: () => '9' })).toBe(2);
    expect(loadZoom({ getItem: () => null })).toBe(1);
  });

  it('앱 Ctrl+휠은 배율을 바꾸고 기억하며, 캔버스·미리보기 창 안에서는 건드리지 않는다', async () => {
    const { startAppZoom } = await import('./zoom');
    localStorage.removeItem('app-zoom');
    startAppZoom();
    const wheel = (target: EventTarget, deltaY: number) => {
      const e = new WheelEvent('wheel', { deltaY, ctrlKey: true, bubbles: true, cancelable: true });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(wheel(document.body, -100)).toBe(true);
    expect(localStorage.getItem('app-zoom')).toBe('1.1');
    expect(document.documentElement.style.getPropertyValue('zoom')).toBe('1.1');
    const canvas = document.createElement('div');
    canvas.className = 'excalidraw';
    document.body.append(canvas);
    expect(wheel(canvas, -100)).toBe(false);
    canvas.remove();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '0', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(localStorage.getItem('app-zoom')).toBe('1');
    expect(document.documentElement.style.getPropertyValue('zoom')).toBe('');
  });
});

describe('HTML 미리보기 배율', () => {
  it('창 안 Ctrl+휠·Ctrl+0은 미리보기 배율만 바꾸고 Ctrl을 누르는 동안 iframe 위에 받개를 덮는다', async () => {
    if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = vi.fn();
    if (!HTMLDialogElement.prototype.close) HTMLDialogElement.prototype.close = vi.fn();
    const { startAppZoom } = await import('./zoom');
    startAppZoom();
    localStorage.setItem('app-zoom', '1');
    const { getByLabelText, container } = render(<HtmlPreview attId="0f8fad5b-d9cb-469f-a165-70867728950e" name="r.html" html="<p>x</p>" onClose={() => {}} />);
    const doc = container.ownerDocument;
    const dialog = doc.querySelector('dialog.hp-dialog')!;
    const body = doc.querySelector<HTMLElement>('.hp-body')!;
    fireEvent.keyDown(window, { key: 'Control', ctrlKey: true });
    expect(doc.querySelector('.hp-zoom-catch')).not.toBeNull();
    const e = new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true });
    act(() => { doc.querySelector('.hp-zoom-catch')!.dispatchEvent(e); });
    expect(e.defaultPrevented).toBe(true);
    expect(getByLabelText(/배율 110%/)).not.toBeNull();
    expect(body.style.getPropertyValue('--hp-zoom')).toBe('1.1');
    expect(localStorage.getItem('app-zoom')).toBe('1');
    fireEvent.keyUp(window, { key: 'Control' });
    expect(doc.querySelector('.hp-zoom-catch')).toBeNull();
    fireEvent.keyDown(dialog, { key: '0', ctrlKey: true });
    expect(getByLabelText(/배율 100%/)).not.toBeNull();
    expect(localStorage.getItem('app-zoom')).toBe('1');
  });
});
