import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import FullScreenButton from '../ui/FullScreenButton';
import { tr } from '../i18n/ui';

const API_URL = process.env.REACT_APP_API_URL || '';
const DAY_MS = 86400000;

const dayNumber = value => {
  if (!value) return null;
  const time = new Date(value + 'T00:00:00Z').getTime();
  return Number.isFinite(time) ? time / DAY_MS : null;
};

const shortDate = value => {
  if (!value) return '—';
  const date = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

const axisLabel = value => {
  const date = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: '2-digit', month: 'short', timeZone: 'UTC' });
};

/**
 * Programme schedule — the Microsoft Project plan as a Gantt the site can read.
 *
 * The bars are positioned from the plan's own dates, so the chart never invents a timeline: if
 * every task were removed the screen would show its empty state rather than an empty grid.
 */
export default function ScheduleScreen({ token, activeProject, setCurrentScreen }) {
  const [pack, setPack] = useState(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const fileRef = useRef(null);

  const projectId = activeProject?.id || '';

  const load = useCallback(async () => {
    if (!projectId || !token) {
      setPack(null);
      return;
    }
    setLoading(true);
    try {
      const response = await axios.get(`${API_URL}/api/projects/${projectId}/schedule`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setPack(response.data);
      setError('');
    } catch (err) {
      setPack(null);
      setError(err.response?.data?.error || tr('The programme could not be read. Try again in a moment.'));
    } finally {
      setLoading(false);
    }
  }, [projectId, token]);

  useEffect(() => { load(); }, [load]);

  const upload = async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file || !projectId) return;

    setImporting(true);
    setError('');
    setNotice('');

    const body = new FormData();
    body.append('file', file);

    try {
      const response = await axios.post(`${API_URL}/api/projects/${projectId}/schedule/import`, body, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = response.data || {};
      setPack(data.schedule || null);
      const skipped = (data.warnings || []).length;
      setNotice(
        tr('Programme imported') + `: ${data.imported || 0} ${tr('Tasks').toLowerCase()}` +
        (skipped > 0 ? ` · ${skipped} ${tr('rows skipped')}` : '')
      );
    } catch (err) {
      setError(err.response?.data?.error || tr('The programme could not be imported.'));
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  // Memoised so the Gantt scale below is not recomputed for a new array identity on every
  // render (typing in a filter, hovering a bar).
  const tasks = useMemo(() => pack?.tasks || [], [pack]);
  const summary = pack?.summary || null;

  // One scale for the whole chart: the earliest start and the latest finish in the plan.
  const scale = useMemo(() => {
    const starts = tasks.map(task => dayNumber(task.startDate)).filter(value => value !== null);
    const finishes = tasks.map(task => dayNumber(task.finishDate)).filter(value => value !== null);
    if (starts.length === 0 || finishes.length === 0) return null;

    const from = Math.min(...starts);
    const to = Math.max(...finishes) + 1;
    const span = Math.max(1, to - from);

    const ticks = [];
    const step = span <= 31 ? 7 : span <= 120 ? 14 : 30;
    for (let day = from; day < to; day += step) {
      ticks.push({ offset: ((day - from) / span) * 100, label: axisLabel(new Date(day * DAY_MS).toISOString().slice(0, 10)) });
    }

    const today = Math.floor(Date.now() / DAY_MS);
    return {
      from,
      to,
      span,
      ticks,
      todayOffset: today >= from && today <= to ? ((today - from) / span) * 100 : null
    };
  }, [tasks]);

  const bar = (task) => {
    if (!scale) return null;
    const start = dayNumber(task.startDate);
    const finish = dayNumber(task.finishDate);
    if (start === null || finish === null) return null;
    const left = ((start - scale.from) / scale.span) * 100;
    const width = Math.max(0.8, ((finish - start + 1) / scale.span) * 100);
    return { left: Math.min(99, left), width: Math.min(100 - Math.min(99, left), width) };
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Delivery · programme')}</div>
          <h1 className="page-title">{tr('Programme Schedule')}</h1>
          <p className="page-sub">
            {tr('The plan the site is measured against: tasks, dates and weights imported from Microsoft Project, kept next to the quantities, progress and payments recorded here.')}
          </p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="projects" size={13} />
            <label>{tr('Project')}</label>
            <strong>{activeProject?.name || tr('None — set it in the top bar')}</strong>
          </div>
          <FullScreenButton className="btn btn-sm" />
          <button type="button" className="btn btn-sm" onClick={load} disabled={!projectId || loading}>
            <Icon name="refresh" size={12} /> {loading ? tr('Reading…') : tr('Refresh')}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => fileRef.current && fileRef.current.click()}
            disabled={!projectId || importing}
            title={tr('Importing a new file replaces the current programme.')}
          >
            <Icon name="upload" size={12} /> {importing ? tr('Importing…') : tr('Import Microsoft Project XML')}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".xml,application/xml,text/xml"
            style={{ display: 'none' }}
            onChange={upload}
          />
        </div>
      </div>

      {!projectId && (
        <div className="section-note">
          <Icon name="alert" size={13} /> {tr('No project is active. Choose one from the project list in the top bar.')}
          {setCurrentScreen && (
            <button className="btn btn-sm" style={{ marginLeft: 10 }} onClick={() => setCurrentScreen('new-project')}>
              <Icon name="plus" size={12} /> {tr('Create a project')}
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)' }}>
          <Icon name="alert" size={13} /> {error}
        </div>
      )}

      {notice && !error && (
        <div className="section-note" role="status">
          <Icon name="checkCircle" size={13} /> {notice}
        </div>
      )}

      {summary && summary.tasks > 0 && (
        <div className="kpi-grid">
          <div className="kpi">
            <div className="kpi-label"><Icon name="chart" size={12} /> {tr('Tasks')}</div>
            <div className="kpi-value">{summary.activities}</div>
            <div className="kpi-meta">
              {summary.tasks} {tr('rows')} · {summary.milestones} {tr('Milestones').toLowerCase()}
            </div>
          </div>
          <div className="kpi">
            <div className="kpi-label"><Icon name="clock" size={12} /> {tr('Plan window')}</div>
            <div className="kpi-value">{summary.spanDays} <small>{tr('Days')}</small></div>
            <div className="kpi-meta">{shortDate(summary.start)} → {shortDate(summary.finish)}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label"><Icon name="checkCircle" size={12} /> {tr('Percent complete')}</div>
            <div className="kpi-value">{Number(summary.percentComplete || 0).toFixed(1)}%</div>
            <div className="kpi-meta">
              {tr('Weighted by duration')} · {summary.milestonesDone}/{summary.milestones} {tr('Milestones done').toLowerCase()}
            </div>
          </div>
          <div className="kpi">
            <div className="kpi-label"><Icon name="alert" size={12} /> {tr('Overdue')}</div>
            <div className="kpi-value" style={{ color: summary.overdue > 0 ? 'var(--danger)' : undefined }}>
              {summary.overdue}
            </div>
            <div className="kpi-meta">{tr('Finished after today and still open')}</div>
          </div>
        </div>
      )}

      <section className="panel">
        <div className="panel-head">
          <div className="panel-head-copy">
            <h3>{tr('Programme Schedule')}</h3>
            <p>{tr('In Microsoft Project choose File > Save As, then XML Format (*.xml).')}</p>
          </div>
          {summary && summary.importedAt && (
            <span className="panel-eyebrow">
              {tr('Imported')} {new Date(summary.importedAt).toLocaleDateString()}
            </span>
          )}
        </div>

        <div className="panel-body flush">
          {!summary || summary.tasks === 0 ? (
            <div className="empty bg-contour-pattern" style={{ margin: 14, minHeight: 160 }}>
              <div className="empty-icon"><Icon name="chart" /></div>
              <h4>{tr('No programme yet')}</h4>
              <p>{tr('Export the plan in Microsoft Project as XML, then import it here.')}</p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => fileRef.current && fileRef.current.click()}
                disabled={!projectId || importing}
              >
                <Icon name="upload" size={12} /> {tr('Choose the .xml file')}
              </button>
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <div style={{ minWidth: 760 }}>
                <div style={gantt.head}>
                  <div style={gantt.headTask}>
                    <span style={gantt.headCell}>{tr('Task')}</span>
                  </div>
                  <div style={gantt.headScale}>
                    {scale && scale.ticks.map(tick => (
                      <span key={tick.offset} style={{ ...gantt.tick, left: `${tick.offset}%` }}>{tick.label}</span>
                    ))}
                  </div>
                </div>

                {tasks.map(task => {
                  const position = bar(task);
                  const summaryRow = task.isSummary;
                  return (
                    <div key={task.id} style={gantt.row}>
                      <div style={{ ...gantt.taskCell, paddingLeft: 10 + (task.outlineLevel - 1) * 14 }}>
                        <span style={gantt.wbs}>{task.wbs}</span>
                        <span style={{ fontWeight: summaryRow ? 600 : 400 }} title={task.name}>{task.name}</span>
                        <span style={gantt.meta}>
                          {task.startDate ? shortDate(task.startDate) : '—'}
                          {task.durationDays !== null ? ` · ${Number(task.durationDays)} ${tr('Days').toLowerCase()}` : ''}
                          {task.predecessors ? ` · ${task.predecessors}` : ''}
                        </span>
                      </div>
                      <div style={gantt.track}>
                        {scale && scale.todayOffset !== null && (
                          <span style={{ ...gantt.today, left: `${scale.todayOffset}%` }} aria-hidden="true" />
                        )}
                        {position && task.isMilestone && (
                          <span
                            style={{ ...gantt.milestone, left: `${position.left}%`, background: task.percentComplete >= 100 ? 'var(--signal)' : 'var(--copper)' }}
                            title={`${task.name} — ${shortDate(task.startDate)}`}
                          />
                        )}
                        {position && !task.isMilestone && (
                          <span
                            style={{
                              ...gantt.bar,
                              left: `${position.left}%`,
                              width: `${position.width}%`,
                              background: summaryRow ? 'var(--ink-4, #9aa3ad)' : 'var(--copper-soft, #e6d3bd)',
                              height: summaryRow ? 8 : 14
                            }}
                            title={`${task.name} — ${shortDate(task.startDate)} → ${shortDate(task.finishDate)} (${Number(task.percentComplete)}%)`}
                          >
                            {!summaryRow && task.percentComplete > 0 && (
                              <span style={{ ...gantt.progress, width: `${Math.min(100, task.percentComplete)}%` }} />
                            )}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

const gantt = {
  head: {
    display: 'grid',
    gridTemplateColumns: '300px minmax(0, 1fr)',
    alignItems: 'center',
    borderBottom: '1px solid var(--line)',
    background: 'var(--surface-2)',
    position: 'sticky',
    top: 0,
    zIndex: 1
  },
  headTask: { padding: '6px 10px' },
  headCell: { fontSize: 9.5, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--ink-3)', fontWeight: 600 },
  headScale: { position: 'relative', height: 26 },
  tick: {
    position: 'absolute',
    top: 7,
    fontSize: 9.5,
    color: 'var(--ink-3)',
    transform: 'translateX(-2px)',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums'
  },
  row: { display: 'grid', gridTemplateColumns: '300px minmax(0, 1fr)', alignItems: 'center', borderBottom: '1px solid var(--line)' },
  taskCell: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 6, padding: '7px 10px', fontSize: 'var(--text-data)', minWidth: 0 },
  wbs: {
    fontSize: 9,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--ink-3)',
    background: 'var(--surface-2)',
    border: '1px solid var(--line)',
    borderRadius: 4,
    padding: '0 4px',
    flex: '0 0 auto'
  },
  meta: { flexBasis: '100%', fontSize: 9.5, color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums' },
  track: { position: 'relative', height: 26, borderLeft: '1px solid var(--line)' },
  bar: { position: 'absolute', top: '50%', transform: 'translateY(-50%)', borderRadius: 3, overflow: 'hidden' },
  progress: { position: 'absolute', inset: 0, background: 'var(--copper-strong, #a9702f)', opacity: 0.85 },
  milestone: { position: 'absolute', top: '50%', width: 9, height: 9, transform: 'translate(-50%, -50%) rotate(45deg)', borderRadius: 1 },
  today: { position: 'absolute', top: 0, bottom: 0, width: 1, background: 'var(--danger)', opacity: 0.5 }
};
