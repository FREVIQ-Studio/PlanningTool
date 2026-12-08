import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { useRefresh } from '../lib/queries';
import { rpc } from '../lib/api';
import { ROLE } from '../lib/format';
import { listenDeepLinks } from '../lib/native';
import { parseShareCode, targetPath } from '../lib/shareCode';
import { Sidebar } from './Sidebar';
import { CommandPalette } from './CommandPalette';
import { useToast } from './ui';
import logo from '../assets/logo.svg';

export function Layout() {
  const { profile, meta, isAdmin, outdated, version, signOut } = useAuth();
  const refresh = useRefresh();
  const nav = useNavigate();
  const toast = useToast();
  const [palette, setPalette] = useState(false);
  const [menu, setMenu] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);

  const badges = useQuery({
    queryKey: ['admin-badges'],
    enabled: isAdmin,
    queryFn: () => rpc<{ pending_users: number; last_backup_at: string | null; signup_code_set: boolean }>('get_admin_badges'),
    refetchInterval: 120_000,
  });
  // 접속 확인 (오프라인 표시)
  useQuery({
    queryKey: ['ping'],
    queryFn: async () => {
      try { await rpc('ping'); setOnline(true); } catch { setOnline(false); }
      return Date.now();
    },
    refetchInterval: 60_000,
  });

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true); }
      if (e.key === 'F5') { e.preventDefault(); refresh(); }
    };
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('keydown', k);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('keydown', k); window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, [refresh]);

  useEffect(() => {
    listenDeepLinks((code) => {
      const t = parseShareCode(code);
      if (t) nav(targetPath(t)); else toast(`열 수 없는 코드입니다: ${code}`, 'err');
    }).catch(() => {});
  }, [nav, toast]);

  const pending = badges.data?.pending_users ?? 0;

  return (
    <div className="shell">
      <header className="topbar">
        <NavLink to="/" className="brand"><img src={logo} alt="" /><span>{meta?.workspace_name ?? '기획툴'}</span></NavLink>
        <button className="search-trigger" onClick={() => setPalette(true)}>
          <span>검색 / 코드로 열기</span><kbd>Ctrl K</kbd>
        </button>
        <div className="topbar-right">
          <button className="icon" title="새로 고침 (F5)" onClick={() => { refresh(); toast('새로 고쳤습니다.'); }}>↻</button>
          <div className="usermenu">
            <button className="user-btn" onClick={() => setMenu(!menu)}>
              {profile?.display_name} <small>({profile ? ROLE[profile.role] : ''})</small> ▾
            </button>
            {menu && (
              <div className="menu" onMouseLeave={() => setMenu(false)}>
                <NavLink to="/me" onClick={() => setMenu(false)}>내 정보</NavLink>
                {isAdmin && <NavLink to="/admin/users" onClick={() => setMenu(false)}>사용자 관리{pending > 0 && ` (${pending})`}</NavLink>}
                {isAdmin && <NavLink to="/admin/ops" onClick={() => setMenu(false)}>운영</NavLink>}
                <button onClick={() => { setMenu(false); signOut(); }}>로그아웃</button>
              </div>
            )}
          </div>
        </div>
      </header>
      {!online && <div className="banner warn">서버에 연결할 수 없습니다. 네트워크를 확인하세요. 편집 중인 내용은 이 PC에 임시 저장됩니다.</div>}
      {outdated && (
        <div className="banner err">
          새 버전이 필요합니다 (현재 {version}, 최소 {meta?.min_app_version}). 읽기만 할 수 있습니다. 설치 파일 위치: {meta?.download_note}
        </div>
      )}
      {isAdmin && pending > 0 && (
        <div className="banner info">승인 대기 중인 가입자가 {pending}명 있습니다. <NavLink to="/admin/users">사용자 관리</NavLink></div>
      )}
      <div className="body">
        <Sidebar />
        <main className="content"><Outlet /></main>
      </div>
      <footer className="statusbar">앱 {version}{meta && meta.latest_app_version !== version && meta.latest_app_version > version ? ` · 최신 ${meta.latest_app_version}` : ''}</footer>
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
    </div>
  );
}
