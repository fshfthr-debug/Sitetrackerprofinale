/** Phase 6 commands: survey calculations and the Survey & Terrain workspace. */
import {
  computeLeveling,
  computeTraverse,
  formatTraverseReport,
  forwardIntersection,
  resectThreePoint,
  sideIntersection,
  azimuthDeg,
  horizontalDistance,
  type LevelRow,
} from '../core/surveycalc';
import type { Vec2 } from '../core/vec';
import type { CommandDef } from './types';

function parsePointList(text: string): Vec2[] | null {
  const parts = text
    .split(/[;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const out: Vec2[] = [];
  for (const p of parts) {
    const nums = p.split(/[\s,]+/).map(Number);
    if (nums.length < 2 || !Number.isFinite(nums[0]) || !Number.isFinite(nums[1])) return null;
    out.push({ x: nums[0], y: nums[1] });
  }
  return out;
}

function parseNumberList(text: string): number[] | null {
  const parts = text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const nums = parts.map(Number);
  return nums.every(Number.isFinite) ? nums : null;
}

export const TERRAIN_COMMANDS: CommandDef[] = [
  {
    name: 'TERRAIN',
    title: 'Survey and Terrain workspace',
    aliases: ['SURVEYTERRAIN', 'STPTERRAIN'],
    group: 'terrain',
    description: 'Open the Survey and Terrain workspace: survey points, surfaces, TIN/DEM, contours, profiles, earthwork and reports.',
    async run(api) {
      const doc = api.doc;
      api.log(`Survey and Terrain workspace: drawing \"${doc.state.name}\", CRS ${doc.state.crs ?? 'not set'}, units \"${doc.state.units}\".`);
      const surfaces = doc.orderedSurfaces();
      api.log(
        surfaces.length
          ? `Surfaces (${surfaces.length}): ${surfaces.map((s) => `${s.name} (${s.points.length} points, ${s.triangles.length} triangles, ${s.validation.ok ? 'valid' : 'errors'})`).join('; ')}.`
          : 'No surfaces yet. Create one from survey points or import a GeoTIFF DEM in the workspace.',
      );
      api.openTerrain();
    },
  },
  {
    name: 'TRAVERSE',
    title: 'Traverse computation',
    aliases: ['TRAV'],
    group: 'terrain',
    description: 'Compute a traverse (open or closed) with angular/linear closure and Bowditch or transit adjustment.',
    async run(api) {
      const startRaw = await api.promptString('Start point x,y (drawing coordinates):');
      const startPts = parsePointList(startRaw.replace(/\s+/g, ' '));
      if (!startPts || startPts.length !== 1) {
        api.log('Invalid start point. Use x,y.', 'error');
        return;
      }
      const azRaw = await api.promptString('Azimuth of the first leg (degrees clockwise from north):');
      const firstAz = Number(azRaw);
      if (!Number.isFinite(firstAz)) {
        api.log('Invalid azimuth.', 'error');
        return;
      }
      const legsRaw = await api.promptString('Legs as "distance,angle; distance,angle; ..." (angle = clockwise turning angle at the end of the leg, degrees):');
      const legs: { distance: number; angleDeg: number }[] = [];
      let bad = false;
      for (const part of legsRaw.split(';')) {
        const t = part.trim();
        if (!t) continue;
        const nums = t.split(/[\s,]+/).map(Number);
        if (nums.length !== 2 || !nums.every(Number.isFinite)) {
          bad = true;
          break;
        }
        legs.push({ distance: nums[0], angleDeg: nums[1] });
      }
      if (bad || !legs.length) {
        api.log('Invalid legs. Use distance,angle pairs separated by ";".', 'error');
        return;
      }
      const closedRaw = await api.promptString('Closed traverse? [Y/n]:', { default: 'Y' });
      const closed = closedRaw.trim().toLowerCase() !== 'n';
      const methodRaw = await api.promptString('Adjustment method: [B]owditch or [T]ransit:', { default: 'B' });
      const adjustment = methodRaw.trim().toLowerCase().startsWith('t') ? 'transit' : 'bowditch';
      const res = computeTraverse(startPts[0], firstAz, legs, { closed, adjustment });
      if (!res.ok) {
        for (const e of res.errors) api.log(`Traverse: ${e}`, 'error');
        return;
      }
      for (const w of res.warnings) api.log(w, 'warn');
      for (const line of formatTraverseReport('TRAVERSE', res, api.doc.state.units)) api.log(line);
    },
  },
  {
    name: 'LEVELING',
    title: 'Differential leveling reduction',
    aliases: ['LEVEL'],
    group: 'terrain',
    description: 'Reduce differential leveling field book rows (BS, FS or IS) with closure check and elevation adjustment.',
    async run(api) {
      const startRaw = await api.promptString('Start benchmark elevation:');
      const startElevation = Number(startRaw);
      if (!Number.isFinite(startElevation)) {
        api.log('Invalid start elevation.', 'error');
        return;
      }
      const rowsRaw = await api.promptString('Rows as "BS,FS[,distance]; ..." or "BS,,IS" (leave FS/IS empty when not used):');
      const rows: LevelRow[] = [];
      let bad = false;
      for (const part of rowsRaw.split(';')) {
        const t = part.trim();
        if (!t) continue;
        const cells = t.split(',').map((c) => c.trim());
        if (cells.length < 2) {
          bad = true;
          break;
        }
        const num = (c: string | undefined) => (c === undefined || c === '' ? undefined : Number(c));
        const bs = num(cells[0]);
        const fs = num(cells[1]);
        const extra = cells.length > 2 ? num(cells[2]) : undefined;
        if ([bs, fs, extra].some((v) => v !== undefined && !Number.isFinite(v))) {
          bad = true;
          break;
        }
        // "BS,FS[,distance]" = a setup: BS row followed by an FS row; "BS," = BS only; ",IS[,distance]" = IS row.
        if (bs !== undefined && fs !== undefined) {
          rows.push({ bs });
          rows.push({ fs, distance: extra });
        } else if (bs !== undefined) {
          rows.push({ bs });
        } else if (fs !== undefined) {
          rows.push({ is: fs, distance: extra });
        } else {
          bad = true;
          break;
        }
      }
      if (bad || !rows.length) {
        api.log('Invalid leveling rows. Use BS,FS[,distance] entries separated by ";".', 'error');
        return;
      }
      const closedRaw = await api.promptString('Closed loop / end benchmark? [y/N]:', { default: 'N' });
      let endElevation: number | undefined;
      const closed = closedRaw.trim().toLowerCase().startsWith('y');
      if (closed) {
        const endRaw = await api.promptString('End benchmark elevation (Enter = same as start):', { default: String(startElevation) });
        endElevation = Number(endRaw);
        if (!Number.isFinite(endElevation)) {
          api.log('Invalid end elevation.', 'error');
          return;
        }
      }
      const res = computeLeveling(rows, { startElevation, closed, endElevation, units: api.doc.state.units });
      if (!res.ok) {
        for (const e of res.errors) api.log(`Leveling: ${e}`, 'error');
        return;
      }
      for (const w of res.warnings) api.log(w, 'warn');
      for (const line of res.report) api.log(line);
      const u = api.doc.state.units;
      api.log(`Leveling result: end elevation ${res.endElevation.toFixed(4)} ${u}${res.adjustedEndElevation !== null ? `, adjusted end ${res.adjustedEndElevation.toFixed(4)} ${u}` : ''}.`);
    },
  },
  {
    name: 'SURFACE',
    title: 'Surface manager',
    aliases: ['SURF', 'TIN'],
    group: 'terrain',
    description: 'List, create (from survey points), rebuild or remove terrain surfaces.',
    async run(api) {
      const doc = api.doc;
      const list = doc.orderedSurfaces();
      api.log(
        list.length
          ? `Surfaces (${list.length}): ${list.map((s, i) => `[${i + 1}] ${s.name} (${s.points.length} pts, ${s.triangles.length} tris, ${s.validation.ok ? 'valid' : 'errors'})`).join('; ')}.`
          : 'No surfaces in this drawing.',
      );
      const choice = (await api.promptString('Action: [N]ew from survey points, [R]ebuild, [D]elete — or press Enter to finish:', { default: '' })).trim().toLowerCase();
      if (!choice) return;
      if (choice === 'n' || choice === 'new') {
        const name = await api.promptString('New surface name:', { default: `Surface ${list.length + 1}` });
        const created = api.createSurfaceFromSurveyPoints(name);
        if (!created.ok) api.log(created.error ?? 'Surface creation failed.', 'error');
        return;
      }
      const pick = await api.promptString('Surface name or id:');
      const key = pick.trim().toLowerCase();
      const s = list.find((x) => x.id === pick.trim() || x.name.toLowerCase() === key);
      if (!s) {
        api.log(`Surface "${pick.trim()}" not found.`, 'error');
        return;
      }
      if (choice === 'r' || choice === 'rebuild') {
        const r = api.rebuildSurface(s.id);
        if (!r.ok) api.log(r.error ?? 'Rebuild failed.', 'error');
      } else if (choice === 'd' || choice === 'delete') {
        const ok = api.deleteSurface(s.id);
        if (!ok) api.log('Surface removal failed.', 'error');
      } else {
        api.log('Unknown action.', 'warn');
      }
    },
  },
  {
    name: 'CONTOURS',
    title: 'Generate contours',
    aliases: ['CONTOUR', 'CNT'],
    group: 'terrain',
    description: 'Generate contours for a surface (interval, index interval, smoothing copy) and report elevation checks.',
    async run(api) {
      const doc = api.doc;
      const list = doc.orderedSurfaces();
      if (!list.length) {
        api.log('No surfaces. Create a surface first (SURFACE).', 'warn');
        return;
      }
      const name = await api.promptString(`Surface [${list[0].name}]:`, { default: list[0].name });
      const s = list.find((x) => x.name.toLowerCase() === name.trim().toLowerCase() || x.id === name.trim());
      if (!s) {
        api.log(`Surface "${name.trim()}" not found.`, 'error');
        return;
      }
      const intervalRaw = await api.promptString('Contour interval:', { default: '1' });
      const interval = Number(intervalRaw);
      const indexRaw = await api.promptString('Index (major) interval — every n-th contour:', { default: '5' });
      const indexInterval = Number(indexRaw);
      const smoothRaw = await api.promptString('Smoothing iterations for the display/export copy (0 = off):', { default: '1' });
      const smoothIterations = Number(smoothRaw);
      const r = api.generateSurfaceContours(s.id, { interval, indexInterval, smoothIterations });
      if (!r.ok) api.log(r.error ?? 'Contour generation failed.', 'error');
    },
  },
  {
    name: 'PROFILE',
    title: 'Longitudinal profile',
    aliases: ['PROF'],
    group: 'terrain',
    description: 'Sample a longitudinal terrain profile along an alignment on a surface.',
    async run(api) {
      const doc = api.doc;
      const list = doc.orderedSurfaces();
      if (!list.length) {
        api.log('No surfaces. Create a surface first.', 'warn');
        return;
      }
      const name = await api.promptString(`Surface [${list[0].name}]:`, { default: list[0].name });
      const s = list.find((x) => x.name.toLowerCase() === name.trim().toLowerCase() || x.id === name.trim());
      if (!s) {
        api.log(`Surface "${name.trim()}" not found.`, 'error');
        return;
      }
      const alignRaw = await api.promptString('Alignment vertices as "x,y; x,y; ..." (drawing coordinates):');
      const alignment = parsePointList(alignRaw);
      if (!alignment || alignment.length < 2) {
        api.log('Invalid alignment. Use at least two x,y pairs separated by ";".', 'error');
        return;
      }
      const intRaw = await api.promptString('Sampling interval (Enter = vertices only):', { default: '' });
      const interval = intRaw.trim() ? Number(intRaw) : undefined;
      if (interval !== undefined && (!Number.isFinite(interval) || interval <= 0)) {
        api.log('Invalid sampling interval.', 'error');
        return;
      }
      const res = api.sampleSurfaceProfile(s.id, alignment, interval);
      if (!res.ok) return;
      const vu = s.metadata.verticalUnit;
      for (const smp of res.samples.slice(0, 60)) {
        api.log(`Station ${smp.station.toFixed(3)} ${s.units}: (${smp.x.toFixed(3)}, ${smp.y.toFixed(3)}) ${s.units} elevation ${smp.z === null ? 'outside surface' : `${smp.z.toFixed(4)} ${vu}`}`);
      }
      if (res.samples.length > 60) api.log(`... ${res.samples.length - 60} more station(s) not shown.`);
    },
  },
  {
    name: 'SECTION',
    title: 'Cross-sections',
    aliases: ['XSECT', 'XSEC'],
    group: 'terrain',
    description: 'Sample cross-sections perpendicular to an alignment on a surface.',
    async run(api) {
      const doc = api.doc;
      const list = doc.orderedSurfaces();
      if (!list.length) {
        api.log('No surfaces. Create a surface first.', 'warn');
        return;
      }
      const name = await api.promptString(`Surface [${list[0].name}]:`, { default: list[0].name });
      const s = list.find((x) => x.name.toLowerCase() === name.trim().toLowerCase() || x.id === name.trim());
      if (!s) {
        api.log(`Surface "${name.trim()}" not found.`, 'error');
        return;
      }
      const alignRaw = await api.promptString('Alignment vertices as "x,y; x,y; ..." (drawing coordinates):');
      const alignment = parsePointList(alignRaw);
      if (!alignment || alignment.length < 2) {
        api.log('Invalid alignment.', 'error');
        return;
      }
      const stRaw = await api.promptString('Stations (comma separated, distances from alignment start):', { default: '0' });
      const stations = parseNumberList(stRaw);
      const offRaw = await api.promptString('Offsets (comma separated, negative = right, positive = left):', { default: '-10,0,10' });
      const offsets = parseNumberList(offRaw);
      if (!stations || !offsets) {
        api.log('Invalid stations or offsets.', 'error');
        return;
      }
      const res = api.sampleSurfaceSections(s.id, alignment, stations, offsets);
      if (!res.ok) return;
      const vu = s.metadata.verticalUnit;
      for (const cs of res.sections.slice(0, 10)) {
        const vals = cs.samples.map((p) => `${p.offset} ${s.units}: ${p.z === null ? 'outside' : `${p.z.toFixed(3)} ${vu}`}`).join(', ');
        api.log(`Station ${cs.station.toFixed(3)} ${s.units} at (${cs.center.x.toFixed(3)}, ${cs.center.y.toFixed(3)}) ${s.units}: ${vals}`);
      }
    },
  },
  {
    name: 'EARTHWORK',
    title: 'Earthwork volumes',
    aliases: ['VOLUME', 'CUTFILL'],
    group: 'terrain',
    description: 'Compare existing and proposed surfaces: cut/fill with grid and/or TIN methods and an assumptions report.',
    async run(api) {
      const doc = api.doc;
      const list = doc.orderedSurfaces();
      if (list.length < 2) {
        api.log('Earthwork needs two surfaces (existing and proposed). Create them first.', 'warn');
        return;
      }
      const names = list.map((s) => s.name).join(', ');
      const exName = await api.promptString(`Existing surface [${list[0].name}] (${names}):`, { default: list[0].name });
      const prName = await api.promptString(`Proposed surface [${list[1].name}]:`, { default: list[1].name });
      const find = (n: string) => list.find((x) => x.name.toLowerCase() === n.trim().toLowerCase() || x.id === n.trim());
      const ex = find(exName);
      const pr = find(prName);
      if (!ex || !pr) {
        api.log('Surface not found. Enter a surface name from the list.', 'error');
        return;
      }
      if (ex.id === pr.id) {
        api.log('Choose two different surfaces.', 'error');
        return;
      }
      const methodRaw = (await api.promptString('Method: [B]oth, [G]rid, [T]IN:', { default: 'B' })).trim().toLowerCase();
      const method = methodRaw.startsWith('g') ? 'grid' : methodRaw.startsWith('t') ? 'tin' : 'both';
      const gridRaw = await api.promptString('Grid cell size (Enter = automatic, about 100 cells across):', { default: '' });
      const gridSize = gridRaw.trim() ? Number(gridRaw) : undefined;
      if (gridSize !== undefined && (!Number.isFinite(gridSize) || gridSize <= 0)) {
        api.log('Invalid grid size.', 'error');
        return;
      }
      const bRaw = await api.promptString('Clipping boundary polygon as "x,y; x,y; ..." (Enter = no boundary):', { default: '' });
      let boundary: Vec2[] | null = null;
      if (bRaw.trim()) {
        boundary = parsePointList(bRaw);
        if (!boundary || boundary.length < 3) {
          api.log('Invalid clipping polygon. Use at least three x,y pairs separated by ";".', 'error');
          return;
        }
      }
      api.computeEarthworkSurfaces(ex.id, pr.id, { method, gridSize, boundary });
    },
  },
  {
    name: 'SURFQUERY',
    title: 'Surface elevation query',
    aliases: ['ELEV', 'ELEVATION'],
    group: 'terrain',
    description: 'Query surface elevation(s) at a picked point or typed coordinate.',
    async run(api) {
      const p = await api.promptPoint('Specify query point (drawing coordinates):', { allowEnter: true });
      if (p.kind !== 'point') return;
      api.querySurfaceElevation(p.point.x, p.point.y);
    },
  },
  {
    name: 'RESECTION',
    title: 'Three-point resection',
    aliases: ['RESECT'],
    group: 'terrain',
    description: 'Three-point resection (Tienstra) from three known points and two angles at the unknown point.',
    async run(api) {
      const ptsRaw = await api.promptString('Known points A, B, C as "xA,yA; xB,yB; xC,yC":');
      const pts = parsePointList(ptsRaw);
      if (!pts || pts.length !== 3) {
        api.log('Invalid known points. Enter exactly three x,y pairs.', 'error');
        return;
      }
      const angRaw = await api.promptString('Angles at P: alpha = ∠APB, beta = ∠BPC (degrees):');
      const angs = parseNumberList(angRaw.replace(/[\s,;]+/g, ','));
      if (!angs || angs.length !== 2) {
        api.log('Invalid angles. Enter two numbers.', 'error');
        return;
      }
      const res = resectThreePoint(pts[0], pts[1], pts[2], angs[0], angs[1]);
      if (!res.ok || !res.point) {
        api.log(res.error ?? 'Resection failed.', 'error');
        return;
      }
      for (const w of res.warnings) api.log(w, 'warn');
      const u = api.doc.state.units;
      api.log(`Resection P: X ${res.point.x.toFixed(6)} ${u}, Y ${res.point.y.toFixed(6)} ${u}; angle check residual ${res.check?.maxErrorDeg.toExponential(2) ?? 'n/a'}°.`);
    },
  },
  {
    name: 'INTERSECT',
    title: 'Forward or side intersection',
    aliases: ['INTERSECTION', 'FWDINT'],
    group: 'terrain',
    description: 'Forward intersection from two rays (azimuths), or side intersection from two baseline angles.',
    async run(api) {
      const modeRaw = (await api.promptString('Type: [F]orward intersection (two azimuths) or [S]ide intersection (two baseline angles):', { default: 'F' })).trim().toLowerCase();
      const baseRaw = await api.promptString('Points A and B as "xA,yA; xB,yB":');
      const ab = parsePointList(baseRaw);
      if (!ab || ab.length !== 2) {
        api.log('Invalid points. Enter two x,y pairs.', 'error');
        return;
      }
      const vals = parseNumberList((await api.promptString(modeRaw.startsWith('s') ? 'Angles at A and B (clockwise from AB at A; left at B), degrees:' : 'Azimuth A→P and azimuth B→P, degrees:')).replace(/[\s,;]+/g, ','));
      if (!vals || vals.length !== 2) {
        api.log('Invalid angles.', 'error');
        return;
      }
      const res = modeRaw.startsWith('s') ? sideIntersection(ab[0], ab[1], vals[0], vals[1]) : forwardIntersection(ab[0], vals[0], ab[1], vals[1]);
      if (!res.ok || !res.point) {
        api.log(res.error ?? 'Intersection failed.', 'error');
        return;
      }
      for (const w of res.warnings) api.log(w, 'warn');
      const u = api.doc.state.units;
      api.log(`Intersection point: X ${res.point.x.toFixed(6)} ${u}, Y ${res.point.y.toFixed(6)} ${u}.`);
    },
  },
  {
    name: 'AZIMUTH',
    title: 'Azimuth and distance',
    aliases: ['AZI'],
    group: 'terrain',
    description: 'Azimuth (clockwise from north) and horizontal distance between two points.',
    async run(api) {
      const raw = await api.promptString('Points A and B as "xA,yA; xB,yB":');
      const ab = parsePointList(raw);
      if (!ab || ab.length !== 2) {
        api.log('Invalid points. Enter two x,y pairs.', 'error');
        return;
      }
      const res = azimuthDeg(ab[0], ab[1]);
      const dist = horizontalDistance(ab[0], ab[1]);
      if (!res.ok || !dist.ok) {
        api.log(res.error ?? dist.error ?? 'Azimuth failed.', 'error');
        return;
      }
      api.log(`A→B: azimuth ${res.azimuth.toFixed(6)}° (clockwise from north), horizontal distance ${dist.distance.toFixed(6)} ${api.doc.state.units}.`);
    },
  },
];
