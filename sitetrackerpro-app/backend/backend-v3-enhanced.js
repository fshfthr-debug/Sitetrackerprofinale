
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const { calculateEarthworksVolumes } = require('./earthworks');
const { createAiModule } = require('./ai');
const { emailDeliveryChannel, sendPasswordResetEmail } = require('./email');
const { createStorage, describeStorageFailure } = require('./storage');
const { createObjectStorage } = require('./services/objectStorage');
const { createFieldEvidenceModule } = require('./routes/fieldEvidence');
const { detectFileType } = require('./lib/file-signatures');
const totp = require('./totp');
const mfa = require('./mfa');
const audit = require('./audit');
const AUDIT = audit.ACTIONS;
const demoProject = require('./demo-project');
const taxAuditModule = require('./tax-audit');
const {
  CONTROL_POINT_STATUSES,
  INITIAL_CONTROL_POINT_STATUSES,
  canManageControlPointStatus,
  normaliseStatus,
  validateControlPointRows
} = require('./control-points');
require('dotenv').config();

// Initialize Express
const app = express();

// ==================== SECURITY HEADERS ====================
// Applied to every response, including the built frontend the API serves.
app.disable('x-powered-by');

// Public raster tile hosts used by the basemap switcher (see frontend/src/gis/basemaps.js).
// Keep the two lists in step: a host missing here fails silently as a blank map.
const TILE_HOSTS = [
  'https://tile.openstreetmap.org',
  'https://*.tile.openstreetmap.org',
  'https://server.arcgisonline.com',
  'https://*.tile.opentopomap.org',
  'https://basemaps.cartocdn.com',
  'https://*.basemaps.cartocdn.com',
  // MapTiler vector styles, styles' sprites/glyphs and raster tiles. The key comes from the
  // environment at runtime (GET /api/config); these hosts must be allowed or the map stays blank.
  'https://api.maptiler.com',
  'https://*.maptiler.com'
];

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      // The frontend, its assets and the API are all on this one origin. MapLibre's image source
      // fetches the authenticated hillshade after we turn it into a data:/blob: URL.
      // web-ifc instantiates its WebAssembly geometry engine in the browser. This
      // permits WASM compilation only; it does not enable eval() for JavaScript.
      scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
      // Raster basemaps pull tiles from public tile services, so those hosts must be
      // allowed here and in imgSrc. Without them the browser silently drops every tile.
      connectSrc: ["'self'", 'data:', 'blob:', ...TILE_HOSTS],
      // MapLibre creates its workers from blob: URLs.
      workerSrc: ["'self'", "blob:"],
      childSrc: ["'self'", "blob:"],
      // Sprites and generated previews are local or data: URLs.
      imgSrc: ["'self'", "data:", "blob:", ...TILE_HOSTS],
      // The app is never embedded in another page.
      frameAncestors: ["'none'"],
      // Switched off deliberately: on a plain-HTTP deployment (no domain yet) this
      // rewrites asset URLs to https:// and the page loads with no script or CSS.
      upgradeInsecureRequests: null
    }
  },
  crossOriginEmbedderPolicy: false,   // nothing here needs cross-origin isolation
  frameguard: { action: 'deny' },
  // Strict-origin sends the origin but never the path, query string or API keys on outbound
  // requests, and still protects the app from leaking referrers to map tile providers.
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));

// ==================== CORS ====================
// Only the browser origins listed in CORS_ORIGIN (comma separated) may read API
// responses. Same-origin requests need no CORS at all, so an empty list is the safe
// default for the single-service deployment. A "*" wildcard is refused on purpose.
const ALLOWED_ORIGINS = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map(value => value.trim().replace(/\/+$/, ''))
  .filter(value => value && value !== '*');

if ((process.env.CORS_ORIGIN || '').includes('*')) {
  console.warn('⚠️ CORS_ORIGIN contains "*", which is not accepted. List real origins instead.');
}

const normaliseOrigin = (origin) => String(origin || '').trim().replace(/\/+$/, '');

app.use(cors({
  origin(origin, callback) {
    // No Origin header: curl, same-origin GETs, server-to-server. No cross-origin
    // risk, and blocking these would break ordinary use.
    if (!origin) return callback(null, true);
    // Echo the configured value, never the raw header, so only a known origin is
    // ever reflected back.
    const requested = normaliseOrigin(origin);
    return callback(null, ALLOWED_ORIGINS.includes(requested) ? requested : false);
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  maxAge: 600
}));

app.use(express.json({ limit: '50mb' }));
// Resolved from this file, not the current directory, so the built frontend is
// found however the host starts the process.
app.use(express.static(path.join(__dirname, 'public')));
// Self-hosted basemap data (PMTiles/GeoJSON extracts). Public, like any map tile, and same-origin
// so the strict connect-src policy holds. Generated by scripts/build-basemap.js.
app.get('/basemaps/addis-osm.json', (req, res, next) => {
  const compressed = path.join(__dirname, 'basemaps', 'addis-osm.json.gz');
  if (/\bgzip\b/.test(req.headers['accept-encoding'] || '') && fs.existsSync(compressed)) {
    res.set('Content-Type', 'application/json; charset=UTF-8');
    res.set('Content-Encoding', 'gzip');
    res.set('Vary', 'Accept-Encoding');
    res.set('Cache-Control', 'public, max-age=3600');
    return res.sendFile(compressed);
  }
  return next();
});
app.use('/basemaps', express.static(path.join(__dirname, 'basemaps'), { maxAge: '1h', fallthrough: true }));

// Behind Caddy/nginx the client IP arrives in X-Forwarded-For. Without this every
// request looks like it came from the proxy, so one person guessing passwords would
// lock out everyone. TRUST_PROXY=false when the API is exposed directly.
if (process.env.TRUST_PROXY !== 'false') {
  app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
}

// Initialize Multer for file uploads. The folder is created at boot because some
// hosts start the app in a clean checkout that has no uploads directory, and
// multer fails every upload when its destination is missing.
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, 'uploads'));
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Binary uploads (BIM models, DEM GeoTIFFs) go to S3-compatible object storage when S3_BUCKET
// is configured, and stay on the uploads volume otherwise. Multer always stages the request on
// this disk first, so a large upload is streamed to the bucket rather than buffered in memory.
const storage = createStorage({ rootDir: UPLOAD_DIR });
// The evidence module's three-call storage API (upload with SHA-256, presigned URL, health
// probe) over the instance above, so there is still exactly one S3 client in the process.
const objectStorage = createObjectStorage({ storage });
console.log('📦 Storage: ' + storage.describe());

const upload = multer({ 
  dest: UPLOAD_DIR,
  limits: { fileSize: 100 * 1024 * 1024 } // 100MB
});

// The BIM take-off upload checks the extension in multer's fileFilter, which runs on the request
// stream before anything is written to disk. It used to check after the file had been stored and
// a bim_models row inserted, so a rejected file left both behind.
const bimUpload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const extension = path.extname(String(file.originalname || '')).toLowerCase();
    // SUPPORTED_TAKEOFF_EXTENSIONS is declared below; this closure runs per request, long after
    // module evaluation, so the value is ready by then.
    if (!SUPPORTED_TAKEOFF_EXTENSIONS.includes(extension)) {
      const err = new Error('Cannot read ' + (extension || 'this file type') + '. Export a CSV or TSV quantity take-off from your BIM tool.');
      err.code = 'UNSUPPORTED_FILE_TYPE';
      err.supportedExtensions = SUPPORTED_TAKEOFF_EXTENSIONS;
      return cb(err);
    }
    cb(null, true);
  }
});

function receiveBimUpload(req, res, next) {
  bimUpload.single('file')(req, res, err => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ success: false, error: 'Models are limited to 100 MB.' });
    }
    if (err.code === 'UNSUPPORTED_FILE_TYPE') {
      return res.status(415).json({ success: false, error: err.message, supportedExtensions: err.supportedExtensions });
    }
    return next(err);
  });
}

// Initialize PostgreSQL Pool
//
// Managed providers (Neon, Supabase, Render, Aiven) hand you ONE URL instead of
// five separate settings, so DATABASE_URL is accepted and wins when present.
//
// Self-hosted PostgreSQL normally runs without TLS; managed providers refuse
// unencrypted connections. TLS is therefore turned on when DB_SSL=true or when the
// URL asks for it (sslmode=require). Their certificates are not in the node trust
// store, hence rejectUnauthorized: false — only acceptable because the traffic is
// still encrypted, not authenticated.
const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
const DB_WANTS_SSL = process.env.DB_SSL === 'true' ||
  /[?&]sslmode=(require|verify-ca|verify-full)/i.test(DATABASE_URL);

const pool = new Pool({
  ...(DATABASE_URL
    ? { connectionString: DATABASE_URL }
    : {
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        host: process.env.DB_HOST,
        port: process.env.DB_PORT,
        database: process.env.DB_NAME
      }),
  ssl: DB_WANTS_SSL && process.env.DB_SSL !== 'false' ? { rejectUnauthorized: false } : undefined
});

// JWT Secret
// ==================== CONFIGURATION GUARDS ====================
// A publicly known signing key lets anybody mint a login token for any account, so
// the app refuses to start instead of running insecurely.
const PLACEHOLDER_SECRETS = new Set([
  'your-secret-key-change-in-production',
  'your-super-secret-jwt-key-change-in-production-12345',
  'replace-with-output-of-openssl-rand-hex-32',
  'changeme', 'change-me', 'secret', 'jwt-secret', 'sitetrackerpro'
]);

function requireJwtSecret() {
  const secret = process.env.JWT_SECRET;
  const problems = [];

  if (!secret) {
    problems.push('JWT_SECRET is not set.');
  } else if (secret !== secret.trim()) {
    problems.push('JWT_SECRET has leading or trailing spaces.');
  } else if (secret.length < 32) {
    problems.push('JWT_SECRET must be at least 32 characters (this one is ' + secret.length + ').');
  } else if (PLACEHOLDER_SECRETS.has(secret.toLowerCase())) {
    problems.push('JWT_SECRET is still an example or placeholder value.');
  } else if (new Set(secret).size < 8) {
    problems.push('JWT_SECRET repeats too few distinct characters.');
  }

  if (problems.length > 0) {
    console.error('\n❌ Refusing to start: ' + problems.join(' '));
    console.error('   Generate a real key with:  openssl rand -hex 32');
    console.error('   Then set it as JWT_SECRET (DEPLOYMENT.md, section 0).\n');
    process.exit(1);
  }

  return secret;
}

const JWT_SECRET = requireJwtSecret();

// Multi-tenant authorization: token versioning, company scoping, project collaborators and
// subscription tiers. The schema it reads is database/migrations/002_multitenant_and_tiers.sql.
const createAuthorization = require('./authorization');
const authz = createAuthorization({ pool, jwt, secret: JWT_SECRET });

// ==================== ERROR REPORTING ====================
// Responses never carry database text, table names or stack traces - those tell an
// attacker exactly how the app is built. The full error is logged on the server,
// where the person running the deployment can see it.
const serverError = (res, where, err) => {
  console.error('[' + new Date().toISOString() + '] ' + where + ' failed:', err);

  // A storage failure is the one 500 the person at the browser can act on, so it names its
  // cause instead of hiding behind "something went wrong". Only a fixed sentence is echoed,
  // never a key, a URL or anything the storage service sent back.
  const storageHint = describeStorageFailure(err);
  if (storageHint) {
    return res.status(500).json({
      error: 'The file could not be stored: ' + storageHint + '.',
      code: 'storage_failed'
    });
  }

  return res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
};

// ==================== PASSWORD POLICY ====================
// Length does the real work (NIST SP 800-63B), so there is no forced symbol soup.
// What is refused: short passwords, obvious ones, the account's own email, a single
// repeated pattern, and anything longer than bcrypt can actually read (72 bytes -
// bcrypt silently ignores the rest, which would let two different passwords match).
const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_BYTES = 72;

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', 'password1234', 'passw0rd', 'p@ssw0rd',
  '123456789012', '1234567890123', '12345678910', 'qwertyuiopas', 'qwerty123456',
  'administrator', 'letmein12345', 'welcome123456', 'changeme1234', 'iloveyou1234',
  'sitetrackerpro', 'construction', 'construction1', 'abyssinia1234'
]);

// Returns a list of readable problems; empty means the password is acceptable.
function validatePassword(password, email) {
  if (typeof password !== 'string' || password.length === 0) {
    return ['A password is required.'];
  }

  const problems = [];
  const characters = Array.from(password);
  const lower = password.toLowerCase();

  if (characters.length < PASSWORD_MIN_LENGTH) {
    problems.push('Use at least ' + PASSWORD_MIN_LENGTH + ' characters.');
  }

  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) {
    problems.push('That password is too long - keep it under ' + PASSWORD_MAX_BYTES + ' characters.');
  }

  if (password !== password.trim()) {
    problems.push('Remove spaces from the start or end of the password.');
  }

  if (COMMON_PASSWORDS.has(lower)) {
    problems.push('That password is too common. Choose something less guessable.');
  }

  if (new Set(characters).size < 4) {
    problems.push('Use a mix of characters, not the same pattern repeated.');
  }

  const emailName = String(email || '').split('@')[0].toLowerCase();
  if (emailName.length >= 4 && lower.includes(emailName)) {
    problems.push('Do not use your email address inside the password.');
  }

  return problems;
}

// ==================== RATE LIMITING ====================
// Failed sign-ins are the cheapest thing to brute-force, so they get the tightest
// budget. Successful logins are not counted, so normal use is never punished.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: 'Too many failed sign-in attempts. Please wait 15 minutes and try again.' }
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many accounts created from this network. Please try again later.' }
});

// A reset request sends email, so it is throttled per network the same way.
const forgotLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: Number(process.env.FORGOT_MAX_PER_HOUR) || 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many reset requests. Please wait an hour and try again.' }
});

// Guessing a reset token is infeasible (32 random bytes), but the endpoint is
// still capped so a script cannot hammer the database through it.
const resetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait an hour and request a new link.' }
});

// Six digits are guessable given unlimited tries, so the second step is capped as tightly as
// the password step.
const mfaLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many code attempts. Please wait 15 minutes and try again.' }
});

// The limiter above works per network address. Someone with a pool of addresses
// could still hammer a single account, so failures are also counted per account.
// Unknown addresses are counted exactly like real ones and get the same reply, so
// the lockout cannot be used to discover which accounts exist.
const ACCOUNT_MAX_FAILS = Number(process.env.LOGIN_MAX_FAILS) || 5;
const ACCOUNT_WINDOW_MS = (Number(process.env.LOGIN_LOCK_MINUTES) || 15) * 60 * 1000;
const accountFailures = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of accountFailures) {
    if (now - entry.lastAt > ACCOUNT_WINDOW_MS) accountFailures.delete(key);
  }
}, 5 * 60 * 1000).unref();

function accountLockRemainingMs(email) {
  const entry = accountFailures.get(email);
  if (!entry) return 0;
  if (Date.now() - entry.lastAt > ACCOUNT_WINDOW_MS) {
    accountFailures.delete(email);
    return 0;
  }
  return entry.count >= ACCOUNT_MAX_FAILS ? entry.lastAt + ACCOUNT_WINDOW_MS - Date.now() : 0;
}

function recordAccountFailure(email) {
  const entry = accountFailures.get(email) || { count: 0, lastAt: 0 };
  entry.count += 1;
  entry.lastAt = Date.now();
  accountFailures.set(email, entry);
}

const clearAccountFailures = (email) => accountFailures.delete(email);

// Hashed once at boot so comparing against it costs the same as a real check. When
// the address does not exist we still run a comparison, so "no such account" and
// "wrong password" take about the same time and cannot be told apart.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(require('crypto').randomBytes(24).toString('hex'), 10);

