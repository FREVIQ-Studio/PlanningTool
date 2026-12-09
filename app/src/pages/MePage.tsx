import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { PROFILE_DISCIPLINE, ROLE } from '../lib/format';
import { useRun } from '../components/ui';
import { ChangePasswordInline } from './MePassword';
import { Link } from 'react-router';

export function MePage() {
  const { profile, session, refreshProfile } = useAuth();
  const [name, setName] = useState(profile?.display_name ?? '');
  const run = useRun();
  const qc = useQueryClient();
  if (!profile) return null;
  return (
    <div className="page">
      <h1>내 프로필</h1>
      <p className="muted small">알림·업데이트·제스처는 <Link to="/settings">설정</Link>에서 바꿉니다.</p>
      <div className="grid2">
        <section className="card">
          <dl className="kv">
            <dt>이메일</dt><dd>{session?.user.email}</dd>
            <dt>역할</dt><dd>{ROLE[profile.role]}</dd>
            <dt>직군</dt><dd>{profile.discipline ? PROFILE_DISCIPLINE[profile.discipline] : '–'}</dd>
          </dl>
          <label className="field"><span>표시 이름</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></label>
          <button className="primary" disabled={!name.trim() || name === profile.display_name} onClick={async () => {
            await run(() => rpc('update_my_profile', { p_display_name: name }), '저장했습니다.');
            await refreshProfile(); qc.invalidateQueries();
          }}>이름 저장</button>
          <p className="muted small">역할·직군은 관리자가 바꿉니다.</p>
        </section>
        <section className="card"><h3>비밀번호 변경</h3><ChangePasswordInline /></section>
      </div>
    </div>
  );
}
