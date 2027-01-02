# SiteTrackerPro Engineering Engine — v6: Civil Design Completion (Phase 7.2)

An engineering drafting engine for SiteTrackerPro: a real 2D CAD workspace with a command line,
object snapping, layers, undo/redo, DXF import/export, a native drawing format, a 3D viewport
foundation, a coordinate reference system (CRS) layer for WGS 84 latitude/longitude and UTM
zones, and a shared engineering entity model designed for the later Survey, Civil and BIM
stages.

---

## 1. Step 1 — Repository audit

The workspace I was given contained no repository. It had only an empty `.freebuff` folder.
The SiteTrackerPro files named in the brief were not present:

- `frontend/src/cad/CivilRibbon.jsx` — not found
- `frontend/src/cad/CivilToolspace.jsx` — not found
- `frontend/src/cad/cad-shell.css` — not found
- `AppShell.jsx`, backend, database schema, GIS/3D/BIM/BOQ modules — not found

Because there was nothing to inspect or preserve, I did the following:

1. Built the Engineering Engine v1 as a **self-contained, modular frontend package** in this
   workspace (React + TypeScript + Vite + Three.js).
2. Kept every engine module free of DOM and backend dependencies, so the code can be moved
   into the existing `frontend/src/` tree and mounted inside `AppShell.jsx` without changes.
3. Connected persistence through a **project adapter interface**. The local adapter works with
   no backend; the HTTP adapter describes the exact endpoints the existing Node backend needs
   to expose (see section 7). No existing API, database table or authentication flow was
   changed, because none was accessible here.

### What was created (all new files)

```
package.json, tsconfig.json, vite.config.ts, vitest.config.ts, index.html, README.md
src/
  main.tsx, App.tsx, styles.css, actions.ts, engineInstance.ts
  engine/
    engine.ts                 interactive session controller (tabs, view, prompts, commands)
    projects.ts               LocalProjectAdapter + HttpProjectAdapter
    autosave.ts               autosave and recovery
    commands/
      types.ts, input.ts, index.ts
      draw.ts                 POINT LINE PLINE CIRCLE ARC RECTANGLE POLYGON TEXT
      modify.ts               MOVE COPY ROTATE SCALE MIRROR OFFSET TRIM EXTEND FILLET CHAMFER
                              ERASE EXPLODE JOIN STRETCH ARRAY
      query.ts                DISTANCE AREA MEASURE ID (CRS-aware)
      gis.ts                  command handlers CRS and LATLONG (CRS commands only)
      phase5.ts               POINTS GISQUERY ORIGIN
      georef.ts               GEOREF UNGEOREF
      terrain.ts              TERRAIN SURFACE CONTOURS PROFILE SECTION EARTHWORK SURFQUERY
                              TRAVERSE LEVELING RESECTION INTERSECT AZIMUTH
      view.ts                 ZOOM PAN UNDO REDO
    core/
      types.ts                shared entity model, layers, settings (DEFAULT_SETTINGS)
      vec.ts                  vectors, angles, bounding boxes
      units.ts                length units and formatting
      ids.ts                  id generation
      geometry.ts             arcs, intersections, lengths, areas, sampling, validation
      transform.ts            translate, rotate, scale, mirror
      modify.ts               offset, trim, extend, fillet, chamfer, explode, join, array, stretch
      snap.ts                 object snap, ortho, polar, grid snap
      selection.ts            pick, window, crossing
      measure.ts              distance, bearing, perimeter
      crs.ts                  CRS registry and transforms through proj4js, geodesic helpers
      reproject.ts            geometry transformation between CRSs
      coords.ts               CRS-aware coordinate read-outs (precision 0–8, default 3)
      survey.ts               survey CSV parsing, formatting, duplicate detection, groups
      gis.ts                  GeoJSON import/export, GIS layers, CRS checks, feature queries
      georef.ts               georeferencing: control points, LSQ fits (translation, similarity,
                              affine, projective), residuals/RMS, outliers, inverse, checks, CSV
      spatial.ts              uniform-grid spatial index
      document.ts             document state, transactions, undo/redo, audit trail, surfaces
      native.ts               .stpdraw.json serialization (schema v4) + validated loading
      dxf.ts                  DXF R12 ASCII export and DXF import
      svg.ts                  SVG export
      surveycalc.ts           survey calculations: azimuth, traverse, intersection, resection, leveling
      terrain.ts              terrain surface model, validation record, provenance, sanitizing
      tin.ts                  constrained Delaunay TIN, validation, spatial index, interpolation
      surfaces.ts             surface creation from survey points or DEM, rebuild, summary
      dem.ts                  GeoTIFF DEM loading (geotiff), sampling, grid samples
      contours.ts             contour generation, smoothing copy, GeoJSON/DXF export
      profile.ts              alignment stationing, longitudinal profiles, cross-sections, CSV
      earthwork.ts            grid and TIN cut/fill volumes, boundary clip, assumptions report
  render/
    CanvasRenderer.ts         2D canvas renderer (grid, entities, GIS, surfaces/contours, grips, previews)
    build3d.ts                drawing + terrain surfaces → Three.js objects (centred, +Y elevation)
  ui/focus.ts, ui/describe.ts
  components/
    TopBar.tsx, Ribbon.tsx, FileMenu.tsx, Toolspace.tsx, DrawingTabs.tsx,
    Viewport2D.tsx, Viewport3D.tsx, PropertiesPanel.tsx, CommandLine.tsx, StatusBar.tsx,
    CrsDialog.tsx, GeorefPanel.tsx, SurveyTerrainPanel.tsx
tests/
  geometry.test.ts, modify.test.ts, snap-selection.test.ts, document-dxf.test.ts, engine.test.ts,
  crs.test.ts, phase5.test.ts, survey.test.ts, gis.test.ts, georef.test.ts,
  surveycalc.test.ts, terrain.test.ts, dem.test.ts, terrain_native.test.ts
```

---

## 2. What is implemented in v1

### 2.1 Drafting workspace
- Professional dense desktop layout in the SiteTrackerPro dark-teal/turquoise identity.
- Top: logo, project selector, File menu, ribbon tabs (Home, Draw, Modify, Layers, View, Tools),
  undo/redo, session chip.
- Left: resizable Toolspace with **Layer Manager** (visibility, lock, colour, current layer) and
  **Drawing Tree** (entities grouped by layer, multi-select with Shift).
- Centre: drawing tabs (multiple drawings open at once), 2D canvas, 3D view switch.
- Right: resizable **Properties** inspector (layer/colour editing, geometry read-outs, record
  fields) and **Output** log (all command and measurement messages).
- Bottom: command line with prompt, history (↑/↓) and echo; status bar with live coordinates,
  zoom (px/unit), units selector, CRS indicator, GRID/SNAP/ORTHO/POLAR/OSNAP toggles, selection
  count, autosave state.

### 2.2 Canvas and view
- Practically unbounded Cartesian workspace; pan (middle-drag, PAN command, or pan tool),
  zoom at the cursor (wheel), zoom in/out, zoom extents.
- Adaptive grid, X/Y axes, UCS icon, cursor crosshair, coordinate read-out in drawing units.
- Canvas rendering is decoupled from React: the renderer subscribes to the engine and redraws
  at most once per animation frame, so mouse moves do not re-render React panels.

### 2.3 Entities
`point`, `line`, `polyline` (open/closed; RECTANGLE and POLYGON create closed polylines),
`circle`, `arc` (3-point creation, stored counter-clockwise), `text`.

