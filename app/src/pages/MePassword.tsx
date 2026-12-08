import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { useToast } from '../components/ui';
import { PASSWORD_MIN } from '../lib/format';

export function ChangePasswordInline() {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pw.length < PASSWORD_MIN) return toast(`비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다.`, 'err');
    if (pw !== pw2) return toast('비밀번호 확인이 다릅니다.', 'err');
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) return toast(error.message, 'err');
    setPw(''); setPw2('');
    toast('비밀번호를 바꿨습니다.');
  };
  return (
    <form onSubmit={submit}>
      <label className="field"><span>새 비밀번호</span><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
      <label className="field"><span>새 비밀번호 확인</span><input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
      <button className="primary" disabled={busy}>변경</button>
    </form>
  );
}
