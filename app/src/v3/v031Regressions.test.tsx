// v0.3.1 회귀 테스트: 빈 버튼, 본인 직군·본인 담당자 누락
import baseCss from '../styles/base.css?raw';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProfileDiscipline } from '../lib/types';

const auth = vi.hoisted(() => ({ discipline: 'planning' as string, canEdit: true }));
vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({
    profile: { id: 'me', display_name: '나', role: auth.canEdit ? 'editor' : 'viewer', discipline: auth.discipline },
    canEdit: auth.canEdit, canParticipate: true, isAdmin: false,
  }),
}));
vi.mock('../lib/queries', () => ({
  useBuilds: () => ({ data: [{ id: 1, name: '0.1.0', title: '알파', status: 'active' }] }),
  useAllItems: () => ({ data: [] }),
}));
vi.mock('../lib/queries/laneB', async (orig) => ({
  ...(await orig<typeof import('../lib/queries/laneB')>()),
  useMembers: () => ({ data: [
    { id: 'me', display_name: '나', role: 'editor', discipline: auth.discipline, status: 'active', is_ai: false },
    { id: 'u2', display_name: '동료', role: 'editor', discipline: 'dev', status: 'active', is_ai: false },
    { id: 'ai', display_name: 'AI', role: 'ai_drafter', discipline: null, status: 'active', is_ai: true },
  ] }),
  useInvalidateLaneB: () => vi.fn(),
}));
vi.mock('../components/ui', async (orig) => ({ ...(await orig<typeof import('../components/ui')>()), useRun: () => vi.fn() }));

import { IssueCreateDialog } from '../issues/IssueCreateDialog';
import { DISCIPLINE, PROFILE_DISCIPLINE } from '../lib/format';
import { disciplineChoices } from './disciplines';

// 이름 없이 보이는 버튼: hidden이 아니고, 글자·aria-label·title·이름 있는 아이콘이 모두 없다
function namelessButtons(root: HTMLElement) {
  return [...root.querySelectorAll('button')].filter((b) => !b.closest('[hidden]')
    && !b.textContent?.trim() && !b.getAttribute('aria-label') && !b.getAttribute('aria-labelledby') && !b.getAttribute('title'));
}

afterEach(cleanup);
const fieldSelect = (label: string) => screen.getByText(label, { selector: 'label.field > span' }).parentElement!.querySelector('select')!;
const optionTexts = (el: HTMLElement) => [...el.querySelectorAll('option')].map((o) => o.textContent);

describe('빈 버튼', () => {
  it('base.css가 hidden 속성을 버튼 display 규칙보다 앞세운다', () => {
    const style = document.createElement('style');
    style.textContent = baseCss;
    document.head.appendChild(style);
    const b = document.createElement('button');
    b.hidden = true;
    document.body.appendChild(b);
    expect(getComputedStyle(b).display).toBe('none');
    b.remove(); style.remove();
  });

  it('새 이슈 창에 이름 없이 보이는 버튼이 없다', () => {
    const { baseElement } = render(<MemoryRouter><IssueCreateDialog onClose={() => {}} /></MemoryRouter>);
    expect(namelessButtons(baseElement)).toEqual([]);
  });

  it('소스에 이름 없는 self-closing 버튼이 없다(hidden 제출 버튼 제외)', () => {
    const sources = import.meta.glob(['../**/*.tsx', '!../**/*.test.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    const bad = Object.entries(sources).flatMap(([f, src]) => [...src.matchAll(/<(button|Button)\b([^<>]*?)\/>/g)]
      .filter((m) => !/\bhidden\b|aria-label|\blabel=|\btitle=|\{\.\.\.props\}/.test(m[2])).map((m) => `${f}: ${m[0]}`));
    expect(bad).toEqual([]);
  });
});

describe('본인 직군과 본인 담당자', () => {
  it('기획서·이슈 직군 목록에 모든 사람 직군이 들어 있다', () => {
    for (const d of Object.keys(PROFILE_DISCIPLINE)) {
      expect(Object.keys(DISCIPLINE)).toContain(d);
      expect(disciplineChoices().map(([k]) => k)).toContain(d);
    }
  });

  for (const d of ['planning', 'dev', 'art3d'] as ProfileDiscipline[]) {
    it(`${d} 소속이 새 이슈를 만들 때 자기 직군과 자기 자신을 고를 수 있다`, () => {
      auth.discipline = d; auth.canEdit = true;
      render(<MemoryRouter><IssueCreateDialog onClose={() => {}} /></MemoryRouter>);
      expect(optionTexts(fieldSelect('직군'))).toContain(PROFILE_DISCIPLINE[d]);
      const assignees = optionTexts(fieldSelect('담당자'));
      expect(assignees).toContain('나');
      expect(assignees).toContain('동료');
      expect(assignees).not.toContain('AI');
    });
  }
});