### 2.4 Commands (command line + ribbon + aliases)
| Command | Alias | Command | Alias |
|---|---|---|---|
| LINE | L | OFFSET | O |
| PLINE | PL | TRIM | TR |
| CIRCLE | C | EXTEND | EX |
| ARC | A | FILLET | F |
| RECTANGLE | REC | CHAMFER | CHA |
| POLYGON | POL | ERASE | E |
| TEXT | DT | EXPLODE | X |
| POINT | PO | JOIN | J |
| MOVE | M | STRETCH | S |
| COPY | CO | ARRAY | AR |
| ROTATE | RO | DISTANCE | DI |
| SCALE | SC | AREA | AA |
| MIRROR | MI | MEASURE | ME |
| ZOOM | Z | ID | — |
| PAN | P | CRS | SETCRS, REPROJECT |
| UNDO / REDO | U / RE | LATLONG | LL, GEO |
| POINTS | PTS, PTGROUP | GISQUERY | GI, GISINFO |
| ORIGIN | DRAWINGORIGIN | GEOREF | GEOREFERENCE |
| UNGEOREF | REVERTGEOREF | | |

- Typed input: `x,y`, `@dx,dy` (relative), `@dist<angle` (relative polar), `dist<angle`
  (absolute polar), `#x,y` (absolute). Keywords such as `Close` and `Extents` work. Esc cancels
  and rolls back; Enter finishes; right-click acts as Enter.
- Radius/angle/factor prompts accept a typed number or a picked point.
- Every command runs inside a transaction: a cancelled command leaves no partial geometry and
  no history entry. One history step per command (max 100 steps).
- Phase 6 commands (terrain group): `TERRAIN`, `SURFACE`, `CONTOURS`, `PROFILE`, `SECTION`,
  `EARTHWORK`, `SURFQUERY`, `TRAVERSE`, `LEVELING`, `RESECTION`, `INTERSECT`, `AZIMUTH`. See
  section 13.

### 2.5 Selection and snapping
- Pick, Shift+click toggle, window selection (drag left → right: fully inside), crossing
  selection (drag right → left: inside or touching), multi-select across the drawing tree.
- Grips on selected entities; hover highlight for pick prompts; rubber-band previews for line,
  polyline, circle, rectangle and 3-point arc.
- Object snap: endpoint, midpoint, center, intersection, perpendicular, tangent, nearest,
  quadrant (priority order, labelled markers). Grid snap, ortho mode, polar tracking.
  Locked layers cannot be selected or modified; hidden layers are not drawn or selectable but
  stay snappable.

### 2.6 Layers
Per layer: name, colour, line type (continuous/dashed/dotted/dashdot), line weight (mm),
visibility, lock, transparency. Layer 0 and the current layer are protected; layers with
entities cannot be removed. Entities can override colour. All layer edits are undoable.

### 2.7 Undo/redo, autosave, recovery
- Snapshot-based undo/redo across entities, layers and document properties; audit trail with
  timestamps.
- Autosave to browser storage every 15 seconds and on unload; open tabs are restored on the
  next start. Corrupted autosave payloads are discarded safely.
- Corrupted or newer-version native files are rejected with a message; individual damaged
  entries are skipped with warnings instead of failing the whole load.

### 2.8 File exchange
- **Native**: `.stpdraw.json` (format `SiteTrackerPro.Drawing`, current schema version 4; see
  section 13) — full document including layers, settings, entities, GIS layers, control points,
  georeferencing record, terrain surfaces, audit tail, units and CRS. Older v1–v3 files migrate
  on load.
- **DXF export**: ASCII DXF R12 (AC1009): HEADER (`$ACADVER`, `$INSUNITS`, `$MEASUREMENT`),
  TABLES (LTYPE definitions, LAYER table with ACI colours and on/off state), ENTITIES: LINE,
  POLYLINE/VERTEX/SEQEND, CIRCLE, ARC, POINT, TEXT.
- **DXF import**: LINE, LWPOLYLINE (with bulge → arc conversion), POLYLINE/VERTEX/SEQEND (with
  bulge), CIRCLE, ARC, POINT, TEXT, MTEXT (simple formatting stripped), LAYER table, `$INSUNITS`.
  Unsupported entities (e.g. INSERT blocks), paper-space entities and Z coordinates are skipped
  or ignored with explicit warnings. Import opens in a new tab with source metadata on each
  entity, and never assigns a CRS.
- **SVG export**: vector export with layer groups, colours and dash patterns.

### 2.9 3D viewport foundation
- Three.js view of the active drawing on the ground plane (+Y reserved for elevation), centred
  coordinates for float precision, grid, axes, orbit/pan/zoom controls, auto-fit, safe WebGL
  failure message. Rebuilds are debounced.

### 2.10 Project persistence
- Project selector in the top bar. Save to project, Save as, Open from project, import/export.
- `LocalProjectAdapter` (browser storage) by default. `HttpProjectAdapter` is used when
  `VITE_API_BASE` is set.

### 2.11 GIS coordinate reference system layer (stage 2)
- Supported CRSs (WGS 84 only): `EPSG:4326` (x = longitude, y = latitude, degrees), WGS 84 / UTM
  zones `EPSG:32601–32660` (north) and `EPSG:32701–32760` (south), metres. `EPSG:32637` = UTM
  37N (central meridian 39°E), `EPSG:32638` = UTM 38N (45°E).
- **Never assign a CRS silently.** A new drawing, DXF import and native load without a CRS keep
  `crs = null`. The only way to set a CRS is an explicit action: the CRS dialog (File > Drawing
  CRS, ribbon Tools > Coordinate System, or the clickable CRS button in the status bar) or the
  `CRS` command. Assigning a CRS does not move coordinates; the UI states this.
- **Explicit reprojection only.** When a drawing already has a CRS, the dialog and the `CRS`
  command show a warning that source and destination CRS differ, and the `CRS` command asks the
  user to type `REPROJECT` before anything changes. `engine.assignCrs` refuses to replace an
  existing CRS. Reprojection is atomic (one bad object aborts the whole operation), is one undo
  step, and writes an audit entry (`CRS changed explicitly (reprojection)`).
- **Status bar read-out:** local X/Y when no CRS is set; with a UTM CRS it shows easting /
  northing in metres plus WGS 84 latitude/longitude; with `EPSG:4326` it shows latitude/longitude
  plus the UTM zone, easting and northing. `ID` and `LATLONG` use the same read-out.
- **Query commands:** with `EPSG:4326`, `DISTANCE` reports haversine geodesic metres and initial
  bearing, `AREA` reports spherical-excess area in m² and ha, and `MEASURE` prints angular
  degrees with a warning. With UTM CRSs the values are planar and the output states the method.
- **Warnings:** a reprojection always warns that the CRSs differ. Circles and arcs are
  transformed from control points and are reported as approximated. Points far outside the
  usual UTM range or a geographic range produce a warning.
- **Exports:** SVG root carries `data-crs` when a CRS is set. DXF R12 does not store a CRS; the export logs a warning that the receiving system must be told the CRS. Native `.stpdraw.json` stores the CRS; a CRS unknown to the engine is kept as a label with a warning and cannot be reprojected.

