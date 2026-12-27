import { useState } from 'react';

const SYNC_BASE =
  (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_SYNC_URL) ||
  'https://sitetrackerpro-sync-lyfqfv-preview.freebuff.site';

export default function AuthPage({ mode }) {
  const isRegister = mode === '/register';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const path = isRegister ? '/register' : '/login';
      const res = await fetch(`${SYNC_BASE}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      try { localStorage.setItem('stp_authed', '1'); } catch {}
      window.location.href = '/';
    } catch (err) {
      setError(err && err.message ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#052024', color: '#d9f4f2', fontFamily: 'Segoe UI, system-ui, sans-serif' }}>
      <form onSubmit={submit} style={{ width: 360, background: '#0a3339', border: '1px solid #155057', borderRadius: 10, padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>{isRegister ? 'Create Account' : 'Sign In'}</h1>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: '#9cc4c2' }}>
          Username
          <input value={username} onChange={(e) => setUsername(e.target.value)} required style={{ background: '#052024', border: '1px solid #155057', borderRadius: 6, padding: '10px 12px', color: '#d9f4f2' }} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: '#9cc4c2' }}>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required style={{ background: '#052024', border: '1px solid #155057', borderRadius: 6, padding: '10px 12px', color: '#d9f4f2' }} />
        </label>
        {error && <p style={{ color: '#ff7a7a', fontSize: 13, margin: 0 }}>{error}</p>}
        <button type="submit" disabled={busy} style={{ background: 'linear-gradient(180deg,#1a8d89,#116a68)', border: '1px solid #168f8a', color: '#eafffd', borderRadius: 6, padding: '10px 16px', fontWeight: 600, cursor: 'pointer' }}>
          {busy ? 'Working…' : isRegister ? 'Register' : 'Sign In'}
        </button>
        <a href={isRegister ? '/login' : '/register'} style={{ color: '#1fd1c8', fontSize: 13, textAlign: 'center' }}>
          {isRegister ? 'Already have an account? Sign in' : 'Need an account? Register'}
        </a>
        <a href="/" style={{ color: '#9cc4c2', fontSize: 12, textAlign: 'center' }}>Back to landing</a>
      </form>
    </div>
  );
}
