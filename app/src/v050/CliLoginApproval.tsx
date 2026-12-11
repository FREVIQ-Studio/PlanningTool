// v0.5.0 CLI 앱 연동 로그인 승인 (DESIGN-ai-cli 6.2)
// 딥링크 planningtool://cli-login?port&state&code&server를 받으면 승인 창을 띄운다.
// - 앱이 붙은 서버와 CLI가 요청한 서버가 같을 때만 허용 버튼을 연다.
// - 사용자는 터미널과 앱의 페어링 코드가 같은지 확인한 뒤 허용한다.
// - 허용하면 Edge Function(cli-login-link)이 본인 1회용 해시를 만들고, Rust가 127.0.0.1:<port>로만 보낸다.
import { useEffect, useState } from 'react';
import { Button, Dialog } from '../components/ui/index';
import { useToast } from '../components/ui';
import { useAuth } from '../auth/AuthProvider';
import { supabase } from '../lib/supabase';
import { projectUrl } from '../lib/project';
import { deliverCliLogin, listenCliLogin, type CliLoginRequest } from '../lib/native';
import '../components/HtmlPreview.css';

export function appServerHost(): string {
  // 서버 모드 빌드는 서버 주소(lib/project.ts), cloud는 VITE_SUPABASE_URL
  try { return new URL(projectUrl ?? '').host.toLowerCase(); } catch { return ''; }
}

export function cliLoginBlockReason(r: CliLoginRequest, app: { host: string; isAi: boolean; active: boolean }): string | null {
  if (!app.active) return '활성 계정만 승인할 수 있습니다.';
  if (app.isAi) return 'AI 계정은 앱 승인으로 CLI에 로그인할 수 없습니다.';
  if (!app.host || r.server !== app.host) return `CLI가 요청한 서버(${r.server})가 이 앱의 서버(${app.host || '알 수 없음'})와 다릅니다.`;
  return null;
}

export function CliLoginApproval() {
  const [req, setReq] = useState<CliLoginRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const { profile } = useAuth();
  const toast = useToast();
  useEffect(() => listenCliLogin((r) => setReq(r)), []);
  if (!req) return null;
  const block = cliLoginBlockReason(req, {
    host: appServerHost(),
    isAi: !!(profile as { is_ai?: boolean } | null)?.is_ai || profile?.role === 'ai_drafter',
    active: profile?.status === 'active',
  });

  const approve = async () => {
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('cli-login-link', { body: {} });
      if (error || typeof data?.token_hash !== 'string') {
        let msg = error?.message ?? '로그인 링크를 받지 못했습니다.';
        try { const body = await (error as { context?: Response } | null)?.context?.json(); if (body?.message) msg = body.message; } catch { /* */ }
        if (/Failed to send|not found|404/i.test(msg)) msg = 'CLI 로그인 함수(cli-login-link)가 배포되지 않았거나 연결할 수 없습니다.';
        throw new Error(msg);
      }
      const status = await deliverCliLogin(req, data.token_hash);
      if (status !== 200) throw new Error(status === 403 ? '페어링 코드가 맞지 않아 CLI가 거절했습니다.' : `CLI가 응답하지 않았습니다(${status}). 터미널에서 다시 시도하세요.`);
      toast('CLI 로그인을 승인했습니다. 터미널로 돌아가세요.');
      setReq(null);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return <Dialog title="CLI 로그인 승인" onClose={() => setReq(null)} footer={<>
    <Button onClick={() => setReq(null)}>거절</Button>
    <Button variant="primary" disabled={!!block || busy} onClick={approve}>{busy ? '승인 중…' : '허용'}</Button>
  </>}>
    <p>터미널의 <code>pt auth login</code>이 내 계정({profile?.display_name})으로 로그인하려고 합니다.</p>
    <p className="cli-pairing-code" aria-label="페어링 코드">{req.code}</p>
    <p><strong>터미널에 같은 코드가 보일 때만 허용하세요.</strong> 직접 실행하지 않았다면 거절하세요.</p>
    <dl className="cli-login-meta">
      <dt>서버</dt><dd>{req.server}</dd>
      <dt>수신</dt><dd>127.0.0.1:{req.port} (이 컴퓨터)</dd>
    </dl>
    {block && <p className="error" role="alert">{block}</p>}
  </Dialog>;
}