// ==================== NUMERIC HELPERS ====================
// PostgreSQL returns DECIMAL/NUMERIC columns (and COUNT()) as strings, e.g. "6000.00".
// Convert them at the API boundary so every response holds real numbers.
const toNum = (value, fallback = 0) => {
  const parsed = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

// Budget allocation shares. These MUST total 1.00 (100% of the project budget).
// The guard below fails fast at boot so the split can never drift again.
const BUDGET_SPLIT = {
  materials: 0.59,
  labor: 0.31,
  equipment: 0.05,
  contingency: 0.05
};

const BUDGET_SPLIT_TOTAL = Object.values(BUDGET_SPLIT).reduce((sum, share) => sum + share, 0);
if (Math.abs(BUDGET_SPLIT_TOTAL - 1) > 1e-9) {
  throw new Error(`BUDGET_SPLIT must total 1.00 (100%), but totals ${BUDGET_SPLIT_TOTAL}`);
}

// ==================== TASK-OFF (CSV / TSV) PARSER ====================
// Turns an exported quantity take-off into bim_components rows. No external
// parser dependency: this handles quoted fields, embedded commas, CRLF, BOM and
// thousands separators ("1,250.50" and "12 m³").
const MAX_IMPORT_ROWS = 2000;
const SUPPORTED_TAKEOFF_EXTENSIONS = ['.csv', '.tsv', '.txt'];

const HEADER_ALIASES = {
  component_name: ['component', 'component name', 'name', 'element', 'element name', 'item', 'description', 'material description'],
  material_type: ['material', 'material type', 'type', 'category', 'material category'],
  quantity: ['quantity', 'qty', 'volume', 'area', 'length', 'count', 'amount', 'total'],
  unit: ['unit', 'uom', 'units', 'measure'],
  phase: ['phase', 'stage', 'level', 'zone', 'storey', 'work package']
};

const normaliseKey = (value) => String(value ?? '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();

// Splits delimited text into rows of cells, honouring quoted fields.
function parseDelimited(text) {
  const clean = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const firstLine = clean.split('\n').find(line => line.trim() !== '') || '';

  const delimiter = [',', '\t', ';']
    .map(candidate => ({ candidate, count: firstLine.split(candidate).length - 1 }))
    .sort((a, b) => b.count - a.count)[0].candidate;

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const char = clean[i];

    if (inQuotes) {
      if (char === '"') {
        if (clean[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') { inQuotes = true; continue; }
    if (char === delimiter) { row.push(field); field = ''; continue; }
    if (char === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }

    field += char;
  }

  row.push(field);
  rows.push(row);

  return rows.filter(cells => cells.some(cell => String(cell).trim() !== ''));
}

// Finds the column index of each known field in a header row (-1 when absent).
function mapHeaderRow(row) {
  const indexes = { component_name: -1, material_type: -1, quantity: -1, unit: -1, phase: -1 };

  (row || []).forEach((cell, columnIndex) => {
    const key = normaliseKey(cell);
    if (!key) return;

    Object.entries(HEADER_ALIASES).forEach(([field, aliases]) => {
      if (indexes[field] === -1 && aliases.includes(key)) indexes[field] = columnIndex;
    });
  });

  return indexes;
}

// "1,250.50", "12 m³", 12.5 -> 12.5 ; "abc", "" -> null
function parseQuantity(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;

  const cleaned = String(raw ?? '').replace(/[^0-9.-]/g, '');
  if (cleaned === '' || cleaned === '-' || cleaned === '.' || cleaned === '-.') return null;

  const parsed = parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

// Maps parsed rows onto bim_components records, reporting unusable rows instead
// of silently dropping them.
function rowsToComponents(rows) {
  const components = [];
  const errors = [];

  if (!rows || rows.length === 0) {
    return { components, errors: [{ row: 0, message: 'No rows found in the file.' }] };
  }

  const headerIndexes = mapHeaderRow(rows[0]);
  const hasHeader = Object.values(headerIndexes).some(index => index >= 0);
  const indexes = hasHeader
    ? headerIndexes
    : { component_name: 0, material_type: 1, quantity: 2, unit: 3, phase: 4 };
  const dataRows = hasHeader ? rows.slice(1) : rows;

  if (!hasHeader) {
    errors.push({
      row: 1,
      message: 'No recognised header row: columns were read as component, material, quantity, unit, phase.'
    });
  }

  if (dataRows.length > MAX_IMPORT_ROWS) {
    return {
      components: [],
      errors: [{
        row: 0,
        message: `Too many rows (${dataRows.length}). Split the take-off into files of ${MAX_IMPORT_ROWS} rows or fewer.`
      }]
    };
  }

  dataRows.forEach((row, index) => {
    const lineNumber = hasHeader ? index + 2 : index + 1;
    const pick = (field) => (indexes[field] >= 0 ? String(row[indexes[field]] ?? '').trim() : '');

    const rawQuantity = pick('quantity');
    const quantity = parseQuantity(rawQuantity);

    if (quantity === null) {
      errors.push({ row: lineNumber, message: `Quantity "${rawQuantity}" is not a number` });
      return;
    }

    if (!(quantity > 0)) {
      errors.push({ row: lineNumber, message: `Quantity must be greater than zero (got ${quantity})` });
      return;
    }

    components.push({
      component_name: pick('component_name') || `Component ${lineNumber}`,
      material_type: pick('material_type') || 'Unspecified',
      quantity: Math.round(quantity * 100) / 100,
      unit: pick('unit') || 'units',
      phase: pick('phase') || null
    });
  });

  return { components, errors };
}

// Inserts parsed components in a single statement (atomic).
async function insertComponents(projectId, components) {
  if (components.length === 0) return [];

  const placeholders = [];
  const params = [];

  components.forEach((component, index) => {
    const base = index * 6;
    placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6})`);
    params.push(
      projectId,
      component.component_name,
      component.material_type,
      component.quantity,
      component.unit,
      component.phase
    );
  });

  const result = await pool.query(
    `INSERT INTO bim_components (project_id, component_name, material_type, quantity, unit, phase)
     VALUES ${placeholders.join(', ')}
     RETURNING *`,
    params
  );

  return result.rows.map(row => ({ ...row, quantity: toNum(row.quantity) }));
}

// Ownership check for the two routes that predate requireProjectAccess (project delete and the
// BIM upload): a token alone still grants nothing, and the caller must be in the project's
// owning company. user_id remains the creator, not the access rule.
async function userOwnsProject(userId, projectId) {
  if (!userId || !projectId) return false;
  const result = await pool.query(
    `SELECT 1 FROM projects p JOIN users u ON u.id = $2
      WHERE p.id = $1 AND u.company_id = p.company_id`,
    [projectId, userId]
  );
  return result.rows.length > 0;
}

// The rule lives in authorization.js: the project's owning company, or an explicit
// project_members grant for the caller's company or account with a role the route allows.
// Kept as a wrapper so the modules that receive it as a parameter keep their signature.
function requireProjectAccess(getProjectId, allowedRoles) {
  return authz.requireProjectAccess(getProjectId, allowedRoles);
}

// Status changes are a verification decision, not an edit. Keep the owner check
// separate from ordinary project access so a future sharing feature cannot
// accidentally let every project reader verify a survey point.
function requireProjectOwner(getProjectId) {
  return async (req, res, next) => {
    try {
      const projectId = getProjectId(req);
      if (!projectId) return res.status(400).json({ error: 'projectId is required' });

      const result = await pool.query('SELECT user_id FROM projects WHERE id = $1', [projectId]);
      if (result.rows.length === 0) return res.status(404).json({ error: 'Project not found' });
      if (!canManageControlPointStatus(req.userId, result.rows[0].user_id)) {
        return res.status(404).json({ error: 'Project not found' });
      }

      req.projectId = projectId;
      req.projectOwnerId = result.rows[0].user_id;
      next();
    } catch (err) {
      serverError(res, req.method + ' ' + req.path, err);
    }
  };
}

// Snapshot the actor into the audit row so the history survives a renamed or
// deleted account. The foreign key is still useful for joins while it exists.
async function getUserIdentity(userId, db = pool) {
  const result = await db.query('SELECT id, full_name, email FROM users WHERE id = $1', [userId]);
  return result.rows[0] || { id: userId || null, full_name: null, email: null };
}

async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* original error wins */ }
    throw err;
  } finally {
    client.release();
  }
}

// ==================== SUBSCRIPTION GATES ====================
// Registered before the modules that own these paths, because Express applies middleware in
// registration order. verifyToken is hoisted, and the route's own verifyToken reuses the
// account this gate already resolved, so a request still costs one user lookup.
//
//   premium    cad_bim (BIM import, conversion, GLB) and dem_terrain (DEM, cut & fill)
//   enterprise fraud_engine (payment risk) and market_price_benchmarks (regional prices)
//
// GIS, survey points, materials, progress and machinery are pro features and carry no gate.
app.use('/api/bim', verifyToken, authz.requireTierFeature('cad_bim'));
app.use('/api/terrain', verifyToken, authz.requireTierFeature('dem_terrain'));
app.use('/api/projects/:id/terrain', verifyToken, authz.requireTierFeature('dem_terrain'));
app.use('/api/fraud-detection', verifyToken, authz.requireTierFeature('fraud_engine'));
app.use('/api/market', verifyToken, authz.requireTierFeature('market_price_benchmarks'));

// ==================== GIS & GEOSPATIAL INTELLIGENCE ====================
// Routes live in gis.js (OpenStreetMap/Overpass, datasets, CRS transforms, georeferencing).
const createGisModule = require('./gis');
const gisModule = createGisModule({ app, pool, verifyToken, requireProjectAccess, storage, audit });

// DEM terrain (GeoTIFF upload, statistics, preview grid, derivatives).
const createTerrainModule = require('./terrain');
const { maptilerConfig } = require('./maptiler');
const dwgConverter = require('./dwg');
const machinery = require('./machinery');
const materialsBilingual = require('./materials-bilingual');
const marketPricesScraper = require('./scripts/sync-market-prices');
// Supplier quotes (KoboToolbox) and the daily Conmart index feed one regional benchmark.
const market = require('./market-prices');
const terrainModule = createTerrainModule({ app, pool, verifyToken, requireProjectAccess, uploadDir: UPLOAD_DIR, storage });

// Large IFC -> GLB conversion for the Digital Twin (worker thread, cached in storage).
const createBimConvertModule = require('./bim-convert');
const bimConvertModule = createBimConvertModule({ app, pool, verifyToken, requireProjectAccess, storage, serverError });

// GIS workspaces and layers (saved map state and layer stacks).
const createGisWorkspaceModule = require('./gis-workspaces');
const gisWorkspaceModule = createGisWorkspaceModule({ app, pool, verifyToken, requireProjectAccess });

// Spatial analysis is its own module: it only reads datasets and writes derived datasets.
const createGisAnalysisModule = require('./gis-analysis');
const gisAnalysisModule = createGisAnalysisModule({ app, pool, verifyToken, requireProjectAccess, uploadDir: UPLOAD_DIR, storage });

// Field Evidence & Site Log: evidence on its own (photos, waybills, PDFs with GPS and a SHA-256)
// plus the deliveries, workers and safety-incident records it attaches to. Premium and above;
// FIELD_EVIDENCE_MIN_TIER=pro opens it to the SME plan on a deployment that wants that.
createFieldEvidenceModule({
  app,
  pool,
  storage,
  objectStorage,
  verifyToken,
  requireProjectAccess,
  requireTierFeature: authz.requireTierFeature,
  audit
});

// Enterprise integrations: outgoing signed webhooks (/api/webhooks) and Fayda sign-off
// (/api/fayda). Both feature words already shipped in the plan table; these routes are the
// promise behind them. Plans are off by default, so the gates below pass on every tier.
const { createEnterpriseIntegrationsModule } = require('./enterprise-integrations');
const enterpriseIntegrations = createEnterpriseIntegrationsModule({
  app,
  pool,
  verifyToken,
  requireAdmin,
  requireProjectAccess,
  requireTierFeature: authz.requireTierFeature,
  serverError
});

// Programme schedule (WBS): Microsoft Project XML in, Gantt rows out.
const scheduleModule = require('./schedule');
scheduleModule.createScheduleModule({ app, pool, verifyToken, requireProjectAccess, upload, serverError, audit });

// Controlled Document & Correspondence Register: drawings, contract documents, RFIs, site
// instructions, variation notices and transmittals, with optional stored attachments.
const documentRegisterModule = require('./document-register');
documentRegisterModule.createDocumentRegisterModule({
  app, pool, storage, upload, verifyToken, requireProjectAccess, serverError, audit
});

// Payment certificates: the rated contract BOQ, and the draft certificate valuation that turns
// measured quantities into a payable amount (retention, advance recovery, VAT, withholding).
const paymentCertificatesModule = require('./payment-certificates');
paymentCertificatesModule.createPaymentCertificatesModule({
  app, pool, verifyToken, requireProjectAccess, requireAdmin, serverError, audit
});

// 4D digital twin: the project's storeys, the footprint drawn on the map, and the floor-by-floor
// roll-up of quantities, money and evidence that the twin screen draws and inspects.
const twinProgressModule = require('./twin-progress');
twinProgressModule.createTwinProgressModule({
  app, pool, verifyToken, requireProjectAccess, requireAdmin, serverError, audit
});

// ==================== AUTHENTICATION ENDPOINTS ====================

// Register
app.post('/auth/register', registerLimiter, async (req, res) => {
  // Public sign-up can be closed once your own team and clients have accounts.
  if (process.env.DISABLE_REGISTRATION === '1') {
    return res.status(403).json({ error: 'Registration is closed. Ask your administrator for an account.' });
  }

  try {
    const { email, password, fullName, company } = req.body || {};
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

    const problems = [];

    if (!cleanEmail) {
      problems.push('Email is required.');
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      problems.push('That email address does not look valid.');
    }

    problems.push(...validatePassword(password, cleanEmail));

    if (problems.length > 0) {
      return res.status(400).json({ error: problems[0], problems });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    // Sign-up now creates the tenant as well as the account. Without a company the new owner
    // would have no project space and the authorization layer would refuse every write. One
    // transaction, so a failure cannot leave an account with no company or a company with no
    // owner.
    const companyName = (typeof company === 'string' && company.trim())
      || cleanEmail.split('@')[1]
      || 'New company';

    const client = await pool.connect();
    let createdCompany;
    let createdUser;
    try {
      await client.query('BEGIN');

      createdCompany = (await client.query(
        `INSERT INTO companies (name, tier, max_seats, subscription_status, billing_email)
         VALUES ($1, 'pro', 5, 'trial', $2)
         RETURNING id, name, tier, max_seats, subscription_status`,
        [companyName, cleanEmail]
      )).rows[0];

      // The account that creates a company owns it and needs the legacy admin role to manage
      // that company's team. Both grants stop at this company: every tenant route filters on
      // company_id, so this is not the deployment-wide admin the old build handed out.
      createdUser = (await client.query(
        `INSERT INTO users (email, password, full_name, company, company_id, company_role, role)
         VALUES ($1, $2, $3, $4, $5, 'owner', 'admin')
         RETURNING id, email, full_name, role, company_id, company_role, token_version`,
        [cleanEmail, hashedPassword, fullName, createdCompany.name, createdCompany.id]
      )).rows[0];

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const token = jwt.sign(authz.tokenClaims(createdUser), JWT_SECRET, { expiresIn: '7d' });

    res.json({
      success: true,
      token,
      user: { ...createdUser, role: normaliseRole(createdUser.role), company: createdCompany }
    });
  } catch (err) {
    // 23505 = unique violation, i.e. the email is taken. Everything else is ours.
    if (err.code === '23505') {
      return res.status(409).json({ error: 'That email is already registered. Sign in instead.' });
    }
    serverError(res, 'POST /auth/register', err);
  }
});

// Login
app.post('/auth/login', loginLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

    if (!cleanEmail || typeof password !== 'string' || password.length === 0) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    // Repeated failures against one account lock it briefly, whatever the address.
    const lockedFor = accountLockRemainingMs(cleanEmail);
    if (lockedFor > 0) {
      const minutes = Math.max(1, Math.ceil(lockedFor / 60000));
      res.set('Retry-After', String(Math.ceil(lockedFor / 1000)));
      return res.status(429).json({
        error: 'Too many failed sign-in attempts for this account. Try again in ' +
          minutes + (minutes === 1 ? ' minute.' : ' minutes.')
      });
    }

    // LOWER(email) so an account created before addresses were normalised still works.
    const result = await pool.query('SELECT * FROM users WHERE LOWER(email) = $1', [cleanEmail]);
    if (result.rows.length === 0) {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      recordAccountFailure(cleanEmail);
      await audit.record(pool, {
        action: AUDIT.LOGIN_FAILED,
        outcome: 'failure',
        actorEmail: cleanEmail,
        summary: 'Sign-in attempted for an address with no account',
        req
      });
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = result.rows[0];
    const passwordMatch = await bcrypt.compare(password, user.password);
    if (!passwordMatch) {
      recordAccountFailure(cleanEmail);
      await audit.record(pool, {
        action: AUDIT.LOGIN_FAILED,
        outcome: 'failure',
        userId: user.id,
        actorEmail: user.email,
        actorName: user.full_name,
        actorRole: normaliseRole(user.role),
        summary: 'Wrong password for ' + user.email,
        req
      });
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    clearAccountFailures(cleanEmail);

    // A correct password is the first factor, not a session. An account with an authenticator
    // gets a short-lived challenge; a role that must use one but has not enrolled yet gets a
    // session that can do nothing but finish the setup.
    const role = normaliseRole(user.role);
    const twoFactor = await mfa.getState(pool, user.id);
    const mfaSwitchedOff = mfa.disabledByEnv();

    if (!mfaSwitchedOff && twoFactor && twoFactor.enabled) {
      const challenge = jwt.sign({ ...authz.tokenClaims(user), mfa: 'challenge' }, JWT_SECRET, { expiresIn: '5m' });
      return res.json({ success: true, mfaRequired: true, challenge, method: 'totp' });
    }

    if (!mfaSwitchedOff && mfa.mfaRequiredFor(role)) {
      const setupToken = jwt.sign({ ...authz.tokenClaims(user), mfa: 'setup' }, JWT_SECRET, { expiresIn: '15m' });
      await audit.record(pool, {
        action: AUDIT.LOGIN,
        outcome: 'mfa_setup',
        userId: user.id,
        actorEmail: user.email,
        actorName: user.full_name,
        actorRole: role,
        summary: 'Password accepted for ' + user.email + ' — two-factor setup required before the session works',
        req
      });
      return res.json({ success: true, mfaSetupRequired: true, token: setupToken });
    }

    const token = jwt.sign(authz.tokenClaims(user), JWT_SECRET, { expiresIn: '7d' });

    await audit.record(pool, {
      action: AUDIT.LOGIN,
      userId: user.id,
      actorEmail: user.email,
      actorName: user.full_name,
      actorRole: role,
      summary: 'Signed in',
      req
    });

    res.json({
      success: true,
      token,
      user: { id: user.id, email: user.email, fullName: user.full_name, role: normaliseRole(user.role) }
    });
  } catch (err) {
    serverError(res, 'POST /auth/login', err);
  }
});

// ==================== ROLES ====================
// One role per account, ranked. The rank decides which HTTP methods a role may use,
// which is what makes the rule hold for all 85 routes without an annotation on each:
//   viewer  - GET/HEAD only (reads everything, changes nothing)
//   analyst - POST/PUT/PATCH (adds and edits project data, imports, analysis)
//   admin   - also DELETE, plus account and role management
const ROLES = ['viewer', 'analyst', 'admin'];
const ROLE_RANK = { viewer: 1, analyst: 2, admin: 3 };
const ROLE_LABELS = { viewer: 'Viewer', analyst: 'Analyst', admin: 'Admin' };

// An unknown or null role is the least privilege, never the most. A schema problem must
// not quietly grant access.
function normaliseRole(value) {
  return ROLES.includes(value) ? value : 'viewer';
}

// Signed-in actions that are not project edits: any account may do these.
const SELF_SERVICE_PATHS = new Set(['/auth/change-password', '/api/ai/chat']);

// A password-only session during forced enrolment may reach exactly the setup, nothing else.
const MFA_SETUP_PATHS = new Set(['/auth/mfa', '/auth/mfa/setup', '/auth/mfa/enable']);

function requiredRoleFor(req) {
  if (SELF_SERVICE_PATHS.has(req.path)) return 'viewer';
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return 'viewer';
  if (req.method === 'DELETE') return 'admin';
  return 'analyst';
}

// Middleware to verify JWT and enforce the account's role.
//
// The role is read from the database on every request rather than trusted from the
// token: a token lasts seven days, and a demotion has to take effect immediately.
// Every authenticated route goes through authorization.js: it verifies the signature, compares
// the token's tv claim with users.token_version (a password change, reset or sign-out moves it,
// which revokes the token on its next request), attaches the account's company and refuses a
// suspended subscription. What stays here is the per-method role rule this build has always
// applied, so the routes below keep their existing behaviour.
function enforceRoleForRequest(req, res, next) {
  const role = req.user.role;
  const needed = requiredRoleFor(req);
  if (ROLE_RANK[role] < ROLE_RANK[needed]) {
    return res.status(403).json({
      error: 'Your ' + ROLE_LABELS[role].toLowerCase() + ' access does not allow this action. ' +
        'Ask an administrator for ' + ROLE_LABELS[needed].toLowerCase() + ' access.',
      code: 'insufficient_role',
      role,
      requiredRole: needed
    });
  }

  // Stored on the request so an audit row can snapshot the actor without a second query.
  req.userRole = role;
  req.userEmail = req.user.email || null;
  req.userName = req.user.fullName || null;
  next();
}

async function verifyToken(req, res, next) {
  // A tier gate registered on the same path prefix may have authenticated this request already;
  // reusing it keeps one user lookup per request.
  if (req.user) return enforceRoleForRequest(req, res, next);
  return authz.authenticateToken(req, res, () => enforceRoleForRequest(req, res, next));
}

// Account management is not a project edit: a role can never be "earned" by using the API.
function requireAdmin(req, res, next) {
  if (req.userRole !== 'admin') {
    return res.status(403).json({
      error: 'Only an administrator can manage team access.',
      code: 'insufficient_role',
      role: req.userRole,
      requiredRole: 'admin'
    });
  }
  next();
}

// ==================== TEAM ACCESS ====================
// Who am I, and what may I do? Used by the interface to show or hide an action before
// the request is attempted - the API is what actually refuses it.
// ==================== TWO-FACTOR ====================
// The second step of an administrator sign-in: the password check hands back a challenge,
// and only a current code from the authenticator app (or a recovery code) becomes a session.

app.post('/auth/login/mfa', mfaLimiter, async (req, res) => {
  try {
    const { challenge, code } = req.body || {};
    if (!challenge) return res.status(400).json({ error: 'Start the sign-in again.' });
    if (typeof code !== 'string' || !code.trim()) {
      return res.status(400).json({ error: 'Enter the code from your authenticator app.' });
    }

    let decoded;
    try {
      decoded = jwt.verify(challenge, JWT_SECRET);
    } catch (err) {
      return res.status(401).json({ error: 'That sign-in took too long. Start again.' });
    }
    if (!decoded || decoded.mfa !== 'challenge') {
      return res.status(401).json({ error: 'That sign-in is not valid. Start again.' });
    }

    const found = await pool.query('SELECT * FROM users WHERE id = $1', [decoded.userId]);
    if (found.rows.length === 0) return res.status(401).json({ error: 'Invalid sign-in.' });

    const user = found.rows[0];
    const cleanEmail = String(user.email || '').toLowerCase();

    // Wrong codes count against the same per-account lock as wrong passwords.
    const lockedFor = accountLockRemainingMs(cleanEmail);
    if (lockedFor > 0) {
      const minutes = Math.max(1, Math.ceil(lockedFor / 60000));
      res.set('Retry-After', String(Math.ceil(lockedFor / 1000)));
      return res.status(429).json({
        error: 'Too many failed sign-in attempts for this account. Try again in ' +
          minutes + (minutes === 1 ? ' minute.' : ' minutes.')
      });
    }

    const state = await mfa.getState(pool, user.id);
    if (!state || !state.enabled || !state.secret) {
      return res.status(400).json({ error: 'Two-factor is not set up on this account. Start the sign-in again.' });
    }

    let usedRecoveryCode = false;
    let valid = totp.verifyCode(state.secret, code);
    if (!valid) {
      valid = await mfa.consumeRecoveryCode(pool, user.id, code);
      usedRecoveryCode = valid;
    }

    if (!valid) {
      recordAccountFailure(cleanEmail);
      return res.status(401).json({ error: 'That code is not valid. Use the next one from your app.' });
    }

    clearAccountFailures(cleanEmail);
    const token = jwt.sign(authz.tokenClaims(user), JWT_SECRET, { expiresIn: '7d' });

    await audit.record(pool, {
      action: AUDIT.MFA_LOGIN,
      userId: user.id,
      actorEmail: user.email,
      actorName: user.full_name,
      actorRole: normaliseRole(user.role),
      summary: usedRecoveryCode
        ? 'Signed in with a recovery code (the authenticator app was not used)'
        : 'Signed in with an authenticator code',
      req
    });

    res.json({
      success: true,
      token,
      usedRecoveryCode,
      user: { id: user.id, email: user.email, fullName: user.full_name, role: normaliseRole(user.role) }
    });
  } catch (err) {
    serverError(res, 'POST /auth/login/mfa', err);
  }
});

// Where this account stands: the account screen shows it, and it tells the interface whether
// enrolment is mandatory for the signed-in role.
app.get('/auth/mfa', verifyToken, async (req, res) => {
  try {
    const state = await mfa.getState(pool, req.userId);
    res.json({
      enabled: Boolean(state && state.enabled),
      requiredForRole: mfa.mfaRequiredFor(req.userRole),
      recoveryCodesLeft: state && state.enabled ? await mfa.recoveryCodesLeft(pool, req.userId) : 0
    });
  } catch (err) {
    serverError(res, 'GET /auth/mfa', err);
  }
});

// A fresh key, stored but not yet switched on: the person proves it works with the next code.
app.post('/auth/mfa/setup', verifyToken, async (req, res) => {
  try {
    const state = await mfa.getState(pool, req.userId);
    if (state && state.enabled) {
      return res.status(400).json({ error: 'Two-factor is already on for this account.' });
    }

    const secret = totp.generateSecret();
    await mfa.startEnrollment(pool, req.userId, secret);

    res.json({
      secret,
      account: (state && state.email) || '',
      otpauth: totp.otpauthUrl({ secret, label: (state && state.email) || 'account' }),
      issuer: 'SiteTrackerPro',
      digits: totp.DIGITS,
      period: totp.STEP_SECONDS
    });
  } catch (err) {
    serverError(res, 'POST /auth/mfa/setup', err);
  }
});

app.post('/auth/mfa/enable', verifyToken, async (req, res) => {
  try {
    const code = (req.body || {}).code;
    const state = await mfa.getState(pool, req.userId);
    if (!state || !state.secret) {
      return res.status(400).json({ error: 'Start the setup again — no key is stored for this account.' });
    }
    if (state.enabled) return res.status(400).json({ error: 'Two-factor is already on for this account.' });

    if (!totp.verifyCode(state.secret, code)) {
      return res.status(400).json({ error: 'That code is not valid yet. Wait for the next one and try again.' });
    }

    const recoveryCodes = totp.generateRecoveryCodes();
    await mfa.enableTotp(pool, req.userId, recoveryCodes.map(totp.hashRecoveryCode));

    // The session that set this up is upgraded here, so nobody has to sign in twice.
    const me = await pool.query('SELECT id, email, full_name, role, token_version FROM users WHERE id = $1', [req.userId]);
    const user = me.rows[0];
    const token = jwt.sign(authz.tokenClaims(user), JWT_SECRET, { expiresIn: '7d' });

    console.log('[' + new Date().toISOString() + '] Two-factor enabled for user ' + req.userId + ' (' + user.email + ')');

    await audit.record(pool, {
      action: AUDIT.MFA_ENABLED,
      userId: user.id,
      actorEmail: user.email,
      actorName: user.full_name,
      actorRole: normaliseRole(user.role),
      summary: 'Turned two-factor on',
      req
    });

    res.json({
      success: true,
      token,
      recoveryCodes,
      user: { id: user.id, email: user.email, fullName: user.full_name, role: normaliseRole(user.role) }
    });
  } catch (err) {
    serverError(res, 'POST /auth/mfa/enable', err);
  }
});

// Turning it off needs the password and a current code, and is refused while the role is
// required to use it — otherwise the next sign-in would lock the account out.
app.post('/auth/mfa/disable', verifyToken, async (req, res) => {
  try {
    const { password, code } = req.body || {};
    const state = await mfa.getState(pool, req.userId);
    if (!state || !state.enabled) return res.status(400).json({ error: 'Two-factor is not on for this account.' });

    if (mfa.mfaRequiredFor(req.userRole)) {
      return res.status(403).json({
        error: 'Two-factor is required for ' + req.userRole +
          ' accounts. Set MFA_REQUIRED_ROLES=none in the service environment to turn the rule off.'
      });
    }

    const found = await pool.query('SELECT password FROM users WHERE id = $1', [req.userId]);
    if (!await bcrypt.compare(String(password || ''), found.rows[0].password)) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }

    const valid = totp.verifyCode(state.secret, code) || await mfa.consumeRecoveryCode(pool, req.userId, code);
    if (!valid) return res.status(400).json({ error: 'Enter a current code (or a recovery code) to turn it off.' });

    await mfa.disableTotp(pool, req.userId);

    await audit.record(pool, {
      action: AUDIT.MFA_DISABLED,
      outcome: 'warning',
      userId: req.userId,
      summary: 'Turned two-factor off',
      req
    });

    res.json({ success: true, message: 'Two-factor authentication is off.' });
  } catch (err) {
    serverError(res, 'POST /auth/mfa/disable', err);
  }
});

app.get('/auth/me', verifyToken, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, email, full_name, company, role FROM users WHERE id = $1',
      [req.userId]
    );
    if (result.rows.length === 0) return res.status(401).json({ error: 'Invalid token' });

    const user = result.rows[0];

    // The plan the account is on, so a screen can say why a module refuses instead of
    // showing a bare 403. Read from the company row on every call: an upgrade made by the
    // vendor shows up on the next request, with no sign-out.
    const company = req.user && req.user.company ? req.user.company : null;
    let seatsUsed = 0;
    if (company) {
      const seats = await pool.query(
        'SELECT count(*)::int AS used FROM users WHERE company_id = $1',
        [company.id]
      );
      seatsUsed = seats.rows[0].used;
    }

    const plan = company ? {
      tier: company.tier,
      maxSeats: company.maxSeats === undefined ? null : company.maxSeats,
      seatsUsed,
      subscriptionStatus: company.subscriptionStatus,
      plansEnforced: Boolean(authz.plansEnforced),
      features: Object.keys(authz.FEATURES).map(key => ({
        key,
        minTier: authz.FEATURES[key],
        // With plans off every module is open, so the screen shows ticks for all of them.
        included: !authz.plansEnforced || authz.tierAllows(company.tier, key)
      }))
    } : null;

    res.json({
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      company: user.company,
      role: normaliseRole(user.role),
      plan
    });
  } catch (err) {
    serverError(res, 'GET /auth/me', err);
  }
});

app.get('/api/users', verifyToken, requireAdmin, authz.requireTenantScope(), async (req, res) => {
  try {
    // Scoped to the caller's company: this is the query that used to hand every administrator
    // the whole deployment's accounts.
    const result = await pool.query(`
      SELECT u.id, u.email, u.full_name, u.company, u.company_id, u.company_role, u.role, u.created_at,
             (SELECT COUNT(*)::int FROM projects p WHERE p.user_id = u.id) AS project_count
        FROM users u
       WHERE u.company_id = $1
       ORDER BY u.id ASC
    `, [req.companyId]);
    res.json(result.rows.map(row => ({ ...row, role: normaliseRole(row.role) })));
  } catch (err) {
    serverError(res, 'GET /api/users', err);
  }
});

app.patch('/api/users/:id/role', verifyToken, requireAdmin, async (req, res) => {
  try {
    const userId = Number.parseInt(req.params.id, 10);
    const role = String((req.body && req.body.role) || '').toLowerCase();

    if (!Number.isInteger(userId)) return res.status(400).json({ error: 'Unknown account.' });
    if (!ROLES.includes(role)) return res.status(400).json({ error: 'Choose Admin, Analyst or Viewer.' });

    // Changing your own role risks locking the last administrator out of the deployment.
    if (userId === req.userId) {
      return res.status(400).json({ error: 'You cannot change your own role. Ask another administrator.' });
    }

    // 404, not 403: an account in another company must not even be confirmed to exist.
    const target = await pool.query(
      'SELECT id, email, role FROM users WHERE id = $1 AND company_id = $2',
      [userId, req.companyId]
    );
    if (target.rows.length === 0) return res.status(404).json({ error: 'Account not found.' });

    if (normaliseRole(target.rows[0].role) === 'admin' && role !== 'admin') {
      const admins = await pool.query(
        "SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin' AND company_id = $1",
        [req.companyId]
      );
      if (admins.rows[0].count <= 1) {
        return res.status(400).json({ error: 'This is the only administrator account. Give another account admin access first.' });
      }
    }

    const updated = await pool.query(
      'UPDATE users SET role = $1 WHERE id = $2 AND company_id = $3 RETURNING id, email, full_name, company, company_id, company_role, role, created_at',
      [role, userId, req.companyId]
    );

    // A demotion has to end the sessions it applies to: the role is read per request, but the
    // account may also have been looking at screens its new role cannot open.
    await authz.revokeUserTokens(userId);

    console.log('[' + new Date().toISOString() + '] Role change: user ' + userId + ' (' +
      updated.rows[0].email + ') is now ' + role + ', by user ' + req.userId);

    await audit.record(pool, {
      action: AUDIT.ROLE_CHANGED,
      targetType: 'user',
      targetId: updated.rows[0].id,
      summary: 'Changed ' + updated.rows[0].email + ' from ' + normaliseRole(target.rows[0].role) + ' to ' + role,
      detail: { from: normaliseRole(target.rows[0].role), to: role, email: updated.rows[0].email },
      req
    });

    res.json({ success: true, user: { ...updated.rows[0], role: normaliseRole(updated.rows[0].role) } });
  } catch (err) {
    serverError(res, 'PATCH /api/users/:id/role', err);
  }
});

// Administrators add a colleague here instead of opening public registration: the account
// starts with a temporary password, which the person replaces in Account after signing in.
const { readMember, createMember } = require('./team-accounts');

app.post('/api/users', verifyToken, requireAdmin, authz.requireTenantScope(), authz.enforceSeatLimit(), async (req, res) => {
  const { problems, values } = readMember(req.body || {}, validatePassword);
  if (problems.length > 0) return res.status(400).json({ error: problems[0], problems });

  // The free-text company column is only what the Team list prints under a name. An
  // invite always belongs to the inviter's company, so a blank field is filled from the
  // tenant: the colleague then reads the same as the owner's own row.
  const tenantName = req.user && req.user.company && req.user.company.name
    ? String(req.user.company.name).slice(0, 255)
    : null;

  try {
    const user = await createMember({
      pool,
      hash: password => bcrypt.hash(password, 10),
      // A new colleague joins the inviter's company, never another one.
      companyId: req.companyId,
      ...values,
      company: values.company || tenantName
    });

    console.log('[' + new Date().toISOString() + '] Account created: user ' + user.id + ' (' +
      user.email + ') as ' + normaliseRole(user.role) + ', by user ' + req.userId);

    await audit.record(pool, {
      action: AUDIT.USER_CREATED,
      targetType: 'user',
      targetId: user.id,
      summary: 'Created the account ' + user.email + ' as ' + normaliseRole(user.role),
      detail: { email: user.email, role: normaliseRole(user.role) },
      req
    });

    res.status(201).json({ success: true, user: { ...user, role: normaliseRole(user.role) } });
  } catch (err) {
    // 23505 = unique violation, i.e. the address already has an account.
    if (err.code === '23505') {
      return res.status(409).json({ error: 'That email already has an account. Change its role in the list instead.' });
    }
    serverError(res, 'POST /api/users', err);
  }
});

// ==================== AUDIT TRAIL ====================
// Read-only by design. There is no update or delete route for audit_events: the history is
// only ever appended to by the actions themselves, so "who did what" cannot be edited from
// the application afterwards.
app.get('/api/audit', verifyToken, authz.requireTenantScope(), async (req, res) => {
  // A dedicated refusal: requireAdmin's message talks about team access, which is the wrong
  // sentence to show somebody who opened the audit screen.
  if (req.userRole !== 'admin') {
    return res.status(403).json({
      error: 'The audit trail is limited to administrators.',
      code: 'insufficient_role',
      role: req.userRole,
      requiredRole: 'admin'
    });
  }

  try {
    const page = await audit.listEvents(pool, {
      companyId: req.companyId,
      action: req.query.action,
      actor: req.query.actor,
      projectId: req.query.projectId,
      from: req.query.from,
      to: req.query.to,
      limit: req.query.limit,
      offset: req.query.offset
    });
    res.json({ ...page, actions: Object.values(AUDIT) });
  } catch (err) {
    serverError(res, 'GET /api/audit', err);
  }
});

// The same trail as a file, for a client or an auditor who will not be given a login. It takes
// the filters the screen is showing and returns the whole range in one document rather than a
// page at a time.
app.get('/api/audit/export.csv', verifyToken, authz.requireTenantScope(), async (req, res) => {
  if (req.userRole !== 'admin') {
    return res.status(403).json({
      error: 'The audit trail is limited to administrators.',
      code: 'insufficient_role',
      role: req.userRole,
      requiredRole: 'admin'
    });
  }

  try {
    const result = await audit.exportEvents(pool, {
      companyId: req.companyId,
      action: req.query.action,
      actor: req.query.actor,
      projectId: req.query.projectId,
      from: req.query.from,
      to: req.query.to
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="' + audit.exportFilename() + '"');
    res.setHeader('Cache-Control', 'no-store');
    // Read by the screen so it can say when the cap was reached instead of silently cutting the file.
    res.setHeader('X-Export-Truncated', result.truncated ? 'true' : 'false');
    res.send(audit.toCsv(result.events));
  } catch (err) {
    serverError(res, 'GET /api/audit/export.csv', err);
  }
});

// Hosted Site AI. The provider key and prompt stay on the server; the browser
// calls this authenticated route after the local Site AI cannot answer.
const aiModule = createAiModule({ app, verifyToken });

// Change your own password. The same policy as registration is enforced here, so a
// weak password cannot be swapped in later, and the current password is required so
// a stolen token alone is not enough.
app.post('/auth/change-password', verifyToken, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current and new password are required.' });
    }

    const result = await pool.query('SELECT id, email, password FROM users WHERE id = $1', [req.userId]);
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid token' });
    }
    const user = result.rows[0];

    const currentOk = await bcrypt.compare(currentPassword, user.password);
    if (!currentOk) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }

    const problems = validatePassword(newPassword, user.email);
    if (await bcrypt.compare(newPassword, user.password)) {
      problems.push('Choose a password that is different from your current one.');
    }
    if (problems.length > 0) {
      return res.status(400).json({ error: problems[0], problems });
    }

    // The password and the revocation commit together: otherwise a failure between them would
    // leave the old tokens valid against the password they were issued for.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE users SET password = $1 WHERE id = $2', [await bcrypt.hash(newPassword, 10), user.id]);
      await authz.revokeUserTokens(user.id, client);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    clearAccountFailures(String(user.email || '').toLowerCase());
    res.json({ success: true, message: 'Password updated. Any session signed in with the old password has ended.' });
  } catch (err) {
    serverError(res, 'POST /auth/change-password', err);
  }
});

// ==================== FORGOT PASSWORD ====================
// Only a hash of each reset token is stored, so a copy of the database cannot be
// turned into working reset links. Tokens are single use and expire.
const RESET_TOKEN_MINUTES = Number(process.env.RESET_TOKEN_MINUTES) || 60;
const hashResetToken = (token) => require('crypto').createHash('sha256').update(String(token)).digest('hex');

// Where the emailed link should point. APP_BASE_URL wins so a rewrite or proxy
// cannot produce a link to an internal address; otherwise the request's own host.
function resetBaseUrl(req) {
  const configured = String(process.env.APP_BASE_URL || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return configured || (req.protocol + '://' + (req.get('host') || 'localhost'));
}

// Ask for a reset link. The reply is the same whether or not the address has an
// account, and the work done is the same, so this cannot be used to find out who
// has an account here.
app.post('/auth/forgot-password', forgotLimiter, async (req, res) => {
  const genericReply = 'If that email address has an account, a reset link is on its way.';
  try {
    const cleanEmail = typeof (req.body || {}).email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Enter the email address you sign in with.' });
    }

    const found = await pool.query('SELECT id, email FROM users WHERE LOWER(email) = $1', [cleanEmail]);
    if (found.rows.length === 0) {
      await bcrypt.compare('not-the-password', DUMMY_PASSWORD_HASH);
      return res.json({ success: true, message: genericReply, delivery: emailDeliveryChannel() });
    }

    const user = found.rows[0];
    const token = require('crypto').randomBytes(32).toString('hex');

    // Housekeeping, and only one live link per account: a newer request retires
    // every link that was sent before it.
    await pool.query("DELETE FROM password_reset_tokens WHERE expires_at < NOW() - INTERVAL '1 day'");
    await pool.query('UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND used_at IS NULL', [user.id]);
    await pool.query(
      'INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + ($3 || \' minutes\')::interval)',
      [user.id, hashResetToken(token), String(RESET_TOKEN_MINUTES)]
    );

    const link = resetBaseUrl(req) + '/?reset=' + token;
    const delivery = await sendPasswordResetEmail({ to: user.email, link, minutes: RESET_TOKEN_MINUTES });

    // Written whenever the mail did not go out, so the account can still be
    // recovered from the host's log (Render dashboard -> Logs).
    if (delivery !== 'resend' && delivery !== 'sendgrid') {
      console.log('[password-reset] link for ' + user.email + ' (delivery: ' + delivery + '): ' + link);
    }

    res.json({ success: true, message: genericReply, delivery });
  } catch (err) {
    serverError(res, 'POST /auth/forgot-password', err);
  }
});

// Spend a reset link and set the new password. The same password policy as
// registration applies, so recovery cannot be used to install a weak password.
app.post('/auth/reset-password', resetLimiter, async (req, res) => {
  try {
    const { token, newPassword } = req.body || {};

    if (typeof token !== 'string' || token.length < 32) {
      return res.status(400).json({ error: 'That reset link is not valid. Request a new one.' });
    }
    if (typeof newPassword !== 'string' || newPassword.length === 0) {
      return res.status(400).json({ error: 'Choose a new password.' });
    }

    const found = await pool.query(
      `SELECT t.id AS token_id, u.id AS user_id, u.email, u.password
         FROM password_reset_tokens t
         JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > NOW()`,
      [hashResetToken(token)]
    );

    if (found.rows.length === 0) {
      return res.status(400).json({ error: 'That reset link has expired or was already used. Request a new one.' });
    }

    const row = found.rows[0];
    const problems = validatePassword(newPassword, row.email);
    if (await bcrypt.compare(newPassword, row.password)) {
      problems.push('Choose a password that is different from your old one.');
    }
    if (problems.length > 0) {
      return res.status(400).json({ error: problems[0], problems });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE users SET password = $1 WHERE id = $2', [hashedPassword, row.user_id]);
      // A reset is the classic account-takeover path: every session that existed before it ends.
      await authz.revokeUserTokens(row.user_id, client);
      // Every outstanding link for this account dies with the one just used.
      await client.query('UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND used_at IS NULL', [row.user_id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    clearAccountFailures(String(row.email || '').toLowerCase());
    res.json({ success: true, message: 'Password updated. Sign in with your new password.' });
  } catch (err) {
    serverError(res, 'POST /auth/reset-password', err);
  }
});

// ==================== PROJECT ENDPOINTS ====================

// Create project
app.post('/api/projects', verifyToken, async (req, res) => {
  try {
    const { name, description, budget, location, timeline } = req.body;
    
    // user_id stays as the creator; company_id is what every access check reads.
    const result = await pool.query(
      `INSERT INTO projects (user_id, company_id, created_by, name, description, budget, location, timeline)
       VALUES ($1, $2, $1, $3, $4, $5, $6, $7) RETURNING *`,
      [req.userId, req.companyId, name, description, budget, location, timeline]
    );
    
    res.json(result.rows[0]);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Get all projects for user
app.get('/api/projects', verifyToken, async (req, res) => {
  try {
    // The company's portfolio, not one person's: colleagues and invited collaborators work on
    // the same projects, and the old user_id filter hid them from each other.
    const result = await pool.query('SELECT * FROM projects WHERE company_id = $1 ORDER BY created_at DESC', [req.companyId]);
    res.json(result.rows);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Get project details
app.get('/api/projects/:id', verifyToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM projects WHERE id = $1 AND company_id = $2', [req.params.id, req.companyId]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Project not found' });
    res.json(result.rows[0]);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Project ownership is the access rule: a project is personal data, so editing and
// deleting are reserved for the account that created it.
function projectProblems(body) {
  const problems = [];
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) problems.push('A project name is required.');
  if (name.length > 255) problems.push('Keep the project name under 255 characters.');

  const budget = body.budget === '' || body.budget === null || body.budget === undefined ? null : Number(body.budget);
  if (budget !== null && (!Number.isFinite(budget) || budget < 0)) problems.push('Budget must be a number of 0 or more.');

  const timeline = body.timeline === '' || body.timeline === null || body.timeline === undefined ? null : Number(body.timeline);
  if (timeline !== null && (!Number.isFinite(timeline) || timeline < 0)) problems.push('Timeline must be a number of months, 0 or more.');

  return problems;
}

const cleanText = (value, max) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const clean = String(value).trim();
  return clean.length === 0 ? null : clean.slice(0, max);
};

// Edit a project's identity and commercial envelope.
app.patch('/api/projects/:id', verifyToken, async (req, res) => {
  try {
    const body = req.body || {};
    const existing = await pool.query('SELECT * FROM projects WHERE id = $1 AND user_id = $2', [req.params.id, req.userId]);
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Project not found' });

    const problems = projectProblems(body);
    if (problems.length > 0) return res.status(400).json({ error: problems[0], problems });

    const current = existing.rows[0];
    // Fields the caller leaves out keep their stored value, so a partial edit
    // cannot silently wipe a description or a location.
    const next = {
      name: cleanText(body.name, 255),
      description: body.description === undefined ? current.description : cleanText(body.description, 4000),
      location: body.location === undefined ? current.location : cleanText(body.location, 255),
      budget: body.budget === undefined
        ? current.budget
        : (body.budget === '' || body.budget === null ? null : Number(body.budget)),
      timeline: body.timeline === undefined
        ? current.timeline
        : (body.timeline === '' || body.timeline === null ? null : Number(body.timeline))
    };

    const result = await pool.query(
      `UPDATE projects
          SET name = $1, description = $2, location = $3, budget = $4, timeline = $5, updated_at = CURRENT_TIMESTAMP
        WHERE id = $6 AND user_id = $7
        RETURNING *`,
      [next.name, next.description, next.location, next.budget, next.timeline, current.id, req.userId]
    );

    res.json(result.rows[0]);
  } catch (err) {
    serverError(res, 'PATCH /api/projects/:id', err);
  }
});

// Everything that hangs off a project, in the order the foreign keys allow.
// Tables missing from an older database are skipped, so a delete cannot half-fail
// because a feature was added to the schema after the database was created.
const PROJECT_CHILD_TABLES = [
  'gis_projects', // cascades to gis_layers and gis_annotations
  'gis_alignment_points',
  'gis_georeferencing',
  'gis_saved_queries',
  'gis_datasets',
  'terrain_surveys',
  'control_point_status_history',
  'surveying_control_points',
  'bim_components',
  'bim_models',
  'model_cache_3d',
  'earthworks_calculations',
  'materials_custom',
  'project_material_rates',
  'bom',
  'budget_forecast',
  'delivery_schedule',
  'project_progress',
  'fraud_detections',
  'deliveries',
  'workers',
  'safety_incidents',
  'activity_logs'
];

// Delete a project and its records. All or nothing: a failure anywhere rolls the
// whole thing back rather than leaving orphaned rows behind.
app.delete('/api/projects/:id', verifyToken, async (req, res) => {
  try {
    const existing = await pool.query(
      'SELECT id, name FROM projects WHERE id = $1 AND company_id = $2',
      [req.params.id, req.companyId]
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Project not found' });

    await withTransaction(async (client) => {
      for (const table of PROJECT_CHILD_TABLES) {
        try {
          await client.query(`DELETE FROM ${table} WHERE project_id = $1`, [existing.rows[0].id]);
        } catch (err) {
          if (err.code !== '42P01') throw err; // undefined_table: feature not in this database yet
        }
      }
      await client.query('DELETE FROM projects WHERE id = $1 AND user_id = $2', [existing.rows[0].id, req.userId]);
    });

    // The database rows are gone; the uploaded models, DEMs and previews go with them. Failure
    // here is logged rather than failing the request: the project is already deleted, and a
    // retry would only hit 404. Objects can then be swept from the bucket by prefix.
    try {
      const removed = await storage.removeProject(existing.rows[0].id);
      if (removed) console.log(`🧹 Removed ${removed} stored object(s) for project ${existing.rows[0].id}`);
    } catch (err) {
      console.warn(`Storage cleanup for deleted project ${existing.rows[0].id} failed:`, err.message || err);
    }

    await audit.record(pool, {
      action: AUDIT.DELETE_PROJECT,
      projectId: existing.rows[0].id,
      targetType: 'project',
      targetId: existing.rows[0].id,
      summary: 'Deleted the project "' + existing.rows[0].name + '" and everything in it',
      detail: { projectName: existing.rows[0].name },
      req
    });

    res.json({ success: true, deleted: { id: existing.rows[0].id, name: existing.rows[0].name } });
  } catch (err) {
    serverError(res, 'DELETE /api/projects/:id', err);
  }
});

// ==================== BIM INTEGRATION ENDPOINTS ====================

// Import a BIM model / take-off file: stores the upload, then parses it into
// bim_components so quantity survey, BOM and the 3D viewer have real rows.
app.post('/api/bim/import', verifyToken, receiveBimUpload, async (req, res) => {
  // Multer has already staged the upload on disk. Every exit path either moves it into storage
  // or deletes it, so a rejected request never leaves a stray file behind.
  const discardStaged = () => (req.file ? fs.promises.unlink(req.file.path).catch(() => {}) : Promise.resolve());
  let storedKey = null;
  let modelSaved = false;

  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded (send it as the "file" field).' });
    }

    const projectId = Number(req.body.projectId);

    if (!req.body.projectId) {
      await discardStaged();
      return res.status(400).json({ error: 'projectId is required' });
    }

    if (!Number.isInteger(projectId) || projectId <= 0) {
      await discardStaged();
      return res.status(400).json({ error: 'projectId must be a project id.' });
    }

    if (!(await userOwnsProject(req.userId, projectId))) {
      await discardStaged();
      return res.status(404).json({ error: 'Project not found' });
    }

    // The bytes decide, not the name: a PDF or a ZIP renamed to .csv is refused here, before
    // the object is stored. Text take-offs (CSV/TSV) sniff as text and pass.
    const head = Buffer.alloc(1024);
    const handle = await fs.promises.open(req.file.path, 'r');
    try {
      await handle.read(head, 0, head.length, 0);
    } finally {
      await handle.close();
    }
    const sniffed = detectFileType(head);
    const containerTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'model/gltf-binary', 'application/x-step'];
    if (sniffed && containerTypes.includes(sniffed.mime)) {
      await discardStaged();
      return res.status(415).json({
        success: false,
        error: 'This file is a ' + sniffed.label + ', not a quantity take-off. Export a CSV or TSV from your BIM tool.',
        supportedExtensions: SUPPORTED_TAKEOFF_EXTENSIONS
      });
    }

    const originalName = String(req.file.originalname || 'model.bin').slice(0, 255);
    storedKey = await storage.putFromTemp(
      req.file.path,
      storage.objectKey({ projectId, category: 'models', filename: originalName }),
      { contentType: req.file.mimetype }
    );

    let modelResult;
    try {
      modelResult = await pool.query(
        'INSERT INTO bim_models (project_id, file_name, file_path, file_type) VALUES ($1, $2, $3, $4) RETURNING *',
        [projectId, originalName, storedKey, req.file.mimetype]
      );
      modelSaved = true;
    } catch (err) {
      // No row, no object: never leave an orphaned upload in the bucket.
      await storage.remove(storedKey).catch(() => {});
      throw err;
    }

    // The extension was already enforced by the upload's fileFilter, before the file was stored.

    // Local storage has already moved the staged file into place; remote storage still has it.
    const sourcePath = storage.localPath(storedKey) || req.file.path;
    const text = await fs.promises.readFile(sourcePath, 'utf8');
    await discardStaged();
    const { components, errors } = rowsToComponents(parseDelimited(text));
    const inserted = await insertComponents(projectId, components);

    await audit.record(pool, {
      action: AUDIT.UPLOAD_BIM,
      projectId: Number(projectId),
      targetType: 'bim_model',
      targetId: modelResult.rows[0].id,
      summary: 'Uploaded ' + originalName + ' — ' + inserted.length + ' take-off row(s) imported' +
        (errors.length ? ', ' + errors.length + ' skipped' : ''),
      detail: {
        fileName: originalName,
        storedKey,
        imported: inserted.length,
        skipped: errors.length,
        mimetype: req.file.mimetype,
        sizeBytes: req.file.size
      },
      req
    });

    // Tell a registered webhook that the take-off changed. Not awaited, so a slow receiver
    // cannot hold the upload open.
    enterpriseIntegrations.emit(req.user && req.user.companyId, 'takeoff.imported', {
      projectId: req.projectId,
      source: req.file && req.file.originalname ? req.file.originalname : 'uploaded file',
      rowsImported: inserted.length,
      rowsSkipped: errors.length
    }).catch(() => {});

    res.json({
      success: true,
      model: modelResult.rows[0],
      parsed: {
        rowsFound: components.length + errors.length,
        imported: inserted.length,
        skipped: errors.length,
        errors: errors.slice(0, 25)
      },
      components: inserted
    });
  } catch (err) {
    // Keep the object when its bim_models row exists; only an object whose row never landed is
    // an orphan.
    if (storedKey && !modelSaved) await storage.remove(storedKey).catch(() => {});
    await discardStaged();
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Import pasted rows (copy a range straight out of Excel/Numbers -> TSV).
app.post('/api/bim/components', verifyToken, requireProjectAccess(req => req.body.projectId), async (req, res) => {
  try {
    const raw = typeof req.body.raw === 'string' ? req.body.raw : '';

    if (!raw.trim()) {
      return res.status(400).json({ error: 'Nothing to import - paste your take-off rows first.' });
    }

    const { components, errors } = rowsToComponents(parseDelimited(raw));
    const inserted = await insertComponents(req.projectId, components);

    if (inserted.length === 0) {
      return res.status(400).json({
        error: 'No usable rows found. Check that the file has a quantity column.',
        parsed: { rowsFound: errors.length, imported: 0, skipped: errors.length, errors: errors.slice(0, 25) }
      });
    }

    // A company that registered a webhook hears about the import, signed. Never awaited: a slow
    // receiver must not hold the upload open.
    enterpriseIntegrations.emit(req.user && req.user.companyId, 'takeoff.imported', {
      projectId: req.projectId,
      source: req.file && req.file.originalname ? req.file.originalname : 'pasted or edited rows',
      rowsImported: inserted.length,
      rowsSkipped: errors.length
    }).catch(() => {});

    res.json({
      success: true,
      parsed: {
        rowsFound: components.length + errors.length,
        imported: inserted.length,
        skipped: errors.length,
        errors: errors.slice(0, 25)
      },
      components: inserted
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Components already imported for a project
app.get('/api/bim/components/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM bim_components WHERE project_id = $1 ORDER BY material_type, component_name',
      [req.projectId]
    );

    res.json(result.rows.map(row => ({ ...row, quantity: toNum(row.quantity) })));
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Clear a project's take-off (imports are additive, so re-uploading duplicates)
app.delete('/api/bim/components/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM bim_components WHERE project_id = $1', [req.projectId]);

    await audit.record(pool, {
      action: AUDIT.DELETE_BIM_COMPONENTS,
      projectId: Number(req.projectId),
      targetType: 'bim_components',
      targetId: req.projectId,
      summary: 'Deleted ' + toNum(result.rowCount) + ' take-off row(s)',
      detail: { deleted: toNum(result.rowCount) },
      req
    });

    res.json({ success: true, deleted: toNum(result.rowCount) });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Get BIM models for project
app.get('/api/bim/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM bim_models WHERE project_id = $1', [req.projectId]);
    res.json(result.rows);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== SURVEYING & EARTHWORKS ENDPOINTS (NEW) ====================

// Save surveying control points
app.post('/api/surveying/control-points', verifyToken, requireProjectAccess(req => req.body.projectId), async (req, res) => {
  try {
    const { projectId, name, latitude, longitude, benchmarkElevation, groundLevel, floorLevel, foundationDepth, buildingFootprint, isBenchmark, verticalDatum, status } = req.body;

    const cleanName = typeof name === 'string' ? name.trim().slice(0, 120) : null;
    const cleanStatus = normaliseStatus(status, 'submitted');
    if (!cleanStatus) {
      return res.status(400).json({ error: `Unknown status. Use one of: ${CONTROL_POINT_STATUSES.join(', ')}.` });
    }
    if (!INITIAL_CONTROL_POINT_STATUSES.includes(cleanStatus)) {
      return res.status(400).json({
        error: 'New control points can only be saved as Draft or Submitted. Verify them from the register after saving.'
      });
    }

    const saved = await withTransaction(async (db) => {
      const result = await db.query(
        `INSERT INTO surveying_control_points
           (project_id, name, latitude, longitude, benchmark_elevation, ground_level, floor_level, foundation_depth, building_footprint, is_benchmark, vertical_datum, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
        [
          projectId,
          cleanName || null,
          latitude,
          longitude,
          benchmarkElevation,
          groundLevel,
          floorLevel,
          foundationDepth,
          buildingFootprint,
          isBenchmark === true,
          typeof verticalDatum === 'string' ? verticalDatum.trim().slice(0, 80) || null : null,
          cleanStatus
        ]
      );

      const point = result.rows[0];
      const actor = await getUserIdentity(req.userId, db);
      await db.query(
        `INSERT INTO control_point_status_history
           (control_point_id, project_id, from_status, to_status, changed_by, changed_by_name, changed_by_email, source)
         VALUES ($1, $2, NULL, $3, $4, $5, $6, 'created')`,
        [point.id, projectId, point.status, actor.id, actor.full_name, actor.email]
      );
      return { ...point, can_change_status: true };
    });

    res.json(saved);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Full project control-point register. The legacy single-point GET stays in place
// for existing callers; this endpoint returns every point so the field screen can
// show what has actually been recorded instead of being write-only.
app.get('/api/surveying/:projectId/control-points', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT cp.*, (p.user_id = $2) AS can_change_status
         FROM surveying_control_points cp
         JOIN projects p ON p.id = cp.project_id
        WHERE cp.project_id = $1
        ORDER BY cp.created_at DESC, cp.id DESC`,
      [req.params.projectId, req.userId]
    );
    res.json(result.rows);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Bulk registration of a control network. Validation happens again here even
// though the browser previews the file; the client is never trusted with ranges,
// duplicate detection or status values.
app.post('/api/surveying/control-points/import', verifyToken, requireProjectAccess(req => req.body.projectId), async (req, res) => {
  try {
    const projectId = req.projectId;
    const rows = Array.isArray(req.body.points) ? req.body.points : null;

    if (!rows || rows.length === 0) {
      return res.status(400).json({ error: 'The import contains no control points.' });
    }
    if (rows.length > 1000) {
      return res.status(400).json({ error: 'Import at most 1,000 control points at a time.' });
    }

    const existing = await pool.query(
      'SELECT name FROM surveying_control_points WHERE project_id = $1 AND name IS NOT NULL',
      [projectId]
    );

    const validation = validateControlPointRows(rows, {
      defaultVerticalDatum: req.body.defaultVerticalDatum,
      defaultStatus: req.body.defaultStatus,
      existingNames: existing.rows.map(row => row.name)
    });

    if (validation.points.length === 0) {
      return res.json({
        imported: 0,
        skipped: rows.length,
        rowsRead: rows.length,
        errors: validation.errors,
        points: []
      });
    }

    const placeholders = [];
    const params = [];
    validation.points.forEach((point, index) => {
      const base = index * 8;
      placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8})`);
      params.push(
        projectId,
        point.name,
        point.latitude,
        point.longitude,
        point.benchmarkElevation,
        point.isBenchmark,
        point.verticalDatum,
        point.status
      );
    });

    const inserted = await withTransaction(async (db) => {
      const result = await db.query(
        `INSERT INTO surveying_control_points
           (project_id, name, latitude, longitude, benchmark_elevation, is_benchmark, vertical_datum, status)
         VALUES ${placeholders.join(', ')} RETURNING *`,
        params
      );

      const actor = await getUserIdentity(req.userId, db);
      await db.query(
        `INSERT INTO control_point_status_history
           (control_point_id, project_id, from_status, to_status, changed_by, changed_by_name, changed_by_email, source)
         SELECT id, project_id, NULL, status, $1, $2, $3, 'imported'
           FROM surveying_control_points
          WHERE id = ANY($4::int[])`,
        [actor.id, actor.full_name, actor.email, result.rows.map(row => row.id)]
      );
      return result;
    });

    await audit.record(pool, {
      action: AUDIT.UPLOAD_CONTROL_POINTS,
      projectId: Number(req.projectId),
      targetType: 'control_points',
      summary: 'Imported ' + inserted.rows.length + ' control point(s)' +
        (validation.errors.length ? ', ' + validation.errors.length + ' skipped' : ''),
      detail: { rowsRead: rows.length, imported: inserted.rows.length, skipped: validation.errors.length },
      req
    });

    res.json({
      imported: inserted.rows.length,
      skipped: validation.errors.length,
      rowsRead: rows.length,
      errors: validation.errors,
      points: inserted.rows
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Change the lifecycle status of one control point. This is deliberately stricter
// than ordinary project access: only the project owner may verify or reject a
// point, and the update plus its audit row commit together.
app.patch('/api/surveying/control-points/:id', verifyToken, requireProjectOwner(req => req.body.projectId), async (req, res) => {
  try {
    const status = normaliseStatus(req.body.status, null);
    if (!status) {
      return res.status(400).json({ error: `Unknown status. Use one of: ${CONTROL_POINT_STATUSES.join(', ')}.` });
    }

    const note = typeof req.body.note === 'string'
      ? req.body.note.trim().slice(0, 500) || null
      : null;

    const updated = await withTransaction(async (db) => {
      const current = await db.query(
        'SELECT * FROM surveying_control_points WHERE id = $1 AND project_id = $2 FOR UPDATE',
        [req.params.id, req.projectId]
      );
      if (current.rows.length === 0) return null;

      const point = current.rows[0];
      if (point.status === status) return { ...point, can_change_status: true, status_changed: false };

      const result = await db.query(
        `UPDATE surveying_control_points
            SET status = $1, updated_at = CURRENT_TIMESTAMP
          WHERE id = $2 AND project_id = $3
          RETURNING *`,
        [status, req.params.id, req.projectId]
      );

      const actor = await getUserIdentity(req.userId, db);
      await db.query(
        `INSERT INTO control_point_status_history
           (control_point_id, project_id, from_status, to_status, changed_by, changed_by_name, changed_by_email, source, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'status', $8)`,
        [point.id, req.projectId, point.status, status, actor.id, actor.full_name, actor.email, note]
      );

      return { ...result.rows[0], can_change_status: true, status_changed: true };
    });

    if (!updated) return res.status(404).json({ error: 'Control point not found.' });
    res.json(updated);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Append-only audit trail for one point. The owner is the only role that can
// change a status, so only the owner needs to read the review history.
app.get('/api/surveying/control-points/:id/history', verifyToken, requireProjectOwner(req => req.query.projectId), async (req, res) => {
  try {
    const point = await pool.query(
      'SELECT 1 FROM surveying_control_points WHERE id = $1 AND project_id = $2',
      [req.params.id, req.projectId]
    );
    if (point.rows.length === 0) return res.status(404).json({ error: 'Control point not found.' });

    const history = await pool.query(
      `SELECT id, control_point_id, project_id, from_status, to_status,
              changed_by, changed_by_name, changed_by_email, source, note, changed_at
         FROM control_point_status_history
        WHERE control_point_id = $1 AND project_id = $2
        ORDER BY changed_at DESC, id DESC`,
      [req.params.id, req.projectId]
    );

    res.json(history.rows);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Get surveying control points
app.get('/api/surveying/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM surveying_control_points WHERE project_id = $1', [req.params.projectId]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'No control points found' });
    res.json(result.rows[0]);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Calculate cut & fill volumes
app.post('/api/earthworks/calculate', verifyToken, requireProjectAccess(req => req.body.projectId), async (req, res) => {
  try {
    const { projectId } = req.body;

    // Parse before multiplying: unparsed values became NaN and were written to
    // the database as a 500 instead of a clear 400.
    const buildingFootprint = toNum(req.body.buildingFootprint, NaN);
    const foundationDepth = toNum(req.body.foundationDepth, NaN);
    const fillNeeded = toNum(req.body.fillNeeded, NaN);

    // Footprint and depth must be positive (a zero-area site is not a volume);
    // fillNeeded may legitimately be zero or negative on a sloping site.
    const missing = [
      ['buildingFootprint', buildingFootprint],
      ['foundationDepth', foundationDepth]
    ].filter(([, value]) => !Number.isFinite(value) || value <= 0).map(([name]) => name);

    if (!Number.isFinite(fillNeeded)) missing.push('fillNeeded');

    if (missing.length > 0) {
      return res.status(400).json({ error: `Missing, non-numeric or not positive: ${missing.join(', ')}` });
    }

    // Calculate volumes. A floor below existing ground adds cut; it must never
    // produce a negative fill volume.
    const volumes = calculateEarthworksVolumes({
      buildingFootprint,
      foundationDepth,
      fillDepth: fillNeeded
    });

    const result = await pool.query(
      'INSERT INTO earthworks_calculations (project_id, cut_volume, fill_volume, net_volume) VALUES ($1, $2, $3, $4) RETURNING *',
      [projectId, volumes.cutVolume, volumes.fillVolume, volumes.netVolume]
    );

    res.json({
      cutVolume: volumes.cutVolume,
      fillVolume: volumes.fillVolume,
      netImport: volumes.netVolume,
      calculation: result.rows[0]
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Get earthwork calculations
app.get('/api/earthworks/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM earthworks_calculations WHERE project_id = $1 ORDER BY calculated_at DESC LIMIT 1', [req.params.projectId]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'No calculations found' });
    res.json(result.rows[0]);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== RATE BUILD-UP / BOM PRICING ====================
// Money is handled as a number of ETB, rounded to 2 decimals at each boundary so
// the stored total always equals the sum of the printed line amounts.
const round2 = (value) => Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;

// One take-off line per material *and* unit, so different units are never added
// together ("12 bags" + "8 m³" is not 20 of anything).
async function loadSurveyLines(projectId) {
  const result = await pool.query(
    `SELECT material_type,
            unit,
            SUM(quantity) AS quantity,
            COUNT(*) AS component_count
       FROM bim_components
      WHERE project_id = $1
      GROUP BY material_type, unit
      ORDER BY material_type, unit`,
    [projectId]
  );

  return result.rows.map(row => ({
    materialType: row.material_type,
    unit: row.unit,
    quantity: round2(toNum(row.quantity)),
    componentCount: toNum(row.component_count)
  }));
}

// Rates are keyed by material + unit, because the rate is "per m³" or "per kg".
async function loadRates(projectId) {
  const result = await pool.query(
    'SELECT material_type, unit, rate FROM project_material_rates WHERE project_id = $1',
    [projectId]
  );

  const rates = new Map();
  result.rows.forEach(row => {
    rates.set(`${row.material_type}|${row.unit}`, toNum(row.rate));
  });
  return rates;
}

// Applies rates to survey lines. An unpriced line contributes 0 and is flagged,
// so a zero total can never be mistaken for a complete one.
function priceLines(lines, rates) {
  let total = 0;

  const priced = lines.map(line => {
    const rate = rates.get(`${line.materialType}|${line.unit}`);
    const hasRate = Number.isFinite(rate);
    const quantity = toNum(line.quantity);
    const amount = hasRate ? round2(rate * quantity) : 0;

    if (hasRate) total += amount;

    return {
      materialType: line.materialType,
      unit: line.unit,
      quantity,
      componentCount: toNum(line.componentCount, 0),
      rate: hasRate ? round2(rate) : null,
      amount,
      priced: hasRate
    };
  });

  const pricedLines = priced.filter(line => line.priced).length;

  return {
    lines: priced,
    totalAmount: round2(total),
    pricedLines,
    unpricedLines: priced.length - pricedLines
  };
}

// ==================== QUANTITY SURVEY ENDPOINTS ====================

// Get quantity survey for project, priced with the project's rates
app.get('/api/quantity-survey/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const lines = await loadSurveyLines(req.params.projectId);
    const priced = priceLines(lines, await loadRates(req.params.projectId));

    res.json({
      items: priced.lines,
      summary: priced.lines,
      totalComponents: lines.reduce((sum, line) => sum + line.componentCount, 0),
      totalAmount: priced.totalAmount,
      pricedLines: priced.pricedLines,
      unpricedLines: priced.unpricedLines,
      currency: 'ETB'
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== RATE BUILD-UP ENDPOINTS ====================

// The rate sheet: every current take-off line with its editable rate
app.get('/api/rates/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const lines = await loadSurveyLines(req.projectId);
    const rates = await loadRates(req.projectId);

    res.json({
      lines: lines.map(line => {
        const rate = rates.get(`${line.materialType}|${line.unit}`);
        return { ...line, rate: Number.isFinite(rate) ? round2(rate) : null };
      }),
      currency: 'ETB'
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Save edited rates. A null/blank rate clears it.
app.put('/api/rates/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const { rates } = req.body;

    if (!Array.isArray(rates)) {
      return res.status(400).json({ error: 'rates must be an array of { materialType, unit, rate }.' });
    }

    const problems = [];
    const clean = [];

    rates.forEach((entry, index) => {
      const position = index + 1;

      if (!entry || typeof entry.materialType !== 'string' || !entry.materialType.trim()) {
        problems.push(`entry ${position}: materialType is required`);
        return;
      }
      if (typeof entry.unit !== 'string' || !entry.unit.trim()) {
        problems.push(`entry ${position}: unit is required`);
        return;
      }

      const raw = entry.rate;
      if (raw === null || raw === undefined || raw === '') {
        clean.push({ materialType: entry.materialType.trim(), unit: entry.unit.trim(), rate: null });
        return;
      }

      const rate = toNum(raw, NaN);
      if (!Number.isFinite(rate) || rate < 0) {
        problems.push(`entry ${position}: rate must be zero or more`);
        return;
      }

      clean.push({ materialType: entry.materialType.trim(), unit: entry.unit.trim(), rate: round2(rate) });
    });

    if (problems.length > 0) {
      return res.status(400).json({ error: `Check the rates: ${problems.join('; ')}`, problems });
    }

    for (const entry of clean) {
      if (entry.rate === null) {
        await pool.query(
          'DELETE FROM project_material_rates WHERE project_id = $1 AND material_type = $2 AND unit = $3',
          [req.projectId, entry.materialType, entry.unit]
        );
      } else {
        await pool.query(
          `INSERT INTO project_material_rates (project_id, material_type, unit, rate, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (project_id, material_type, unit)
           DO UPDATE SET rate = EXCLUDED.rate, updated_at = NOW()`,
          [req.projectId, entry.materialType, entry.unit, entry.rate]
        );
      }
    }

    const lines = await loadSurveyLines(req.projectId);
    const priced = priceLines(lines, await loadRates(req.projectId));

    res.json({
      saved: clean.length,
      lines: priced.lines,
      totalAmount: priced.totalAmount,
      pricedLines: priced.pricedLines,
      unpricedLines: priced.unpricedLines,
      currency: 'ETB'
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== ETHIOPIAN MATERIALS DATABASE ENDPOINTS (NEW) ====================

// Get all Ethiopian standard materials
app.get('/api/materials/ethiopian-standard', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM materials_ethiopian_standards ORDER BY category, material_type');
    res.json(result.rows);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== LIVE MARKET PRICES ====================
// Two sources feed one regional benchmark: supplier quotes sent from the field through
// KoboToolbox, and the daily Conmart warehouse index. The weighting, the VAT normalisation and the
// cash-versus-credit rules all live in backend/market-prices.js.

const koboLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many price submissions from this address. Try again in a minute.' }
});

// KoboToolbox posts from its own servers, so it cannot carry a user token. The shared secret is
// the credential: with KOBO_WEBHOOK_SECRET unset the endpoint refuses everything instead of
// accepting anonymous prices into a benchmark that decides payments.
app.post('/api/kobo-price-webhook', koboLimiter, async (req, res) => {
  const expected = String(process.env.KOBO_WEBHOOK_SECRET || '').trim();
  if (!expected) {
    return res.status(503).json({
      error: 'KoboToolbox intake is not configured on this server (set KOBO_WEBHOOK_SECRET).',
      code: 'kobo_not_configured'
    });
  }
  const provided = String(req.get('x-kobo-secret') || '').trim();
  if (!market.safeEqual(provided, expected)) {
    await audit.record(pool, {
      action: AUDIT.KOBO_INGEST,
      outcome: 'failure',
      summary: 'KoboToolbox webhook refused: bad or missing x-kobo-secret',
      req
    });
    return res.status(401).json({ error: 'Invalid webhook secret', code: 'bad_webhook_secret' });
  }

  try {
    const submissions = market.koboSubmissionsFromBody(req.body);
    if (submissions.length === 0) {
      return res.status(400).json({ error: 'No submissions in the request body' });
    }
    if (submissions.length > 500) {
      return res.status(413).json({ error: 'Send at most 500 submissions per request' });
    }

    const stored = [];
    const refused = [];
    for (let index = 0; index < submissions.length; index += 1) {
      const parsed = market.parseKoboSubmission(submissions[index]);
      if (!parsed.ok) {
        refused.push({ index, reason: parsed.error });
        continue;
      }
      try {
        const result = await market.upsertSupplierPrices(pool, [parsed.row]);
        stored.push({
          index,
          id: result.ids[0],
          materialCode: parsed.row.materialCode,
          regionZone: parsed.row.regionZone,
          normalizedPriceExclVat: parsed.row.normalizedPriceExclVat
        });
      } catch (err) {
        refused.push({ index, reason: 'could not store: ' + err.message });
      }
    }

    // Every batch leaves a trace: a disputed benchmark has to be traceable to the submissions
    // that produced it, including the ones that were refused and why.
    await audit.record(pool, {
      action: AUDIT.KOBO_INGEST,
      outcome: stored.length > 0 ? 'success' : 'failure',
      summary: `KoboToolbox sent ${submissions.length} price(s): ${stored.length} stored, ${refused.length} refused`,
      detail: { stored: stored.length, refused: refused.slice(0, 20) },
      req
    });

    return res.status(stored.length > 0 ? 201 : 400).json({
      accepted: stored.length,
      rejected: refused.length,
      rows: stored,
      errors: refused
    });
  } catch (err) {
    return serverError(res, 'POST /api/kobo-price-webhook', err);
  }
});

// The regional benchmark table the Materials screen shows.
app.get('/api/market/stats', verifyToken, async (req, res) => {
  try {
    const rows = await market.listRegionalStats(pool, {
      materialCode: market.normalizeMaterialCode(req.query.materialCode),
      regionZone: market.normalizeRegionZone(req.query.regionZone),
      limit: req.query.limit
    });
    res.json(rows);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// The latest individual submissions, each labelled with the source it came from.
app.get('/api/market/prices', verifyToken, async (req, res) => {
  try {
    const rows = await market.listRecentPrices(pool, {
      materialCode: market.normalizeMaterialCode(req.query.materialCode),
      regionZone: market.normalizeRegionZone(req.query.regionZone),
      limit: req.query.limit
    });
    res.json(rows);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// One benchmark, already adjusted for the payment terms the buyer agreed. This is what the
// "Auto-Fill Live Market Rate" button on Risk & fraud reads.
app.get('/api/market/benchmark', verifyToken, async (req, res) => {
  try {
    const result = await market.benchmarkFor(pool, {
      materialCode: req.query.materialCode,
      regionZone: req.query.regionZone,
      paymentTerms: req.query.paymentTerms
    });
    if (!result.ok) {
      return res.status(404).json({ ...result, error: result.error || 'No benchmark available' });
    }
    res.json(result);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// The zones and materials the engine knows, so the browser does not keep its own copy.
app.get('/api/market/catalog', verifyToken, (req, res) => {
  res.json({
    regions: Object.entries(market.REGION_ZONES).map(([code, meta]) => ({ code, label: meta.label, city: meta.city })),
    // The Amharic and Afaan Oromo labels travel with the catalog so the material dropdown on
    // Risk & fraud (the same six lines the KoboToolbox form collects) reads trilingually.
    materials: Object.entries(market.MATERIAL_CODES).map(([code, meta]) => ({
      code, label: meta.label, labelAm: meta.labelAm, labelOm: meta.labelOm, unit: meta.unit
    })),
    paymentTerms: Object.values(market.PAYMENT_TERMS),
    sources: [
      { code: 'KOBO', label: 'Verified Supplier', detail: 'Quote captured in the field with supplier, phone and GPS' },
      { code: 'WEB_SCRAPE', label: 'Conmart Index', detail: 'Daily warehouse listing used as a baseline' }
    ],
    rollingWindowDays: market.ROLLING_WINDOW_DAYS
  });
});

// Manual refresh of the Conmart index. Admin only, and always recorded: a price index that can
// be refreshed silently is a price index that can be nudged.
app.post('/api/admin/sync-market-prices', verifyToken, requireAdmin, async (req, res) => {
  try {
    const summary = await marketPricesScraper.syncMarketPrices(pool, { trigger: 'MANUAL' });
    await audit.record(pool, {
      action: AUDIT.MARKET_SYNC,
      outcome: summary.status === 'FAILED' ? 'failure' : 'success',
      userId: req.userId,
      actorEmail: req.userEmail,
      actorName: req.userName,
      actorRole: req.userRole,
      summary: `Conmart index refresh: ${summary.status}, ${summary.inserted} stored, ${summary.rejected.length} rejected`,
      detail: { status: summary.status, inserted: summary.inserted, fetched: summary.fetched, rejected: summary.rejected.slice(0, 20), error: summary.error },
      req
    });
    res.status(summary.status === 'FAILED' ? 502 : 200).json(summary);
  } catch (err) {
    serverError(res, 'POST /api/admin/sync-market-prices', err);
  }
});

// Get materials by category, optionally filtered by a search term that may be typed in English,
// Amharic or Afaan Oromo. The two extra names are optional columns, so a material somebody added
// without a translation is still found by its English name.
app.get('/api/materials/category/:category', async (req, res) => {
  try {
    const search = String(req.query.q || '').trim().toLowerCase();
    if (search) {
      const result = await pool.query(
        `SELECT * FROM materials_ethiopian_standards
          WHERE category = $1
            AND (lower(material_type) LIKE $2
              OR lower(COALESCE(name_am, '')) LIKE $2
              OR lower(COALESCE(name_om, '')) LIKE $2)
          ORDER BY material_type`,
        [req.params.category, `%${search}%`]
      );
      return res.json(result.rows);
    }
    const result = await pool.query('SELECT * FROM materials_ethiopian_standards WHERE category = $1 ORDER BY material_type', [req.params.category]);
    res.json(result.rows);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Every standard material in one list, for searching across the whole library in any of the
// three languages. The screen pages by category; this route is what backs "search everything".
app.get('/api/materials/search', async (req, res) => {
  try {
    const search = String(req.query.q || '').trim().toLowerCase();
    if (!search) return res.json([]);
    const result = await pool.query(
      `SELECT * FROM materials_ethiopian_standards
        WHERE lower(material_type) LIKE $1
           OR lower(COALESCE(name_am, '')) LIKE $1
           OR lower(COALESCE(name_om, '')) LIKE $1
        ORDER BY category, material_type
        LIMIT 200`,
      [`%${search}%`]
    );
    res.json(result.rows);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Get project materials
app.get('/api/materials/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM materials_custom WHERE project_id = $1 ORDER BY material_type', [req.params.projectId]);
    res.json(result.rows);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Add custom material to project
app.post('/api/materials/custom', verifyToken, requireProjectAccess(req => req.body.projectId), async (req, res) => {
  try {
    const { projectId, materialType, unit, quantity, cost, category } = req.body;
    
    const result = await pool.query(
      'INSERT INTO materials_custom (project_id, material_type, unit, quantity, cost, category) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [projectId, materialType, unit, quantity, cost, category]
    );
    
    res.json(result.rows[0]);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== MACHINERY & FLEET ====================
// Reference catalog plus per-project machinery days. Writes are protected by verifyToken, which
// already enforces the role ladder: reads need viewer, edits need analyst, deletes need admin.
// The anti-fraud flags are produced by backend/machinery.js on the server; nothing the browser
// sends can suppress them.

async function machineryTotals(projectId) {
  const result = await pool.query('SELECT * FROM project_machinery_logs WHERE project_id = $1', [projectId]);
  return machinery.summariseLogs(result.rows);
}

// The 18-machine catalog, bilingual, in category order. Rates are numbers, not pg strings.
app.get('/api/machinery/catalog', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM machinery_catalog ORDER BY category, machine_code');
    if (!result.rows.length) return res.json(machinery.publicCatalog());
    res.json(result.rows.map(row => ({
      code: row.machine_code,
      category: row.category,
      name: { en: row.name_en, am: row.name_am || null, om: row.name_om || null },
      spec: row.spec || '',
      unit: row.unit || 'hour',
      hourlyRateEtb: toNum(row.hourly_rate_etb),
      dailyRateEtb: toNum(row.daily_rate_etb),
      fuelLitresPerHour: toNum(row.fuel_litres_per_hour),
      maxTripsPerDay: row.max_trips_per_day == null ? null : Number(row.max_trips_per_day),
      notes: row.notes || ''
    })));
  } catch (err) {
    // A database that has not finished the machinery migration yet still serves the catalog.
    res.json(machinery.publicCatalog());
  }
});

// Every machinery day on a project, newest first, with totals and the flag counts.
app.get('/api/machinery/logs/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM project_machinery_logs WHERE project_id = $1 ORDER BY work_date DESC, id DESC',
      [req.projectId]
    );
    res.json({
      logs: result.rows.map(row => ({
        ...row,
        hours_worked: toNum(row.hours_worked),
        fuel_litres_issued: toNum(row.fuel_litres_issued),
        rental_rate_etb: toNum(row.rental_rate_etb),
        total_cost_etb: toNum(row.total_cost_etb),
        fuel_cost_etb: toNum(row.fuel_cost_etb)
      })),
      summary: machinery.summariseLogs(result.rows)
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// What the equipment budget line needs: verified spend, committed spend, fuel and hours.
app.get('/api/machinery/summary/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    res.json(await machineryTotals(req.projectId));
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Log one machine-day. The cost is recomputed here from the catalog rate and the diesel price,
// so a tampered total in the request body cannot reach the budget.
app.post('/api/machinery/logs/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const body = req.body || {};
    const machine = machinery.findMachine(body.machineCode);
    if (!machine) {
      return res.status(400).json({ error: 'machineCode must be one from GET /api/machinery/catalog.', code: 'unknown_machine' });
    }

    const workDate = String(body.workDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) {
      return res.status(400).json({ error: 'workDate is required as YYYY-MM-DD.' });
    }

    const hoursWorked = toNum(body.hoursWorked, NaN);
    if (!Number.isFinite(hoursWorked) || hoursWorked < 0 || hoursWorked > 24) {
      return res.status(400).json({ error: 'hoursWorked must be between 0 and 24.' });
    }
    const tripsCompleted = body.tripsCompleted === '' || body.tripsCompleted == null ? 0 : Math.round(toNum(body.tripsCompleted, NaN));
    if (!Number.isFinite(tripsCompleted) || tripsCompleted < 0) {
      return res.status(400).json({ error: 'tripsCompleted must be zero or more.' });
    }
    const fuelLitresIssued = body.fuelLitresIssued === '' || body.fuelLitresIssued == null ? 0 : toNum(body.fuelLitresIssued, NaN);
    if (!Number.isFinite(fuelLitresIssued) || fuelLitresIssued < 0) {
      return res.status(400).json({ error: 'fuelLitresIssued must be zero or more.' });
    }

    const evaluation = machinery.evaluateMachineryLog({
      hoursWorked,
      tripsCompleted,
      fuelLitresIssued,
      rentalRateEtb: body.rentalRateEtb,
      doubleShiftSignedOff: Boolean(body.doubleShiftSignedOff)
    }, machine);

    const result = await pool.query(
      `INSERT INTO project_machinery_logs
         (project_id, machine_code, plate_or_serial, operator_name, work_date, hours_worked,
          trips_completed, fuel_litres_issued, rental_rate_etb, total_cost_etb, fuel_cost_etb,
          double_shift_signed_off, meter_photo_url, gps_lat, gps_lon, fraud_flags, logged_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING *`,
      [
        req.projectId,
        machine.code,
        String(body.plateOrSerial || '').trim().slice(0, 80) || null,
        String(body.operatorName || '').trim().slice(0, 160) || null,
        workDate,
        evaluation.hoursWorked,
        tripsCompleted,
        evaluation.fuelLitresIssued,
        evaluation.rentalRateEtb,
        evaluation.totalCostEtb,
        evaluation.fuelCostEtb,
        Boolean(body.doubleShiftSignedOff),
        String(body.meterPhotoUrl || '').trim().slice(0, 500) || null,
        body.gpsLat == null || body.gpsLat === '' ? null : toNum(body.gpsLat, null),
        body.gpsLon == null || body.gpsLon === '' ? null : toNum(body.gpsLon, null),
        JSON.stringify(evaluation.flags),
        req.userId
      ]
    );

    await audit.record(pool, {
      action: AUDIT.MACHINERY_LOG,
      projectId: Number(req.projectId),
      targetType: 'machinery_log',
      targetId: result.rows[0].id,
      summary: machine.name.en + ' on ' + workDate + ' — ' + evaluation.hoursWorked + ' h, ETB ' + evaluation.totalCostEtb
        + (evaluation.flags.length ? ' (' + evaluation.flags.length + ' flag)' : ''),
      detail: { machineCode: machine.code, flags: evaluation.flags.map(flag => flag.code) },
      req
    });

    res.status(201).json({ log: result.rows[0], evaluation, summary: await machineryTotals(req.projectId) });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Verify (or un-verify) a machinery day. Only verified cost reaches the equipment budget line,
// and a flagged log needs an administrator: the point of the flag is that somebody senior has to
// look at the claim before it is paid.
app.patch('/api/machinery/logs/:projectId/:logId/verify', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const verified = req.body && req.body.verified !== false;
    const existing = await pool.query(
      'SELECT * FROM project_machinery_logs WHERE project_id = $1 AND id = $2',
      [req.projectId, req.params.logId]
    );
    if (!existing.rows.length) return res.status(404).json({ error: 'Machinery log not found for this project.' });

    const flags = Array.isArray(existing.rows[0].fraud_flags) ? existing.rows[0].fraud_flags : [];
    if (verified && flags.length && req.userRole !== 'admin') {
      return res.status(403).json({
        error: 'This machinery day has ' + flags.length + ' fraud flag' + (flags.length === 1 ? '' : 's')
          + '. An administrator has to clear it before the cost is paid.',
        code: 'flagged_log_needs_admin',
        flags: flags.map(flag => flag.code)
      });
    }

    const result = await pool.query(
      `UPDATE project_machinery_logs
          SET verified = $1, verified_by = $2, verified_at = $3
        WHERE project_id = $4 AND id = $5
        RETURNING *`,
      [verified, verified ? req.userId : null, verified ? new Date() : null, req.projectId, req.params.logId]
    );

    await audit.record(pool, {
      action: AUDIT.MACHINERY_VERIFY,
      projectId: Number(req.projectId),
      targetType: 'machinery_log',
      targetId: Number(req.params.logId),
      summary: (verified ? 'Verified' : 'Un-verified') + ' machinery cost ETB ' + toNum(result.rows[0].total_cost_etb),
      detail: { flags: flags.map(flag => flag.code) },
      req
    });

    res.json({ log: result.rows[0], summary: await machineryTotals(req.projectId) });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Deleting a machinery day is an admin action (verifyToken refuses DELETE below admin).
app.delete('/api/machinery/logs/:projectId/:logId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query(
      'DELETE FROM project_machinery_logs WHERE project_id = $1 AND id = $2 RETURNING id, machine_code, work_date',
      [req.projectId, req.params.logId]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Machinery log not found for this project.' });

    await audit.record(pool, {
      action: AUDIT.DELETE_MACHINERY_LOG,
      projectId: Number(req.projectId),
      targetType: 'machinery_log',
      targetId: Number(req.params.logId),
      summary: 'Deleted machinery log ' + result.rows[0].id + ' (' + result.rows[0].machine_code + ', ' + result.rows[0].work_date + ')',
      req
    });

    res.json({ deleted: true, summary: await machineryTotals(req.projectId) });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== 3D MODEL ENDPOINT (NEW) ====================

// Get 3D model for viewing
app.get('/api/3d/model/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    // Get BIM model
    const bimResult = await pool.query('SELECT * FROM bim_models WHERE project_id = $1 LIMIT 1', [req.params.projectId]);
    
    // Get quantity survey data for 3D visualization
    const qtyResult = await pool.query('SELECT * FROM bim_components WHERE project_id = $1', [req.params.projectId]);
    
    // Get earthworks data
    const earthResult = await pool.query('SELECT * FROM earthworks_calculations WHERE project_id = $1 ORDER BY calculated_at DESC LIMIT 1', [req.params.projectId]);
    
    const earthworks = earthResult.rows[0];

    // The viewer needs the model's size before it downloads anything: an IFC above the browser
    // limit is converted on the server instead of being fetched only to be refused.
    const bimModel = bimResult.rows[0] || null;
    let modelSizeBytes = null;
    if (bimModel && bimModel.file_path) {
      const stored = String(bimModel.file_path);
      try {
        modelSizeBytes = path.isAbsolute(stored)
          ? (await fs.promises.stat(stored)).size
          : await storage.size(stored);
      } catch (err) {
        modelSizeBytes = null;
      }
    }

    res.json({
      bimModel: bimModel ? { ...bimModel, sizeBytes: modelSizeBytes } : null,
      components: qtyResult.rows.map(row => ({ ...row, quantity: toNum(row.quantity) })),
      // DECIMAL columns arrive as strings; cast them so the viewer can format them.
      earthworks: earthworks
        ? {
            ...earthworks,
            cut_volume: toNum(earthworks.cut_volume),
            fill_volume: toNum(earthworks.fill_volume),
            net_volume: toNum(earthworks.net_volume)
          }
        : null,
      status: 'ready for 3D rendering'
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== BOM ENDPOINTS ====================

// Generate BOM. Always priced server-side from the current take-off and rates, so
// a BOM can never be saved unpriced or with rates that have since changed.
app.post('/api/bom/generate', verifyToken, requireProjectAccess(req => req.body.projectId), async (req, res) => {
  try {
    const projectId = req.projectId;

    if (req.body.components !== undefined && !Array.isArray(req.body.components)) {
      return res.status(400).json({ error: 'components must be an array of quantity-survey lines.' });
    }

    const lines = await loadSurveyLines(projectId);
    const priced = priceLines(lines, await loadRates(projectId));

    if (lines.length > 0 && priced.pricedLines === 0) {
      return res.status(400).json({
        error: `No rates are set for this project yet. Set a rate for at least one of the ${lines.length} material lines, then generate the BOM.`,
        unpricedLines: priced.unpricedLines
      });
    }

    const result = await pool.query(
      `INSERT INTO bom (project_id, components, total_cost, created_at)
       VALUES ($1, $2, $3, NOW())
       RETURNING id, project_id, components, total_cost, created_at`,
      [projectId, JSON.stringify(priced.lines), priced.totalAmount]
    );

    res.json({
      ...result.rows[0],
      total_cost: round2(toNum(result.rows[0].total_cost)),
      totalAmount: priced.totalAmount,
      pricedLines: priced.pricedLines,
      unpricedLines: priced.unpricedLines,
      currency: 'ETB'
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Get BOM. Lines are re-priced with the project's current rates so editing a rate
// updates the BOM total immediately; total_cost keeps the saved snapshot.
app.get('/api/bom/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM bom WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1', [req.params.projectId]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'BOM not found' });

    const record = result.rows[0];

    let stored = [];
    try {
      const parsed = JSON.parse(record.components);
      stored = Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      stored = [];
    }

    const repriced = priceLines(stored, await loadRates(req.projectId));

    res.json({
      ...record,
      components: JSON.stringify(repriced.lines),
      total_cost: round2(toNum(record.total_cost)),
      storedTotal: round2(toNum(record.total_cost)),
      totalAmount: repriced.totalAmount,
      pricedLines: repriced.pricedLines,
      unpricedLines: repriced.unpricedLines,
      currency: 'ETB'
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== BUDGET FORECAST ENDPOINTS ====================

// Generate budget forecast
app.post('/api/budget/forecast', verifyToken, requireProjectAccess(req => req.body.projectId), async (req, res) => {
  try {
    const projectId = req.projectId;
    const totalBudget = toNum(req.body.totalBudget, NaN);

    if (!Number.isFinite(totalBudget) || totalBudget <= 0) {
      return res.status(400).json({ error: 'totalBudget must be a positive number' });
    }

    // Shares come from BUDGET_SPLIT, which is validated at boot and totals 100%.
    // Previously: 59% + 31% + 8% + 10% = 108% of the budget.
    const forecast = {
      materials: totalBudget * BUDGET_SPLIT.materials,
      labor: totalBudget * BUDGET_SPLIT.labor,
      equipment: totalBudget * BUDGET_SPLIT.equipment,
      contingency: totalBudget * BUDGET_SPLIT.contingency
    };

    const allocated = forecast.materials + forecast.labor + forecast.equipment + forecast.contingency;

    const result = await pool.query(
      'INSERT INTO budget_forecast (project_id, materials, labor, equipment, contingency) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [projectId, forecast.materials, forecast.labor, forecast.equipment, forecast.contingency]
    );

    // Return numbers (not pg DECIMAL strings) plus the allocation total so callers
    // can see the split adds up to the budget.
    res.json({
      ...result.rows[0],
      materials: forecast.materials,
      labor: forecast.labor,
      equipment: forecast.equipment,
      contingency: forecast.contingency,
      totalBudget,
      allocated,
      remaining: totalBudget - allocated
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Latest saved budget forecast for a project
app.get('/api/budget/forecast/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM budget_forecast WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1',
      [req.projectId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'No budget forecast for this project yet' });
    }

    const row = result.rows[0];
    const materials = toNum(row.materials);
    const labor = toNum(row.labor);
    const equipment = toNum(row.equipment);
    const contingency = toNum(row.contingency);

    // Machinery and fuel, rolled into the Equipment (5%) line. `equipmentActual` is committed
    // spend and `equipmentVerified` is the part a supervisor has signed off, so the screen can
    // show both without pretending an unverified claim is money already spent.
    const machinerySummary = await machineryTotals(req.projectId);

    res.json({
      ...row,
      materials,
      labor,
      equipment,
      contingency,
      allocated: round2(materials + labor + equipment + contingency),
      equipmentActual: machinerySummary.committedCostEtb,
      equipmentVerified: machinerySummary.verifiedCostEtb,
      equipmentRemaining: round2(equipment - machinerySummary.committedCostEtb),
      machinery: machinerySummary
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== FRAUD DETECTION ENDPOINTS ====================

// ---- Fraud scoring model ----
// Each factor scores independently on a linear ramp: 0 points at its tolerance
// (ordinary trade variation) and its full cap at its saturation point (an overcharge
// nobody can explain away). The caps add up to 100, so the total reads as a
// confidence percentage and every point in it traces back to one factor.
//
// Price carries the most weight because over-invoicing is where the money leaves:
// a 20% overcharge alone earns the full 75 points and blocks payment, where the
// previous model scored that same case at 8 points and approved it.
// The numbers are deliberately simple, so a site manager can check the arithmetic.
const FRAUD_SCORING = {
  price: {
    label: 'Unit price vs market price',
    cap: 75,
    tolerance: 5,       // % difference that is ordinary market variation
    saturation: 20,     // % above market that earns the whole cap
    unit: '%'
  },
  quantity: {
    label: 'Delivered quantity vs expected quantity',
    cap: 20,
    tolerance: 5,
    saturation: 25,
    unit: '%'
  },
  timing: {
    label: 'Delivery date vs expected date',
    cap: 8,
    tolerance: 1,       // weeks of slippage that is ordinary
    saturation: 5,
    unit: ' wk'
  }
};

const FRAUD_BLOCK_THRESHOLD = 70;
const FRAUD_SCORE_CEILING = 99;
const WEEK_MS = 1000 * 60 * 60 * 24 * 7;

const toOneDecimal = (value) => Math.round((Number.isFinite(value) ? value : 0) * 10) / 10;

// 0 at the tolerance, the full cap at the saturation point, linear in between.
function rampPoints(magnitude, rule) {
  const span = rule.saturation - rule.tolerance;
  if (!Number.isFinite(magnitude) || span <= 0) return 0;
  const ratio = (magnitude - rule.tolerance) / span;
  return rule.cap * Math.min(Math.max(ratio, 0), 1);
}

// One measured difference -> a scored factor, with the reason it scored that way.
// `note` overrides the explanation when the factor needs special wording.
function scoreFactor(key, magnitude, rule, note) {
  const points = rampPoints(magnitude, rule);
  const withinTolerance = !(magnitude > rule.tolerance);

  return {
    key,
    label: rule.label,
    measured: toOneDecimal(magnitude),
    unit: rule.unit,
    tolerance: rule.tolerance,
    saturation: rule.saturation,
    maxPoints: rule.cap,
    points: toOneDecimal(points),
    withinTolerance,
    explanation: note || (withinTolerance
      ? 'Inside the ' + rule.tolerance + rule.unit + ' tolerance - no points.'
      : 'Scores from ' + rule.tolerance + rule.unit + '; reaches the full ' + rule.cap +
        ' points at ' + rule.saturation + rule.unit + '.')
  };
}

// Pure: takes the checked numbers, returns the score and its breakdown.
function scoreFraud({ actualQty, expectedQty, actualPrice, marketPrice, deliveredDate, expectedDate }) {
  const qtyVariance = (actualQty - expectedQty) / expectedQty;
  const priceVariance = (actualPrice - marketPrice) / marketPrice;
  const datesDiff = Math.abs(deliveredDate - expectedDate) / WEEK_MS;

  // Only paying above market is an overcharge worth blocking. A below-market invoice
  // carries no payment risk (it may raise a quality question, which is a different
  // check), so it scores nothing rather than being treated as fraud.
  const priceOverchargePct = Math.max(0, priceVariance) * 100;

  const factors = [
    scoreFactor('price', priceOverchargePct, FRAUD_SCORING.price,
      priceVariance < 0 ? 'Invoiced below market price - no overcharge to flag.' : null),
    scoreFactor('quantity', Math.abs(qtyVariance) * 100, FRAUD_SCORING.quantity),
    scoreFactor('timing', datesDiff, FRAUD_SCORING.timing)
  ];

  const rawScore = factors.reduce((sum, factor) => sum + factor.points, 0);
  const fraudScore = toOneDecimal(Math.min(rawScore, FRAUD_SCORE_CEILING));
  const blocked = fraudScore >= FRAUD_BLOCK_THRESHOLD;

  // What was invoiced above the expected quantity priced at the market rate.
  const excessClaimed = round2(Math.max(0, actualQty * actualPrice - expectedQty * marketPrice));

  return {
    fraudScore,
    recommendation: blocked ? 'BLOCK_PAYMENT' : 'APPROVE',
    riskLevel: blocked ? 'high' : 'low',
    threshold: FRAUD_BLOCK_THRESHOLD,
    factors,
    totalPoints: toOneDecimal(rawScore),
    capped: rawScore > FRAUD_SCORE_CEILING,
    excessClaimed,
    // qtyVariance / priceVariance / datesDiff are kept for the existing screens.
    details: {
      qtyVariance,
      priceVariance,
      datesDiff,
      excessClaimed,
      totalPoints: toOneDecimal(rawScore),
      threshold: FRAUD_BLOCK_THRESHOLD,
      factors
    }
  };
}
// ---- End of fraud scoring model ----


// Smart fraud detection
app.post('/api/fraud-detection/smart', verifyToken, requireProjectAccess(req => req.body.projectId), async (req, res) => {
  try {
    const projectId = req.projectId;
    const actualQty = toNum(req.body.actualQty, NaN);
    const expectedQty = toNum(req.body.expectedQty, NaN);
    const actualPrice = toNum(req.body.actualPrice, NaN);
    const marketPrice = toNum(req.body.marketPrice, NaN);
    const { deliveryDate, expectedDate } = req.body;

    // expectedQty and marketPrice are divisors: a zero (or missing) value used to
    // produce Infinity, cap at 99 and block a payment on no evidence at all.
    const problems = [];
    if (!Number.isFinite(actualQty)) problems.push('actualQty must be a number');
    if (!Number.isFinite(expectedQty) || expectedQty <= 0) problems.push('expectedQty must be greater than zero');
    if (!Number.isFinite(actualPrice)) problems.push('actualPrice must be a number');
    if (!Number.isFinite(marketPrice) || marketPrice <= 0) problems.push('marketPrice must be greater than zero');

    const deliveredDate = new Date(deliveryDate);
    const expectedDateParsed = new Date(expectedDate);
    if (Number.isNaN(deliveredDate.getTime())) problems.push('deliveryDate is not a valid date');
    if (Number.isNaN(expectedDateParsed.getTime())) problems.push('expectedDate is not a valid date');

    if (problems.length > 0) {
      return res.status(400).json({ error: `Check the input: ${problems.join('; ')}`, problems });
    }

    // Cash versus credit (ዱቤ). A 30-day supplier credit legitimately costs more than cash in
    // Ethiopia, so the terms widen the ceiling the invoice is judged against instead of the
    // markup being scored as an overcharge. The market benchmark itself is unchanged: the buyer
    // is told what the ceiling is, not handed a different market.
    const paymentTerm = market.PAYMENT_TERMS[String(req.body.paymentTerms || 'CASH').toUpperCase()] || market.PAYMENT_TERMS.CASH;
    const marketCeiling = paymentTerm.tolerancePct > 0
      ? round2(marketPrice * (1 + paymentTerm.tolerancePct / 100))
      : marketPrice;

    const scoring = scoreFraud({
      actualQty,
      expectedQty,
      actualPrice,
      marketPrice: marketCeiling,
      deliveredDate,
      expectedDate: expectedDateParsed
    });

    const result = await pool.query(
      'INSERT INTO fraud_detections (project_id, fraud_score, recommendation, details) VALUES ($1, $2, $3, $4) RETURNING *',
      [projectId, scoring.fraudScore, scoring.recommendation, JSON.stringify(scoring.details)]
    );

    enterpriseIntegrations.emit(req.user && req.user.companyId, 'payment_risk.created', {
      projectId,
      fraudScore: scoring.fraudScore,
      recommendation: scoring.recommendation,
      excessClaimed: scoring.excessClaimed,
      threshold: scoring.threshold
    }).catch(() => {});

    res.json({
      fraudScore: scoring.fraudScore,
      recommendation: scoring.recommendation,
      riskLevel: scoring.riskLevel,
      threshold: scoring.threshold,
      factors: scoring.factors,
      totalPoints: scoring.totalPoints,
      capped: scoring.capped,
      excessClaimed: scoring.excessClaimed,
      paymentTerms: {
        id: paymentTerm.id,
        label: paymentTerm.label,
        tolerancePct: paymentTerm.tolerancePct,
        marketPriceEntered: round2(marketPrice),
        marketCeiling: marketCeiling
      },
      calculation: result.rows[0]
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Get fraud detections
app.get('/api/fraud-detection/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM fraud_detections WHERE project_id = $1 ORDER BY created_at DESC LIMIT 10', [req.params.projectId]);
    res.json(result.rows);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== PROGRESS TRACKING ENDPOINTS ====================

// Update progress
app.post('/api/progress/update', verifyToken, requireProjectAccess(req => req.body.projectId), async (req, res) => {
  try {
    const { projectId, progressPercent, budgetSpent, notes } = req.body;
    
    const result = await pool.query(
      'INSERT INTO project_progress (project_id, progress_percent, budget_spent, notes) VALUES ($1, $2, $3, $4) RETURNING *',
      [projectId, progressPercent, budgetSpent, notes]
    );
    
    res.json(result.rows[0]);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Progress history: every saved entry, oldest first, for trend display
app.get('/api/progress/:projectId/history', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM project_progress WHERE project_id = $1 ORDER BY created_at ASC, id ASC',
      [req.params.projectId]
    );

    res.json(result.rows.map(row => ({
      ...row,
      progress_percent: toNum(row.progress_percent),
      budget_spent: toNum(row.budget_spent)
    })));
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Get progress
app.get('/api/progress/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM project_progress WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1', [req.params.projectId]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'No progress found' });
    res.json(result.rows[0]);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== DEMO PROJECT (NEFAS SILK) ====================
// One click populates the reference project so the whole lifecycle can be demonstrated
// without typing coordinates on stage. Admin-only, because it writes a complete project.
app.post('/api/admin/seed-demo-project', verifyToken, requireAdmin, async (req, res) => {
  try {
    const result = await demoProject.seedNefasSilkDemo({
      pool,
      userId: req.userId,
      actor: { id: req.userId, email: req.userEmail, name: req.userName },
      audit,
      // The demo ships a linked building model, so the seed needs somewhere to put the bytes.
      storage
    });

    // The terrain clip is read from the stored baseline GeoTIFF, which only the terrain module
    // knows how to slice. Rather than duplicate that reader here, the request is passed to the
    // existing route with the caller's own token; a missing baseline is reported, never fatal.
    let terrain = { attached: false, error: null };
    if (typeof fetch === 'function' && req.headers.authorization) {
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}/api/terrain/${result.project.id}/baseline`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: req.headers.authorization },
          body: JSON.stringify({ verticalDatum: 'Project benchmark as recorded' })
        });
        const payload = await response.json().catch(() => ({}));
        terrain = response.ok
          ? { attached: true, survey: payload.survey || null }
          : { attached: false, error: payload.error || `The terrain baseline returned HTTP ${response.status}.` };
      } catch (err) {
        terrain = { attached: false, error: err.message || 'The terrain baseline could not be reached.' };
      }
    } else {
      terrain = { attached: false, error: 'Terrain was not requested: this runtime has no fetch() or no session token to forward.' };
    }

    res.status(201).json({ ...result, terrain });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Real completion state for the guided tour. Every value is read from the tables the app writes.
app.get('/api/demo-tour/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const status = await demoProject.tourStatus({ db: pool, projectId: req.projectId });
    if (!status) return res.status(404).json({ error: 'Project not found.' });
    res.json(status);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// Ministry of Revenue working papers: the project's saved payment checks read back as an
// audit pack. Derived on read, so nothing here can drift from Risk & fraud.
app.get('/api/tax-audit/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const pack = await taxAuditModule.buildTaxAudit({ db: pool, projectId: req.projectId });
    if (!pack) return res.status(404).json({ error: 'Project not found.' });
    res.json(pack);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// The same working papers as a balanced general journal, in the CSV layout Peachtree (Sage 50)
// imports. Held invoices are excluded: a disputed cost must not reach the ledger.
app.get('/api/tax-audit/:projectId/peachtree.csv', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const pack = await taxAuditModule.buildTaxAudit({ db: pool, projectId: req.projectId });
    if (!pack) return res.status(404).json({ error: 'Project not found.' });

    const journal = taxAuditModule.buildPeachtreeJournal(pack);
    if (journal.invoices === 0) {
      return res.status(409).json({
        error: 'There is no released invoice with invoice detail to post yet. Run a payment check on Risk & fraud first.',
        code: 'nothing_to_post'
      });
    }

    const safeName = String(pack.project.name || 'schedule').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase();
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="peachtree-${safeName || 'journal'}-${new Date().toISOString().slice(0, 10)}.csv"`);
    // Lets the screen state the size of the journal without parsing the file.
    res.set('X-Journal-Invoices', String(journal.invoices));
    res.set('X-Journal-Lines', String(journal.lines));
    res.set('X-Journal-Balanced', journal.balanced ? 'true' : 'false');
    res.set('X-Journal-Total', journal.totalDebit.toFixed(2));
    res.send(journal.csv);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== DASHBOARD ENDPOINTS ====================

// Get dashboard summary
app.get('/api/dashboard', verifyToken, async (req, res) => {
  try {
    const projects = await pool.query('SELECT COUNT(*) AS count FROM projects WHERE user_id = $1', [req.userId]);

    // Scoped through projects: the previous query counted every blocked payment in
    // the database, so each account saw other companies' alerts.
    const fraudAlerts = await pool.query(
      `SELECT COUNT(*) AS count
         FROM fraud_detections fd
         JOIN projects p ON p.id = fd.project_id
        WHERE fd.recommendation = 'BLOCK_PAYMENT' AND p.user_id = $1`,
      [req.userId]
    );

    res.json({
      totalProjects: toNum(projects.rows[0].count),
      activeAlerts: toNum(fraudAlerts.rows[0].count),
      status: 'Dashboard summary'
    });
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});

// ==================== HEALTH CHECK ====================

// Runtime map configuration. Read on every start, so MAPTILER_KEY can be rotated in the host's
// environment without rebuilding the frontend bundle. A MapTiler browser key is public by design.
app.get('/api/config', (req, res) => {
  const maptiler = maptilerConfig(process.env);
  res.set('Cache-Control', 'public, max-age=300');
  res.json({
    maptiler,
    basemaps: {
      ids: Object.keys(maptiler.styleIds),
      default: 'street',
      fallback: maptiler.enabled ? 'maptiler' : 'carto-esri',
      vector: maptiler.enabled
    },
    features: {
      cutFill: true,
      clashCheck: true,
      georeferencing: true,
      realtimeTelemetry: false
    }
  });
});

// ==================== STORAGE SELF-TEST ====================
// Swapping the S3 keys was the one deploy step the page could not report on: /health said
// "driver: s3" whether the keys were accepted or rejected, so the only test was a real upload.
// This asks the bucket itself. The answer is cached briefly because Render polls /health every
// half a minute and each check is a request to the storage provider.
const STORAGE_CHECK_TTL_MS = 60 * 1000;
const STORAGE_CHECK_TIMEOUT_MS = 5000;

let storageCheckCache = { at: 0, result: null };

// A listing proves the keys are accepted, not that an upload can be stored: a read-only key
// lists the bucket and then fails the first BIM upload. The write probe is part of the same
// answer, but it writes, so it runs once per process after it succeeds and is retried every
// few minutes while it fails (a bucket policy can be fixed without a redeploy).
let storageWriteCache = { at: 0, result: null };
const STORAGE_WRITE_RETRY_MS = 5 * 60 * 1000;

async function storageWriteCheck(now) {
  if (typeof storage.checkWrite !== 'function') return null;

  const cached = storageWriteCache.result;
  if (cached && (cached.ok || now - storageWriteCache.at < STORAGE_WRITE_RETRY_MS)) return cached;

  const checkedAt = new Date(now).toISOString();
  try {
    const { latencyMs } = await storage.checkWrite({ timeoutMs: STORAGE_CHECK_TIMEOUT_MS });
    storageWriteCache = { at: now, result: { ok: true, checkedAt, latencyMs } };
  } catch (err) {
    console.error('[' + checkedAt + '] storage write check failed:', (err && (err.code || err.name)) || 'unknown error');
    storageWriteCache = {
      at: now,
      result: {
        ok: false,
        checkedAt,
        reason: describeStorageFailure(err) || 'a test file could not be written to the bucket'
      }
    };
  }
  return storageWriteCache.result;
}

async function storageCheck() {
  const now = Date.now();
  const checkedAt = new Date(now).toISOString();

  // Nothing remote to test when files live on the uploads volume.
  if (!storage.isRemote) {
    return { ok: true, checkedAt, note: 'not used: files are stored on the local uploads volume' };
  }

  if (storageCheckCache.result && now - storageCheckCache.at < STORAGE_CHECK_TTL_MS) {
    return storageCheckCache.result;
  }

  let result;
  try {
    const { latencyMs } = await storage.checkAccess({ timeoutMs: STORAGE_CHECK_TIMEOUT_MS });
    const write = await storageWriteCheck(now);
    if (write && !write.ok) {
      result = { ok: false, checkedAt, latencyMs, reason: write.reason, write };
    } else {
      result = { ok: true, checkedAt, latencyMs, write };
    }
  } catch (err) {
    // Only the error's name is logged: keys, endpoints and bucket contents stay out of it.
    console.error('[' + checkedAt + '] storage self-test failed:', (err && (err.code || err.name)) || 'unknown error');
    result = {
      ok: false,
      checkedAt,
      reason: describeStorageFailure(err) || 'the bucket could not be reached'
    };
  }

  storageCheckCache = { at: now, result };
  return result;
}

// ==================== AUDIT RETENTION ====================
// The trail is append-only apart from this job: entries older than AUDIT_RETENTION_DAYS are
// deleted daily, so the table cannot grow for ever while a client or an auditor still has
// years of history to read. The default window (two years) covers a dispute, an audit or a
// handover; AUDIT_RETENTION_DAYS=0 keeps everything. Each purge leaves its own entry, so a
// reader can see why the history stops where it does.
const AUDIT_RETENTION_DAYS = audit.retentionDays(process.env);
const AUDIT_PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const auditRetention = { lastPurgeAt: null, deletedLastRun: null };

async function runAuditRetention({ now = new Date() } = {}) {
  if (!AUDIT_RETENTION_DAYS) return null;
  try {
    const { deleted, cutoff } = await audit.purgeExpired(pool, { days: AUDIT_RETENTION_DAYS, now });
    auditRetention.lastPurgeAt = new Date().toISOString();
    auditRetention.deletedLastRun = deleted;
    if (deleted > 0) {
      console.log(`🗂️  Audit retention: removed ${deleted} entries older than ${cutoff.toISOString()}`);
      await audit.record(pool, {
        action: audit.ACTIONS.PURGE,
        actorName: 'Retention job',
        summary: `Removed ${deleted} audit entries older than ${cutoff.toISOString().slice(0, 10)}`
      });
    }
    return deleted;
  } catch (err) {
    // A retention failure is a warning, never a reason to stop serving: the trail still works
    // and this simply runs again tomorrow.
    auditRetention.lastPurgeAt = new Date().toISOString();
    console.warn('⚠️ Could not apply audit retention:', err.message || err);
    return null;
  }
}

// The last Conmart run plus how much evidence the benchmark currently rests on. Kept separate and
// total: a market table that does not exist yet must not make the whole health check fail.
async function marketHealth() {
  try {
    const sync = await market.lastSync(pool);
    const counts = await pool.query(
      `SELECT source_type, count(*)::int AS rows, max(submitted_at) AS latest
         FROM supplier_daily_prices GROUP BY source_type ORDER BY source_type`
    );
    return {
      koboConfigured: Boolean(String(process.env.KOBO_WEBHOOK_SECRET || '').trim()),
      scrapeEnabled: String(process.env.CONMART_SCRAPE_ENABLED || '').toLowerCase() === 'true',
      scrapeUrl: process.env.CONMART_URL || 'https://conmaret.com',
      schedule: '0 3 * * * UTC (06:00 EAT)',
      sources: counts.rows,
      lastSync: sync ? {
        status: sync.status,
        trigger: sync.trigger_source,
        startedAt: sync.started_at,
        finishedAt: sync.finished_at,
        rowsFetched: sync.rows_fetched,
        rowsInserted: sync.rows_inserted,
        rowsRejected: sync.rows_rejected,
        error: sync.error
      } : null
    };
  } catch (err) {
    return { error: 'market price tables are not available yet', lastSync: null };
  }
}

app.get('/health', async (req, res) => {
  const maptiler = maptilerConfig(process.env);
  // One storage probe per request, reported in two shapes: the detailed check the ops runbook
  // reads, and the flat ok/provider pair a demo or uptime monitor can read at a glance.
  const storageState = await storageCheck();
  // The DWG converter is a separate executable in the image. Probing it here is how an operator
  // confirms the deployed image can actually convert, rather than trusting the build.
  let dwg;
  try {
    dwg = await dwgConverter.converterStatus();
  } catch (err) {
    dwg = { enabled: false, binary: null, version: null, error: 'probe failed' };
  }
  res.json({
    status: 'SiteTrackerPro v3.0 Enhanced - Backend Running',
    timestamp: new Date(),
    // Which service is answering. Two Render services can point at the same repository, and
    // then the only way to tell them apart is this: Render fills these in on every service and
    // none of them is a secret. They stay null anywhere else (local runs, tests).
    service: {
      id: process.env.RENDER_SERVICE_ID || null,
      name: process.env.RENDER_SERVICE_NAME || null,
      host: process.env.RENDER_EXTERNAL_HOSTNAME || null
    },
    audit: {
      // Entries older than this are deleted daily; 0 means the trail is kept for ever.
      retentionDays: AUDIT_RETENTION_DAYS,
      lastPurgeAt: auditRetention.lastPurgeAt,
      lastPurgeDeleted: auditRetention.deletedLastRun
    },
    basemaps: {
      maptilerVector: maptiler.enabled,
      fallback: 'Esri World Street Map / Imagery / Topo / Dark + Light Gray'
    },
    cad: {
      dwg,
      dxfImport: true,
      exportFormats: ['geojson', 'csv', 'dxf', 'kml', 'shp']
    },
    storage: {
      ok: Boolean(storageState && storageState.ok),
      provider: storage.isRemote ? 's3' : 'local',
      driver: storage.driver,
      durable: storage.isRemote,
      bucket: storage.isRemote ? storage.bucket : null,
      endpoint: storage.isRemote ? (process.env.S3_ENDPOINT || null) : null,
      // ok:false here means the keys were rejected or the bucket is unreachable - uploads will
      // fail until it is fixed. The app still answers 200: a failing health check makes the
      // host restart the service over and over, which hides the cause instead of showing it.
      check: storageState
    },
    // Market price engine: the two intake channels and the last Conmart run, so an operator can
    // see from one request whether the index is still current instead of waiting for a buyer to
    // notice a stale benchmark. A database hiccup here must not take health down, hence the catch.
    marketPrices: await marketHealth()
  });
});

// Deep health: this one also proves the database answers, so a monitor can tell an outage from
// a slow page. It is deliberately NOT the address Render watches: Render restarts the service on
// a red answer, and a restart loop would hide a database outage instead of reporting it. Point a
// uptime monitor at /health/deep and watch for a non-200 answer.
app.get('/health/deep', async (req, res) => {
  const started = Date.now();
  let timer;
  try {
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('database check timed out')), 5000);
    });
    await Promise.race([pool.query('SELECT 1 AS ok'), timeout]);
    res.json({ ok: true, database: 'up', ms: Date.now() - started, time: new Date().toISOString() });
  } catch (err) {
    // The reply names the failing part, not the database text: an operator needs to know WHICH
    // part failed, and the exact error stays in the server log.
    console.error('[' + new Date().toISOString() + '] deep health: database check failed:', err.message || err);
    res.status(503).json({
      ok: false,
      database: 'down',
      reason: /timed out/.test(String(err && err.message)) ? 'timeout' : 'unreachable',
      ms: Date.now() - started,
      time: new Date().toISOString()
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
});

// ==================== ERROR BOUNDARY ====================
// Anything not answered by a route lands here: unknown API paths, malformed JSON,
// oversized bodies, upload failures. Every reply is JSON with a plain message -
// database text, table names and stack traces stay in the server log only.
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);

  if (err && (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && 'body' in err))) {
    return res.status(400).json({ error: 'That request body is not valid JSON.' });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'That request is too large.' });
  }
  if (err && err.name === 'MulterError') {
    // Naming the limit saves a support round trip: "check its size" does not say which size.
    const detail = err.code === 'LIMIT_FILE_SIZE'
      ? 'That file is larger than the 100 MB limit.'
      : 'That upload could not be received (' + (err.code || 'unknown reason') + ').';
    return res.status(400).json({ error: detail, code: err.code || 'upload_failed' });
  }

  console.error('[' + new Date().toISOString() + '] Unhandled error on ' + req.method + ' ' + req.path + ':', err);
  res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
});

// Never let a stray promise rejection take the process down silently.
process.on('unhandledRejection', (reason) => {
  console.error('[' + new Date().toISOString() + '] Unhandled promise rejection:', reason);
});

// ==================== START SERVER ====================

const PORT = process.env.PORT || 3000;

// Fresh installs get this table from schema.sql; this keeps an existing database
// working after the rate build-up was added.
async function ensureSchema() {
  // Roles, added after the first release. The column is created nullable, every existing
  // account is promoted to admin, and only then does the default become 'viewer':
  // otherwise the person deploying this would silently lose access to their own data.
  const usersTable = await pool.query("SELECT to_regclass('public.users') AS oid");
  if (usersTable.rows[0].oid) {
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20)');
    await pool.query("UPDATE users SET role = 'admin' WHERE role IS NULL");
    await pool.query("ALTER TABLE users ALTER COLUMN role SET DEFAULT 'viewer'");
    await pool.query('ALTER TABLE users ALTER COLUMN role SET NOT NULL');
    // A database that somehow holds no admin gets its oldest account promoted, so the
    // deployment can always be administered.
    await pool.query(`
      UPDATE users SET role = 'admin'
       WHERE id = (SELECT MIN(id) FROM users)
         AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')
    `);
  }

  // Next, so a failure in any later upgrade cannot leave account recovery missing.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash VARCHAR(64) NOT NULL UNIQUE,
      expires_at TIMESTAMP NOT NULL,
      used_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens(user_id, created_at DESC)');

  // Second factor: the users columns and the recovery-code table, added on older databases.
  await mfa.ensureMfaSchema(pool);

  // The audit trail, before any route can write to it. Its actor_id references users,
  // so it has to come after that table exists.
  await audit.ensureAuditSchema(pool);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS project_material_rates (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      material_type VARCHAR(255) NOT NULL,
      unit VARCHAR(50) NOT NULL,
      rate DECIMAL(15,2),
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (project_id, material_type, unit)
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_rates_project_id ON project_material_rates(project_id)');

  // The programme schedule imported from Microsoft Project. One row per task, replaced as a set
  // on every import; the WBS code is kept as text because '1.10.2' is not a number.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS project_schedule_tasks (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      uid INTEGER,
      task_id INTEGER,
      wbs VARCHAR(40),
      name VARCHAR(500) NOT NULL,
      outline_level INTEGER NOT NULL DEFAULT 1,
      is_summary BOOLEAN NOT NULL DEFAULT FALSE,
      is_milestone BOOLEAN NOT NULL DEFAULT FALSE,
      start_date DATE,
      finish_date DATE,
      duration_days NUMERIC(10,2),
      percent_complete NUMERIC(5,2) NOT NULL DEFAULT 0,
      predecessors VARCHAR(500),
      imported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_schedule_project ON project_schedule_tasks(project_id, start_date)');

  // Controlled document and correspondence register. Added on boot like the schedule table so
  // an existing installation gets the register without a separate migration step.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS project_documents (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind VARCHAR(20) NOT NULL DEFAULT 'document',
      discipline VARCHAR(40) NOT NULL,
      doc_code VARCHAR(60) NOT NULL,
      title VARCHAR(300) NOT NULL,
      revision VARCHAR(40),
      issue_date DATE,
      author_company VARCHAR(200),
      approval_status VARCHAR(30) NOT NULL DEFAULT 'draft',
      description TEXT,
      correspondence_type VARCHAR(30),
      sender VARCHAR(200),
      recipient VARCHAR(200),
      due_date DATE,
      response_status VARCHAR(30),
      linked_reference VARCHAR(120),
      external_link TEXT,
      file_key TEXT,
      file_name VARCHAR(255),
      file_mime VARCHAR(150),
      file_size BIGINT,
      uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CHECK (kind IN ('document', 'correspondence'))
    )
  `);
  await pool.query('ALTER TABLE IF EXISTS project_documents ADD COLUMN IF NOT EXISTS external_link TEXT');
  await pool.query('CREATE INDEX IF NOT EXISTS project_documents_project_idx ON project_documents(project_id, issue_date DESC, id DESC)');
  await pool.query('CREATE INDEX IF NOT EXISTS project_documents_kind_idx ON project_documents(project_id, kind, issue_date DESC)');
  // Revision history: every issue of a controlled document keeps its date, approval status,
  // notes, link and attachment, so the register shows how a drawing moved from Rev 0 to IFC.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS project_document_revisions (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      document_id INTEGER NOT NULL REFERENCES project_documents(id) ON DELETE CASCADE,
      revision VARCHAR(40) NOT NULL,
      issue_date DATE,
      approval_status VARCHAR(30) NOT NULL DEFAULT 'draft',
      author_company VARCHAR(200),
      description TEXT,
      external_link TEXT,
      file_key TEXT,
      file_name VARCHAR(255),
      file_mime VARCHAR(150),
      file_size BIGINT,
      recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS project_document_revisions_doc_idx ON project_document_revisions(document_id, issue_date ASC NULLS LAST, id ASC)');
  await pool.query('CREATE INDEX IF NOT EXISTS project_document_revisions_project_idx ON project_document_revisions(project_id)');
  await pool.query(`
    INSERT INTO project_document_revisions
      (project_id, document_id, revision, issue_date, approval_status, author_company,
       description, external_link, file_key, file_name, file_mime, file_size, recorded_by)
    SELECT d.project_id, d.id, COALESCE(NULLIF(d.revision, ''), 'Rev 0'), d.issue_date,
           COALESCE(NULLIF(d.approval_status, ''), 'draft'), d.author_company, d.description,
           d.external_link, d.file_key, d.file_name, d.file_mime, d.file_size, d.uploaded_by
      FROM project_documents d
     WHERE d.kind = 'document'
       AND NOT EXISTS (SELECT 1 FROM project_document_revisions r WHERE r.document_id = d.id)
  `);

  // Existing installations predate named control points, vertical datums and
  // lifecycle statuses. Adding the columns here keeps upgrades safe without a
  // separate migration runner; the table itself is created by schema.sql on a
  // fresh database, so these are no-ops there.
  // Offline field capture: a client UUID on site records lets a retried upload return the
  // original row instead of creating a duplicate. Evidence rows keep the same key in metadata.
  await pool.query('ALTER TABLE IF EXISTS deliveries ADD COLUMN IF NOT EXISTS client_uuid VARCHAR(64)');
  await pool.query('ALTER TABLE IF EXISTS workers ADD COLUMN IF NOT EXISTS client_uuid VARCHAR(64)');
  await pool.query('ALTER TABLE IF EXISTS safety_incidents ADD COLUMN IF NOT EXISTS client_uuid VARCHAR(64)');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_deliveries_client_uuid ON deliveries(project_id, client_uuid) WHERE client_uuid IS NOT NULL');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_workers_client_uuid ON workers(project_id, client_uuid) WHERE client_uuid IS NOT NULL');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_safety_incidents_client_uuid ON safety_incidents(project_id, client_uuid) WHERE client_uuid IS NOT NULL');

  await pool.query('ALTER TABLE IF EXISTS surveying_control_points ADD COLUMN IF NOT EXISTS name VARCHAR(120)');
  await pool.query('ALTER TABLE IF EXISTS surveying_control_points ADD COLUMN IF NOT EXISTS is_benchmark BOOLEAN DEFAULT FALSE');
  await pool.query('ALTER TABLE IF EXISTS surveying_control_points ADD COLUMN IF NOT EXISTS vertical_datum VARCHAR(80)');
  await pool.query("ALTER TABLE IF EXISTS surveying_control_points ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'submitted'");
  await pool.query('ALTER TABLE IF EXISTS surveying_control_points ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP');

  // Old records have no name, which would leave blank rows in the register and
  // make them impossible to identify during a survey. Give each one a stable,
  // clearly-marked name once; re-running the upgrade does not overwrite names
  // that a surveyor has since edited.
  await pool.query("UPDATE surveying_control_points SET name = 'Legacy control point ' || id WHERE name IS NULL");

  // Append-only status audit. The actor snapshot is intentional: deleting an
  // account must not erase who verified a point or leave an unreadable history.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS control_point_status_history (
      id SERIAL PRIMARY KEY,
      control_point_id INTEGER REFERENCES surveying_control_points(id) ON DELETE SET NULL,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      from_status VARCHAR(20),
      to_status VARCHAR(20) NOT NULL,
      changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      changed_by_name VARCHAR(255),
      changed_by_email VARCHAR(255),
      source VARCHAR(20) NOT NULL DEFAULT 'status',
      note VARCHAR(500),
      changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_control_point_status_history_point ON control_point_status_history(control_point_id, changed_at DESC)');

  // Give points created before the audit existed a baseline entry. This is
  // one-time per point; real changes are added by the API from now on.
  await pool.query(`
    INSERT INTO control_point_status_history
      (control_point_id, project_id, from_status, to_status, changed_by_name, source, changed_at)
    SELECT cp.id, cp.project_id, NULL, cp.status, 'System migration', 'migration', COALESCE(cp.updated_at, cp.created_at, CURRENT_TIMESTAMP)
      FROM surveying_control_points cp
     WHERE NOT EXISTS (
       SELECT 1 FROM control_point_status_history h WHERE h.control_point_id = cp.id
     )
  `);
}

app.listen(PORT, () => {
  console.log(`🚀 SiteTrackerPro v3.0 Enhanced Backend running on port ${PORT}`);
  console.log('🔐 CORS allowed origins:', ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS.join(', ') : 'none (same-origin only)');
  console.log('✉️  Password reset email delivery:', emailDeliveryChannel() === 'log'
    ? 'not configured - links are written to this log (set RESEND_API_KEY or SENDGRID_API_KEY to email them)'
    : 'via ' + emailDeliveryChannel());
  console.log('✅ Features: BIM Integration, Fraud Detection, Quantity Survey, Cut & Fill, 3D Viewer Ready');

  ensureSchema()
    .then(() => console.log('✅ Rate build-up table ready'))
    .then(() => {
      // The first purge runs on boot (the table exists by now), then once a day. Keeping the
      // timer unref'd means a scheduled wait never holds the process open on its own.
      runAuditRetention();
      setInterval(runAuditRetention, AUDIT_PURGE_INTERVAL_MS).unref();
      if (AUDIT_RETENTION_DAYS) {
        console.log(`🗂️  Audit retention: entries older than ${AUDIT_RETENTION_DAYS} days are removed daily`);
      }
    })
    .catch(err => console.error('⚠️ Could not prepare the rate build-up table:', err.message));

  gisModule.ensureGisSchema()
    .then(() => console.log('✅ GIS tables ready (OpenStreetMap import, georeferencing, cache)'))
    .catch(err => console.error('⚠️ Could not prepare the GIS tables:', err.message));

  terrainModule.ensureTerrainSchema()
    .then(() => console.log('✅ Terrain table ready (GeoTIFF DEM metadata)'))
    .catch(err => console.error('⚠️ Could not prepare the terrain table:', err.message));

  gisWorkspaceModule.ensureGisWorkspaceSchema()
    .then(() => console.log('✅ GIS workspaces ready (saved map state and layers)'))
    .catch(err => console.error('⚠️ Could not prepare the GIS workspace tables:', err.message));

  bimConvertModule.ensureConversionSchema()
    .then(() => console.log('✅ IFC conversion table ready (large models for the Digital Twin)'))
    .catch(err => console.error('⚠️ Could not prepare the IFC conversion table:', err.message));

  machinery.ensureMachinerySchema(pool)
    .then(() => materialsBilingual.ensureMaterialsBilingual(pool))
    .then(() => console.log('✅ Machinery catalog (18 machines) and bilingual material names ready'))
    .catch(err => console.error('⚠️ Could not prepare the machinery catalog:', err.message));

  // The market price engine: tables plus the weighted v_regional_price_stats view, then the daily
  // Conmart sync if it is switched on. The scheduler runs in-process so a single service does the
  // job without a separate cron container; a redeploy simply starts a new one.
  market.ensureMarketSchema(pool)
    .then(() => console.log('✅ Market price engine ready (supplier_daily_prices, v_regional_price_stats)'))
    .then(() => {
      if (String(process.env.CONMART_SCRAPE_ENABLED || '').toLowerCase() === 'true') {
        marketPricesScraper.startSchedule(pool);
        console.log('🗓️  Conmart index sync scheduled for 03:00 UTC (06:00 EAT) daily');
      }
    })
    .catch(err => console.error('⚠️ Could not prepare the market price engine:', err.message));
});

module.exports = app;
// Exposed for tests; attached to app so existing `require(...)` callers still work.
module.exports.parseDelimited = parseDelimited;
module.exports.rowsToComponents = rowsToComponents;