### 2.12 Phase 5 — GIS, survey data and CAD integration
- **CRS engine (5B):** UTM and geographic transforms use **proj4js** (JavaScript port of PROJ) with WGS 84 definitions. Supported: `EPSG:4326`, `EPSG:32637` (UTM 37N), `EPSG:32638` (UTM 38N) and all WGS 84 UTM zones. No default CRS is assumed for any project. Unit changes are labels only and never rescale coordinates.
- **Document foundation (5A):** coordinate precision setting (`settings.coordinatePrecision`, 0–8 decimals; code default **3** in `DEFAULT_SETTINGS`, clamped on native load and used by the status-bar read-out; `coords.ts` also falls back to 3 when a value is missing), drawing origin metadata (stored, never shifts coordinates), explicit CRS, persistent CRS, entity/layer IDs and `source` references, undo/redo, dirty-state tracking (`doc.state.dirty`, `doc.markSaved()`, tab dot), native format **v2** at Phase 5 (schema is now **v4**; see sections 2.13 and 13) with automatic v1 → v2 migration.
- **Survey points (5C):** File > Import survey CSV. Column mapping is auto-detected from the header (Point/ID, Easting, Northing, Elevation/RL/Z, Code, Description); headerless or non-standard files fall back to the default order with a warning. Import validates numbers, detects duplicate point numbers and duplicate coordinates (skipped and reported), and range-checks coordinates against the drawing CRS when one is set. Points become native CAD point entities with `z` elevation and survey properties (`pointNo`, `code`, `description`, `elevation`, `group`), on the layer "Survey points". Point numbers are drawn as labels (setting `showPointLabels`). `POINTS` lists groups (by code) and selects a group. File > Export survey CSV writes full-precision CSV. No CRS is assigned on import.
- **GIS layers (5D):** File > Import GeoJSON (EPSG:4326, RFC 7946) adds a GIS layer that keeps its own CRS and source coordinates. The **GIS Layers** toolspace tab shows layers with visibility, colour, feature count, an export button (GeoJSON, WGS 84) and removal. CRS compatibility is checked and reported: a layer whose CRS differs from the drawing CRS is transformed **for display and 3D only**; a drawing without CRS keeps the layer but does not overlay it and never gets a CRS assigned. `GISQUERY` reports features at a picked point using a spatial grid index. GIS layers are saved in the native file and undoable. GeoJSON export transforms from the layer CRS to EPSG:4326. Shapefile import was added later: File > Import Shapefile (.shp/.dbf/.prj) adds the features as a GIS layer, keeps DBF attributes, and takes the CRS from the .prj file. If the .prj is missing or does not map to a supported WGS 84 CRS, the import asks for an explicit CRS and never guesses. GeoTIFF DEM import was added later in Phase 6 (see section 13).
- **Shared 2D/3D geometry (5E):** GIS layers and CAD entities are drawn in the same 2D view and 3D scene through the same `transformPoint` pipeline. Point elevation is kept on the 3D Y axis. The 3D builder works on a copy and never changes document data. GIS display features are cached per layer until the layer or CRS changes.

### 2.13 Georeferencing workspace
- **Entry points:** the `GEOREF` command, the **Georeference** tab in the left Toolspace, ribbon **Tools > Georeferencing** (Georeference / Un-georef), and File > Georeferencing workspace. `UNGEOREF` reverts an applied fit.
- **Workflow:** open a drawing; choose **Local CAD coordinates** (source drawing unit shown) or **Source CRS**, and an explicit **Target CRS**; add control points by picking in the drawing (`Pick in drawing`, typed `x,y` also accepted), by **Add point**, or by **Import CSV** (`Label,SourceX,SourceY,TargetX,TargetY`; common aliases such as Easting/Northing/LocalX/LocalY are accepted, headerless files with numeric columns work). Each row can be edited, re-picked, deleted, and the list can be exported as CSV at full precision. Editing the list is undoable and saved in the native file.
- **Methods (least squares, all control points kept):** 2D translation (2 parameters), 2D similarity / Helmert (4: uniform scale, rotation, translation, no reflection; closed-form Procrustes), 2D affine (6; 3×3 normal equations), 2D projective / homography for scanned maps (8, h₈ = 1; 8×8 DLT normal equations). Gaussian elimination with partial pivoting. Minimum points: 2/2/3/4. Degrees of freedom = 2n − parameters; RMS = √(Σ(dX²+dY²)/dof) when dof > 0, with RMS X/Y and per-point residuals dX, dY, |r|.
- **Validation (errors block Apply; warnings inform):** missing/unsupported/invalid target or source CRS; non-finite coordinates; insufficient points; 
dof < 0; zero spread; collinear points (affine/projective: error via covariance eigenvalue ratio and minimum normalised triangle area < 1e-6; similarity: warning); singular normal equations; zero scale; zero or sign-changing projective denominator; reflection (negative affine determinant) warning; scale plausibility against expected unit ratio (source unit → target unit: error outside ×0.01–×100, warning outside ×0.5–×2); large RMS (default tolerance 0.05 m projected, 1e-6° geographic, overridable); outliers (|r| > 2.5 × RMS flagged, never removed); target/source coordinates outside the CRS area of use (UTM zone longitude bounds and 80°S–84°N; geographic ±180°/±90°); same source/target CRS and source≠target CRS notes; geographic target note; zero-redundancy note.
- **Preview:** a checkbox draws the transformed drawing as an orange dashed ghost in the viewport (non-destructive; the view fits the drawing and ghost). No CRS, coordinate or entity changes until **Apply**.
- **Apply:** atomic and one undo step. Every entity geometry is transformed (points/lines/polylines/text anchors exactly; text height and rotation scaled; circles keep a scaled radius; arcs rebuilt from three transformed points — counted and reported as approximated). Entity IDs, layers, colours, properties, relationships, source info and z values are preserved. The drawing CRS is explicitly set to the target CRS (the previous CRS and unit are stored in the record), units become "m" for UTM targets, and an audit entry is written. A drawing that is already georeferenced refuses a second Apply until reverted.
- **Revert / Undo:** `Revert georeferencing` (or `UNGEOREF`) applies the recorded exact inverse transform, restores the previous CRS and drawing unit, and clears the applied record; **Cancel** only stops the preview. Undo (Ctrl+Z) restores the exact previous state; Redo re-applies. Circles/arcs whose curvature was approximated are restored within that approximation by Revert (Undo is exact).
- **Distinctions:** CRS assignment = label only; reprojection = CRS-to-CRS transform through proj4js; georeferencing = control-point fit that sets the target CRS and records the transformation. `DISTANCE`, `AREA`, `MEASURE` and `ID` now print the coordinate frame: local drawing coordinates, geographic degrees, or projected grid values **not ground values** (with a georeferenced / assigned-or-reprojected tag).
- **Persistence:** georeferencing was added in native format **v3**, which stores `controlPoints` and the `georef` record (method, source, target CRS, previous CRS/unit, transform, inverse, control points, residuals, RMS, dof, scale, rotation, timestamp, approximated curve count); the current schema is **v4** (adds terrain surfaces), and v1/v2/v3 files migrate automatically. Invalid records or points in a file are reported and ignored/skipped with warnings; a record whose target CRS differs from the drawing CRS is kept for audit only and cannot be reverted with the inverse.

---

## 3. Architecture

```
             ┌──────────────────────────── React UI ───────────────────────────┐
             │ TopBar  Ribbon/FileMenu  Toolspace  DrawingTabs  Properties      │
             │ Viewport2D ──► CanvasRenderer      Viewport3D ──► build3d (three) │
             │ CommandLine  StatusBar                              App.tsx       │
             └───────────────────────────────┬─────────────────────────────────┘
                                             │ subscribe / commands / pointer events
                                   ┌─────────▼──────────┐
                                   │   DrawingEngine    │  sessions, view, selection,
                                   │  (engine/engine.ts)│  pending prompts, command lifecycle
                                   └─────────┬──────────┘
                     ┌───────────────────────┼───────────────────────────┐
             ┌───────▼────────┐     ┌────────▼─────────┐        ┌────────▼────────┐
             │ Command layer  │     │ Core geometry    │        │ Persistence     │
             │ commands/*.ts  │────►│ core/*.ts        │        │ native, dxf,    │
             │ CommandApi     │     │ pure functions   │        │ svg, projects,  │
             └────────────────┘     └────────┬─────────┘        │ autosave        │
                                             │                  └─────────────────┘
                                    ┌────────▼─────────┐
                                    │ DrawingDocument  │  immutable state, transactions,
                                    │ core/document.ts │  undo/redo, audit trail
                                    └──────────────────┘
```

