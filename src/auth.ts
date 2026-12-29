import { useEffect, useState } from 'react';
import { SYNC_BASE } from './syncBase';

export async function getSession(): Promise<boolean> {
  try {
    const res = await fetch(`${SYNC_BASE}/me`, { credentials: 'include' });
    return res.ok;
  } catch {
    return false;
  }
}

export async function getUserRole(): Promise<string> {
  try {
    const res = await fetch(`${SYNC_BASE}/me`, { credentials: 'include' });
    if (!res.ok) return 'crew';
    const data = await res.json();
    return typeof data?.role === 'string' ? data.role : 'crew';
  } catch {
    return 'crew';
  }
}

export async function logout(): Promise<void> {
  try {
    await fetch(`${SYNC_BASE}/logout`, { method: 'POST', credentials: 'include' });
  } catch {
    // Ignore network errors and still return to the landing page.
  }
      window.location.href = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL) || '/';
}

export function useUserRole(): string {
  const [role, setRole] = useState<string>('crew');
  useEffect(() => {
    let cancelled = false;
    getUserRole().then((r) => { if (!cancelled) setRole(r); });
    return () => { cancelled = true; };
  }, []);
  return role;
}

export function useIsManager(): boolean {
  return useUserRole() === 'manager';
}
