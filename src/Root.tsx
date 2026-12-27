import { useEffect, useState } from 'react';
import App from './App';
import LandingPage from './LandingPage.jsx';
import AuthPage from './AuthPage.jsx';
import { SYNC_BASE } from './syncBase';

export default function Root() {
  const path = typeof window !== 'undefined' ? window.location.pathname : '/';
  const [authed, setAuthed] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${SYNC_BASE}/me`, { credentials: 'include' })
      .then((res) => {
        if (!cancelled) setAuthed(res.ok);
      })
      .catch(() => {
        if (!cancelled) setAuthed(false);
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