Dependency rules:
- `core/*` imports only `core/*` (no React, no DOM). Fully testable in Node.
- `commands/*` depend on `CommandApi` and `core/*`; they never touch the DOM or engine internals.
- `engine.ts` implements the prompts and command lifecycle; it has no DOM dependency.
- `render/*` and `components/*` read engine state and call engine methods.
- Persistence modules are independent of the engine, except `autosave.ts` and `projects.ts`.

### Shared engineering entity model (`core/types.ts`)
Every entity carries: `id`, `projectId`, `type`, `geometry`, `layerId`, `crs`, `units`,
`color` (override or null = ByLayer), `properties`, `relationships` (`belongs-to`,
`derived-from`, `references`, `survey-point`, `bim-element`), `source` (file, format, imported
at), `createdAt`, `modifiedAt`, `revision`. Layers and the document carry timestamps; the
document carries an audit trail. Later engines add entity types and relationship kinds to this
same record so CAD entities, GIS features, survey points, surfaces and BIM elements share one
identity/relationship system.

### CRS policy
`crs` is `null` for every new drawing and every import (DXF has no CRS; the importer warns).
No heuristic ever assigns or guesses a CRS. The only ways to set it are explicit user actions:
`doc.setCrs('EPSG:xxxxx')` (validates the code, updates all entities, writes an audit entry,
does not move coordinates) for assignment to a drawing without a CRS, and `doc.reproject(target)`
for an explicit transformation (requires an existing CRS, warns, is atomic, is one undo step).
Shorthand such as `32637` is normalised to `EPSG:32637`. Unsupported codes are rejected with a
message. `engine.assignCrs` refuses to replace an existing CRS; `engine.reprojectTo` reprojects
and refits the view.

---

## 4. Installation and running

Requirements: Node.js 20+ (tested on Node 26), npm.

```bash
npm install
npm run dev        # http://127.0.0.1:5173
npm run test       # 239 unit tests (Vitest, Node environment)
npm run typecheck  # tsc --noEmit
npm run build      # typecheck + production build to dist/
npm run preview    # serve dist/
```

Optional: create `.env` with `VITE_API_BASE=http://127.0.0.1:4000` to use the HTTP project
adapter instead of browser storage.

---

## 5. User guide (quick)

1. Type `LINE` (or click Line). Click two points, or type `0,0` then `10,10`; Enter finishes.
2. `@10,0` continues 10 units to the right of the last point; `@10<45` uses polar coordinates.
3. Type `C` at the next-point prompt of PLINE to close it. `RECTANGLE 0,0 10,5` draws a
   closed rectangle; `POLYGON` draws an inscribed regular polygon.
4. Select objects by clicking, Shift+click, or drag (left→right window, right→left crossing).
   Then run MOVE, COPY, ROTATE, SCALE, MIRROR, OFFSET, EXPLODE, JOIN, ARRAY, ERASE, or press
   Delete.
5. TRIM/EXTEND: press Enter to use all visible objects as edges, else use the current
   selection; then click each object at the part to remove / end to extend. Enter finishes.
6. FILLET/CHAMFER pick two lines; the pick side decides which part of each line is kept.
7. OFFSET: type a distance, click an object, then click the side. Repeatable.
8. `ZOOM` → `E` fits the drawing; the wheel zooms at the cursor; middle mouse drag pans.
9. `DISTANCE`, `AREA`, `MEASURE`, `ID`, `LATLONG` print results to the command echo and to
   Output. With an `EPSG:4326` drawing, DISTANCE and AREA use geodesic methods.
9b. CRS: click the CRS button in the status bar, or File > Drawing CRS, or ribbon Tools >
   Coordinate System, or type `CRS`. Choose EPSG:4326, EPSG:32637 or EPSG:32638 (quick picks)
   or any supported code. If the drawing has no CRS the dialog assigns it; if it has a CRS and
   you pick a different one, the dialog shows a warning and a **Reproject** button. The `CRS`
   command asks you to type `REPROJECT` to confirm.
10. Layer Manager (left): `◉` visibility, `L` lock, swatch colour, click a layer to edit name,
    colour, line type, line weight, transparency, current, delete. The ribbon Layers group has
    the current-layer selector.
11. Status bar: toggle GRID (F7), SNAP grid (F9), ORTHO (F8), POLAR, OSNAP (F3); change units
    (coordinates are not rescaled — a warning is logged); the CRS button shows "not set (local
    coordinates)" until assigned explicitly, and the coordinate read-out follows the assigned CRS.
12. File menu: New, Open from project, Open `.stpdraw.json`, Save to project (Ctrl+S), Save as,
    Download `.stpdraw.json`, Import DXF, Export DXF, Export SVG.

---

## 6. API reference

### `DrawingEngine` (`src/engine/engine.ts`)
- `sessions: Session[]`, `activeSessionId`, `session`, `doc`, `hasActiveSession`
- `newDrawing(name?, projectId?)`, `addSession(doc, activate?)`, `activateSession(id)`,
  `closeSession(id)`, `ensureSession()`
- `subscribe(listener)` → unsubscribe; `version` (monotonic, for `useSyncExternalStore`)
- `submitInput(text)`, `startCommand(text)`
- `pointerDown(screen, shift)`, `pointerMove(screen)`, `pointerUp(screen, shift)`,
  `pointerLeave()`, `beginPan(screen)`, `wheel(screen, deltaY)`
- `handleEscape()`, `handleEnter()`, `eraseSelection()`
- `setSelection(ids)`, `clearSelection()`, `selectedEntities()`
- `zoomBy(factor)`, `zoomExtents()`, `setViewport(sessionId, w, h)`,
  `worldToScreen(session, p)`, `screenToWorld(session, p)`
- `runAction(label, fn)`, `undo()`, `redo()`, `toggleBooleanSetting(...)`, `log(text, level)`
- `exportNativeJson()`, `exportDxf()`, `exportSvg()`, `openNativeText(text, label?)`,
  `openNativeObject(raw, label?)`, `importDxfText(text, fileName)`
- `assignCrs(code)` (only when the drawing has no CRS; returns boolean),
  `reprojectTo(code)` (requires an existing CRS; warns, reprojects, refits view)
- `pickPoint(message)`, `applyGeoreferencing(fit, points, source)`, `revertGeoreferencing()`,
  `setGeorefPreview(transform | null)`, `georefPreview`, `openGeoref` host hook

### `CommandApi` (`src/engine/commands/types.ts`)
`doc`, `log`, `promptPoint`, `promptNumber`, `promptString`, `promptEntity`,
`promptSelection`, `zoomExtents`, `zoomBy`, `enablePanMode`, fillet/chamfer defaults.
Prompt results are discriminated unions (`point | keyword | number | enter`, etc.).
New commands: add a `CommandDef` to one of `commands/*.ts`; the registry picks up name and
aliases automatically.

