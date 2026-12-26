import type { DrawingDocument } from './document';
import type { Alignment, AlignmentEntity } from './alignment';
import { createAlignment, tangentEntity, spiralEntity, alignmentLength } from './alignment';
import type { VerticalProfile } from './vertical';
import { createVerticalProfile, createGradeSegment } from './vertical';
import type { TerrainSurface } from './terrain';
import { createSurfaceFromPoints } from './surfaces';
import type { SurfacePoint } from './terrain';
import type { XmlNode } from './xml';
import { parseXml, findChildren, findChild, attr, attrNumber } from './xml';

export interface LandXmlImportResult {
  alignments: Alignment[];
  profiles: VerticalProfile[];
  surfaces: TerrainSurface[];
  warnings: string[];
}

function readPoint(node: XmlNode | null | undefined): { x: number; y: number } | null {
  const ax = attrNumber(node, 'x');
  const ay = attrNumber(node, 'y');
  if (ax !== undefined && ay !== undefined) return { x: ax, y: ay };
  const text = (node?.children ?? []).map((c) => (c.type === 'text' ? c.text : '')).join(' ').trim();
  const parts = text.split(/\s+/);
  if (parts.length >= 2) {
    const x = Number(parts[0]);
    const y = Number(parts[1]);
    if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
  }
  return null;
}

function parseRadius(raw: string | undefined): number {
  if (raw === undefined || raw.toUpperCase() === 'INF') return Infinity;
  const n = Number(raw);
  return Number.isFinite(n) ? n : Infinity;
}

function degreesToRadians(v: number): number {
  return (v * Math.PI) / 180;
}

