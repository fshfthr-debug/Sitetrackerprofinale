# SiteTrackerPro

**Infrastructure intelligence for Ethiopian construction** — field evidence, spatial records and commercial control in one workspace, from the first control point to the last payment certificate.

One project record carries the survey points, the map layers, the BIM model, the quantities, the progress entries and the payment decision. Nothing on a screen is invented for display: every number is read from the project record or computed on the server, and every decision is written to the audit trail.

---

## Where to start

| If you want to… | Read |
| --- | --- |
| Learn how to use the software, screen by screen | **[docs/USER-GUIDE.md](docs/USER-GUIDE.md)** |
| Run it on your own machine or a server | [Quick start](#quick-start) below, then [DEPLOYMENT.md](DEPLOYMENT.md) |
| Know what each module does and when to use it | [Modules](#modules) below |

---

## Modules

Nineteen screens and their workspaces, grouped the way a site team works. (Payment assurance and Progress & budget are workspace views inside the same frame; Site AI is the drawer available on every screen.)

| Screen | What it is for |
| --- | --- |
| **Overview** | The state of the portfolio in one glance: active projects, recorded budget, open risk flags, field reporting, the needs-attention list and the evidence chain. |
| **Projects** | Every project with its site status, value and next step. |
| **New project** | Creates the record — name, location, client, budget — that everything else hangs from. |
| **Project details** | One project's full record and its progress history. |
| **Map & GIS** | Basemaps, layers, survey points, georeferencing, measurements, annotations, analysis, printing. |
| **Terrain & Survey** | Control points, total-station work, DEM terrain (contours, hillshade, slope, aspect) and cut/fill. |
| **3D BIM / IFC** | Opens IFC 2x3 / IFC4 and GLB models next to the records they describe, with levels, section, measurement and element identity. |
| **Cost & Quantities** | Take-off, priced and unpriced rows, BOM generation, rate build-up, export. |
| **Measurements** | Period quantities per BOQ line, the unclaimed balance the next certificate will value, and corrections entered as negative rows. |
| **Certificates** | The interim payment certificate: valuation at contract rates, retention, advance recovery, VAT and withholding, and the draft-to-paid workflow. |
| **Contract terms** | The money rules a project's certificates are calculated with: retention and its cap, the advance, VAT and withholding. |
| **Payment assurance** | Progress against spend, budget forecast, risk flags, and the payment gate. |
| **Materials** | The Ethiopian standard material library (80+ records, seven categories) plus custom materials and the live regional price feed. |
| **Machinery & fleet** | The plant catalogue with reference rates and fuel burn, plus daily logs and the anti-fraud checks on each log. |
| **Progress & budget** | Physical progress entries over time, compared with recorded spend. |
| **Risk & fraud** | The three-factor delivery check that decides whether an invoice may be paid. |
| **BIM import** | Uploads and converts models (IFC, DWG, GLB), then places them on the map. |
| **Audit trail** | Who did what, when — every upload, edit, verification and export. |
| **Team & access** | Accounts and roles (`admin`, `analyst`, `viewer`). |
| **Account** | Password, two-factor authentication, profile. |
| **Site AI** | A drawer that answers questions about the current records in the language you are using. |

---

## What the system can do

### Field capture and survey
- Record control points with coordinates, elevation, status and history.
- Import control points and survey points from CSV, including a browser-side import that never leaves the machine.
- Total-station workflows: distance, area and volume measurement on the map and in the survey screen.
- Working coordinate reference systems: WGS84, UTM zones 37N/38N, reprojection on import, and a status bar that shows the live CRS.

### Mapping and spatial analysis
- Basemaps: street, satellite/raster (MapTiler/Esri), and a bundled Addis Ababa OSM style; light and dark GIS themes.
- Project layers and asset tree, attribute table, layer styling, labels and annotations, saved views and print layouts (including raster capture).
- Import GeoJSON, CSV and DXF; export GeoJSON, CSV, DXF, KML and Shapefile.
- On-map tools: select/inspect, pan, measure distance/area, draw polygon/point, cut & fill volume, clash & encroachment check, georeference.
- **Undo** — the drawing toolbar's Undo button and Ctrl/Cmd+Z step back one vertex, so a misplaced click never costs the whole shape.
- Georeferencing: fit a raster or a drawing to survey control by alignment pairs, with a preview and an applied-fit record.
- Spatial analysis: buffer, clip and intersect; saved spatial queries; clash checks with clearance and slope rules.
- OpenStreetMap explorer (Overpass preview) and place search.
- Ethiopia coverage panel: regions and project spread across the country.

### Terrain and earthworks
- Upload a DEM (GeoTIFF) in EPSG:4326 or EPSG:32637, or load the bundled 30 m Copernicus window for Addis Ababa.
- Contours, hillshade, slope and aspect images generated server-side, with benchmarks.
- Cut & fill against a design surface, net balance, surplus/deficit, cell counts and elevation range; export to CSV.
- Sketch-based volume: draw a polygon on the map, set a design elevation, compute.

### BIM, CAD and the digital twin
- Import IFC 2x3 and IFC4, GLB/glTF, and DWG (server-side conversion); 25 MB models open directly in the browser.
- Digital twin viewer with orbit controls, levels, section plane, measurement, element selection and identity, and stage environment.
- Quantities from the model: element take-off compared with the priced BOM.

### Commercial control
- Quantity take-off from CSV or from the model, priced or unpriced, with a BOM generated per project.
- Rate build-up and budget forecast; budget utilisation against physical progress.
- The Ethiopian standard material library (80+ records, seven categories) with Amharic and Afaan Oromo names; custom materials per project; live regional market prices (KoboToolbox quotes and the Conmart index) with a 14-day median benchmark.
- Machinery catalogue with hourly/daily rates and fuel burn, daily logs, and server-side checks on every log.
- Rated contract BOQ: item number, unit, contract quantity and rate, imported from CSV, with certified-to-date per line. A line stays editable until it appears on a certificate.
- Contract terms per project — retention and its cap, the advance and the percentage recovered, VAT (on gross or on gross less retention), withholding and other deductions — frozen onto each certificate when it is drafted, so a later change cannot rewrite a signed one.
- Payment certificates: the period's measurements valued at contract rates, then retention, advance recovery, VAT and withholding. The workflow is draft → submitted → approved → paid, with rejected as the way out of submitted (rejecting returns the measurements to the register). Approval runs a reconciliation check, and every step writes an audit entry.

### Payment assurance and risk
- Progress entries recorded over time, with history, so a variance can be read rather than remembered.
- **Three-factor delivery check**, each factor ramping from zero at its tolerance to its full cap:
  - unit price vs market price — 75 points (5% tolerance, full cap at 20% over)
  - delivered vs expected quantity — 20 points (5% tolerance, full cap at 25% short or over)
  - delivery date vs expected date — 8 points (1 week tolerance, full cap at 5 weeks)
  - **70 points or more blocks payment.** The score, the factors and the amount invoiced above expectation are stored with the check. A high score flags an invoice for review; it is not proof of fraud.
- Audit trail with CSV export; every upload, change, verification and export is recorded.

### Accounts, security and languages
- Email sign-in, password reset, and two-factor authentication (TOTP) with recovery.
- Roles: `admin`, `analyst`, `viewer`; failed-login lockout and rate limiting on the server.
- **Five interface languages** — English, አማርኛ (Amharic), Afaan Oromoo, ትግርኛ (Tigrinya) and Soomaali (Somali) — chosen in the top bar and remembered per browser. Project data (names, amounts, codes) is never translated. A phrase with no translation falls back to English rather than showing blank.
- Site AI replies in the language you are working in.

---

## Languages

| Code | Language | Interface | Material names |
| --- | --- | --- | --- |
| `en` | English | ✅ | ✅ |
| `am` | አማርኛ | ✅ | ✅ |
| `om` | Afaan Oromoo | ✅ | ✅ |
| `ti` | ትግርኛ | ✅ | English fallback |
| `so` | Soomaali | ✅ | English fallback |

Coverage is checked by counting unique interface phrases against the Somali table: **1580 of 1580 phrases translated (100%)**, Tigrinya likewise complete. The materials library opens in the names of the interface language; the trilingual "English — አማ / ORO" view is one click away for teams that read rows together.

---

## Technology

- **Frontend** — React 18 (Create React App), i18next/react-i18next, MapLibre GL, Three.js + web-ifc, proj4.
- **Backend** — Node.js + Express, PostgreSQL, JWT + bcrypt, TOTP two-factor, rate limiting, optional S3-compatible object storage.
- **Data** — one PostgreSQL schema (`database/schema.sql`): projects, control points, terrain surveys, GIS workspaces/layers/annotations, BIM models and components, materials, machinery, progress, payments, audit.
- **Deployment** — Docker Compose with PostgreSQL + app + Caddy (automatic HTTPS), or Render. See [DEPLOYMENT.md](DEPLOYMENT.md).

---

## Quick start

Prerequisites: Node.js 16+, PostgreSQL 12+.

```bash
# 1. Database
createdb sitetrackerpro_v3_enhanced
psql -d sitetrackerpro_v3_enhanced -f database/schema.sql

# 2. Backend
cd backend
npm install
cp .env.example .env          # set DB_* and a real JWT_SECRET (openssl rand -hex 32)
npm start                     # listens on :3001 by default in development

# 3. Frontend (second terminal)
cd frontend
npm install
npm start                     # http://localhost:3000, proxies /api to :3001
```

Register the first account, create a project, and the modules open against it.

With Docker instead:

```bash
cp deploy/.env.example deploy/.env    # APP_DOMAIN, DB_PASSWORD, JWT_SECRET
cd deploy && docker compose up -d --build
docker compose exec -T db psql -U sitetrackerpro -d sitetrackerpro_v3_enhanced < ../database/schema.sql
```

### Configuration

Everything is read from the environment; `backend/.env.example` documents each value.

| Group | Keys |
| --- | --- |
| Core | `PORT`, `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `JWT_SECRET` (required, 32+ chars), `CORS_ORIGIN`, `TRUST_PROXY` |
| Sign-in protection | `LOGIN_MAX_FAILS`, `LOGIN_LOCK_MINUTES` |
| Site AI (optional) | `ZAI_API_KEY`, `ZAI_API_BASE`, `ZAI_MODEL`, `AI_RATE_LIMIT` |
| Object storage (optional) | `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` |
| Live market prices (optional) | `KOBO_WEBHOOK_SECRET`, `CONMART_SCRAPE_ENABLED`, `CONMART_URL` |

Without an AI key, Site AI keeps its built-in answers. Without a bucket, uploads stay on disk under `backend/uploads`.

---

## API surface

Grouped by module; all routes are under `/api` except `/auth/*` and `/health`.

- **Auth** — `login`, `register`, `me`, `change-password`, `forgot-password`, `reset-password`, `mfa/setup|enable|disable|login`
- **Projects** — CRUD, dashboard, analysis (`/terrain/cut-fill`, `/analysis/clash-check`)
- **GIS** — workspaces, layers and order, annotations, datasets (import, reproject, refresh, export), survey points (import/export), CRS, transform, catalogue, place search, Overpass preview, queries, alignment/georeferencing (points, preview, fit, placement), basemap styles
- **Terrain** — upload, baseline DEM, contours, hillshade, slope, aspect, benchmarks, cut/fill
- **Surveying** — control points CRUD, import, history
- **BIM / CAD** — models, GLB, components, element identity, convert (`/api/cad/convert`, `/api/cad/status`)
- **Cost** — quantity survey, rates, materials (standard, category, search, custom), BOM and BOM generate
- **Commercial** — progress (update, history), budget forecast, fraud detection (`/smart`), machinery (catalog, logs, verify, summary), market (prices, stats, benchmark, Kobo webhook)
- **Payment certificates** — contract terms (read, save), BOQ (read, items, import, edit, delete), measurements (register, record), certificates (list, draft, read, recalculate, submit, approve, reject, pay)
- **AI** — `POST /api/ai/chat`
- **Admin** — users and roles, audit log and CSV export, market-price sync

---

## Documentation

| File | Contents |
| --- | --- |
| [docs/USER-GUIDE.md](docs/USER-GUIDE.md) | How to use the software: every feature, where to use it, step by step |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Free deployment routes, HTTPS, backups, environment |
| [DEPLOY.md](DEPLOY.md) | Short deployment checklist |
| [docs/SETUP-GUIDE-v3-ENHANCED.md](docs/SETUP-GUIDE-v3-ENHANCED.md) | Long-form setup walkthrough |
| `docs/3d-stage*-report.md`, `docs/images/` | Build reports and screenshots for the 3D, GIS, CAD and terrain work |
| [THIRD-PARTY-NOTICES-LIBREDWG.md](THIRD-PARTY-NOTICES-LIBREDWG.md) | Licence notice for the DWG converter |

---

## Testing

```bash
cd backend && npm test        # node:test suites (auth, AI, accounts, terrain, GIS…)
cd frontend && npm run build  # production build check
```

Interface coverage of the phrase tables can be counted in `frontend/src/i18n` (see [Languages](#languages)).

---

## Recent changes

- **Payment certificates are in the app.** Measure the work for a period, draft an interim certificate valued at contract rates, then submit, approve and record payment — with contract terms, retention and its cap, advance recovery, VAT and withholding set per project.
- **Map drawing can be undone.** Undo button in the drawing toolbar and Ctrl/Cmd+Z, one vertex at a time.
- **The materials library opens in the interface language.** Previously every row showed Amharic and Afaan Oromo names even in English; the trilingual view is still one click away.
- **The map tool rail is translated at render time.** It used to freeze in whatever language was active when the app loaded.
- **Hardcoded English removed** from the no-project panel, its "Create a project" button, the dashboard's "New project" button and the action strip's accessible name.
- **Somali interface completed** — 162 screen keys and 1580 interface phrases, 100% coverage, joining Tigrinya.
- Earlier stages: GIS phases 1–8 (workspaces, CRS, analysis, queries, styling/print, annotations, georeferencing), DEM terrain, DXF/DWG support, BIM element identity, RBAC and the audit trail.

---

**Licence and credits.** Application code © TIMONA Geospatial and Surveying. The DWG converter bundles libredwg — see [THIRD-PARTY-NOTICES-LIBREDWG.md](THIRD-PARTY-NOTICES-LIBREDWG.md). Basemap imagery belongs to its providers (OpenStreetMap contributors, Esri, MapTiler) and is credited on the map.
