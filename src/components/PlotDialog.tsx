import { useEffect, useState } from 'react';
import { engine } from '../engineInstance';
import { downloadText, safeFileName } from '../actions';
import { focusCommand } from '../ui/focus';
import {
  DEFAULT_PLOT_OPTIONS,
  PAPER_ORDER,
  formatPlotScale,
  planPlot,
  plotToPdf,
  type PaperSizeKey,
  type PlotOptions,
  type PlotOrientation,
  type PlotStyle,
} from '../engine/core/plot';

interface Props {
  open: boolean;
  onClose: () => void;
}

const SCALE_PRESETS = [100, 200, 250, 500, 1000, 2000];

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function PlotDialog({ open, onClose }: Props) {
  const hasDoc = engine.hasActiveSession;
  const [options, setOptions] = useState<PlotOptions>(DEFAULT_PLOT_OPTIONS);
  const [scaleChoice, setScaleChoice] = useState<string>('500');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !engine.hasActiveSession) return;
    setOptions({
      ...DEFAULT_PLOT_OPTIONS,
      titleBlock: { ...DEFAULT_PLOT_OPTIONS.titleBlock, project: engine.doc.state.name, date: todayIso() },
    });
    setScaleChoice('500');
    setError(null);
  }, [open]);

  if (!open) return null;

  const plan = hasDoc ? planPlot(engine.doc, options) : null;
  const update = (patch: Partial<PlotOptions>) => setOptions((prev) => ({ ...prev, ...patch }));
  const updateTitle = (patch: Partial<PlotOptions['titleBlock']>) =>
    setOptions((prev) => ({ ...prev, titleBlock: { ...prev.titleBlock, ...patch } }));

  const onScaleChoice = (value: string) => {
    setScaleChoice(value);
    if (value === 'fit') {
      update({ scaleMode: 'fit' });
    } else if (value === 'custom') {
      update({ scaleMode: 'fixed', scaleDenominator: Number.isFinite(options.scaleDenominator) ? options.scaleDenominator : 500 });
    } else {
      update({ scaleMode: 'fixed', scaleDenominator: Number(value) });
    }
  };

  const download = () => {
    if (!hasDoc) return;
    const result = plotToPdf(engine.doc, options);
    if (!result.ok || !result.pdf) {
      setError(result.error ?? 'Plot failed.');
      return;
    }
    downloadText(`${safeFileName(engine.doc.state.name)}.pdf`, result.pdf, 'application/pdf');
    engine.log(
      `PDF plotted: ${result.sheets.length} sheet(s), ${formatPlotScale(result.scaleDenominator)}, ${result.paper} ${result.orientation}, ${options.style === 'monochrome' ? 'black on white' : 'colour'}.`,
    );
    focusCommand();
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal plot-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Plot to PDF</h3>
          <button className="modal-close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body">
          {!hasDoc ? (
            <div className="muted">No drawing is open.</div>
          ) : (
            <>
              <div className="plot-grid">
                <label className="form-label">
                  Paper size
                  <select value={options.paper} onChange={(e) => update({ paper: e.target.value as PaperSizeKey })}>
                    {PAPER_ORDER.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="form-label">
                  Orientation
                  <select
                    value={options.orientation}
                    onChange={(e) => update({ orientation: e.target.value as PlotOrientation })}
                  >
                    <option value="landscape">Landscape</option>
                    <option value="portrait">Portrait</option>
                  </select>
                </label>
                <label className="form-label">
                  Scale
                  <select value={scaleChoice} onChange={(e) => onScaleChoice(e.target.value)}>
                    <option value="fit">Fit to sheet</option>
                    {SCALE_PRESETS.map((n) => (
                      <option key={n} value={String(n)}>
                        1:{n}
                      </option>
                    ))}
                    <option value="custom">Custom…</option>
                  </select>
                </label>
                {scaleChoice === 'custom' && (
                  <label className="form-label">
                    1:N (N)
                    <input
                      type="number"
                      min={1}
                      value={options.scaleDenominator}
                      onChange={(e) => update({ scaleMode: 'fixed', scaleDenominator: Number(e.target.value) })}
                    />
                  </label>
                )}
                <label className="form-label">
                  Plot style
                  <select value={options.style} onChange={(e) => update({ style: e.target.value as PlotStyle })}>
                    <option value="monochrome">Black on white</option>
                    <option value="colour">Colour</option>
                  </select>
                </label>
              </div>
              <div className="plot-section-title">Title block</div>
              <div className="plot-grid">
                <label className="form-label">
                  Project
                  <input
                    value={options.titleBlock.project}
                    onChange={(e) => updateTitle({ project: e.target.value })}
                  />
                </label>
                <label className="form-label">
                  Drawing no.
                  <input
                    value={options.titleBlock.drawingNo}
                    onChange={(e) => updateTitle({ drawingNo: e.target.value })}
                  />
                </label>
                <label className="form-label">
                  Revision
                  <input
                    value={options.titleBlock.revision}
                    onChange={(e) => updateTitle({ revision: e.target.value })}
                  />
                </label>
                <label className="form-label">
                  Drawn by
                  <input value={options.titleBlock.drawnBy} onChange={(e) => updateTitle({ drawnBy: e.target.value })} />
                </label>
                <label className="form-label">
                  Date
                  <input type="date" value={options.titleBlock.date} onChange={(e) => updateTitle({ date: e.target.value })} />
                </label>
              </div>
              {plan && plan.ok && (
                <div className="plot-summary">
                  {formatPlotScale(plan.scaleDenominator)} · {plan.paper} {plan.orientation} ·{' '}
                  {plan.sheets.length} {plan.sheets.length === 1 ? 'sheet' : `sheets (${plan.columns} × ${plan.rows})`} ·{' '}
                  {plan.sheets.length ? `page ${plan.pageWidthMm} × ${plan.pageHeightMm} mm` : ''}
                </div>
              )}
              {plan && plan.warnings.map((w, i) => (
                <div key={i} className="plot-warning">
                  Warning: {w}
                </div>
              ))}
              {plan && !plan.ok && <div className="form-error">{plan.error ?? 'The drawing cannot be plotted.'}</div>}
              {error && <div className="form-error">{error}</div>}
              <div className="modal-actions">
                <button className="tb-btn" onClick={onClose}>
                  Cancel
                </button>
                <button className="tb-btn primary" disabled={!plan?.ok} onClick={download}>
                  Download PDF
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
