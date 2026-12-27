const ALLOWED_ORIGINS = new Set([
  'https://fshfthr-debug.github.io',
  'http://127.0.0.1:5173',
  'http://localhost:5173',
  'http://127.0.0.1:5174',
  'http://localhost:5174',
  'http://127.0.0.1:5175',
  'http://localhost:5175',
  'capacitor://localhost',
]);

function corsHeaders(request) {
  const origin = request.headers.get('origin');
  const headers = {
    'content-type': 'application/json',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-credentials': 'true',
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers['access-control-allow-origin'] = origin;
    headers['vary'] = 'Origin';
  }
  return headers;
}

function json(data, status = 200, request, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(request), ...extraHeaders },
  });
}

async function ensureTables(env) {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'crew',
      created_at TEXT NOT NULL
    )`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    )`,
  ).run();
  try {
    await env.DB.prepare('ALTER TABLE sessions ADD COLUMN expires_at TEXT').run();
  } catch {
    // Column already exists.
  }
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS captures (
      project_id TEXT NOT NULL,
      capture_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      PRIMARY KEY (project_id, capture_id)
    )`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS pilot_inquiries (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      company TEXT NOT NULL,
      role TEXT NOT NULL,
      contact TEXT NOT NULL,
      location TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS crew_locations (
      project_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      accuracy REAL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, user_id)
    )`,
  ).run();
  try {
    await env.DB.prepare('ALTER TABLE captures ADD COLUMN owner_id TEXT').run();
  } catch {
    // Column already exists.
  }
  try {
    await env.DB.prepare('ALTER TABLE users ADD COLUMN role TEXT').run();
  } catch {
    // Column already exists.
  }
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS conflicts (
      project_id TEXT NOT NULL,
      capture_id TEXT NOT NULL,
      server_payload TEXT NOT NULL,
      client_payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      PRIMARY KEY (project_id, capture_id)
    )`,
  ).run();
  try {
    await env.DB.prepare("UPDATE users SET role = 'crew' WHERE role IS NULL").run();
  } catch {
    // Ignore.
  }
}

function b64(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 10000, hash: 'SHA-256' },
    key,
    256,
  );
  return b64(bits);
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return b64(bytes.buffer);
}

function cookieHeader(token, maxAge) {
  const parts = [
    `stp_sync_token=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Secure',
    'SameSite=None',
    'Path=/',
  ];
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  return parts.join('; ');
}

function readCookie(request, name) {
  const cookie = request.headers.get('cookie') || '';
  const match = cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[1]) : '';
}

async function getUserByToken(env, token) {
  if (!token) return null;
  const row = await env.DB.prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?').bind(token).first();
  if (!row) return null;
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  return row.user_id;
}

async function getUserRole(env, userId) {
  if (!userId) return 'crew';
  const row = await env.DB.prepare('SELECT role FROM users WHERE id = ?').bind(userId).first();
  return row && row.role ? row.role : 'crew';
}

