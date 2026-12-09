import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { supabase } from '../lib/supabase';
import { rpc } from '../lib/api';
import { useAuth } from '../auth/AuthProvider';
import { PASSWORD_MIN, PROFILE_DISCIPLINE } from '../lib/format';
import logo from '../assets/logo.svg';
import { Button, Card } from '../components/ui/index';

function authMessage(msg: string): string {
  if (/Invalid login credentials/i.test(msg)) return '이메일 또는 비밀번호가 맞지 않습니다.';
  if (/Email not confirmed/i.test(msg)) return '이메일 확인이 필요한 설정입니다. 관리자에게 문의하세요 (Supabase 이메일 확인 설정).';
  if (/User already registered/i.test(msg)) return '이미 가입된 이메일입니다.';
  if (/Password should be/i.test(msg)) return `비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다.`;
  if (/PT403|가입 코드/i.test(msg)) return '가입 코드가 맞지 않습니다. 관리자에게 받은 코드를 입력하세요.';
  if (/Database error saving new user/i.test(msg)) return '가입 코드가 맞지 않거나 가입이 거부되었습니다.';
  if (/rate limit/i.test(msg)) return '요청이 너무 많습니다. 잠시 후 다시 시도하세요.';
  if (/fetch/i.test(msg)) return '서버에 연결할 수 없습니다.';
  return msg;
}

function AuthCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="center-page a-auth">
      <Card className="a-auth-card">
        <div className="a-auth-brand"><img src={logo} alt="Folio" /></div>
        <div className="a-auth-fields"><h1>{title}</h1>{children}</div>
      </Card>
    </div>
  );
}

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr('');
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password: pw });
    setBusy(false);
    if (error) setErr(authMessage(error.message));
  };
  return (
    <AuthCard title="로그인">
      <form onSubmit={submit}>
        <label className="field"><span>이메일</span><input type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        <label className="field"><span>비밀번호</span><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} required /></label>
        {err && <div className="error-box">{err}</div>}
        <Button type="submit" variant="primary" className="block" disabled={busy}>{busy ? '로그인 중…' : '로그인'}</Button>
      </form>
      <p className="muted small">비밀번호를 잊었으면 관리자에게 재설정을 요청하세요.</p>
      <p className="small">처음이세요? <Link to="/signup">가입하기</Link></p>
    </AuthCard>
  );
}

export function SignupPage() {
  const nav = useNavigate();
  const [f, setF] = useState({ email: '', pw: '', pw2: '', name: '', discipline: 'planning', code: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (f.pw.length < PASSWORD_MIN) return setErr(`비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다.`);
    if (f.pw !== f.pw2) return setErr('비밀번호 확인이 다릅니다.');
    setBusy(true); setErr('');
    const { data, error } = await supabase.auth.signUp({
      email: f.email.trim(), password: f.pw,
      options: { data: { display_name: f.name.trim(), discipline: f.discipline, signup_code: f.code.trim() } },
    });
    setBusy(false);
    if (error) return setErr(authMessage(error.message));
    if (!data.session) {
      setErr('가입은 접수되었지만 바로 로그인할 수 없습니다. 관리자에게 승인을 요청한 뒤 로그인하세요.');
      setTimeout(() => nav('/login'), 2500);
    }
  };
  return (
    <AuthCard title="가입">
      <form onSubmit={submit}>
        <label className="field"><span>이메일</span><input type="email" autoFocus value={f.email} onChange={set('email')} required /></label>
        <label className="field"><span>표시 이름</span><input value={f.name} onChange={set('name')} required maxLength={40} /></label>
        <label className="field"><span>직군</span>
          <select value={f.discipline} onChange={set('discipline')}>
            {Object.entries(PROFILE_DISCIPLINE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="field"><span>비밀번호 ({PASSWORD_MIN}자 이상)</span><input type="password" value={f.pw} onChange={set('pw')} required /></label>
        <label className="field"><span>비밀번호 확인</span><input type="password" value={f.pw2} onChange={set('pw2')} required /></label>
        {/* 가입 코드가 설정되지 않은 새 프로젝트(첫 관리자 가입)에서는 비워 둔다. 설정돼 있으면 서버가 검사한다 (DESIGN-v2 B7) */}
        <label className="field"><span>가입 코드</span><input name="signup_code" value={f.code} onChange={set('code')} placeholder="관리자에게 받은 팀 가입 코드 (첫 관리자는 비워 둠)" /></label>
        {err && <div className="error-box">{err}</div>}
        <Button type="submit" variant="primary" className="block" disabled={busy}>{busy ? '가입 중…' : '가입 신청'}</Button>
      </form>
      <p className="muted small">가입 후 관리자가 승인해야 사용할 수 있습니다.</p>
      <p className="small"><Link to="/login">로그인으로</Link></p>
    </AuthCard>
  );
}

export function PendingPage() {
  const { profile, signOut, refreshProfile } = useAuth();
  return (
    <AuthCard title="승인 대기 중">
      <p>{profile?.display_name}님, 가입 신청이 접수되었습니다. 관리자가 승인하면 사용할 수 있습니다.</p>
      <p className="muted small">관리자에게 가입했다고 알려 주세요. 승인 뒤 [다시 확인]을 누르세요.</p>
      <div className="row gap"><button className="primary" onClick={refreshProfile}>다시 확인</button><button onClick={signOut}>로그아웃</button></div>
    </AuthCard>
  );
}

export function DisabledPage() {
  const { signOut } = useAuth();
  return (
    <AuthCard title="비활성화된 계정">
      <p>이 계정은 비활성화되었습니다. 필요하면 관리자에게 문의하세요.</p>
      <button onClick={signOut}>로그아웃</button>
    </AuthCard>
  );
}

export function ChangePasswordPage({ forced }: { forced?: boolean }) {
  const { refreshProfile, signOut } = useAuth();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pw.length < PASSWORD_MIN) return setErr(`비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다.`);
    if (pw !== pw2) return setErr('비밀번호 확인이 다릅니다.');
    setBusy(true); setErr('');
    const { error } = await supabase.auth.updateUser({ password: pw });
    if (error) { setBusy(false); return setErr(authMessage(error.message)); }
    // 서버가 비밀번호가 실제로 바뀌었는지 확인한 뒤 교체 완료를 기록한다 (DESIGN-v2 B4)
    try { await rpc('clear_must_change_password'); } catch (e) { setBusy(false); return setErr((e as Error).message); }
    setBusy(false);
    await refreshProfile();
  };
  return (
    <AuthCard title="비밀번호 변경">
      {forced && <p>관리자가 비밀번호를 재설정했습니다. 새 비밀번호를 정하세요.</p>}
      <form onSubmit={submit}>
        <label className="field"><span>새 비밀번호 ({PASSWORD_MIN}자 이상)</span><input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} /></label>
        <label className="field"><span>새 비밀번호 확인</span><input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
        {err && <div className="error-box">{err}</div>}
        <Button type="submit" variant="primary" className="block" disabled={busy}>변경</Button>
      </form>
      {forced && <p className="small"><button className="link" onClick={signOut}>로그아웃</button></p>}
    </AuthCard>
  );
}
