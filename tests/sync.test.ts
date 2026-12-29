import { describe, expect, it } from 'vitest';

const SYNC_URL = 'https://sitetrackerpro-sync-lyfqfv-preview.freebuff.site';

function randomId() {
  return `t_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

function getCookie(res: Response): string {
  const sc = res.headers.get('set-cookie') || '';
  const m = sc.match(/stp_sync_token=[^;]+/);
  return m ? m[0] : '';
}

describe('Sync backend', () => {
  it('registers and logs in a user', { timeout: 30000 }, async () => {
    const username = randomId();
    const password = 'secret123';
    const reg = await fetch(`${SYNC_URL}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    expect(reg.status).toBe(200);
    const regData = await reg.json();
    expect(regData.ok).toBe(true);
    const cookie = getCookie(reg);
    expect(cookie).toContain('stp_sync_token');

    const login = await fetch(`${SYNC_URL}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    expect(login.status).toBe(200);
    const loginData = await login.json();
    expect(loginData.ok).toBe(true);
    expect(getCookie(login)).toContain('stp_sync_token');
  });

  it('rejects unauthorized sync', async () => {
    const res = await fetch(`${SYNC_URL}/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: randomId(), captures: [] }),
    });
    expect(res.status).toBe(401);
  });

  it('pushes office progress to mobile', { timeout: 30000 }, async () => {
    const username = randomId();
    const password = 'secret123';
    const reg = await fetch(`${SYNC_URL}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const cookie = getCookie(reg);

    const projectId = randomId();
    const capture = {
      type: 'progress',
      id: 'cap-1',
      activityId: 'act-1',
      reportingDate: '2026-01-06',
      percentComplete: 75,
    };

    const push = await fetch(`${SYNC_URL}/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ projectId, captures: [capture] }),
    });
    expect(push.status).toBe(200);

    const pull = await fetch(`${SYNC_URL}/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ projectId, captures: [] }),
    });
    expect(pull.status).toBe(200);
    const data = await pull.json();
    expect(data.captures).toHaveLength(1);
    expect(data.captures[0].id).toBe('cap-1');
    expect(data.captures[0].percentComplete).toBe(75);
  });

  it('logs out and invalidates session', { timeout: 30000 }, async () => {
    const username = randomId();
    const password = 'secret123';
    const reg = await fetch(`${SYNC_URL}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const cookie = getCookie(reg);

    const logout = await fetch(`${SYNC_URL}/logout`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(logout.status).toBe(200);

    const sync = await fetch(`${SYNC_URL}/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ projectId: randomId(), captures: [] }),
    });
    expect(sync.status).toBe(401);
  });
});