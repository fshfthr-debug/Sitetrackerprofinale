import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import FullScreenButton from '../ui/FullScreenButton';
import { tr } from '../i18n/ui';
import {
  buildSCurveSeries,
  summarizeScheduleVariance,
  todayIso
} from '../lib/scheduleVariance';
import './ScheduleScreen.css';

const API_URL = process.env.REACT_APP_API_URL || '';
const DAY_MS = 86400000;

const num = value => {
  const parsed = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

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

const compactEtb = value => {
  const amount = Math.abs(num(value));
  if (amount >= 1e9) return `${(amount / 1e9).toFixed(1)}B`;
  if (amount >= 1e6) return `${(amount / 1e6).toFixed(amount >= 1e8 ? 0 : 1)}M`;
  if (amount >= 1e3) return `${(amount / 1e3).toFixed(amount >= 1e5 ? 0 : 1)}k`;
  return amount.toFixed(0);
};

const niceMax = raw => {
  const value = Math.max(1, num(raw));
  const exponent = Math.floor(Math.log10(value));
  const power = 10 ** exponent;
  const scaled = value / power;
  const unit = scaled <= 1.2 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10;
  return unit * power;
};

const flagLabel = flag => {
  if (!flag) return '';
  if (flag.status === 'delayed') {
    return `${tr('Delayed')} · ${flag.daysBehind} ${tr(flag.daysBehind === 1 ? 'day' : 'days')} ${tr('behind')}`;
  }
  if (flag.status === 'at_risk') {
    return `${tr('At Risk')} · ${flag.daysToFinish === 0
      ? tr('Due today')
      : `${tr('Due in')} ${flag.daysToFinish} ${tr(flag.daysToFinish === 1 ? 'day' : 'days')}`}`;
  }
  return '';
};

const flagDetail = flag => {
  if (!flag) return '—';
  if (flag.status === 'delayed') return `${flag.daysBehind} ${tr(flag.daysBehind === 1 ? 'day' : 'days')} ${tr('behind')}`;
  if (flag.status === 'at_risk') {
    return flag.daysToFinish === 0 ? tr('Due today') : `${tr('Due in')} ${flag.daysToFinish} ${tr(flag.daysToFinish === 1 ? 'day' : 'days')}`;
  }
  return '—';
};

function SCurvePlot({
  title,
  subtitle,
  ariaLabel,
  points,
  plannedKey,
  actualKey,
  valueKind,
  plannedLegend,
  actualLegend,
  plannedValue,
  actualValue,
  emptyActualText
}) {
  const width = 620;
  const height = 246;
  const padLeft = valueKind === 'spend' ? 58 : 46;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 34;

  const plannedValues = points.map(point => num(point[plannedKey]));
  const actualValues = points
    .filter(point => point[actualKey] !== null && point[actualKey] !== undefined)
    .map(point => num(point[actualKey]));
  const peak = Math.max(valueKind === 'percent' ? 100 : 0, ...plannedValues, ...actualValues);
  const domainMax = valueKind === 'percent'
    ? (peak > 100 ? Math.ceil(peak / 25) * 25 : 100)
    : niceMax(peak);
  const ticks = valueKind === 'percent' && domainMax === 100
    ? [0, 25, 50, 75, 100]
    : [0, 0.25, 0.5, 0.75, 1].map(fraction => domainMax * fraction);

  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;
  const x = index => (points.length === 1
    ? padLeft + plotWidth / 2
    : padLeft + (index / (points.length - 1)) * plotWidth);
  const y = value => padTop + plotHeight - (Math.max(0, Math.min(domainMax, num(value))) / domainMax) * plotHeight;

  const pathFor = key => {
    let open = false;
    const commands = [];
    points.forEach((point, index) => {
      const value = point[key];
      if (value === null || value === undefined) {
        open = false;
        return;
      }
      commands.push(`${open ? 'L' : 'M'}${x(index).toFixed(1)},${y(value).toFixed(1)}`);
      open = true;
    });
    return commands.join(' ');
  };

  const plannedPath = pathFor(plannedKey);
  const actualPath = pathFor(actualKey);
  const hasActual = actualValues.length > 0;
  const labelStep = Math.max(1, Math.ceil(points.length / 8));
  const formatValue = value => (valueKind === 'percent'
    ? (value === null || value === undefined ? '—' : `${num(value).toFixed(1)}%`)
    : (value === null || value === undefined ? '—' : `${compactEtb(value)} ETB`));
  const actualClass = valueKind === 'spend' ? 'is-spend' : 'is-progress';

  return (
    <div className="scurve-card">
      <div className="scurve-card-head">
        <div>
          <div className="scurve-card-title">{title}</div>
          <div className="scurve-card-sub">{subtitle}</div>
        </div>
      </div>
      <div className="scurve-legend">
        <span>
          <i className="scurve-swatch is-planned" />
          {plannedLegend} <strong>{formatValue(plannedValue)}</strong>
        </span>
        <span>
          <i className={`scurve-swatch ${actualClass}`} />
          {actualLegend} <strong>{formatValue(hasActual ? actualValue : null)}</strong>
        </span>
      </div>
      <svg
        className="scurve-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={ariaLabel}
      >
        {ticks.map(tick => (
          <g key={tick}>
            <line
              className="scurve-grid-line"
              x1={padLeft}
              x2={width - padRight}
              y1={y(tick)}
              y2={y(tick)}
            />
            <text
              className="scurve-axis-text"
              x={padLeft - 8}
              y={y(tick) + 3.5}
              textAnchor="end"
            >
              {valueKind === 'percent' ? `${Math.round(tick)}%` : compactEtb(tick)}
            </text>
          </g>
        ))}
        <line
          className="scurve-axis-line"
          x1={padLeft}
          x2={width - padRight}
          y1={height - padBottom}
          y2={height - padBottom}
        />
        {plannedPath && (
          <path className="scurve-planned-line" d={plannedPath} fill="none" strokeWidth="2.4" strokeDasharray="6 4" strokeLinejoin="round" strokeLinecap="round" />
        )}
        {actualPath && (
          <path className={`scurve-actual-line ${actualClass}`} d={actualPath} fill="none" strokeWidth="2.8" strokeLinejoin="round" strokeLinecap="round" />
        )}
        {points.map((point, index) => {
          const value = point[actualKey];
          if (value === null || value === undefined) return null;
          return (
            <circle
              key={`dot-${point.date}`}
              className={`scurve-actual-dot ${actualClass}`}
              cx={x(index)}
              cy={y(value)}
              r="3"
            />
          );
        })}
        {points.map((point, index) => {
          if (index % labelStep !== 0 && index !== points.length - 1) return null;
          if (index === points.length - 1 && index % labelStep !== 0 && (points.length - 1) - Math.floor((points.length - 1) / labelStep) * labelStep < Math.max(1, Math.floor(labelStep / 2))) return null;
          return (
            <text
              key={`label-${point.date}`}
              className="scurve-axis-text"
              x={x(index)}
              y={height - padBottom + 17}
              textAnchor="middle"
            >
              {point.label}
            </text>
          );
        })}
      </svg>
      {!hasActual && emptyActualText && <p className="helper scurve-empty-note">{emptyActualText}</p>}
    </div>
  );
}

/**
 * Programme schedule — the Microsoft Project plan as a Gantt the site can read.
 *
 * The bars are positioned from the plan's own dates, so the chart never invents a timeline: if
 * every task were removed the screen would show its empty state rather than an empty grid.
 */
export default function ScheduleScreen({ token, activeProject, setCurrentScreen, focus, onFocusHandled }) {
  const [pack, setPack] = useState(null);
  const [progressHistory, setProgressHistory] = useState([]);
  const [certificates, setCertificates] = useState([]);
  const [contractTerms, setContractTerms] = useState(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [taskFilter, setTaskFilter] = useState(() => (
    focus?.filter === 'delayed' || focus?.filter === 'at_risk' ? focus.filter : 'all'
  ));
  const [curveMode, setCurveMode] = useState('auto');
  const fileRef = useRef(null);

  const projectId = activeProject?.id || '';

  const load = useCallback(async () => {
    if (!projectId || !token) {
      setPack(null);
      setProgressHistory([]);
      setCertificates([]);
      setContractTerms(null);
      return;
    }
    setLoading(true);
    const headers = { Authorization: `Bearer ${token}` };
    try {
      const [scheduleResponse, historyResponse, certificatesResponse, termsResponse, latestResponse] = await Promise.all([
        axios.get(`${API_URL}/api/projects/${projectId}/schedule`, { headers }),
        axios.get(`${API_URL}/api/progress/${projectId}/history`, { headers }).catch(() => null),
        axios.get(`${API_URL}/api/projects/${projectId}/certificates`, { headers }).catch(() => null),
        axios.get(`${API_URL}/api/projects/${projectId}/contract-terms`, { headers }).catch(() => null),
        axios.get(`${API_URL}/api/progress/${projectId}`, { headers }).catch(() => null)
      ]);
      setPack(scheduleResponse.data);
      const historyRows = Array.isArray(historyResponse?.data) ? historyResponse.data : [];
      if (historyRows.length > 0) setProgressHistory(historyRows);
      else if (latestResponse?.data) setProgressHistory([latestResponse.data]);
      else setProgressHistory([]);
      setCertificates(Array.isArray(certificatesResponse?.data) ? certificatesResponse.data : []);
      setContractTerms(termsResponse?.data || null);
      setError('');
    } catch (err) {
      setPack(null);
      setError(err.response?.data?.error || tr('The programme could not be read. Try again in a moment.'));
    } finally {
      setLoading(false);
    }
  }, [projectId, token]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (focus?.filter === 'delayed' || focus?.filter === 'at_risk') {
      setTaskFilter(focus.filter);
      if (typeof onFocusHandled === 'function') onFocusHandled();
    }
    // The focus object is a one-shot navigation request from Overview; the filter state keeps it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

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
  const today = todayIso();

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

    const todayNumber = Math.floor(Date.now() / DAY_MS);
    return {
      from,
      to,
      span,
      ticks,
      todayOffset: todayNumber >= from && todayNumber <= to ? ((todayNumber - from) / span) * 100 : null
    };
  }, [tasks]);

  const variance = useMemo(() => summarizeScheduleVariance(tasks, today), [tasks, today]);
  const flagByTask = useMemo(() => {
    const map = new Map();
    variance.flagged.forEach(entry => map.set(entry.task.id, entry.flag));
    return map;
  }, [variance]);

  const budget = num(activeProject?.budget) || num(contractTerms?.contractSum) || 0;
  const effectiveGranularity = curveMode === 'auto'
    ? ((scale?.span || 0) > 120 ? 'monthly' : 'weekly')
    : curveMode;
  const series = useMemo(() => buildSCurveSeries({
    tasks,
    progressHistory,
    certificates,
    budget,
    granularity: effectiveGranularity,
    today
  }), [tasks, progressHistory, certificates, budget, effectiveGranularity, today]);

  const plannedSpendToday = series.plannedToday === null ? null : (budget * series.plannedToday) / 100;

  const bar = (task) => {
    if (!scale) return null;
    const start = dayNumber(task.startDate);
    const finish = dayNumber(task.finishDate);
    if (start === null || finish === null) return null;
    const left = ((start - scale.from) / scale.span) * 100;
    const width = Math.max(0.8, ((finish - start + 1) / scale.span) * 100);
    return { left: Math.min(99, left), width: Math.min(100 - Math.min(99, left), width) };
  };

  const taskFilterCount = filter => (
    filter === 'delayed' ? variance.delayedCount
      : filter === 'at_risk' ? variance.atRiskCount
        : tasks.length
  );

  const filteredTasks = taskFilter === 'all'
    ? tasks
    : tasks.filter(task => {
      const flag = flagByTask.get(task.id);
      return Boolean(flag) && flag.status === taskFilter;
    });

  const filterTitle = taskFilter === 'delayed'
    ? tr('Delayed tasks')
    : taskFilter === 'at_risk' ? tr('At-risk tasks') : tr('All tasks');

  const svTone = variance.sv === null ? '' : variance.sv < -0.05 ? 'sched-sv-negative' : variance.sv > 0.05 ? 'sched-sv-positive' : '';
  const svText = variance.sv === null ? '—' : `${variance.sv > 0 ? '+' : ''}${variance.sv.toFixed(1)} pts`;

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
        <div className="kpi-grid sched-kpi-grid">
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
            <div className="kpi-label"><Icon name="activity" size={12} /> {tr('Schedule variance (SV)')}</div>
            <div className={`kpi-value ${svTone}`}>{svText}</div>
            <div className="kpi-meta">
              {tr('Actual')} {variance.actualPct === null ? '—' : `${variance.actualPct.toFixed(1)}%`}
              {' '}− {tr('Planned')} {variance.plannedPct === null ? '—' : `${variance.plannedPct.toFixed(1)}%`}
            </div>
          </div>
          <div className="kpi">
            <div className="kpi-label"><Icon name="alert" size={12} /> {tr('Delayed')}</div>
            <div className="kpi-value" style={{ color: variance.delayedCount > 0 ? 'var(--danger)' : undefined }}>
              {variance.delayedCount}
            </div>
            <div className={`kpi-meta ${variance.delayedCount > 0 ? 'warn' : ''}`}>
              {tr('Past baseline finish')} · {tr('under 100%')}
            </div>
          </div>
          <div className="kpi">
            <div className="kpi-label"><Icon name="clock" size={12} /> {tr('At Risk')}</div>
            <div className="kpi-value" style={{ color: variance.atRiskCount > 0 ? 'var(--amber)' : undefined }}>
              {variance.atRiskCount}
            </div>
            <div className={`kpi-meta ${variance.atRiskCount > 0 ? 'warn' : ''}`}>
              {tr('Due within 7 days')} · {tr('under 100%')}
            </div>
          </div>
        </div>
      )}

      {summary && summary.tasks > 0 && (
        <section className="panel sched-alerts-panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr('Schedule Variance Alerts')}</h3>
              <p>
                {tr('Tasks whose baseline finish date has passed or is within 7 days, with less than 100% completion.')}
              </p>
            </div>
            <div className="sched-alert-summary">
              <span className="sched-alert-pill is-delayed"><i />{variance.delayedCount} {tr('Delayed')}</span>
              <span className="sched-alert-pill is-at-risk"><i />{variance.atRiskCount} {tr('At Risk')}</span>
            </div>
          </div>
          <div className="panel-body flush">
            {variance.flaggedCount === 0 ? (
              <p className="helper sched-alert-empty">
                <Icon name="checkCircle" size={12} /> {tr('No critical delay flags. All open tasks are more than 7 days from their baseline finish.')}
              </p>
            ) : (
              <div className="table-wrap">
                <table className="data-table sched-alert-table">
                  <thead>
                    <tr>
                      <th>{tr('WBS')}</th>
                      <th>{tr('Task')}</th>
                      <th>{tr('Baseline finish')}</th>
                      <th className="num">{tr('Complete')}</th>
                      <th>{tr('Status')}</th>
                      <th>{tr('Delay')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {variance.flagged.map(({ task, flag }) => (
                      <tr key={task.id}>
                        <td className="strong">{task.wbs || '—'}</td>
                        <td>{task.name}{task.isMilestone ? ` · ${tr('Milestone')}` : ''}</td>
                        <td>{shortDate(task.finishDate)}</td>
                        <td className="num">{Number(task.percentComplete || 0).toFixed(0)}%</td>
                        <td>
                          <span className={`sched-flag ${flag.status === 'delayed' ? 'is-delayed' : 'is-at-risk'}`}>
                            <i />{flag.status === 'delayed' ? tr('Delayed') : tr('At Risk')}
                          </span>
                        </td>
                        <td className={flag.status === 'delayed' ? 'sched-delay-text' : 'sched-risk-text'}>{flagDetail(flag)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {summary && summary.tasks > 0 && (
        <section className="panel scurve-panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr('Planned vs. Actual S-Curve')}</h3>
              <p>{tr('Cumulative planned progress and spend against actual physical progress and certified spend across the project timeline.')}</p>
            </div>
            <div className="scurve-tools">
              <span className={`scurve-sv-chip ${svTone}`}>
                {tr('SV')} {svText}
              </span>
              <div className="scurve-toggle" role="group" aria-label={tr('S-curve interval')}>
                <button
                  type="button"
                  className={`btn btn-sm ${effectiveGranularity === 'weekly' ? 'btn-primary' : ''}`}
                  aria-pressed={effectiveGranularity === 'weekly'}
                  onClick={() => setCurveMode('weekly')}
                >
                  {tr('Weekly')}
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${effectiveGranularity === 'monthly' ? 'btn-primary' : ''}`}
                  aria-pressed={effectiveGranularity === 'monthly'}
                  onClick={() => setCurveMode('monthly')}
                >
                  {tr('Monthly')}
                </button>
              </div>
            </div>
          </div>
          <div className="panel-body">
            {series.points.length === 0 ? (
              <p className="helper">{tr('No WBS task dates are available to plot the S-curve.')}</p>
            ) : (
              <>
                <div className="scurve-grid">
                  <SCurvePlot
                    title={tr('Progress (%)')}
                    subtitle={tr('Cumulative planned % against actual physical progress %')}
                    ariaLabel={tr('Planned vs actual progress S-curve')}
                    points={series.points}
                    plannedKey="plannedPct"
                    actualKey="actualPct"
                    valueKind="percent"
                    plannedLegend={tr('Planned')}
                    actualLegend={tr('Actual')}
                    plannedValue={series.plannedToday}
                    actualValue={series.latestActualPct}
                    emptyActualText={tr('No physical progress has been recorded yet.')}
                  />
                  <SCurvePlot
                    title={tr('Spend (ETB)')}
                    subtitle={tr('Cumulative planned spend against certified spend')}
                    ariaLabel={tr('Planned vs certified spend S-curve')}
                    points={series.points}
                    plannedKey="plannedSpend"
                    actualKey="actualSpend"
                    valueKind="spend"
                    plannedLegend={tr('Planned spend')}
                    actualLegend={tr('Certified spend')}
                    plannedValue={plannedSpendToday}
                    actualValue={series.latestCertifiedSpend}
                    emptyActualText={budget > 0
                      ? tr('No approved or paid certificates are recorded yet.')
                      : tr('Add a project budget to compare planned spend with certified spend.')}
                  />
                </div>
                <p className="helper scurve-footnote">
                  {tr('Planned lines use task durations from the imported programme. Actual progress uses recorded physical progress. Certified spend uses approved and paid payment certificates.')}
                  {' '}
                  {tr('Planned spend uses the project budget of')} {compactEtb(budget)} ETB.
                </p>
              </>
            )}
          </div>
        </section>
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
            <>
              <div className="sched-filter-bar">
                <div className="sched-filter-group" role="group" aria-label={tr('Filter WBS tasks')}>
                  <button
                    type="button"
                    className={`btn btn-sm sched-filter-btn ${taskFilter === 'all' ? 'is-active' : ''}`}
                    aria-pressed={taskFilter === 'all'}
                    onClick={() => setTaskFilter('all')}
                  >
                    {tr('All tasks')} <span>{taskFilterCount('all')}</span>
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm sched-filter-btn is-delayed ${taskFilter === 'delayed' ? 'is-active' : ''}`}
                    aria-pressed={taskFilter === 'delayed'}
                    onClick={() => setTaskFilter('delayed')}
                  >
                    {tr('Delayed')} <span>{taskFilterCount('delayed')}</span>
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm sched-filter-btn is-at-risk ${taskFilter === 'at_risk' ? 'is-active' : ''}`}
                    aria-pressed={taskFilter === 'at_risk'}
                    onClick={() => setTaskFilter('at_risk')}
                  >
                    {tr('At Risk')} <span>{taskFilterCount('at_risk')}</span>
                  </button>
                </div>
                <span className="sched-filter-note">
                  {filterTitle} · {filteredTasks.length} {tr(filteredTasks.length === 1 ? 'row' : 'rows')}
                  {taskFilter !== 'all' ? ` · ${tr('filtered')}` : ''}
                </span>
              </div>

              {filteredTasks.length === 0 ? (
                <div className="sched-filter-empty">
                  <p className="helper">{taskFilter === 'delayed'
                    ? tr('No tasks are past their baseline finish date with less than 100% completion.')
                    : tr('No tasks are due within 7 days with less than 100% completion.')}</p>
                  <button type="button" className="btn btn-sm" onClick={() => setTaskFilter('all')}>
                    {tr('Show all tasks')}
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

                    {filteredTasks.map(task => {
                      const position = bar(task);
                      const summaryRow = task.isSummary;
                      const flag = flagByTask.get(task.id);
                      const flagStatus = flag?.status === 'delayed' || flag?.status === 'at_risk' ? flag.status : null;
                      return (
                        <div
                          key={task.id}
                          className={`sched-gantt-row${flagStatus === 'delayed' ? ' is-delayed' : flagStatus === 'at_risk' ? ' is-at-risk' : ''}`}
                          style={gantt.row}
                        >
                          <div style={{ ...gantt.taskCell, paddingLeft: 10 + (task.outlineLevel - 1) * 14 }}>
                            <span style={gantt.wbs}>{task.wbs}</span>
                            <span style={{ fontWeight: summaryRow ? 600 : 400 }} title={task.name}>{task.name}</span>
                            {flagStatus && (
                              <span className={`sched-flag ${flagStatus === 'delayed' ? 'is-delayed' : 'is-at-risk'}`}>
                                <i />{flagLabel(flag)}
                              </span>
                            )}
                            <span style={gantt.meta}>
                              {task.startDate ? shortDate(task.startDate) : '—'}
                              {task.finishDate ? ` → ${shortDate(task.finishDate)}` : ''}
                              {task.durationDays !== null && task.durationDays !== undefined ? ` · ${Number(task.durationDays)} ${tr('Days').toLowerCase()}` : ''}
                              {task.predecessors ? ` · ${task.predecessors}` : ''}
                            </span>
                          </div>
                          <div style={gantt.track}>
                            {scale && scale.todayOffset !== null && (
                              <span style={{ ...gantt.today, left: `${scale.todayOffset}%` }} aria-hidden="true" />
                            )}
                            {position && task.isMilestone && (
                              <span
                                style={{
                                  ...gantt.milestone,
                                  left: `${position.left}%`,
                                  background: flagStatus === 'delayed'
                                    ? 'var(--danger)'
                                    : flagStatus === 'at_risk'
                                      ? 'var(--amber)'
                                      : task.percentComplete >= 100 ? 'var(--signal)' : 'var(--copper)'
                                }}
                                title={`${task.name} — ${shortDate(task.startDate)}${flagStatus ? ` — ${flagLabel(flag)}` : ''}`}
                              />
                            )}
                            {position && !task.isMilestone && (
                              <span
                                style={{
                                  ...gantt.bar,
                                  left: `${position.left}%`,
                                  width: `${position.width}%`,
                                  background: summaryRow
                                    ? 'var(--ink-4, #9aa3ad)'
                                    : flagStatus === 'delayed'
                                      ? 'var(--danger-soft)'
                                      : flagStatus === 'at_risk'
                                        ? 'var(--amber-soft)'
                                        : 'var(--copper-soft, #e6d3bd)',
                                  height: summaryRow ? 8 : 14
                                }}
                                title={`${task.name} — ${shortDate(task.startDate)} → ${shortDate(task.finishDate)} (${Number(task.percentComplete)}%)`}
                              >
                                {!summaryRow && task.percentComplete > 0 && (
                                  <span
                                    style={{
                                      ...gantt.progress,
                                      width: `${Math.min(100, task.percentComplete)}%`,
                                      background: flagStatus === 'delayed'
                                        ? 'var(--danger)'
                                        : flagStatus === 'at_risk'
                                          ? 'var(--amber)'
                                          : 'var(--copper-strong, #a9702f)'
                                    }}
                                  />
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
            </>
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
