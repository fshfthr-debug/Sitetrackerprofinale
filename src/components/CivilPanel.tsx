import { useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { focusCommand } from '../ui/focus';
import { alignmentLength } from '../engine/core/alignment';
import { formatLength } from '../engine/core/units';
import { isCorridorStale } from '../engine/core/corridor';

export function CivilPanel() {
  useEngineVersion();
  const [selectedAlignmentId, setSelectedAlignmentId] = useState<string | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  if (!engine.hasActiveSession) return <div className="empty-note">No drawing open.</div>;
  const doc = engine.doc;
  const alignments = doc.orderedAlignments();
  const profiles = doc.orderedProfiles();
  const criteria = doc.orderedCriteria();
  const selectedAlignment = selectedAlignmentId ? doc.getAlignment(selectedAlignmentId) ?? null : alignments[0] ?? null;
  const selectedProfile = selectedProfileId ? doc.getProfile(selectedProfileId) ?? null : profiles[0] ?? null;

  const run = (cmd: string) => { focusCommand(cmd); void engine.startCommand(cmd); };

  return (
    <div className="terrain-panel" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 10px', overflowY: 'auto', height: '100%', fontSize: 12 }}>
      <section className="tp-section">
        <div className="prop-head">Civil Design</div>
        <div className="muted small">CRS {doc.state.crs ?? 'not set'} · units {doc.state.units}. Geometry is stored in the engineering model; commands and panels do not duplicate calculations.</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
          {['CIVIL', 'ALIGNMENT', 'ALIGNMENTCURVE', 'ALIGNMENTSPIRAL', 'VPROFILE', 'CIVILCRITERIA'].map((c) => (
            <button key={c} className="rb-mini" onClick={() => run(c)}>{c}</button>
          ))}
        </div>
      </section>

      <section className="tp-section">
        <div className="prop-head">Alignments ({alignments.length})</div>
        {alignments.length === 0 && <div className="empty-note">No alignments yet. Use ALIGNMENT.</div>}
        {alignments.map((a) => (
          <div key={a.id} style={{ border: selectedAlignment?.id === a.id ? '1px solid #2d8f8a' : '1px solid transparent', borderRadius: 4, padding: '3px 4px', marginTop: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button className="icon-btn" onClick={() => { engine.selectedAlignmentId = a.id; setSelectedAlignmentId(a.id); focusCommand(); }}>{selectedAlignment?.id === a.id ? '◉' : '○'}</button>
              <b style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</b>
              <span className="count">{a.entities.length}</span>
            </div>
            <div className="muted small">{a.validation.ok ? 'valid' : 'errors'} · length {formatLength(alignmentLength(a), a.units)} · {a.entities.map((e) => e.kind).join(', ')}</div>
            {selectedAlignment?.id === a.id && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
                <button className="rb-mini" onClick={() => run('ALIGNMENTCURVE')}>Add curve</button>
                <button className="rb-mini" onClick={() => run('ALIGNMENTSPIRAL')}>Add spiral</button>
                <button className="rb-mini" onClick={() => { engine.checkAlignmentCriteria(a.id); focusCommand(); }}>Check criteria</button>
                <button className="rb-mini" onClick={() => { for (const l of alignmentReport(a)) engine.log(l); focusCommand(); }}>Report</button>
              </div>
            )}
            {a.validation.errors.length > 0 && <div style={{ color: '#ff9c9c', marginTop: 3 }}>{a.validation.errors.slice(0, 3).map((e, i) => <div key={i}>Error: {e}</div>)}</div>}
          </div>
        ))}
      </section>

      <section className="tp-section">
        <div className="prop-head">Vertical profiles ({profiles.length})</div>
        {profiles.length === 0 && <div className="empty-note">No vertical profiles yet. Use VPROFILE.</div>}
        {profiles.map((p) => (
          <div key={p.id} style={{ border: selectedProfile?.id === p.id ? '1px solid #2d8f8a' : '1px solid transparent', borderRadius: 4, padding: '3px 4px', marginTop: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button className="icon-btn" onClick={() => { setSelectedProfileId(p.id); focusCommand(); }}>{selectedProfile?.id === p.id ? '◉' : '○'}</button>
              <b style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</b>
              <span className="count">{p.grades.length}g/{p.curves.length}c</span>
            </div>
            <div className="muted small">alignment {p.alignmentId ?? 'none'} · {p.validation.ok ? 'valid' : 'errors'} · {p.points.length} ground points</div>
            {selectedProfile?.id === p.id && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
                <button className="rb-mini" onClick={() => run('VPROFILE')}>Edit</button>
                <button className="rb-mini" onClick={() => { engine.checkProfileCriteria(p.id); focusCommand(); }}>Check criteria</button>
              </div>
            )}
          </div>
        ))}
      </section>

      <section className="tp-section">
        <div className="prop-head">Road assemblies ({doc.orderedAssemblies().length})</div>
        {doc.orderedAssemblies().length === 0 && <div className="muted small">No road assemblies yet. Use ASSEMBLY.</div>}
        {doc.orderedAssemblies().map((a) => (
          <div key={a.id} className="muted small" style={{ marginTop: 2 }}>
            {a.name}: {a.lanes.length} lane(s), {a.pavementLayers.length} pavement layer(s), {a.sideSlopes.length} slope(s) · {a.validation.ok ? 'valid' : 'errors'}
          </div>
        ))}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
          <button className="rb-mini" onClick={() => run('ASSEMBLY')}>ASSEMBLY</button>
        </div>
      </section>

      <section className="tp-section">
        <div className="prop-head">Road corridors ({doc.orderedCorridors().length})</div>
        {doc.orderedCorridors().length === 0 && <div className="muted small">No road corridors yet. Use CORRIDOR.</div>}
        {doc.orderedCorridors().map((c) => (
          <div key={c.id} className="muted small" style={{ marginTop: 2 }}>
            {c.name}: {c.status}{isCorridorStale(c, c.alignmentId ? doc.getAlignment(c.alignmentId) ?? null : null, c.profileId ? doc.getProfile(c.profileId) ?? null : null, c.existingSurfaceId ? doc.getSurface(c.existingSurfaceId) ?? null : null, c.assemblyId ? doc.getAssembly(c.assemblyId) ?? null : null) ? ' (stale)' : ''} · {c.calcSettings.method} · interval {c.stationInterval} · {c.sections.length} section(s){c.earthwork ? ` · cov ${c.earthwork.terrainCoveragePercent?.toFixed(0) ?? 'n/a'}%` : ''}
            {c.validation.errors.length > 0 && <div style={{ color: '#ff9c9c' }}>{c.validation.errors.slice(0,2).map((e,i)=><div key={i}>Error: {e}</div>)}</div>}
            {c.validation.warnings.length > 0 && <div style={{ color: '#f0c040' }}>{c.validation.warnings.slice(0,2).map((w,i)=><div key={i}>Warn: {w}</div>)}</div>}
          </div>
        ))}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
          <button className="rb-mini" onClick={() => run('CORRIDOR')}>CORRIDOR</button>
        </div>
        {doc.orderedCorridors().map((c) => (
          <div key={c.id + '-gen'} style={{ marginTop: 2 }}>
            <button className="rb-mini" onClick={() => { engine.generateCorridor(c.id); focusCommand(); }}>Generate {c.name}</button>
          </div>
        ))}
      </section>

      <section className="tp-section">
        <div className="prop-head">Design criteria ({criteria.length})</div>
        {criteria.length === 0 && <div className="muted small">No criteria profiles yet. Use CIVILCRITERIA.</div>}
        {criteria.map((c) => (
          <div key={c.id} className="muted small" style={{ marginTop: 2 }}>
            {c.name}: Rmin {c.minHorizontalRadius !== null ? formatLength(c.minHorizontalRadius, doc.state.units) : '—'}{c.minHorizontalRadiusWarning !== null ? ` (warn ${formatLength(c.minHorizontalRadiusWarning, doc.state.units)})` : ''}, grade {c.minGradePercent ?? '—'}…{c.maxGradePercent ?? '—'}%
          </div>
        ))}
      </section>

      {selectedAlignment && (
        <section className="tp-section">
          <div className="prop-head">Selected alignment geometry</div>
          <div className="muted small" style={{ fontFamily: 'monospace' }}>
            {selectedAlignment.entities.map((e, i) => (
              <div key={e.id}>{i + 1}. {e.kind}{e.kind === 'circular' ? ` r=${formatLength(e.radius, selectedAlignment.units)}` : e.kind === 'spiral' ? ` L=${formatLength(e.length, selectedAlignment.units)}` : ''}</div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function alignmentReport(a: any): string[] {
  return [`Alignment ${a.name}: ${a.entities.length} entities, validation ${a.validation.ok ? 'passed' : 'errors'}.`];
}