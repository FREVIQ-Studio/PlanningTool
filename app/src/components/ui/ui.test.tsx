import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccentCard, Avatar, Badge, Button, Card, Chip, DataTable, Dialog, Drawer, EmptyState, IconButton, Menu, PillTabs, ProgressBar, Segmented, StatNumber, ThemeToggle, ToastSurface, Tooltip } from './index';

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
  }
  localStorage.clear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('공통 UI', () => {
  it('카드', () => {
    render(<Card><h2>빌드</h2></Card>);
    expect(screen.getByRole('heading', { name: '빌드' })).toBeTruthy();
  });
  it('강조 카드', () => {
    render(<AccentCard><h2>현재 빌드</h2></AccentCard>);
    expect(screen.getByRole('heading', { name: '현재 빌드' }).closest('section')?.className).toContain('ui-accent-card');
  });
  it('버튼', () => {
    const press = vi.fn();
    render(<Button variant="primary" onClick={press}>저장</Button>);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(press).toHaveBeenCalledOnce();
  });
  it('아이콘 버튼 접근성 이름', () => {
    render(<IconButton label="검색"><svg /></IconButton>);
    expect(screen.getByRole('button', { name: '검색' })).toBeTruthy();
  });
  it('탭 영역과 링크', () => {
    render(<PillTabs label="이동"><a href="/docs">기획서</a></PillTabs>);
    expect(screen.getByRole('navigation', { name: '이동' }).contains(screen.getByRole('link', { name: '기획서' }))).toBe(true);
  });
  it('세그먼트 값과 변경', () => {
    const change = vi.fn();
    render(<Segmented label="보기" options={[{ value: 'doc', label: '문서' }, { value: 'build', label: '빌드' }]} value="doc" onChange={change} />);
    expect(screen.getByRole('button', { name: '문서' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '빌드' }));
    expect(change).toHaveBeenCalledWith('build');
  });
  it('배지', () => {
    render(<Badge tone="warn">초안</Badge>);
    expect(screen.getByText('초안').className).toContain('ui-tone-warn');
  });
  it('칩', () => {
    render(<Chip>개발</Chip>);
    expect(screen.getByText('개발').className).toContain('ui-chip');
  });
  it('아바타 이니셜', () => {
    render(<Avatar name="김기획" />);
    expect(screen.getByText('김').getAttribute('aria-hidden')).toBe('true');
  });
  it('접근성 이름이 있는 진행률', () => {
    render(<ProgressBar label="반영 진행률" value={3} max={8} />);
    expect((screen.getByRole('progressbar', { name: '반영 진행률' }) as HTMLProgressElement).value).toBe(3);
  });
  it('통계 숫자', () => {
    render(<StatNumber>45</StatNumber>);
    expect(screen.getByText('45').tagName).toBe('STRONG');
  });
  it('열 헤더와 데이터', () => {
    render(<DataTable columns={['제목']} caption="항목"><tr><td>조사</td></tr></DataTable>);
    expect(screen.getByRole('table', { name: '항목' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: '제목' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: '조사' })).toBeTruthy();
  });
  it('빈 상태', () => {
    render(<EmptyState>예정된 빌드가 없습니다.</EmptyState>);
    expect(screen.getByText('예정된 빌드가 없습니다.')).toBeTruthy();
  });
  it('대화상자 제목과 닫기', () => {
    const close = vi.fn();
    render(<Dialog title="새 기획서" onClose={close}>제목을 입력하세요.</Dialog>);
    expect(screen.getByRole('dialog', { name: '새 기획서' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(close).toHaveBeenCalledOnce();
  });
  it('드로어 제목과 본문', () => {
    render(<Drawer title="세부 정보" onClose={() => {}}>필드</Drawer>);
    expect(screen.getByRole('dialog', { name: '세부 정보' }).className).toContain('ui-drawer');
    expect(screen.getByText('필드')).toBeTruthy();
  });
  it('메뉴 닫기', () => {
    render(<Menu label="사용자 메뉴"><Button>내 정보</Button></Menu>);
    fireEvent.click(screen.getByLabelText('사용자 메뉴'));
    expect(screen.getByRole('button', { name: '내 정보' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '내 정보' }));
    expect(screen.getByLabelText('사용자 메뉴').closest('details')?.open).toBe(false);
  });
  it('테마 토글과 저장', () => {
    render(<ThemeToggle />);
    fireEvent.click(screen.getByRole('button', { name: '어두운 테마' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('ui-theme')).toBe('dark');
  });
  it('도움말의 제목이 표시된다', () => {
    render(<Tooltip text="확정 버전입니다">v2</Tooltip>);
    expect(screen.getByTitle('확정 버전입니다').textContent).toBe('v2');
  });
  it('실패 토스트는 알림 역할', () => {
    render(<ToastSurface kind="err">저장 실패</ToastSurface>);
    expect(screen.getByRole('alert').textContent).toBe('저장 실패');
  });
});