### `DrawingDocument` (`src/engine/core/document.ts`)
`addEntity(geometry, opts?)`, `updateEntity(id, patch)`, `removeEntities(ids)`,
`addLayer(input)`, `updateLayer(id, patch)`, `removeLayer(id)`, `setCurrentLayer(id)`,
`setUnits(unit)`, `setCrs(crs|null)` (validates via the CRS registry; does not move
coordinates), `reproject(target)` (returns `ReprojectOutcome`: `ok`, `error`, `changed`,
`transformed`, `warnings`, `notes`), `setProjectId(id)`, `rename(name)`,
`setSettings(patch)`, `beginTransaction(label)`, `commitTransaction()`,
`rollbackTransaction()`, `undo()`, `redo()`, `canUndo`, `canRedo`, `undoLabel`, `redoLabel`,
`extent()`, `entityList()`, `orderedLayers()`, `isEntityVisible(e)`, `isEntityLocked(e)`.

### Project adapter HTTP contract (`src/engine/projects.ts`)
```
GET  /api/projects                                -> ProjectInfo[] | { projects: ProjectInfo[] }
GET  /api/projects/:projectId/drawings            -> SavedDrawingSummary[] | { drawings: [...] }
GET  /api/projects/:projectId/drawings/:id        -> NativeDrawing JSON
PUT  /api/projects/:projectId/drawings/:id        -> SavedDrawingSummary   (body: NativeDrawing JSON)
```
Requests use `credentials: 'include'` so the existing cookie-based authentication applies.
`ProjectInfo = { id, name, description? }`, `SavedDrawingSummary = { id, name, updatedAt }`.

### Georeferencing API (`src/engine/core/georef.ts`, document, engine)
- `fitGeoref(points, method, { targetCrs, source, drawingUnits, rmsTolerance })` → `{ ok, transform, residuals[], rms, rmsX, rmsY, dof, pointCount, errors[], warnings[], scale, rotationDeg, determinant, expectedUnitScale, targetInfo }`
- `applyGeorefTransform(t, p)`, `invertGeorefTransform(t)`, `georefJacobian(t, p)`, `transformGeometryGeoref(g, t)`, `describeGeorefTransform(t)`, `createGeorefRecord(...)`, `parseControlPointsCsv(text)`, `formatControlPointsCsv(points)`, `newControlPoint(partial?)`
- `DrawingDocument`: `setControlPoints(points)`, `applyGeoref(record)` → `ReprojectOutcome`, `revertGeoref()` → `ReprojectOutcome`, state fields `controlPoints`, `georef`
- `DrawingEngine`: `pickPoint(message)`, `applyGeoreferencing(fit, points, source)`, `revertGeoreferencing()`, `setGeorefPreview(transform | null)`, `georefPreview`, `openGeoref` host hook
- `CommandApi`: `openGeoref()`

### Native drawing schema (`NativeDrawing`, version 4 — Phase 6 adds `surfaces` and `surfaceOrder`; v1–v3 files migrate on load)
`format`, `version`, `id`, `name`, `projectId`, `units`, `crs`, `origin`, `savedAt`, `createdAt`,
`modifiedAt`, `layers[]`, `layerOrder[]`, `currentLayerId`, `settings`, `entities[]`, `gisLayers[]`,
`gisLayerOrder[]`, `controlPoints[]`, `georef | null`, `audit[]`.
Entities and geometry use the shared entity model above.

---

## 7. Engineering algorithms (summary)

- **Intersections**: parametric line–line with optional extension; quadratic line–circle;
  analytic circle–circle (radical line); arc range filtering by CCW sweep; polyline as segments;
  results deduplicated at 1e-6.
- **Arc representation**: centre, radius, start/end angle (radians) and direction; sweep is
  normalised CCW; 3-point arcs are ordered to be counter-clockwise; DXF arcs are CCW by format.
  Mirroring swaps the angular order to preserve the reflected shape.
- **Bounding boxes**: arc boxes include endpoints plus any cardinal angle inside the sweep;
  text boxes use a conservative width estimate (0.62 × height per character).
- **Selection**: hit test = distance to geometry ≤ tolerance (screen pixels ÷ zoom); window =
  bounding box fully inside; crossing = bbox overlap plus segment/rectangle or arc/circle/rect
  intersection tests.
- **Trim**: the target is parameterised (t on a line, angle on circle/arc, cumulative arc
  length on an open polyline); the interval that contains the pick point is removed; remaining
  intervals become lines, arcs or polylines. Closed polylines are not trimmed in v1.
- **Extend**: intersections of the target's infinite line (or full circle for arcs) with the
  boundary entities; the nearest intersection outside the picked end is used.
- **Offset**: signed left-normal offset; polylines are offset segment-by-segment and adjacent
  offset lines are intersected (miter joins); the side is chosen by the side pick point.
- **Fillet**: corner intersection of the infinite lines; kept sides from the pick points; tangent
  distance `t = r / tan(θ/2)`; arc centre on the bisector at `r / sin(θ/2)`; the minor arc
  (central angle π − θ) is created.
- **Chamfer**: cut points at `distA` and `distB` from the corner along the kept sides; lines are
  trimmed/extended to the cut points and connected by a line.
- **Join**: greedy endpoint chaining within a tolerance; closed chains become closed polylines.
- **Area**: shoelace formula; circle area πr²; perimeter/length by exact formulas for arcs and
  circles and segment sums for polylines.
- **Bearings**: azimuth clockwise from +Y (north), converted to quadrant bearing strings for
  survey-style distance output.
- **Snap**: candidate generation per nearby entity (bbox filter + search tolerance), priority
  endpoint > midpoint > center > intersection > perpendicular > tangent > quadrant > nearest >
  grid, then closest distance.
- **DXF bulge**: `θ = 4·atan(b)`, `r = c / (2·|sin(θ/2)|)`, centre offset
  `(c/2)/tan(θ/2)` along the chord's left normal; converted to arcs on import.
- **Validation**: finite coordinates, positive radii, non-zero length/sweep, non-empty text;
  enforced on add/update and on native/DXF loading.

### CRS calculations (stage 2)
- **UTM projection:** Transverse Mercator series (Snyder, USGS Professional Paper 1395) on the
  WGS 84 ellipsoid (a = 6,378,137 m, f = 1/298.257223563, k0 = 0.9996, false easting 500,000 m,
  false northing 0 m north / 10,000,000 m south). Accuracy is sub-millimetre to a few millimetres
  inside a UTM zone. Use PROJ for survey-grade work or points far outside the zone.
- **CRS to CRS:** every transform goes through WGS 84 longitude/latitude; EPSG:4326 ↔ any UTM
  zone and UTM zone ↔ UTM zone. No datum shift is applied (all supported CRSs use WGS 84).
- **Geometry reprojection:** points, lines, polylines and text anchors are exact point by point.
  A circle keeps its centre and a radius scaled from its east control point. An arc is rebuilt
  from three transformed points (start, middle, end). Distortion between control points is not
  warped; the document warns that circles and arcs are approximated.
- **Geodesic helpers (EPSG:4326 drawings):** haversine distance and initial bearing on a sphere
  of mean radius 6,371,008.8 m; polygon area by spherical excess on the same sphere. These are
  sphere-based approximations, not ellipsoidal geodesics.
- **Validation:** latitude ±90°, longitude ±180°, easting/northing finite; one bad object aborts
  the whole reprojection before any state changes.

All numeric behaviour is covered by deterministic tests (see section 8).

---

## 8. Test and build results

Run on 2026-12-25 (Node v26.13.1, Windows):

