import { Conversations } from './ai-studio/core/conversations';
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { useAuth } from './auth/AuthProvider';
import { configMissing } from './lib/supabase';
import { Layout } from './components/Layout';
import { ErrorBox, Loading } from './components/ui';
import { useBuilds, useRefresh } from './lib/queries';
import { ChangePasswordPage, DisabledPage, LoginPage, PendingPage, SignupPage } from './pages/AuthPages';
import { HomePage } from './pages/HomePage';
import { BuildsPage } from './pages/BuildsPage';
import { BuildDetailPage } from './pages/BuildDetailPage';
import { ItemPage } from './pages/ItemPage';
import { DocsPage } from './pages/DocsPage';
import { DocPage } from './pages/DocPage';
import { DocEditPage } from './pages/DocEditPage';
import { RevisionsPage, DiffPage } from './pages/RevisionsPage';
import { HistoryPage } from './pages/HistoryPage';
import { UnassignedPage } from './pages/UnassignedPage';
import { AdminUsersPage } from './pages/AdminUsersPage';
import { AdminOpsPage } from './pages/AdminOpsPage';
import { MePage } from './pages/MePage';
import { SettingsPage } from './pages/SettingsPage';
import { laneARoutes } from './routes/laneA';
import { laneBRoutes } from './routes/laneB';
import { v3Routes } from './routes/v3';
import { chatRoutes } from './routes/chat';
import { Studio } from './ai-studio/core';

export function App() {
  const { ready, session, profile, offline, profileError, signOut } = useAuth();
  const loc = useLocation();
  const refresh = useRefresh();

  if (configMissing) {
    return <div className="center-page"><div className="card narrow"><h2>설정이 없습니다</h2>
      <p>VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY가 빌드에 들어 있지 않습니다. README의 .env.local 안내를 확인하세요.</p></div></div>;
  }
  if (!ready) return <div className="center-page"><Loading /></div>;

  if (!session && !profile) {
    return (
      <Routes>
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace state={{ from: loc.pathname }} />} />
      </Routes>
    );
  }
  if (!profile) return <div className="center-page">
    {profileError ? <div className="card"><ErrorBox error={profileError} /><button onClick={signOut}>로그아웃</button></div>
      : <Loading label="계정 정보를 불러오는 중…" />}
  </div>;
  if (profile.status === 'pending') return <PendingPage />;
  if (profile.status === 'disabled') return <DisabledPage />;
  if (profile.must_change_password) return <ChangePasswordPage forced />;

  const from = (loc.state as { from?: string } | null)?.from;
  return (
    <>
    {session && !offline && <Conversations refresh={() => void refresh(['document','revision'])} key={profile.id + profile.role} />}
    <Routes>
      <Route path="studio-window/:panel" element={<Studio key={profile.id} detached />} />
      <Route path="/login" element={<Navigate to={from && from !== '/login' ? from : '/'} replace />} />
      <Route path="/signup" element={<Navigate to="/" replace />} />
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="studio" element={<Studio key={profile.id} />} />
        <Route path="builds" element={<BuildsPage />} />
        <Route path="builds/:id" element={<BuildDetailPage />} />
        <Route path="builds/:id/categories/:cid" element={<BuildDetailPage />} />
        <Route path="open/build/:name" element={<OpenBuildByName />} />
        <Route path="items/:id" element={<ItemPage />} />
        <Route path="items/:id/v/:ver" element={<ItemPage />} />
        <Route path="docs" element={<DocsPage />} />
        <Route path="docs/:id" element={<DocPage />} />
        <Route path="docs/:id/v/:ver" element={<DocPage />} />
        <Route path="docs/:id/edit" element={<DocEditPage />} />
        <Route path="docs/:id/revisions" element={<RevisionsPage />} />
        <Route path="docs/:id/diff" element={<DiffPage />} />
        <Route path="history" element={<HistoryPage />} />
        <Route path="unassigned" element={<UnassignedPage />} />
        <Route path="admin/users" element={<AdminUsersPage />} />
        <Route path="admin/ops" element={<AdminOpsPage />} />
        <Route path="me" element={<MePage />} />
        <Route path="settings" element={<SettingsPage />} />
        {[...laneARoutes, ...laneBRoutes, ...v3Routes, ...chatRoutes].map(({ path, element }) => <Route key={path} path={path} element={element} />)}
        <Route path="*" element={<div className="page"><h2>페이지를 찾을 수 없습니다</h2></div>} />
      </Route>
    </Routes></>
  );
}

function OpenBuildByName() {
  const { name } = useParams();
  const builds = useBuilds();
  if (builds.isLoading) return <Loading />;
  const b = builds.data?.find((x) => x.name === name);
  return b ? <Navigate to={`/builds/${b.id}`} replace /> : <div className="page"><h2>빌드 {name}을(를) 찾을 수 없습니다</h2></div>;
}
