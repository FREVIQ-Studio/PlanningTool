// 내 프로필(v0.3.4)은 0.7.1부터 설정 → 내 계정·프로필로 옮겼다. /me는 옛 링크를 위해 남긴다.
import { useState } from 'react';
import { Navigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { PROFILE_DISCIPLINE, ROLE } from '../lib/format';
import { useRun } from '../components/ui';
import { Card } from '../components/ui/index';
import { ChangePasswordInline } from './MePassword';

export function MePage() {
  return <Navigate to="/settings?c=profile" replace />;
}

/** 설정 → 내 계정: 이메일·역할·직군(읽기 전용) */
export function AccountInfoSettings() {
  const { profile, session } = useAuth();
  if (!profile) return null;
  return <Card className="settings-account">
    <h3>계정 정보</h3>
    <dl className="kv">
      <dt>이메일</dt><dd>{session?.user.email}</dd>
      <dt>역할</dt><dd>{ROLE[profile.role]}</dd>
      <dt>직군</dt><dd>{profile.discipline ? PROFILE_DISCIPLINE[profile.discipline] : '–'}</dd>
    </dl>
    <p className="muted small">역할·직군은 관리자가 바꿉니다.</p>
  </Card>;
}

/** 설정 → 내 계정: 비밀번호 변경 */
export function PasswordSettings() {
  return <Card className="settings-password"><h3>비밀번호 변경</h3><ChangePasswordInline /></Card>;
}

/** 설정 → 프로필: 표시 이름 */
export function DisplayNameSettings() {
  const { profile, refreshProfile } = useAuth();
  const [name, setName] = useState(profile?.display_name ?? '');
  const run = useRun();
  const qc = useQueryClient();
  if (!profile) return null;
  return <Card className="settings-profile">
    <h3>표시 이름</h3>
    <label className="field"><span>표시 이름</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></label>
    <button className="primary" disabled={!name.trim() || name === profile.display_name} onClick={async () => {
      await run(() => rpc('update_my_profile', { p_display_name: name }), '저장했습니다.');
      await refreshProfile(); qc.invalidateQueries();
    }}>이름 저장</button>
  </Card>;
}