- `npm run typecheck` — passed (exit 0)
- `npm run test` — **14 files, 239 tests, all passed** (Phase 5: `tests/phase5.test.ts` 14, `tests/survey.test.ts` 14, `tests/gis.test.ts` 16; georeferencing: `tests/georef.test.ts` 26; Phase 6 additions: `tests/surveycalc.test.ts` 14, `tests/terrain.test.ts` 20, `tests/dem.test.ts` 7, `tests/terrain_native.test.ts` 4):
  - `tests/geometry.test.ts` (18) — arcs from 3 points, arc boxes, intersections, closest
    points, lengths/areas, validation
  - `tests/modify.test.ts` (22) — transforms, mirror of arcs, offset, trim (line/circle/arc/
    polyline), extend (line/arc), fillet and chamfer geometry, explode, join, array, stretch
  - `tests/snap-selection.test.ts` (16) — all snap modes, priority, ortho/polar, window and
    crossing selection, hit tests
  - `tests/document-dxf.test.ts` (16) — undo/redo, transaction rollback, locks, layer rules,
    explicit CRS only, native round-trip and damaged-file recovery, DXF export/import round
    trip, bulge import, unsupported entity warnings
  - `tests/engine.test.ts` (15) — typed coordinate commands, relative/polar input, circle,
    rectangle, closed polyline, move/copy/rotate/scale, erase, undo/redo, cancel rollback,
    invalid-input handling, unknown command, DXF import into a new tab, zoom extents
  - `tests/crs.test.ts` (37) — CRS registry and 121 options, UTM projection (equator, known
    easting 166,021.44 m, Addis Ababa in zone 37N, southern false northing, round trips
    < 1e-7°), CRS-to-CRS transforms, coordinate warnings, haversine distance, bearing and
    spherical area, status read-outs, explicit assign / reproject rules (no CRS, same CRS,
    unsupported target, atomic abort, circle approximation warning, units change, native
    unsupported-CRS warning, SVG `data-crs`), and the CRS / LATLONG / DISTANCE / AREA / ID
    commands through the engine
  - `tests/georef.test.ts` (26) — translation/similarity/affine/projective known transforms
    and LSQ checks (closed-form Procrustes reference, normal-equation orthogonality, manual
    RMS/residuals, homography recovery), exact inverse round trips for all four methods,
    large UTM coordinates, insufficient/collinear/coincident/degenerate configurations,
    outlier and large-residual flags with all points kept, invalid/unsupported CRS, unit
    scale plausibility (metres, feet, degrees), area-of-use warnings, geometry transform of
    all entity kinds, document apply integrity (IDs/layers/properties/z/audit/refused second
    apply), Undo/Redo/Revert, previous-CRS restore, native v1/v2→v3 migration and v3
    persistence, invalid record/point handling, CSV round trip and aliases, GEOREF/UNGEOREF,
    interactive pickPoint, non-destructive preview and measurement frame wording
  - `tests/surveycalc.test.ts` (14) — known-value distance/azimuth/bearing/DMS, large
    coordinates, closed triangle traverse (zero closure), Bowditch and transit adjustment and
    closure, angular misclosure warning, open traverse and invalid input, forward/side
    intersection, three-point resection, leveling loop reduction, tolerance warning, adjustment,
    open line and invalid field-book rows
  - `tests/terrain.test.ts` (20) — surface creation and metadata, TIN on grid and large
    coordinates, duplicate/degenerate/collinear input, boundary and hole exclusion, breakline
    preservation on folds, TIN validation errors, sanitizing, survey surface creation, contour
    elevations and closed loops, smoothing copy, labels, invalid options, GeoJSON/DXF export,
    profiles, cross-sections, grid/TIN earthwork planes, slopes, mixed cut/fill, boundary clip,
    mound cross-check and error cases
  - `tests/dem.test.ts` (7) — GeoTIFF load (CRS, bounds, resolution, NoData, statistics),
    pixel/world transform, nearest and bilinear sampling with NoData and no extrapolation,
    geographic and PixelIsPoint rasters, missing CRS warning, rotated/invalid raster errors,
    grid sampling and DEM → surface conversion with NoData holes, all-NoData raster
  - `tests/terrain_native.test.ts` (4) — undoable surface add/update/display/remove, native v4
    round trip, v3 → v4 migration, damaged surface sanitizing
- `npm run build` — passed: `dist/index.html`, `dist/assets/index-*.css` (22.49 kB),
  `dist/assets/index-*.js` (1,187.41 kB, 342.99 kB gzip), plus lazy chunks for the GeoTIFF codecs.
  The 500 kB chunk notice is informational (Three.js and the engine bundles).
- Browser check (dev server): drawing with typed coordinates, rectangle, circle, multiple tabs
  and undo history verified in the preview; click-created line segment verified; click
  selection and properties read-out verified; 3D view rendered the same drawing with orbit
  controls; Esc cancelled an active LINE and rolled back; page reload restored the autosaved
  drawing. Console showed no errors.
