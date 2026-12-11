// v0.5.0: CLI 로그인 딥링크·승인 조건, HTML 미리보기 격리, HTML 업로드 준비, AI 능력 차이
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { parseCliLogin } from '../lib/native';
import { cliLoginBlockReason } from './CliLoginApproval';
import { HtmlPreview, HTML_PREVIEW_META, sandboxFor, srcdocFor } from '../components/HtmlPreview';
import { attachMime, prepareUpload } from '../lib/image';
import { allowAll, capDiff, capRows, AI_CAPS } from './AiCapsDialog';

const STATE = 'A'.repeat(43);
const link = (q: Record<string, string>) => `planningtool://cli-login?${new URLSearchParams(q)}`;

describe('CLI 로그인 딥링크', () => {
  it('올바른 링크를 읽는다', () => {
    expect(parseCliLogin(link({ port: '50123', state: STATE, code: 'ABCD-1234', server: 'Abc.supabase.co' })))
      .toEqual({ port: 50123, state: STATE, code: 'ABCD-1234', server: 'abc.supabase.co' });
  });
  it.each([
    ['낮은 포트', { port: '80', state: STATE, code: 'ABCD-1234', server: 'a.supabase.co' }],
    ['짧은 state', { port: '50123', state: 'abc', code: 'ABCD-1234', server: 'a.supabase.co' }],
    ['코드 형식', { port: '50123', state: STATE, code: 'abcd-1234', server: 'a.supabase.co' }],
    ['서버 형식', { port: '50123', state: STATE, code: 'ABCD-1234', server: 'a.supabase.co/../x' }],
  ])('거부: %s', (_n, q) => expect(parseCliLogin(link(q as Record<string, string>))).toBeNull());
  it('다른 딥링크는 CLI 로그인이 아니다', () => {
    expect(parseCliLogin('planningtool://open/DOC-1')).toBeNull();
    expect(parseCliLogin('https://cli-login?port=50123')).toBeNull();
  });
  it('서버가 다르거나 AI·비활성 계정이면 허용 버튼을 막는다', () => {
    const r = { port: 50123, state: STATE, code: 'ABCD-1234', server: 'a.supabase.co' };
    expect(cliLoginBlockReason(r, { host: 'a.supabase.co', isAi: false, active: true })).toBeNull();
    expect(cliLoginBlockReason(r, { host: 'b.supabase.co', isAi: false, active: true })).toMatch(/다릅니다/);
    expect(cliLoginBlockReason(r, { host: 'a.supabase.co', isAi: true, active: true })).toMatch(/AI/);
    expect(cliLoginBlockReason(r, { host: 'a.supabase.co', isAi: false, active: false })).toMatch(/활성/);
  });
});

describe('HTML 미리보기 격리', () => {
  it('sandbox에는 allow-same-origin을 절대 넣지 않는다', () => {
    expect(sandboxFor(false)).toBe('');
    expect(sandboxFor(true)).toBe('allow-scripts');
    expect(sandboxFor(true)).not.toMatch(/same-origin|popups|forms|top-navigation/);
  });
  it('브라우저 실행 미리보기는 스크립트·네트워크를 막는 CSP를 앞에 붙인다', () => {
    const doc = srcdocFor('<script>alert(1)</script>');
    expect(doc.startsWith(HTML_PREVIEW_META)).toBe(true);
    expect(HTML_PREVIEW_META).toContain("script-src 'none'");
    expect(HTML_PREVIEW_META).toContain("connect-src 'none'");
    expect(HTML_PREVIEW_META).toContain("default-src 'none'");
  });
  it('렌더된 iframe은 sandbox=""이고 스크립트 실행 버튼이 없다(데스크톱 아님)', () => {
    if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = vi.fn();
    if (!HTMLDialogElement.prototype.close) HTMLDialogElement.prototype.close = vi.fn();
    const { container, queryByText, queryByLabelText } = render(<HtmlPreview attId="0f8fad5b-d9cb-469f-a165-70867728950e" name="r.html" html="<p>안녕</p>" onClose={() => {}} />);
    const frame = container.ownerDocument.querySelector('iframe.html-preview-frame')!;
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain('<p>안녕</p>');
    expect(queryByLabelText('스크립트 실행')).toBeNull();
    expect(queryByLabelText('다운로드')).not.toBeNull();
    expect(queryByLabelText('외부 브라우저로 열기')).not.toBeNull();
    expect(queryByText('안전 보기')).not.toBeNull();
  });
});

describe('HTML 업로드 준비', () => {
  it('형식이 비어도 확장자로 text/html을 정하고 그대로 올린다', async () => {
    const f = new File(['<p>x</p>'], 'a.htm', { type: '' });
    expect(attachMime(f)).toBe('text/html');
    const r = await prepareUpload(f);
    expect(r).toMatchObject({ ext: 'htm', mime: 'text/html' });
    expect(r.blob.type).toBe('text/html');
  });
  it('10MB를 넘는 HTML은 거부한다', async () => {
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.html', { type: 'text/html' });
    await expect(prepareUpload(big)).rejects.toThrow(/10MB/);
  });
  it('다른 형식은 거부한다', async () => {
    await expect(prepareUpload(new File(['x'], 'a.exe', { type: 'application/x-msdownload' }))).rejects.toThrow(/HTML/);
  });
});

describe('AI 능력', () => {
  it('바뀐 것만 허용·회수로 보낸다', () => {
    expect(capDiff(['doc.write', 'comment'], ['comment', 'issue.write'])).toEqual({ grant: ['issue.write'], revoke: ['doc.write'] });
  });
  it('서버 능력 목록 23개(chat.* 셋 포함)의 이름표가 있다', () => {
    expect(new Set(AI_CAPS.map((c) => c.key)).size).toBe(23);
    expect(AI_CAPS.filter((c) => c.key.startsWith('chat.')).map((c) => c.key)).toEqual(['chat.write', 'chat.manage', 'chat.admin']);
  });
  it('화면이 모르는 능력은 회수하지 않는다(메신저 설계 17.2 M-1)', () => {
    const known = AI_CAPS.map((c) => c.key).filter((k) => k !== 'chat.write');   // 이전 앱: chat.write를 모른다
    expect(capDiff(['comment', 'chat.write'], [], known)).toEqual({ grant: [], revoke: ['comment'] });
  });
  it('서버 목록 순서로 보이고 이름표 없는 능력은 키로', () => {
    const rows = capRows(['doc.write', 'chat.write', 'future.cap']);
    expect(rows.map((r) => r.key)).toEqual(['doc.write', 'chat.write', 'future.cap']);
    expect(rows[2]).toMatchObject({ label: 'future.cap', group: '기타' });
    expect(capRows(undefined)).toBe(AI_CAPS);
  });
  it('모두 허용은 chat.manage·chat.admin을 켜지 않고, 이미 켠 것은 남긴다', () => {
    const all = allowAll(AI_CAPS, ['chat.manage']);
    expect(all).toContain('chat.write');
    expect(all).toContain('chat.manage');
    expect(all).not.toContain('chat.admin');
    expect(allowAll(AI_CAPS, [])).not.toContain('chat.manage');
  });
});
