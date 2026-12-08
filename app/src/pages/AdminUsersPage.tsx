import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { supabase } from '../lib/supabase';
import { PROFILE_DISCIPLINE, ROLE, USER_STATUS, fmtDateTime } from '../lib/format';
import type { AdminUser } from '../lib/types';
import { ErrorBox, Loading, Modal, useAsk, useRun, useToast } from '../components/ui';

const roleOpts = Object.entries(ROLE).map(([value, label]) => ({ value, label }));
const discOpts = Object.entries(PROFILE_DISCIPLINE).map(([value, label]) => ({ value, label }));

export function AdminUsersPage() {
  const { isAdmin, isAdminRole, profile } = useAuth();
  const users = useQuery({ queryKey: ['admin-users'], enabled: isAdminRole, queryFn: () => rpc<AdminUser[]>('list_users_admin') });
  const badges = useQuery({ queryKey: ['admin-badges'], enabled: isAdminRole, queryFn: () => rpc<{ signup_code_set: boolean }>('get_admin_badges') });
  const ask = useAsk();
  const run = useRun();
  const toast = useToast();
  const [temp, setTemp] = useState<{ name: string; pw: string } | null>(null);
  const reload = () => { users.refetch(); badges.refetch(); };

  if (!isAdminRole) return <div className="page"><ErrorBox error="관리자만 볼 수 있습니다." /></div>;
  if (users.isLoading) return <Loading />;
  if (users.error) return <ErrorBox error={users.error} />;

  const approve = async (u: AdminUser) => {
    const r = await ask({ title: `${u.display_name} 승인`, message: <>가입 이메일 <b>{u.email}</b>이 팀원 본인인지 확인한 뒤 승인하세요.</>, fields: [
      { name: 'role', label: '역할', type: 'select', initial: 'editor', options: roleOpts },
      { name: 'discipline', label: '직군', type: 'select', initial: u.discipline ?? 'planning', options: discOpts },
    ], confirm: '승인' });
    if (!r) return;
    await run(() => rpc('approve_user', { p_user_id: u.id, p_role: r.role, p_discipline: r.discipline }), '승인했습니다.');
    reload();
  };
  const changeRole = async (u: AdminUser) => {
    const r = await ask({ title: `${u.display_name} 역할 변경`, fields: [
      { name: 'role', label: '역할', type: 'select', initial: u.role, options: roleOpts },
      { name: 'reason', label: '사유', type: 'textarea', required: true },
    ] });
    if (!r) return;
    await run(() => rpc('set_user_role', { p_user_id: u.id, p_role: r.role, p_reason: r.reason }), '역할을 바꿨습니다.');
    reload();
  };
  const changeStatus = async (u: AdminUser, status: 'active' | 'disabled') => {
    const r = await ask({ title: `${u.display_name} ${status === 'disabled' ? '비활성화' : '다시 활성화'}`,
      message: status === 'disabled' ? '비활성화하면 바로 모든 데이터와 첨부를 볼 수 없게 됩니다.' : undefined,
      fields: [{ name: 'reason', label: '사유', type: 'textarea', required: true }], danger: status === 'disabled' });
    if (!r) return;
    await run(() => rpc('set_user_status', { p_user_id: u.id, p_status: status, p_reason: r.reason }), '바꿨습니다.');
    reload();
  };
  const resetPassword = async (u: AdminUser) => {
    const r = await ask({ title: `${u.display_name} 비밀번호 재설정`, message: '임시 비밀번호를 만들어 한 번만 보여 줍니다. 본인에게 직접 전달하세요. 다음 로그인 때 새 비밀번호로 바꾸게 됩니다.',
      fields: [{ name: 'reason', label: '사유', type: 'textarea', required: true }], confirm: '재설정' });
    if (!r) return;
    const { data, error } = await supabase.functions.invoke('admin-reset-password', { body: { user_id: u.id, reason: r.reason } });
    if (error) {
      let msg = error.message;
      try { const body = await (error as { context?: Response }).context?.json(); if (body?.message) msg = body.message; } catch { /* */ }
      if (/Failed to send|not found|404/i.test(msg)) msg = '비밀번호 재설정 함수(admin-reset-password)가 배포되지 않았거나 연결할 수 없습니다. README의 Edge Function 배포 안내를 확인하세요.';
      toast(msg, 'err');
      return;
    }
    setTemp({ name: data.display_name ?? u.display_name, pw: data.temp_password });
    reload();
  };
  const signupCode = async () => {
    const r = await ask({ title: '가입 코드 설정', message: '새로 가입할 팀원에게 알려 줄 코드입니다. 코드는 해시로만 저장되어 다시 볼 수 없습니다. 비워 두면 가입 코드 없이 가입할 수 있게 됩니다(권장하지 않음).',
      fields: [{ name: 'code', label: '새 가입 코드 (6자 이상)' }] });
    if (!r) return;
    await run(() => rpc('set_signup_code', { p_code: String(r.code).trim() || null }), '가입 코드를 바꿨습니다.');
    reload();
  };

  return (
    <div className="page">
      <div className="page-head"><h1>사용자 관리</h1>
        <div className="actions"><span className={badges.data?.signup_code_set ? 'muted small' : 'warn-text small'}>가입 코드 {badges.data?.signup_code_set ? '설정됨' : '없음'}</span>
          {isAdmin && <button onClick={signupCode}>가입 코드 변경</button>}</div></div>
      <table className="table">
        <thead><tr><th>이름</th><th>이메일</th><th>상태</th><th>역할</th><th>직군</th><th>가입</th><th>작업</th></tr></thead>
        <tbody>
          {users.data!.map((u) => (
            <tr key={u.id} className={u.status === 'pending' ? 'pending-row' : u.status === 'disabled' ? 'disabled-row' : ''}>
              <td>{u.display_name}{u.id === profile?.id && <span className="muted small"> (나)</span>}{u.must_change_password && <span className="badge warn">비밀번호 변경 대기</span>}</td>
              <td className="small">{u.email}</td>
              <td>{USER_STATUS[u.status]}</td>
              <td>{u.status === 'pending' ? '–' : ROLE[u.role]}</td>
              <td>{u.discipline ? PROFILE_DISCIPLINE[u.discipline] : '–'}</td>
              <td className="small muted">{fmtDateTime(u.created_at)}</td>
              <td className="row gap">
                {isAdmin && u.status === 'pending' && <button className="primary" onClick={() => approve(u)}>승인</button>}
                {isAdmin && u.status !== 'pending' && u.id !== profile?.id && <>
                  <button onClick={() => changeRole(u)}>역할</button>
                  {u.status === 'active' ? <button onClick={() => changeStatus(u, 'disabled')}>비활성화</button> : <button onClick={() => changeStatus(u, 'active')}>활성화</button>}
                  <button onClick={() => resetPassword(u)}>비밀번호 재설정</button>
                </>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {temp && (
        <Modal title="임시 비밀번호" onClose={() => setTemp(null)} footer={<button className="primary" onClick={() => setTemp(null)}>전달했습니다 (닫기)</button>}>
          <p>{temp.name}님의 임시 비밀번호입니다. <b>이 창을 닫으면 다시 볼 수 없습니다.</b> 메신저 대신 직접 전달하세요.</p>
          <div className="temp-pw"><code>{temp.pw}</code><button onClick={() => { navigator.clipboard.writeText(temp.pw); toast('복사했습니다.'); }}>복사</button></div>
        </Modal>
      )}
    </div>
  );
}
