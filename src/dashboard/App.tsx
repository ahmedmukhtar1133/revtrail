import { useEffect, useState } from 'react';
import { Footer } from './components/Logo';
import { api } from './lib/api';
import { Dashboard } from './pages/Dashboard';
import { Login } from './pages/Login';
import { Settings } from './pages/Settings';
import { Sites } from './pages/Sites';
import { useTheme } from './lib/theme';

export function navigate(to: string, { replace = false }: { replace?: boolean } = {}) {
  // A replaced entry keeps its state, so a page opened from a bookmark still knows there is no in-app page behind it.
  if (replace) window.history.replaceState(window.history.state, '', to);
  else window.history.pushState({ app: true }, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function usePath() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const on = () => setPath(window.location.pathname);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  return path;
}

export function App() {
  const path = usePath();
  const [auth, setAuth] = useState<boolean | null>(null);
  const dark = useTheme() === 'dark';
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0f1115' : '#ffffff');
  }, [dark]);

  useEffect(() => {
    api<{ loggedIn: boolean }>('/api/auth/me').then((r) => setAuth(r.loggedIn), () => setAuth(false));
    const out = () => setAuth(false);
    window.addEventListener('rt:logout', out);
    return () => window.removeEventListener('rt:logout', out);
  }, []);

  if (auth === null) return null;
  return (
    <>
      <Page path={path} auth={auth} onLogin={() => setAuth(true)} />
      <Footer />
    </>
  );
}

function Page({ path, auth, onLogin }: { path: string; auth: boolean; onLogin: () => void }) {
  if (!auth) return <Login onLogin={onLogin} />;
  const settings = /^\/site\/([\w-]+)\/settings\/?$/.exec(path);
  if (settings) return <Settings siteId={settings[1]} />;
  const site = /^\/site\/([\w-]+)\/?$/.exec(path);
  if (site) return <Dashboard siteId={site[1]} />;
  return <Sites />;
}
