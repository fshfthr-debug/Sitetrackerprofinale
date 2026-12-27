import { useEffect, useState } from 'react';
import App from './App';
import LandingPage from './LandingPage.jsx';
import AuthPage from './AuthPage.jsx';

export default function Root() {
  const [path, setPath] = useState(() => (typeof window !== 'undefined' ? window.location.pathname : '/'));

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  let authed = false;
  try { authed = localStorage.getItem('stp_authed') === '1'; } catch {}

  if (path === '/' && !authed) return <LandingPage />;
  if (path === '/login') return <AuthPage mode="/login" />;
  if (path === '/register') return <AuthPage mode="/register" />;
  return <App />;
}