- Georeferencing browser check (dev server): Georeference tab opened; CSV control points imported
  through the file input (5 rows, RMS 0, dof 6, no errors); the preview checkbox drew the dashed
  ghost at the target location and the view fitted it (3.76 px/unit) while the CRS stayed
  "not set"; Apply georeferencing moved the rectangle to EPSG:32637 (CRS button "EPSG:32637 ·
  UTM 37N", status bar E/N, applied record shown, Apply disabled); top-bar Undo restored the
  local frame and CRS; Redo re-applied; Revert georeferencing restored the local frame, previous
  CRS and enabled Apply. Control points survived a page reload (autosave). Console showed no
  errors. Not exercised in the browser: the Pick in drawing button, editing rows by hand,
  Add/Delete/Export buttons, source-CRS mode and the Revert of an approximated arc/circle.
- Not verified in the browser: DXF/SVG/native file download and upload dialogs, File > Save/Open
  modal flows, layer editor controls and 3D orbit by hand. Their underlying logic is covered by
  tests, but the UI paths were not exercised.

---

## 9. Library and licensing assessment

Adopted now:
| Library | License | Role |
|---|---|---|
| React 18, React DOM | MIT | UI |
| Three.js | MIT | 3D viewport foundation |
| TypeScript | Apache-2.0 | language/tooling |
| Vite, @vitejs/plugin-react, Vitest | MIT | build, dev server, tests |
| proj4js (proj4) | MIT | CRS transforms (WGS 84 geographic and UTM zones) |
| geotiff | MIT | GeoTIFF DEM parsing (Phase 6) |

Evaluated for later stages (not installed yet; verify licences before commercial adoption):
| Technology | Licence (verify) | Planned use |
|---|---|---|
| Open CASCADE (OCCT) via opencascade.js | LGPL-2.1 with exception (WASM build) | B-rep/solid modelling, large models |
| PROJ (native) | MIT (PROJ MIT-style X11) | wider EPSG/datum coverage later if proj4js is not enough |
| GDAL (server) | MIT/X11 | Shapefile, GeoPackage and other raster/vector formats |
| PostGIS | GPL-2.0 | spatial storage in PostgreSQL |
| Turf.js | MIT | light frontend spatial operations |
| MapLibre GL JS | BSD-3-Clause | map rendering (WMS/WMTS/WFS overlays) |
| web-ifc / IFC.js | MPL-2.0 (web-ifc) | IFC import and property extraction |
| DXF/DWG SDK (e.g. ODA Drawings SDK) | Commercial licence required | reliable DWG import/export |

**DWG**: v1 does not read or write DWG. It does not claim DWG support. A DWG path needs a
licensed SDK (ODA or similar) or a server-side converter; this is listed in the roadmap.

Desktop readiness: the engine and renderers have no browser-only dependencies except the canvas
and WebGL surfaces; `projects.ts` and file helpers are isolated, so a Tauri/Electron shell only
needs to replace file download/upload with native dialogs and storage.

---

## 10. Known limitations (v1)

- Entity types limited to point, line, polyline, circle, arc, text. No ellipse, spline, hatch,
  dimension, block/INSERT, multiline text (noted in the brief as part of the full CAD engine,
  planned next).
- TRIM and EXTEND support lines, arcs, circles (trim only), and open polylines; closed
  polylines and text are not trimmed/extended. FILLET/CHAMFER apply to lines only.
- Polyline offset uses miter joins without self-intersection cleanup for very large offsets.
- Ortho/polar tracking, grid snap and object snap operate in drawing units; units are labels and
  changing them does not rescale geometry (the UI warns).
- DXF export is R12: no line weights, no true colour (nearest ACI colour), no blocks, no 3D,
  UTF-8 text assumed. Import skips INSERT blocks, dimensions, hatches and 3D geometry with
  warnings.
- No PDF plotting yet (SVG export is available).
- 3D view shows the drawing on the ground plane and, since Phase 6, terrain surfaces, contours
  and survey markers; selection and measurement by clicking in 3D are not implemented.
- CRS support is limited to WGS 84 (`EPSG:4326`) and WGS 84 UTM zones. Other datums, national
  grids, compound CRSs and vertical datums are not supported. Transforms use proj4js (PROJ
  port); results are not certified for cadastral or survey submission. Circle and arc curvature
  during reprojection is approximated locally; geodesic distance/area use a sphere, not the
  ellipsoid.
- Georeferencing limitations: only the four 2D control-point models (translation, similarity,
  affine, projective); no polynomial/rubber-sheeting warp, no 3D/vertical (z) transformation,
  no per-point weights or automatic outlier removal (outliers are flagged and kept), no
  uncertainty ellipses. Projective fitting is for scanned maps; applying a strong projective
  transform to CAD entities is locally linearised for circles/arcs and text rotation. The fit
  works in the stored coordinates: the source CRS is a label for unit plausibility only (source
  CRS coordinates are not converted to WGS 84 first). Georeferenced projected coordinates are
  grid values, not ground values; no scale factor or elevation reduction is applied. Revert
  uses the exact inverse, so circles/arcs restored by Revert remain within the approximation
  made on Apply (Undo restores the exact original geometry). Fitting is not certified for
  cadastral or control-survey submission; check residuals and verify with independent points.
- DXF R12 export does not store the CRS (the export warns). DXF import never assigns a CRS.
  SVG carries the CRS only as a `data-crs` attribute.
- Not implemented: raster layers, a map view, and a CSV column-mapping
  dialog (mapping is auto-detected or set through the API). GeoTIFF DEM import was added in
  Phase 6 (section 13). GIS feature query
  tolerance is fixed (1e-6° geographic, 0.05 m projected). GIS layer editing is limited to
  visibility, colour, export and removal. Survey points have no data editor UI; labels use one
  screen-font size.
- Heavy datasets are processed on the main thread; Web Workers are planned for large DXF
  imports and spatial indexing (R-tree).
- Autosave restores open tabs on every start (including after a clean close); there is no
  "discard recovery" dialog yet.
- Selection highlighting/rendering redraws the whole view each frame that changes; spatial
  indexing is planned for very large drawings.
- The workspace has no access to the existing SiteTrackerPro repository, so integration was
  designed and documented but not performed or tested against the real backend.

---

## 11. Roadmap (next stages, per the master brief)

1. **CAD completion**: blocks/symbols, hatch, dimensions, ellipse, spline, multiline text,
   SVG import, PDF plot, drawing recovery dialog, spatial index + workers, more DXF entities,
   georeferenced DXF, optional DWG via licensed SDK.
2. **GIS Engine (stage 2 done: CRS layer)**: done — EPSG:4326 and UTM zones including
   EPSG:32637/32638, transformation, easting/northing and lat/long display, explicit
   reprojection with warnings. Next: PROJ-based transforms for other datums, GeoJSON,
   Shapefile, GeoPackage, GeoTIFF, KML, CSV/XYZ import, raster/vector/DEM layer manager,
   MapLibre map view, buffer/clip/intersection/union/difference/dissolve/spatial join with
   CRS-aware units, WMS/WMTS/WFS.
3. **Survey Engine**: CSV/XYZ point import, point groups and styles, traverse/leveling
   calculations with adjustment reports and precision checks, contours and spot elevations.
4. **Civil Engine**: TIN/DEM surfaces, breaklines, contours, slope/aspect, alignments with
   circular and transition curves, vertical profiles, road cross-sections and corridors,
   earthwork volumes (average end area, grid) with method and source traceability.
5. **3D Engine**: section planes and clipping, materials, measurement, instancing/LOD, large
   model handling, glTF export.
6. **BIM/IFC Engine**: web-ifc import, project/storey tree, properties/materials, element ↔
   activity/BOQ/cost/progress/evidence/payment links with imported vs calculated values kept
   distinct.
7. **Engineering Data Engine**: shared relationships UI, revision history views, PostGIS sync,
   versioned project storage on the existing backend.

---

## 12. Production build

`npm run build` writes `dist/` (static assets). Serve with any static host or `npm run preview`.

---

## 13. Phase 6 — Surveying, terrain, TIN, DEM, contours and earthwork (v5)

### 13.1 Files added
- `src/engine/core/surveycalc.ts` — survey computation engine (azimuth/bearing/distance, traverse with closure and Bowditch/transit adjustment, forward/side intersection, three-point resection, differential leveling, traverse report).
- `src/engine/core/terrain.ts` — surface data model (points, CRS, boundary, breaklines, holes, TIN, contours, elevation metadata, provenance, validation) and persistence sanitizing.
- `src/engine/core/tin.ts` — constrained Delaunay TIN (Bowyer-Watson in a shifted local frame, edge-flip constraint enforcement, boundary/hole clipping, duplicate/degenerate detection, validation, grid spatial index, barycentric interpolation).
- `src/engine/core/surfaces.ts` — surface construction services (survey points → surface, rebuild, GeoTIFF DEM → surface with NoData holes, summary).
- `src/engine/core/dem.ts` — GeoTIFF loading with the `geotiff` library: GeoKeys → EPSG, pixel-to-world transform (area/point rasters), bounds/resolution, NoData, nearest/bilinear sampling, grid sampling.
- `src/engine/core/contours.ts` — marching-triangle contours, chain stitching, major/minor index contours, labels, Chaikin smoothing copy, elevation-error check, GeoJSON and DXF R12 export.
- `src/engine/core/profile.ts` — alignment stationing, longitudinal profile sampling, cross-sections, CSV export.
- `src/engine/core/earthwork.ts` — grid (four-corner prism cells) and TIN (7-point per triangle) cut/fill volumes, boundary clipping, assumptions report.
- `src/engine/commands/terrain.ts` — commands: `TERRAIN`, `SURFACE`, `CONTOURS`, `PROFILE`, `SECTION`, `EARTHWORK`, `SURFQUERY`, `TRAVERSE`, `LEVELING`, `RESECTION`, `INTERSECT`, `AZIMUTH`.
- `src/components/SurveyTerrainPanel.tsx` — Survey & Terrain workspace (survey points, calculation tools, surface manager, TIN/DEM controls, contour controls, profile/section sampling and chart, earthwork).
- Tests: `tests/surveycalc.test.ts` (14), `tests/terrain.test.ts` (20), `tests/dem.test.ts` (7), `tests/terrain_native.test.ts` (4).

### 13.2 Files modified
- `src/engine/core/document.ts` — surfaces/surfaceOrder state and undoable methods (`addSurface`, `updateSurface`, `setSurfaceDisplay`, `removeSurface`).
- `src/engine/core/native.ts` — schema **v4** with `surfaces`/`surfaceOrder`, migration 3→4, surface sanitizing on load.
- `src/engine/engine.ts` — terrain methods (create from survey points, DEM import, rebuild, contours, elevation query, earthwork, profile/section sampling, exports, fit extents) and `openTerrain`/`selectedSurfaceId`.
- `src/engine/commands/{types,index}.ts` — `terrain` command group and CommandApi terrain methods.
- `src/render/build3d.ts`, `src/components/Viewport3D.tsx` — terrain mesh with elevation colours, TIN edges, boundary, holes, breaklines, contours, survey markers, selection highlight, Box3 camera fit, local-origin centering.
- `src/render/CanvasRenderer.ts` — 2D terrain overlay (TIN, contours with major labels, boundary, holes, breaklines, points, selection highlight).
- `src/components/Toolspace.tsx`, `src/components/Ribbon.tsx`, `src/components/FileMenu.tsx`, `src/components/PropertiesPanel.tsx`, `src/App.tsx`, `src/styles.css` — Survey tab, Survey & Terrain Toolspace tab, GeoTIFF import menu item, surface properties, panel styling.
- `tests/phase5.test.ts`, `tests/georef.test.ts` — native version expectations updated to v4.
- `package.json` / `package-lock.json` — added `geotiff` ^3.0.5 (MIT).

### 13.3 Conventions and accuracy
- Coordinates: X easting, Y northing; azimuth clockwise from north in degrees; horizontal angles clockwise from backsight unless left is selected; leveling BS/FS with HI = elevation + BS.
- TIN: Bowyer-Watson in a local frame shifted to the point centroid (stable for large projected coordinates); constraints enforced by edge flipping; triangles kept by centroid inside boundary / outside holes.
- Contours: exact linear interpolation on TIN edges (raw contour elevation error < 1e-9 in tests). Chaikin smoothing is a display/export copy only; smoothed lines deviate from the TIN up to about 0.5 × interval (reported in the output as max elevation error).
- Profiles/sections use barycentric TIN interpolation; samples outside the surface are reported as null, never extrapolated.
- Earthwork: cut = existing above proposed; fill = proposed above existing; grid and TIN methods are approximate, exact for linear surfaces in tests, and must be checked for design work. Not engineering-grade by itself.
- DEM: single-band north-up GeoTIFF; rotated/multi-band rasters are rejected with a clear error; NoData holes stay holes in the resulting TIN.

### 13.4 Test and build results (Phase 6)
- `npx tsc --noEmit`: exit 0.
- `npx vitest run`: 14 files, 239 tests passed (Phase 5 suite: 194 tests in 10 files; Phase 6 additions: 45 tests in 4 files).
- `npm run build`: success; main bundle 1,187.41 kB (gzip 342.99 kB), chunk-size notice only; geotiff codecs are lazy chunks.
- Browser checks (Chromium, http://127.0.0.1:5173/): imported a 25-point survey CSV, created surface "Hill" (25 points, 32 triangles, validation passed), generated 9 contour lines, viewed terrain mesh with elevation colours/contours in 3D, sampled a profile with chart, and confirmed the File menu GeoTIFF item.

### 13.5 Limitations
- No interactive breakline/boundary/hole drawing tool yet: constraints are part of the surface model and validated by `TinIndex`/`validateTin`, but the UI exposes automatic convex-hull boundaries and DEM extents; adding custom breaklines/holes through the UI is a follow-up.
- Edge-flip constraint enforcement is O(E) per flip; very large TINs with many constraints can be slow (typical sites with a few thousand points are fast; browser check with 25 points/32 triangles was instant).
- DEM import runs on the main thread; very large rasters should be moved to a worker later.
- Earthwork boundary clipping is cell/triangle-centroid based (documented approximation).
- Profile/section visualization is a compact 2D chart and table; no separate drawing-view section sheets.
- No project backend exists in this workspace; integration remains through `ProjectAdapter` and the native `.stpdraw.json` (now v4).

---

## 14. Phase 7.2 — Civil design completion (v6)

### 14.1 Scope
Phase 7.2 adds a usable horizontal/vertical civil design foundation on top of the existing CAD, CRS, survey and terrain systems. It does not start Phase 8 corridor modelling, road surfaces or cross-section assembly.

### 14.2 Features implemented
- Horizontal alignments: tangents, circular curves (analytical), clothoid entry spirals (numerical), stationing with station equations, coordinate/offset/projection calculations, validation, editing, undo/redo, persistence.
- Circular curve construction: `ALIGNMENTCURVE` inserts a curve between two connected tangent segments using tangent lengths and centre geometry; validation reports radius and arc length, while the panel Report logs a concise summary.
- Spiral construction: `ALIGNMENTSPIRAL` inserts an entry clothoid spiral between a tangent and a circular curve using numerical integration and bisection.
- Vertical profiles: create from alignment, grades, PVIs, crest/sag curves, PVC/PVI/PVT, station/elevation/grade calculations, validation, cut/fill comparison.
- Existing ground extraction: `VPROFILE` action E / `VPROFILE EXTRACT EXISTING` samples a TIN along an alignment and creates a named existing-ground profile without modifying the surface.
- Configurable design criteria: `CIVILCRITERIA` creates profiles with thresholds (minimum horizontal radius, grade range, crest/sag K, curve/spiral length) and checks alignments/profiles with pass/warning/fail results.
- Dedicated Civil Design workspace: `Civil Design` tab in Toolspace plus Civil Design ribbon group.
- Rendering: 2D sampled alignment/profile geometry and 3D alignment lines from the engineering model.
- Native schema v6: persists alignments, profiles and criteria; migrates v5 files.

### 14.3 Commands
`CIVIL`, `ALIGNMENT`, `ALIGNMENTCURVE`, `ALIGNMENTSPIRAL`, `VPROFILE`, `CIVILCRITERIA`. Command names and aliases follow the existing command registry.

### 14.4 Limitations
- Spiral support is entry (tangent-to-circular) only; circular-to-tangent and spiral-to-spiral transitions are not implemented.
- Vertical curves use a simple parabolic (K-based) representation; full crest/sag K-value editing UI and K-value checks use configured thresholds only.
- Criteria are user-configured thresholds; no official road design standard is claimed.
- Alignment 2D rendering samples geometry for display; the stored entities remain the authoritative geometry.
- No corridor, road surface or cross-section assembly (Phase 8).

---

## Deployment

### Sync worker (`sync/worker.js`)

1. Install Wrangler once:
   ```bash
   npm install -g wrangler
   wrangler login
   ```

2. Deploy from the `sync` folder:
   ```bash
   cd sync
   wrangler deploy
   ```

The worker exposes `POST /api/public/pilot-inquiry` and `GET /me`.

### Landing page form endpoint

The form posts to `VITE_SYNC_URL` when it is set. Otherwise it uses the default preview worker URL.

Set it before build or dev:

```bash
# Windows (Git Bash)
export VITE_SYNC_URL=https://your-worker.example.com

# or in a .env file
VITE_SYNC_URL=https://your-worker.example.com
```

Then run:

```bash
npm run build
```

The built app will post pilot inquiries to `${VITE_SYNC_URL}/api/public/pilot-inquiry`.

### Admin notifications for pilot inquiries

Set the `PILOT_WEBHOOK_URL` environment variable (or Wrangler var) to an HTTPS endpoint.
When a new pilot inquiry is saved, the worker sends a JSON POST to that URL.

Example `wrangler.toml`:

```toml
[vars]
PILOT_WEBHOOK_URL = "https://example.com/webhook"
```

Then deploy:

```bash
cd sync
wrangler deploy
```

The webhook receives: `id`, `name`, `company`, `role`, `contact`, `location`, `createdAt`.
If the webhook fails, the inquiry is still saved.