function expiryDate() {
  return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }
    const url = new URL(request.url);
    if (url.pathname === '/health') return json({ ok: true }, 200, request);
    await ensureTables(env);

    if (url.pathname === '/register' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400, request); }
      const username = typeof body?.username === 'string' ? body.username.trim() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!username || !password) return json({ error: 'username and password required' }, 400, request);
      const existing = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
      if (existing) return json({ error: 'User exists' }, 409, request);
      const salt = randomToken();
      const hash = await hashPassword(password, salt);
      const id = randomToken();
      const now = new Date().toISOString();
      const managerNames = (typeof env?.MANAGER_USERNAMES === 'string' ? env.MANAGER_USERNAMES : '').split(',').map((s) => s.trim()).filter(Boolean);
      const role = managerNames.includes(username) ? 'manager' : 'crew';
      await env.DB.prepare('INSERT INTO users (id, username, password_hash, salt, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, username, hash, salt, role, now).run();
      const token = randomToken();
      await env.DB.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(token, id, now, expiryDate()).run();
      return json({ ok: true, userId: id }, 200, request, { 'set-cookie': cookieHeader(token) });
    }

    if (url.pathname === '/login' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400, request); }
      const username = typeof body?.username === 'string' ? body.username.trim() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      const user = await env.DB.prepare('SELECT id, password_hash, salt FROM users WHERE username = ?').bind(username).first();
      if (!user) return json({ error: 'Invalid credentials' }, 401, request);
      const hash = await hashPassword(password, user.salt);
      if (hash !== user.password_hash) return json({ error: 'Invalid credentials' }, 401, request);
      const token = randomToken();
      const now = new Date().toISOString();
      await env.DB.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(token, user.id, now, expiryDate()).run();
      return json({ ok: true, userId: user.id }, 200, request, { 'set-cookie': cookieHeader(token) });
    }

    if (url.pathname === '/logout' && request.method === 'POST') {
      const token = readCookie(request, 'stp_sync_token');
      if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
      return json({ ok: true }, 200, request, { 'set-cookie': cookieHeader('', 0) });
    }

    if (url.pathname === '/api/public/pilot-inquiry' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400, request); }
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      const company = typeof body?.company === 'string' ? body.company.trim() : '';
      const role = typeof body?.role === 'string' ? body.role.trim() : '';
      const contact = typeof body?.contact === 'string' ? body.contact.trim() : '';
      const location = typeof body?.location === 'string' ? body.location.trim() : '';
      if (!name || !company || !role || !contact || !location) {
        return json({ error: 'All fields are required' }, 400, request);
      }
      const id = randomToken();
      const now = new Date().toISOString();
      await env.DB.prepare(
        'INSERT INTO pilot_inquiries (id, name, company, role, contact, location, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(id, name, company, role, contact, location, now).run();

      // Notify admins through a configured webhook (optional).
      const webhookUrl = typeof env?.PILOT_WEBHOOK_URL === 'string' ? env.PILOT_WEBHOOK_URL.trim() : '';
      if (webhookUrl) {
        try {
          await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id, name, company, role, contact, location, createdAt: now }),
          });
        } catch {
          // Do not fail the inquiry if the webhook is unavailable.
        }
      }

      return json({ ok: true, id }, 200, request);
    }

    if (url.pathname === '/me' && request.method === 'GET') {
      const token = readCookie(request, 'stp_sync_token');
      const userId = await getUserByToken(env, token);
      if (!userId) return json({ error: 'Unauthorized' }, 401, request);
      const role = await getUserRole(env, userId);
      return json({ ok: true, userId, role }, 200, request);
    }

    if (url.pathname === '/locations' && request.method === 'POST') {
      const token = readCookie(request, 'stp_sync_token');
      const userId = await getUserByToken(env, token);
      if (!userId) return json({ error: 'Unauthorized' }, 401, request);
      let body;
      try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400, request); }
      const projectId = typeof body?.projectId === 'string' ? body.projectId.trim() : '';
      const lat = Number(body?.lat);
      const lon = Number(body?.lon);
      const accuracy = body?.accuracy == null ? null : Number(body.accuracy);
      if (!projectId || !Number.isFinite(lat) || !Number.isFinite(lon)) return json({ error: 'projectId, lat and lon required' }, 400, request);
      const now = new Date().toISOString();
      await env.DB.prepare(
        'INSERT OR REPLACE INTO crew_locations (project_id, user_id, lat, lon, accuracy, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(projectId, userId, lat, lon, accuracy, now).run();
      return json({ ok: true }, 200, request);
    }

    if (url.pathname === '/locations' && request.method === 'GET') {
      const token = readCookie(request, 'stp_sync_token');
      const userId = await getUserByToken(env, token);
      if (!userId) return json({ error: 'Unauthorized' }, 401, request);
      const projectId = (url.searchParams.get('projectId') || '').trim();
      if (!projectId) return json({ error: 'projectId required' }, 400, request);
      const rows = await env.DB.prepare('SELECT user_id, lat, lon, accuracy, updated_at FROM crew_locations WHERE project_id = ?').bind(projectId).all();
      return json({ locations: (rows.results || []).map((r) => ({ userId: r.user_id, lat: r.lat, lon: r.lon, accuracy: r.accuracy, updatedAt: r.updated_at })) }, 200, request);
    }

    if (url.pathname === '/audit' && request.method === 'GET') {
      const token = readCookie(request, 'stp_sync_token');
      const userId = await getUserByToken(env, token);
      if (!userId) return json({ error: 'Unauthorized' }, 401, request);
      const projectId = (url.searchParams.get('projectId') || '').trim();
      if (!projectId) return json({ error: 'projectId required' }, 400, request);
      const role = await getUserRole(env, userId);
      let rows;
      try {
        if (role === 'manager') {
          rows = await env.DB.prepare('SELECT capture_id, payload, created_at, owner_id FROM captures WHERE project_id = ? ORDER BY created_at').bind(projectId).all();
        } else {
          rows = await env.DB.prepare('SELECT capture_id, payload, created_at, owner_id FROM captures WHERE project_id = ? AND (owner_id = ? OR owner_id IS NULL) ORDER BY created_at').bind(projectId, userId).all();
        }
      } catch (e) {
        return json({ error: 'fetch failed: ' + (e?.message || String(e)) }, 500, request);
      }
      const entries = (rows.results || []).map((r) => {
        let type = 'unknown';
        try { type = JSON.parse(r.payload)?.type || type; } catch {}
        return { captureId: r.capture_id, ownerId: r.owner_id || 'unknown', createdAt: r.created_at, type };
      });
      return json({ entries }, 200, request);
    }

    if (url.pathname === '/conflicts' && request.method === 'GET') {
      const token = readCookie(request, 'stp_sync_token');
      const userId = await getUserByToken(env, token);
      if (!userId) return json({ error: 'Unauthorized' }, 401, request);
      const projectId = (url.searchParams.get('projectId') || '').trim();
      if (!projectId) return json({ error: 'projectId required' }, 400, request);
      const role = await getUserRole(env, userId);
      if (role !== 'manager') return json({ error: 'Forbidden' }, 403, request);
      const rows = await env.DB.prepare("SELECT capture_id, server_payload, client_payload, created_at FROM conflicts WHERE project_id = ? AND status = 'open' ORDER BY created_at").bind(projectId).all();
      const items = (rows.results || []).map((r) => ({
        captureId: r.capture_id,
        server: JSON.parse(r.server_payload),
        client: JSON.parse(r.client_payload),
        createdAt: r.created_at,
      }));
      return json({ conflicts: items }, 200, request);
    }

    if (url.pathname === '/conflicts/resolve' && request.method === 'POST') {
      const token = readCookie(request, 'stp_sync_token');
      const userId = await getUserByToken(env, token);
      if (!userId) return json({ error: 'Unauthorized' }, 401, request);
      const role = await getUserRole(env, userId);
      if (role !== 'manager') return json({ error: 'Forbidden' }, 403, request);
      let body;
      try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400, request); }
      const projectId = typeof body?.projectId === 'string' ? body.projectId.trim() : '';
      const captureId = typeof body?.captureId === 'string' ? body.captureId.trim() : '';
      const action = typeof body?.action === 'string' ? body.action : '';
      if (!projectId || !captureId) return json({ error: 'projectId and captureId required' }, 400, request);
      const row = await env.DB.prepare('SELECT server_payload, client_payload FROM conflicts WHERE project_id = ? AND capture_id = ?').bind(projectId, captureId).first();
      if (!row) return json({ error: 'Conflict not found' }, 404, request);
      if (action === 'keep-client') {
        await env.DB.prepare('UPDATE captures SET payload = ? WHERE project_id = ? AND capture_id = ?').bind(row.client_payload, projectId, captureId).run();
      } else if (action === 'merge') {
        const merged = body?.merged;
        if (!merged || typeof merged !== 'object') return json({ error: 'merged payload required' }, 400, request);
        await env.DB.prepare('UPDATE captures SET payload = ? WHERE project_id = ? AND capture_id = ?').bind(JSON.stringify(merged), projectId, captureId).run();
      }
      // keep-server: no capture change.
      await env.DB.prepare("UPDATE conflicts SET status = 'resolved' WHERE project_id = ? AND capture_id = ?").bind(projectId, captureId).run();
      return json({ ok: true }, 200, request);
    }

    if (url.pathname !== '/sync' || request.method !== 'POST') return json({ error: 'Not found' }, 404, request);

    const token = readCookie(request, 'stp_sync_token');
    const userId = await getUserByToken(env, token);
    if (!userId) return json({ error: 'Unauthorized' }, 401, request);

    let body;
    try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400, request); }
    const projectId = typeof body?.projectId === 'string' ? body.projectId.trim() : '';
    if (!projectId) return json({ error: 'projectId required' }, 400, request);

    const incoming = Array.isArray(body.captures) ? body.captures : [];
    let existing;
    try {
      existing = await env.DB.prepare('SELECT capture_id FROM captures WHERE project_id = ?').bind(projectId).all();
    } catch (e) {
      return json({ error: 'select failed: ' + (e?.message || String(e)) }, 500, request);
    }
    const existingIds = new Set((existing.results || []).map((r) => r.capture_id));
    const conflicts = [];
    for (const c of incoming) {
      if (!c || typeof c.id !== 'string') continue;
      if (existingIds.has(c.id)) {
        conflicts.push(c.id);
        try {
          const serverRow = await env.DB.prepare('SELECT payload FROM captures WHERE project_id = ? AND capture_id = ?').bind(projectId, c.id).first();
          const serverPayload = serverRow && serverRow.payload ? serverRow.payload : '{}';
          await env.DB.prepare('INSERT INTO conflicts (project_id, capture_id, server_payload, client_payload, status, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, capture_id) DO UPDATE SET client_payload = excluded.client_payload, created_at = excluded.created_at, status = \'open\'')
            .bind(projectId, c.id, serverPayload, JSON.stringify(c), 'open', new Date().toISOString()).run();
        } catch {
          // Do not fail sync if conflict storage fails.
        }
        continue;
      }
      try {
        await env.DB.prepare('INSERT INTO captures (project_id, capture_id, payload, created_at, owner_id) VALUES (?, ?, ?, ?, ?)')
          .bind(projectId, c.id, JSON.stringify(c), typeof c.createdAt === 'string' ? c.createdAt : new Date().toISOString(), userId)
          .run();
      } catch (e) {
        return json({ error: 'insert failed: ' + (e?.message || String(e)) }, 500, request);
      }
    }
    const role = await getUserRole(env, userId);
    let all;
    try {
      if (role === 'manager') {
        all = await env.DB.prepare('SELECT payload FROM captures WHERE project_id = ? ORDER BY created_at').bind(projectId).all();
      } else {
        all = await env.DB.prepare('SELECT payload FROM captures WHERE project_id = ? AND (owner_id = ? OR owner_id IS NULL) ORDER BY created_at').bind(projectId, userId).all();
      }
    } catch (e) {
      return json({ error: 'fetch failed: ' + (e?.message || String(e)) }, 500, request);
    }
    if (conflicts.length > 0) {
      const webhookUrl = typeof env?.CONFLICT_WEBHOOK_URL === 'string' ? env.CONFLICT_WEBHOOK_URL.trim() : (typeof env?.PILOT_WEBHOOK_URL === 'string' ? env.PILOT_WEBHOOK_URL.trim() : '');
      if (webhookUrl) {
        try {
          await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ type: 'sync-conflict', projectId, conflicts, createdAt: new Date().toISOString() }),
          });
        } catch {
          // Do not fail the sync if the webhook is unavailable.
        }
      }
    }

    return json({
      captures: (all.results || []).map((r) => JSON.parse(r.payload)),
      conflicts,
    }, 200, request);
  },
};
