import { useEffect, useState } from 'react';
import App from './App';
import LandingPage from './LandingPage.jsx';
import AuthPage from './AuthPage.jsx';
import { getSession } from './auth';

export default function Root() {
  const base = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL) || '/';
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  const path = pathname.startsWith(base) ? (pathname.slice(base.length - 1) || '/') : pathname;
  const [authed, setAuthed] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    getSession().then((ok) => {
      if (!cancelled) setAuthed(ok);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (authed === null) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#052024', color: '#d9f4f2', fontFamily: 'Segoe UI, system-ui, sans-serif' }}>
        Loading…
      </div>
    );
  }

  if (path === '/' && !authed) return <LandingPage />;
  if (path === '/login') return <AuthPage mode="/login" />;
  if (path === '/register') return <AuthPage mode="/register" />;
  return <App />;
}