export function parseLandXml(text: string): LandXmlImportResult {
  const warnings: string[] = [];
  const parsed = parseXml(text);
  if (parsed.errors.length) warnings.push(...parsed.errors);
  const root = parsed.root;
  if (!root) {
    warnings.push('LandXML document has no root element.');
    return { alignments: [], profiles: [], surfaces: [], warnings };
  }

  const alignments: Alignment[] = [];
  const alignmentsNode = findChild(root, 'Alignments');
  for (const aNode of findChildren(alignmentsNode, 'Alignment')) {
    const name = attr(aNode, 'name') || `Alignment ${alignments.length + 1}`;
    const id = attr(aNode, 'name') || `al-${alignments.length + 1}`;
    const staStart = attrNumber(aNode, 'staStart') ?? 0;
    const coordGeom = findChild(aNode, 'CoordGeom');
    const entities: AlignmentEntity[] = [];
    if (coordGeom) {
      for (const child of coordGeom.children) {
        if (child.type !== 'element') continue;
        if (child.name === 'Line') {
          const s = readPoint(findChild(child, 'Start'));
          const e = readPoint(findChild(child, 'End'));
          if (!s || !e) {
            warnings.push(`Skipped a Line in alignment "${name}" with invalid coordinates.`);
            continue;
          }
          entities.push(tangentEntity(`t${entities.length + 1}`, s, e));
        } else if (child.name === 'Curve') {
          const s = readPoint(findChild(child, 'Start'));
          const e = readPoint(findChild(child, 'End'));
          if (!s || !e) {
            warnings.push(`Skipped a Curve in alignment "${name}" with invalid data.`);
            continue;
          }
          const rotAttr = attr(child, 'rot');
          const clockwiseFromAttr = rotAttr === 'cw' ? true : rotAttr === 'ccw' ? false : undefined;
          const centerPoint = readPoint(findChild(child, 'Center'));
          const r = attrNumber(child, 'radius');
          let center: { x: number; y: number };
          let radius: number;
          if (centerPoint) {
            center = centerPoint;
            radius = Math.hypot(center.x - s.x, center.y - s.y);
            if (!Number.isFinite(radius) || radius <= 0) {
              warnings.push(`Skipped a Curve in alignment "${name}" with invalid center.`);
              continue;
            }
          } else {
            if (r === undefined || r <= 0) {
              warnings.push(`Skipped a Curve in alignment "${name}" with invalid data.`);
              continue;
            }
            const dx = e.x - s.x;
            const dy = e.y - s.y;
            const chord = Math.hypot(dx, dy);
            if (chord <= 1e-12 || chord > 2 * r + 1e-9) {
              warnings.push(`Skipped a Curve in alignment "${name}" with invalid chord/radius.`);
              continue;
            }
            const h = Math.sqrt(Math.max(0, r * r - (chord / 2) * (chord / 2)));
            const sign = clockwiseFromAttr === false ? -1 : 1;
            center = {
              x: (s.x + e.x) / 2 + sign * (dy / chord) * h,
              y: (s.y + e.y) / 2 + sign * (-dx / chord) * h,
            };
            radius = r;
          }
          const crossCenter = (s.x - center.x) * (e.y - center.y) - (s.y - center.y) * (e.x - center.x);
          const clockwise = clockwiseFromAttr === undefined ? crossCenter < 0 : clockwiseFromAttr;
          entities.push({ kind: 'circular', id: `c${entities.length + 1}`, center, radius, start: { x: s.x, y: s.y }, end: { x: e.x, y: e.y }, clockwise });
        } else if (child.name === 'Spiral') {
          const start = readPoint(findChild(child, 'Start'));
          const pi = readPoint(findChild(child, 'PI'));
          const end = readPoint(findChild(child, 'End'));
          const length = attrNumber(child, 'length');
          const radiusStart = parseRadius(attr(child, 'radiusStart'));
          const radiusEnd = parseRadius(attr(child, 'radiusEnd'));
          const clockwise = attr(child, 'rot') === 'cw';
          const sign = clockwise ? -1 : 1;
          const startCurvature = radiusStart === Infinity ? 0 : sign / radiusStart;
          const endCurvature = radiusEnd === Infinity ? 0 : sign / radiusEnd;
          let startHeading: number | undefined;
          const dirStart = attrNumber(child, 'dirStart');
          if (dirStart !== undefined) startHeading = degreesToRadians(dirStart);
          else if (pi && start) startHeading = Math.atan2(pi.y - start.y, pi.x - start.x);
          if (!start || length === undefined || length <= 0 || startHeading === undefined) {
            warnings.push(`Skipped a Spiral in alignment "${name}" with invalid data.`);
            continue;
          }
          const spiral = spiralEntity(`s${entities.length + 1}`, start, startHeading, length, startCurvature, endCurvature);
          // Validate the end point when it is supplied.
          if (end) {
            const dx = spiral.end.x - end.x;
            const dy = spiral.end.y - end.y;
            if (Math.hypot(dx, dy) > Math.max(1e-3, length * 1e-3)) {
              warnings.push(`Spiral in alignment "${name}" end point does not match the calculated end point.`);
            }
          }
          entities.push(spiral);
        } else {
          // ignore unknown elements
        }
      }
    }
    try {
      const alignment = createAlignment(id, name, entities, { startStation: staStart });
      alignments.push(alignment);
    } catch (err) {
      warnings.push(`Could not create alignment "${name}": ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const profiles: VerticalProfile[] = [];
  const profilesNode = findChild(root, 'Profiles') || findChild(root, 'Profile');
  const profileNodes = profilesNode && profilesNode.name === 'Profiles' ? findChildren(profilesNode, 'Profile') : (profilesNode ? [profilesNode] : []);
  for (const pNode of profileNodes) {
    const name = attr(pNode, 'name') || `Profile ${profiles.length + 1}`;
    const id = attr(pNode, 'name') || `pf-${profiles.length + 1}`;
    const profile = createVerticalProfile(id, name);
    // Collect PVI points from anywhere in the profile.
    const pvis: { sta: number; elev: number }[] = [];
    function collectPvis(node: XmlNode) {
      if (!node || node.type !== 'element') return;
      if (node.name === 'PVI') {
        const sta = attrNumber(node, 'sta');
        const elev = attrNumber(node, 'elev') ?? attrNumber(node, 'elevation');
        if (sta !== undefined && elev !== undefined) pvis.push({ sta, elev });
      }
      for (const c of node.children) if (c.type === 'element') collectPvis(c);
    }
    collectPvis(pNode);
    pvis.sort((a, b) => a.sta - b.sta);
    for (let i = 0; i < pvis.length; i++) {
      profile.points.push({ station: pvis[i].sta, elevation: pvis[i].elev });
    }
    for (let i = 0; i < pvis.length - 1; i++) {
      const ds = pvis[i + 1].sta - pvis[i].sta;
      if (Math.abs(ds) <= 1e-9) continue;
      const g = (pvis[i + 1].elev - pvis[i].elev) / ds;
      profile.grades.push(createGradeSegment(`g${i}`, pvis[i].sta, pvis[i].elev, pvis[i + 1].sta, g * 100));
    }
    profiles.push(profile);
  }

  const surfaces: TerrainSurface[] = [];
  const surfacesNode = findChild(root, 'Surfaces');
  for (const sNode of findChildren(surfacesNode, 'Surface')) {
    const name = attr(sNode, 'name') || `Surface ${surfaces.length + 1}`;
    const points: SurfacePoint[] = [];
    // Collect Pnt elements.
    function collectPnts(node: XmlNode) {
      if (!node || node.type !== 'element') return;
      if (node.name === 'Pnt') {
        const x = attrNumber(node, 'x');
        const y = attrNumber(node, 'y');
        const z = attrNumber(node, 'z');
        if (x !== undefined && y !== undefined && z !== undefined) {
          points.push({ id: attr(node, 'id') || `p${points.length + 1}`, x, y, z });
        } else {
          const parts = (node.children.map((c) => (c.type === 'text' ? c.text : '')).join(' ').trim().split(/\s+/));
          if (parts.length >= 3) {
            const xx = Number(parts[0]); const yy = Number(parts[1]); const zz = Number(parts[2]);
            if (Number.isFinite(xx) && Number.isFinite(yy) && Number.isFinite(zz)) {
              points.push({ id: attr(node, 'id') || `p${points.length + 1}`, x: xx, y: yy, z: zz });
            }
          }
        }
      }
      for (const c of node.children) if (c.type === 'element') collectPnts(c);
    }
    collectPnts(sNode);
    if (points.length >= 3) {
      try {
        const surface = createSurfaceFromPoints(points, { name, source: 'LandXML' });
        surfaces.push(surface);
      } catch (err) {
        warnings.push(`Could not create surface "${name}": ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (points.length > 0) {
      warnings.push(`Surface "${name}" has fewer than 3 points; skipped.`);
    }
  }

  return { alignments, profiles, surfaces, warnings };
}

export function serializeLandXml(doc: DrawingDocument): string {
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<LandXML version="1.2" xmlns="http://www.landxml.org/schema/LandXML-1.2" language="English">');
  lines.push('  <Units>');
  lines.push('    <Metric areaUnit="squareMeter" linearUnit="meter" volumeUnit="cubicMeter" angularUnit="decimal degrees" />');
  lines.push('  </Units>');

  const alignments = doc.orderedAlignments();
  if (alignments.length) {
    lines.push('  <Alignments>');
    for (const a of alignments) {
      lines.push(`    <Alignment name="${escapeXml(a.name)}" length="${alignmentLength(a).toFixed(6)}" staStart="${a.startStation.toFixed(6)}">`);
      lines.push('      <CoordGeom>');
      for (const e of a.entities) {
        if (e.kind === 'tangent') {
          lines.push(`        <Line>`);
          lines.push(`          <Start x="${e.start.x.toFixed(6)}" y="${e.start.y.toFixed(6)}" />`);
          lines.push(`          <End x="${e.end.x.toFixed(6)}" y="${e.end.y.toFixed(6)}" />`);
          lines.push('        </Line>');
        } else if (e.kind === 'circular') {
          const rot = e.clockwise ? 'cw' : 'ccw';
          lines.push(`        <Curve radius="${e.radius.toFixed(6)}" rot="${rot}">`);
          lines.push(`          <Start x="${e.start.x.toFixed(6)}" y="${e.start.y.toFixed(6)}" />`);
          lines.push(`          <Center x="${e.center.x.toFixed(6)}" y="${e.center.y.toFixed(6)}" />`);
          lines.push(`          <End x="${e.end.x.toFixed(6)}" y="${e.end.y.toFixed(6)}" />`);
          lines.push('        </Curve>');
        } else if (e.kind === 'spiral') {
          const radiusStart = e.startCurvature === 0 ? 'INF' : (1 / Math.abs(e.startCurvature)).toFixed(6);
          const radiusEnd = e.endCurvature === 0 ? 'INF' : (1 / Math.abs(e.endCurvature)).toFixed(6);
          const rot = (e.endCurvature < 0 || (e.endCurvature === 0 && e.startCurvature < 0)) ? 'cw' : 'ccw';
          const dirStart = ((e.startHeading * 180) / Math.PI).toFixed(6);
          lines.push(`        <Spiral length="${e.length.toFixed(6)}" radiusStart="${radiusStart}" radiusEnd="${radiusEnd}" rot="${rot}" dirStart="${dirStart}">`);
          lines.push(`          <Start x="${e.start.x.toFixed(6)}" y="${e.start.y.toFixed(6)}" />`);
          lines.push(`          <End x="${e.end.x.toFixed(6)}" y="${e.end.y.toFixed(6)}" />`);
          lines.push('        </Spiral>');
        }
      }
      lines.push('      </CoordGeom>');
      lines.push('    </Alignment>');
    }
    lines.push('  </Alignments>');
  }

  const profiles = doc.orderedProfiles();
  if (profiles.length) {
    lines.push('  <Profiles>');
    for (const p of profiles) {
      lines.push(`    <Profile name="${escapeXml(p.name)}">`);
      lines.push('      <ProfAlign>');
      for (const pt of p.points) {
        lines.push(`        <PVI sta="${pt.station.toFixed(6)}" elev="${pt.elevation.toFixed(6)}" />`);
      }
      lines.push('      </ProfAlign>');
      lines.push('    </Profile>');
    }
    lines.push('  </Profiles>');
  }

  const surfaces = doc.orderedSurfaces();
  if (surfaces.length) {
    lines.push('  <Surfaces>');
    for (const s of surfaces) {
      lines.push(`    <Surface name="${escapeXml(s.name)}">`);
      lines.push('      <Definition surfType="TIN">');
      lines.push('        <Pnts>');
      s.points.forEach((p, i) => {
        lines.push(`          <Pnt id="${i + 1}">${p.x.toFixed(6)} ${p.y.toFixed(6)} ${p.z.toFixed(6)}</Pnt>`);
      });
      lines.push('        </Pnts>');
      lines.push('      </Definition>');
      lines.push('    </Surface>');
    }
    lines.push('  </Surfaces>');
  }

  lines.push('</LandXML>');
  return lines.join('\n');
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}