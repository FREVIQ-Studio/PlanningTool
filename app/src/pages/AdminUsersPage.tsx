import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { supabase } from '../lib/supabase';
import { PROFILE_DISCIPLINE, ROLE, USER_STATUS, fmtDateTime } from '../lib/format';
import type { AdminUser } from '../lib/types';
import { ErrorBox, Loading, Modal, useAsk, useRun, useToast } from '../components/ui';
import { Badge, DataTable } from '../components/ui/index';
import { AiCapsDialog } from '../v050/AiCapsDialog';
import { pushDirectory } from '../chat/session';

const roleOpts = Object.entries(ROLE).map(([value, label]) => ({ value, label }));
const discOpts = Object.entries(PROFILE_DISCIPLINE).map(([value, label]) => ({ value, label }));

export function AdminUsersPage() {
  const { isAdmin, isAdminRole, profile } = useAuth();
  const users = useQuery({ queryKey: ['admin-users'], enabled: isAdminRole, queryFn: () => rpc<AdminUser[]>('list_users_admin') });
  const badges = useQuery({ queryKey: ['admin-badges'], enabled: isAdminRole, queryFn: () => rpc<{ signup_code_set: boolean }>('get_admin_badges') });
  const delegates = useQuery({ queryKey: ['admin-users', 'delegates'], enabled: isAdminRole,
    queryFn: () => rpc<Record<string, string>>('list_ai_delegates_admin') });
  const ask = useAsk();
  const run = useRun();
  const toast = useToast();
  const [temp, setTemp] = useState<{ name: string; pw: string } | null>(null);
  const [caps, setCaps] = useState<AdminUser | null>(null);
  // 관리 동작 뒤 메신저 서버에도 명부를 바로 밀어 넣는다(설계 5.4-1). 실패해도 관리 동작은 끝났고 다음 확인 때 반영된다
  const reload = () => {
    void users.refetch(); void badges.refetch(); void delegates.refetch();
    void pushDirectory().then((ok) => { if (!ok) toast('메신저 서버에 바로 반영하지 못했습니다. 다음 명부 확인 때 반영됩니다.', 'err'); });
  };

  if (!isAdminRole) return <div className="page"><ErrorBox error="관리자만 볼 수 있습니다." /></div>;
  if (users.isLoading) return <Loading />;
  if (users.error) return <ErrorBox error={users.error} />;

  const eligibleDelegates = (users.data ?? []).filter((user) =>
    user.status === 'active' && !user.must_change_password && ['editor', 'admin'].includes(user.role))
    .map((user) => ({ label: `${user.display_name} (${user.email})`, value: user.id }));
  const chooseDelegate = (u: AdminUser, approval: boolean) => ask({
    title: approval ? `${u.display_name} AI 위임자 지정` : `${u.display_name} AI 위임자 변경`,
    message: eligibleDelegates.length ? '활성 상태인 작성자 또는 관리자를 선택하세요.' : '지정할 수 있는 활성 작성자나 관리자가 없습니다.',
    fields: [
      { name: 'delegate', label: '위임자', type: 'select', initial: delegates.data?.[u.id] ?? '', required: true,
        options: [{ label: '선택하세요', value: '' }, ...eligibleDelegates] },
      ...(!approval ? [{ name: 'reason', label: '사유', type: 'textarea' as const, required: true }] : []),
    ],
    confirm: approval ? 'AI 계정 승인' : '변경',
  });
  const approve = async (u: AdminUser) => {
    const r = await ask({ title: `${u.display_name} 승인`, message: <>가입 이메일 <b>{u.email}</b>이 팀원 본인인지 확인한 뒤 승인하세요.</>, fields: [
      { name: 'role', label: '역할', type: 'select', initial: 'editor', options: roleOpts },
      { name: 'discipline', label: '직군', type: 'select', initial: u.discipline ?? 'planning', options: discOpts },
    ], confirm: '승인' });
    if (!r) return;
    const delegate = r.role === 'ai_drafter' ? await chooseDelegate(u, true) : null;
    if (r.role === 'ai_drafter' && !delegate?.delegate) return;
    await run(() => rpc('approve_user_v2', { p: { user_id: u.id, role: r.role, discipline: r.discipline, delegate_of: delegate?.delegate ?? null } }), '승인했습니다.');
    reload();
  };
  const changeDelegate = async (u: AdminUser) => {
    const r = await chooseDelegate(u, false);
    if (!r?.delegate) return;
    await run(() => rpc('set_ai_delegate', { p_ai_user: u.id, p_delegate: r.delegate, p_reason: r.reason }), '위임자를 바꿨습니다.');
    reload();
  };
  const changeRole = async (u: AdminUser) => {
    const r = await ask({ title: `${u.display_name} 역할 변경`, fields: [
      { name: 'role', label: '역할', type: 'select', initial: u.role, options: roleOpts.filter((option) => option.value !== 'ai_drafter') },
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
  // v0.3: 계정 삭제. Auth 계정은 Edge Function(admin-delete-user, service role)이 지운다.
  // 그 사람이 쓴 문서·댓글·이력은 남고 작성자는 "삭제된 사용자"로 보인다.
  const deleteUser = async (u: AdminUser) => {
    const r = await ask({ title: `${u.display_name} 계정 삭제`, danger: true, confirm: '삭제',
      message: <>로그인 계정을 지웁니다. 되돌릴 수 없습니다.<br />이 사람이 쓴 기획서·댓글·이력은 남고 작성자는 "삭제된 사용자"로 표시됩니다. 담당 중인 열린 이슈와 기획서는 담당 해제됩니다.</>,
      fields: [{ name: 'reason', label: '사유', type: 'textarea', required: true },
        { name: 'confirm', label: `확인을 위해 이름 "${u.display_name}"을 입력`, required: true }] });
    if (!r) return;
    if (String(r.confirm).trim() !== u.display_name.trim()) { toast('이름이 일치하지 않아 취소했습니다.', 'err'); return; }
    const { error } = await supabase.functions.invoke('admin-delete-user', { body: { user_id: u.id, reason: r.reason } });
    if (error) {
      let msg = error.message;
      try { const body = await (error as { context?: Response }).context?.json(); if (body?.message) msg = body.message; } catch { /* */ }
      if (/Failed to send|not found|404/i.test(msg)) msg = '사용자 삭제 함수(admin-delete-user)가 배포되지 않았거나 연결할 수 없습니다. README의 Edge Function 배포 안내를 확인하세요.';
      toast(msg, 'err');
      reload();
      return;
    }
    toast('사용자를 삭제했습니다.');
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
      {delegates.error && <ErrorBox error={delegates.error} />}
      <DataTable columns={['이름', '이메일', '상태', '역할', '직군', '가입', '작업']}>
          {users.data!.map((u) => (
            <tr key={u.id} className={u.status === 'pending' ? 'pending-row' : u.status === 'disabled' ? 'disabled-row' : ''}>
              <td>{u.display_name}{u.id === profile?.id && <span className="muted small"> (나)</span>}{u.must_change_password && <span className="badge warn">비밀번호 변경 대기</span>}</td>
              <td className="small">{u.email}</td>
              <td>{USER_STATUS[u.status]}</td>
              <td>{u.status === 'pending' ? '–' : u.role === 'ai_drafter' ? <>
                <Badge tone="info">AI 초안 작성자</Badge>
                <small className="a-delegate">위임 {users.data?.find((user) => user.id === delegates.data?.[u.id])?.display_name ?? '—'}</small>
              </> : ROLE[u.role]}</td>
              <td>{u.discipline ? PROFILE_DISCIPLINE[u.discipline] : '–'}</td>
              <td className="small muted">{fmtDateTime(u.created_at)}</td>
              <td className="row gap">
                {isAdmin && u.status === 'pending' && <button className="primary" onClick={() => approve(u)}>승인</button>}
                {isAdmin && u.status !== 'pending' && u.id !== profile?.id && <>
                  {u.role === 'ai_drafter' ? <><button onClick={() => void changeDelegate(u)}>위임자</button><button onClick={() => setCaps(u)}>AI 능력</button></> : <button onClick={() => void changeRole(u)}>역할</button>}
                  {u.status === 'active' ? <button onClick={() => changeStatus(u, 'disabled')}>비활성화</button> : <button onClick={() => changeStatus(u, 'active')}>활성화</button>}
                  <button onClick={() => resetPassword(u)}>비밀번호 재설정</button>
                </>}
                {isAdmin && u.id !== profile?.id && <button className="danger" onClick={() => void deleteUser(u)}>삭제</button>}
              </td>
            </tr>
          ))}
      </DataTable>
      {caps && <AiCapsDialog user={caps} onClose={() => { setCaps(null); reload(); }} />}
      {temp && (
        <Modal title="임시 비밀번호" onClose={() => setTemp(null)} footer={<button className="primary" onClick={() => setTemp(null)}>전달했습니다 (닫기)</button>}>
          <p>{temp.name}님의 임시 비밀번호입니다. <b>이 창을 닫으면 다시 볼 수 없습니다.</b> 메신저 대신 직접 전달하세요.</p>
          <div className="temp-pw"><code>{temp.pw}</code><button onClick={() => { navigator.clipboard.writeText(temp.pw); toast('복사했습니다.'); }}>복사</button></div>
        </Modal>
      )}
    </div>
  );
}
