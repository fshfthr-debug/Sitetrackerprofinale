import { useEffect, useRef, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { focusCommand } from '../ui/focus';
import { downloadText, readFileAsText, safeFileName } from '../actions';
import { parseNativeJson } from '../engine/core/native';
import type { DrawingDocument } from '../engine/core/document';
import type { Geometry } from '../engine/core/types';
import { geometryBBox, geometrySegments, sampleGeometry } from '../engine/core/geometry';
import { describeEntityShort } from '../ui/describe';
import { AREA_UNIT, formatLength, VOLUME_UNIT } from '../engine/core/units';
import {
  compareRevisions,
  revisionCompareReport,
  type RevisionCompareResult,
} from '../engine/core/revisionCompare';

interface Props {
  open: boolean;
  onClose: () => void;
}

type SideMode = 'current' | 'file';

interface SideState {
  mode: SideMode;
  doc: DrawingDocument | null;
  label: string;
  error: string | null;
  warnings: string[];
}

const EMPTY_SIDE: SideState = { mode: 'file', doc: null, label: '', error: null, warnings: [] };

const COLORS = {
  added: '#3ddc84',
  removed: '#ff7a7a',
  moved: '#ffb454',
  unchanged: '#4f6f75',
  arrow: '#ffd79a',
};

function layerName(doc: DrawingDocument, layerId: string): string {
  return doc.state.layers.get(layerId)?.name ?? layerId;
}

export function CompareDialog({ open, onClose }: Props) {
  useEngineVersion();
  const [before, setBefore] = useState<SideState>(EMPTY_SIDE);
  const [after, setAfter] = useState<SideState>({ ...EMPTY_SIDE, mode: 'current' });
  const [result, setResult] = useState<RevisionCompareResult | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);
  const beforeInput = useRef<HTMLInputElement>(null);
  const afterInput = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const hasDoc = engine.hasActiveSession;
  const resultUnits = result?.units ?? 'm';
  const resultAreaUnit = AREA_UNIT[resultUnits];
  const resultVolumeUnit = VOLUME_UNIT[resultUnits];

  const loadFile = async (side: 'before' | 'after', file: File | null) => {
    if (!file) return;
    const setSide = side === 'before' ? setBefore : setAfter;
    try {
      const text = await readFileAsText(file);
      const { doc, warnings } = parseNativeJson(text);
      setSide({ mode: 'file', doc, label: `${file.name} — "${doc.state.name}"`, error: null, warnings });
      setResult(null);
      setCompareError(null);
    } catch (err) {
      setSide({
        mode: 'file',
        doc: null,
        label: file.name,
        error: err instanceof Error ? err.message : String(err),
        warnings: [],
      });
      setResult(null);
    }
  };

  const runCompare = () => {
    setCompareError(null);
    const beforeDoc = before.mode === 'current' ? (hasDoc ? engine.doc : null) : before.doc;
    const afterDoc = after.mode === 'current' ? (hasDoc ? engine.doc : null) : after.doc;
    if (!beforeDoc && before.mode === 'current') {
      setCompareError('No drawing is open for the Before version. Open a drawing or choose a saved file.');
      return;
    }
    if (!afterDoc && after.mode === 'current') {
      setCompareError('No drawing is open for the After version. Open a drawing or choose a saved file.');
      return;
    }
    if (!beforeDoc || !afterDoc) {
      setCompareError('Choose a saved .stpdraw.json file for each version that does not use the current drawing.');
      return;
    }
    const res = compareRevisions(beforeDoc, afterDoc);
    setResult(res);
    if (res.ok) {
      const volUnit = VOLUME_UNIT[res.units];
      engine.log(
        `Revision compare: ${res.added.length} added, ${res.removed.length} removed, ${res.moved.length} moved/modified; volume change cut ${res.totals.cutVolume.toFixed(3)} ${volUnit}, fill ${res.totals.fillVolume.toFixed(3)} ${volUnit}.`,
      );
    }
  };

  const downloadReport = () => {
    if (!result || !result.ok) return;
    downloadText(
      `compare-${safeFileName(result.afterName)}-vs-${safeFileName(result.beforeName)}.txt`,
      revisionCompareReport(result).join('\n'),
      'text/plain',
    );
    focusCommand();
  };

  // Draw the changed geometry overlay on a small canvas.
  useEffect(() => {
    if (!open || !result || !result.ok) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#06262a';
    ctx.fillRect(0, 0, width, height);

    const beforeDoc = before.mode === 'current' ? (hasDoc ? engine.doc : null) : before.doc;
    const afterDoc = after.mode === 'current' ? (hasDoc ? engine.doc : null) : after.doc;

    const all = [
      ...result.added,
      ...result.removed,
      ...result.moved.flatMap((m) => [m.before, m.entity]),
      ...(beforeDoc ? beforeDoc.entityList() : []),
      ...(afterDoc ? afterDoc.entityList() : []),
    ];
    if (!all.length) {
      ctx.fillStyle = '#9fb6ba';
      ctx.font = '13px sans-serif';
      ctx.fillText('No entities to draw.', 16, 24);
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const e of all) {
      const b = geometryBBox(e.geometry);
      if (!Number.isFinite(b.minX) || !Number.isFinite(b.maxX)) continue;
      minX = Math.min(minX, b.minX);
      minY = Math.min(minY, b.minY);
      maxX = Math.max(maxX, b.maxX);
      maxY = Math.max(maxY, b.maxY);
    }
    if (!Number.isFinite(minX)) return;
    const w = Math.max(maxX - minX, 1e-9);
    const h = Math.max(maxY - minY, 1e-9);
    const pad = 14;
    const scale = Math.min((width - pad * 2) / w, (height - pad * 2) / h);
    const offX = (width - w * scale) / 2;
    const offY = (height - h * scale) / 2;
    const px = (x: number) => offX + (x - minX) * scale;
    const py = (y: number) => height - offY - (y - minY) * scale;

    const drawGeometry = (g: Geometry, color: string, lineWidth: number, dash: number[] = []) => {
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dash);
      if (g.kind === 'point') {
        ctx.beginPath();
        ctx.arc(px(g.x), py(g.y), Math.max(lineWidth + 1.5, 2.5), 0, Math.PI * 2);
        ctx.fill();
        ctx.setLineDash([]);
        return;
      }
      if (g.kind === 'text') {
        ctx.font = '11px sans-serif';
        ctx.fillText(g.text.split(/\r\n|\r|\n/)[0], px(g.at.x), py(g.at.y));
        ctx.setLineDash([]);
        return;
      }
      if (g.kind === 'hatch' || g.kind === 'dimension') {
        ctx.beginPath();
        for (const [a, b] of geometrySegments(g)) {
          ctx.moveTo(px(a.x), py(a.y));
          ctx.lineTo(px(b.x), py(b.y));
        }
        ctx.stroke();
        ctx.setLineDash([]);
        return;
      }
      const pts = sampleGeometry(g);
      if (pts.length < 2) return;
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(px(p.x), py(p.y)) : ctx.lineTo(px(p.x), py(p.y))));
      ctx.stroke();
      ctx.setLineDash([]);
    };

    // Unchanged context from After, drawn faint first.
    const changedIds = new Set<string>([
      ...result.added.map((e) => e.id),
      ...result.moved.map((m) => m.entity.id),
    ]);
    if (afterDoc) {
      for (const e of afterDoc.entityList()) {
        if (changedIds.has(e.id)) continue;
        drawGeometry(e.geometry, COLORS.unchanged, 1);
      }
    }
    for (const e of result.removed) drawGeometry(e.geometry, COLORS.removed, 1.6);
    for (const m of result.moved) {
      if (m.kind === 'moved') drawGeometry(m.before.geometry, COLORS.moved, 1.2, [5, 4]);
      drawGeometry(m.entity.geometry, COLORS.moved, 2);
      const cb = geometryBBox(m.before.geometry);
      const ca = geometryBBox(m.entity.geometry);
      const x0 = px((cb.minX + cb.maxX) / 2);
      const y0 = py((cb.minY + cb.maxY) / 2);
      const x1 = px((ca.minX + ca.maxX) / 2);
      const y1 = py((ca.minY + ca.maxY) / 2);
      if (Math.hypot(x1 - x0, y1 - y0) > 3) {
        ctx.strokeStyle = COLORS.arrow;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
        const ang = Math.atan2(y1 - y0, x1 - x0);
        const head = 6;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 - head * Math.cos(ang - 0.4), y1 - head * Math.sin(ang - 0.4));
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 - head * Math.cos(ang + 0.4), y1 - head * Math.sin(ang + 0.4));
        ctx.stroke();
      }
    }
    for (const e of result.added) drawGeometry(e.geometry, COLORS.added, 2);
  }, [open, result, before, after, hasDoc]);

  if (!open) return null;

  const sideCard = (side: 'before' | 'after', state: SideState, setState: (s: SideState) => void, title: string) => (
    <div className="compare-side">
      <div className="compare-section-title">{title}</div>
      <label className="compare-radio">
        <input
          type="radio"
          name={`compare-${side}`}
          checked={state.mode === 'current'}
          onChange={() => {
            setState({ ...state, mode: 'current', error: null });
            setResult(null);
          }}
        />
        Current drawing
      </label>
      <label className="compare-radio">
        <input
          type="radio"
          name={`compare-${side}`}
          checked={state.mode === 'file'}
          onChange={() => {
            setState({ ...state, mode: 'file', error: null });
            setResult(null);
          }}
        />
        Saved file (.stpdraw.json)
      </label>
      {state.mode === 'current' ? (
        <div className="muted small">
          {hasDoc ? `Uses the open drawing "${engine.doc.state.name}".` : 'No drawing is open.'}
        </div>
      ) : (
        <>
          <button
            className="tb-btn"
            onClick={() => (side === 'before' ? beforeInput : afterInput).current?.click()}
          >
            Choose .stpdraw.json…
          </button>
          <div className="muted small">{state.label || 'No file chosen.'}</div>
        </>
      )}
      {state.error && <div className="form-error">{state.error}</div>}
      {state.warnings.length > 0 && (
        <div className="muted small">
          {state.warnings.length} loader warning(s): {state.warnings.slice(0, 2).join(' ')}
        </div>
      )}
    </div>
  );

  const entityLine = (e: { id: string; layerId: string; geometry: Geometry }, doc: DrawingDocument | null) =>
    `${describeEntityShort(e.geometry)}${doc ? ` · layer ${layerName(doc, e.layerId)}` : ''} · ${e.id}`;

  const activeBeforeDoc = before.mode === 'current' ? (hasDoc ? engine.doc : null) : before.doc;
  const activeAfterDoc = after.mode === 'current' ? (hasDoc ? engine.doc : null) : after.doc;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal compare-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Compare drawing revisions</h3>
          <button className="modal-close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body">
          <div className="compare-grid">
            {sideCard('before', before, setBefore, 'Before (old version)')}
            {sideCard('after', after, setAfter, 'After (new version)')}
          </div>
          <div className="modal-actions compare-actions">
            <button className="tb-btn" onClick={onClose}>
              Close
            </button>
            <button className="tb-btn primary" onClick={runCompare}>
              Compare
            </button>
          </div>
          {compareError && <div className="form-error">{compareError}</div>}

          {result && !result.ok && <div className="form-error">{result.error ?? 'Comparison failed.'}</div>}

          {result && result.ok && (
            <>
              <div className="compare-summary">
                <span>
                  <b>Added:</b> {result.added.length}
                </span>
                <span>
                  <b>Removed:</b> {result.removed.length}
                </span>
                <span>
                  <b>Moved / modified:</b> {result.moved.length}
                </span>
                <span>
                  <b>Unchanged:</b> {result.unchanged}
                </span>
              </div>

              <canvas ref={canvasRef} width={900} height={300} className="compare-canvas" />
              <div className="compare-legend">
                <span>
                  <i className="compare-dot" style={{ background: COLORS.added }} /> Added (After)
                </span>
                <span>
                  <i className="compare-dot" style={{ background: COLORS.removed }} /> Removed (Before)
                </span>
                <span>
                  <i className="compare-dot" style={{ background: COLORS.moved }} /> Moved / modified (solid = After, dashed = Before)
                </span>
                <span>
                  <i className="compare-dot" style={{ background: COLORS.unchanged }} /> Unchanged
                </span>
              </div>

              <div className="compare-columns">
                <div>
                  <div className="compare-section-title">Added geometry ({result.added.length})</div>
                  <div className="compare-list">
                    {result.added.length === 0 && <span className="muted small">None.</span>}
                    {result.added.map((e) => (
                      <div key={e.id} className="compare-row">
                        <span>{entityLine(e, activeAfterDoc)}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="compare-section-title">Removed geometry ({result.removed.length})</div>
                  <div className="compare-list">
                    {result.removed.length === 0 && <span className="muted small">None.</span>}
                    {result.removed.map((e) => (
                      <div key={e.id} className="compare-row">
                        <span>{entityLine(e, activeBeforeDoc)}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="compare-section-title">Moved / modified geometry ({result.moved.length})</div>
                  <div className="compare-list">
                    {result.moved.length === 0 && <span className="muted small">None.</span>}
                    {result.moved.map((m) => (
                      <div key={m.entity.id} className="compare-row">
                        <span>
                          {describeEntityShort(m.entity.geometry)}
                          {activeAfterDoc ? ` · layer ${layerName(activeAfterDoc, m.entity.layerId)}` : ''}
                        </span>
                        <span className="muted">
                          {m.kind === 'moved'
                            ? `dx ${formatLength(m.dx, result.units)}, dy ${formatLength(m.dy, result.units)}, distance ${formatLength(m.distance, result.units)}`
                            : 'modified'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="compare-section-title">Earthwork volume change (Before → After, approximate)</div>
              {result.surfaces.length === 0 ? (
                <div className="muted small">Neither version has surfaces.</div>
              ) : (
                <table className="compare-table">
                  <thead>
                    <tr>
                      <th>Surface</th>
                      <th>Status</th>
                      <th>Before pts</th>
                      <th>After pts</th>
                      <th>Area ({resultAreaUnit})</th>
                      <th>Cut ({resultVolumeUnit})</th>
                      <th>Fill ({resultVolumeUnit})</th>
                      <th>Net (cut - fill) ({resultVolumeUnit})</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.surfaces.map((s, i) => (
                      <tr key={`${s.name}-${i}`}>
                        <td>{s.name}</td>
                        <td>{s.status}</td>
                        <td>{s.beforePoints ?? '—'}</td>
                        <td>{s.afterPoints ?? '—'}</td>
                        <td>{s.area !== undefined ? s.area.toFixed(3) : '—'}</td>
                        <td>{s.cutVolume !== undefined ? s.cutVolume.toFixed(3) : '—'}</td>
                        <td>{s.fillVolume !== undefined ? s.fillVolume.toFixed(3) : '—'}</td>
                        <td>{s.netVolume !== undefined ? s.netVolume.toFixed(3) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {result.surfaces.some((s) => s.error) && (
                <div className="form-error">
                  {result.surfaces
                    .filter((s) => s.error)
                    .map((s) => `${s.name}: ${s.error}`)
                    .join(' ')}
                </div>
              )}
              <div className="compare-totals">
                <b>Volume change totals:</b> cut {result.totals.cutVolume.toFixed(3)} {resultVolumeUnit}, fill {result.totals.fillVolume.toFixed(3)} {resultVolumeUnit},
                net {result.totals.netVolume.toFixed(3)} {resultVolumeUnit} over area {result.totals.area.toFixed(3)} {resultAreaUnit}
              </div>
              {result.warnings.length > 0 && (
                <div className="compare-warnings">
                  {result.warnings.map((w, i) => (
                    <div key={i} className="muted small">
                      Warning: {w}
                    </div>
                  ))}
                </div>
              )}
              <div className="compare-assumptions muted small">
                {result.assumptions.map((a, i) => (
                  <div key={i}>- {a}</div>
                ))}
              </div>
              <div className="modal-actions">
                <button className="tb-btn" onClick={downloadReport}>
                  Download report (.txt)
                </button>
              </div>
            </>
          )}
        </div>
      <input
        ref={beforeInput}
        type="file"
        accept=".json,.stpdraw.json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void loadFile('before', f);
        }}
      />
      <input
        ref={afterInput}
        type="file"
        accept=".json,.stpdraw.json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void loadFile('after', f);
        }}
      />
      </div>
    </div>
  );
}
