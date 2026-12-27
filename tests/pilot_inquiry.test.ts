import { describe, expect, it } from 'vitest';

const WORKER_URL = 'https://sitetrackerpro-sync.sitetrackerpro.workers.dev';

function randomId() {
  return `t_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

function getCookie(res: Response): string {
  const sc = res.headers.get('set-cookie') || '';
  const m = sc.match(/stp_sync_token=[^;]+/);
  return m ? m[0] : '';
}

describe('Pilot inquiry and session endpoints', () => {
  it('returns 401 for /me without a session', async () => {
    const res = await fetch(`${WORKER_URL}/me`);
    expect(res.status).toBe(401);
  });

  it('returns 200 for /me with a valid session', async () => {
    const username = randomId();
    const password = 'secret123';
    const reg = await fetch(`${WORKER_URL}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    expect(reg.status).toBe(200);
    const cookie = getCookie(reg);
    expect(cookie).toContain('stp_sync_token');

    const me = await fetch(`${WORKER_URL}/me`, {
      headers: { cookie },
    });
    expect(me.status).toBe(200);
    const data = await me.json();
    expect(data.ok).toBe(true);
    expect(typeof data.userId).toBe('string');
  });

  it('accepts a valid pilot inquiry', async () => {
    const res = await fetch(`${WORKER_URL}/api/public/pilot-inquiry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Test User',
        company: 'Test Co',
        role: 'Contractor',
        contact: 'test@example.com',
        location: 'Addis Ababa',
      }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(typeof data.id).toBe('string');
  });

  it('rejects a pilot inquiry with missing fields', async () => {
    const res = await fetch(`${WORKER_URL}/api/public/pilot-inquiry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Only Name' }),
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe('All fields are required');
  });

  it('handles CORS preflight for pilot inquiry', async () => {
    const res = await fetch(`${WORKER_URL}/api/public/pilot-inquiry`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://fshfthr-debug.github.io',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBeTruthy();
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
  });

  it('returns CORS headers on a real pilot inquiry request', async () => {
    const res = await fetch(`${WORKER_URL}/api/public/pilot-inquiry`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://fshfthr-debug.github.io',
      },
      body: JSON.stringify({
        name: 'CORS Test',
        company: 'Co',
        role: 'Developer',
        contact: 'cors@example.com',
        location: 'Addis',
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://fshfthr-debug.github.io');
  });
});
