import { describe, it, expect, beforeEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import worker from '../sync/worker.js';

function makeEnv() {
  const sqlite = new Database(':memory:');
  return {
    DB: {
      prepare(sql: string) {
        const stmt = sqlite.prepare(sql);
        return {
          bind(...args: any[]) {
            return {
              async first() { return stmt.get(...args) ?? null; },
              async all() { return { results: stmt.all(...args) }; },
              async run() { stmt.run(...args); return {}; },
            };
          },
          async first() { return stmt.get() ?? null; },
          async all() { return { results: stmt.all() }; },
          async run() { stmt.run(); return {}; },
        };
      },
    },
    MANAGER_USERNAMES: 'manager',
  };
}

function cookieFrom(res: Response): string {
  const raw = res.headers.get('set-cookie') || '';
  const m = raw.match(/stp_sync_token=([^;]+)/);
  return m ? `stp_sync_token=${m[1]}` : '';
}

async function register(env: any, username: string, password = 'pass') {
  const res = await worker.fetch(new Request('http://localhost/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  }), env);
  return { res, cookie: cookieFrom(res) };
}

async function sync(env: any, cookie: string, projectId: string, captures: any[]) {
  return worker.fetch(new Request('http://localhost/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ projectId, captures }),
  }), env);
}

describe('conflict resolve endpoint (worker)', () => {
  let env: any;
  let managerCookie: string;
  let crewCookie: string;

  beforeEach(async () => {
    env = makeEnv();
    const m = await register(env, 'manager');
    managerCookie = m.cookie;
    const c = await register(env, 'crew');
    crewCookie = c.cookie;
  });

  async function seedConflict() {
    await sync(env, crewCookie, 'p1', [{ id: 'c1', type: 'progress', createdAt: '2020-01-01T00:00:00.000Z', percentComplete: 10 }]);
    await sync(env, managerCookie, 'p1', [{ id: 'c1', type: 'progress', createdAt: '2020-01-02T00:00:00.000Z', percentComplete: 20 }]);
  }

  it('lists open conflicts for managers', async () => {
    await seedConflict();
    const res = await worker.fetch(new Request('http://localhost/conflicts?projectId=p1', { headers: { cookie: managerCookie } }), env);
    const data: any = await res.json();
    expect(res.status).toBe(200);
    expect(data.conflicts.length).toBe(1);
    expect(data.conflicts[0].captureId).toBe('c1');
  });

  it('keep-server resolves and keeps server payload', async () => {
    await seedConflict();
    const res = await worker.fetch(new Request('http://localhost/conflicts/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: managerCookie },
      body: JSON.stringify({ projectId: 'p1', captureId: 'c1', action: 'keep-server' }),
    }), env);
    expect(res.status).toBe(200);
    const list = await worker.fetch(new Request('http://localhost/conflicts?projectId=p1', { headers: { cookie: managerCookie } }), env);
    const data: any = await list.json();
    expect(data.conflicts.length).toBe(0);
  });

  it('keep-client resolves and updates capture payload', async () => {
    await seedConflict();
    const res = await worker.fetch(new Request('http://localhost/conflicts/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: managerCookie },
      body: JSON.stringify({ projectId: 'p1', captureId: 'c1', action: 'keep-client' }),
    }), env);
    expect(res.status).toBe(200);
    const syncRes = await sync(env, managerCookie, 'p1', []);
    const data: any = await syncRes.json();
    const cap = data.captures.find((c: any) => c.id === 'c1');
    expect(cap.percentComplete).toBe(20);
  });

  it('merge resolves with merged payload', async () => {
    await seedConflict();
    const merged = { id: 'c1', type: 'progress', createdAt: '2020-01-02T00:00:00.000Z', percentComplete: 20, notes: 'merged' };
    const res = await worker.fetch(new Request('http://localhost/conflicts/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: managerCookie },
      body: JSON.stringify({ projectId: 'p1', captureId: 'c1', action: 'merge', merged }),
    }), env);
    expect(res.status).toBe(200);
    const syncRes = await sync(env, managerCookie, 'p1', []);
    const data: any = await syncRes.json();
    const cap = data.captures.find((c: any) => c.id === 'c1');
    expect(cap.notes).toBe('merged');
  });

  it('returns 404 for unknown conflict', async () => {
    const res = await worker.fetch(new Request('http://localhost/conflicts/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: managerCookie },
      body: JSON.stringify({ projectId: 'p1', captureId: 'nope', action: 'keep-server' }),
    }), env);
    expect(res.status).toBe(404);
  });
});