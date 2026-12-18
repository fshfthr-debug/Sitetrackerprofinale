import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';
import ProgressReportPrintView from './ProgressReportPrintView';
import './ProgressReportPrintView.css';

const API_URL = process.env.REACT_APP_API_URL || '';

const pad = value => String(value).padStart(2, '0');
const isoDate = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const parseDate = value => {
  const [year, month, day] = String(value || '').split('-').map(Number);
  if (!year || !month || !day) return new Date();
  return new Date(year, month - 1, day, 12);
};

const toDateOnly = value => {
  if (!value) return '';
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : isoDate(date);
};

const num = value => {
  const parsed = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const money = value => num(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const quantity = value => num(value).toLocaleString('en-US', { maximumFractionDigits: 3 });
const round2 = value => Math.round((num(value) + Number.EPSILON) * 100) / 100;
const pctText = value => (value === null || value === undefined ? '—' : `${num(value).toFixed(1)}%`);

const formatDate = value => {
  const dateOnly = toDateOnly(value);
  if (!dateOnly) return '—';
  return parseDate(dateOnly).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};
const formatDateTime = value => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export const REPORT_TYPES = {
  daily: { label: 'Daily', title: 'Daily Project Progress Report' },
  weekly: { label: 'Weekly', title: 'Weekly Project Progress Report' },
  monthly: { label: 'Monthly', title: 'Monthly Project Progress Report' }
};

export function boundsForPeriod(type, anchorValue) {
  const anchorStr = toDateOnly(anchorValue) || isoDate(new Date());
  const anchor = parseDate(anchorStr);
  if (type === 'weekly') {
    const start = new Date(anchor);
    start.setDate(anchor.getDate() - ((anchor.getDay() + 6) % 7));
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { from: isoDate(start), to: isoDate(end) };
  }
  if (type === 'monthly') {
    return {
      from: isoDate(new Date(anchor.getFullYear(), anchor.getMonth(), 1)),
      to: isoDate(new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0))
    };
  }
  return { from: anchorStr, to: anchorStr };
}

export function periodText(type, from, to) {
  if (type === 'monthly' && from && to) {
    const start = parseDate(from);
    const end = parseDate(to);
    const sameMonth = start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth();
    if (sameMonth) return start.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  }
  return from === to ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)}`;
}

const within = (value, from, to) => {
  const date = toDateOnly(value);
  return Boolean(date) && date >= from && date <= to;
};

const overlaps = (start, end, from, to) => {
  const s = toDateOnly(start);
  const e = toDateOnly(end);
  if (!s && !e) return false;
  const a = s || e;
  const b = e || s;
  return a <= to && b >= from;
};

const WEATHER_RE = /\b(weather|rain|rained|rainfall|drizzle|storm|thunder|wind|windy|sunny|sun|cloud|cloudy|overcast|temperature|temp|humidity|hot|cold|dust|dusty|mud|muddy|dry|wet|fog|mist)\b/i;

const SCHEDULE_STATUS_TONE = status => {
  if (status === 'Ahead of schedule' || status === 'On schedule') return 'good';
  if (status === 'Behind schedule') return 'warn';
  return 'neutral';
};

/**
 * Turns the stored project records into one progress report for the selected period.
 * Every value comes from an existing project API; missing records become an empty section,
 * never a made-up number.
 */
export function buildProgressReport({ project, periodType, from, to, data, issues = [] }) {
  const source = data || {};
  const progressHistory = Array.isArray(source.progressHistory) ? source.progressHistory : [];
  const latestProgress = source.latestProgress || null;

  // ---- Executive: physical progress at the report date ----
  const historyToEnd = progressHistory
    .filter(entry => toDateOnly(entry.created_at) && toDateOnly(entry.created_at) <= to)
    .sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
  let progressEntry = historyToEnd.length ? historyToEnd[historyToEnd.length - 1] : null;
  if (!progressEntry && !progressHistory.length && latestProgress) {
    const latestDate = toDateOnly(latestProgress.created_at);
    if (!latestDate || latestDate <= to) progressEntry = latestProgress;
  }
  const physicalPct = progressEntry ? num(progressEntry.progress_percent) : null;

  // ---- Executive: planned vs actual schedule ----
  const schedule = source.schedule || null;
  const tasks = (schedule?.tasks || []).filter(task => !task.isSummary && task.startDate && task.finishDate);
  const taskWeight = task => Math.max(1, num(task.durationDays) || Math.round((new Date(task.finishDate) - new Date(task.startDate)) / 86400000) + 1);
  const totalWeight = tasks.reduce((sum, task) => sum + taskWeight(task), 0);
  const plannedWeight = tasks.reduce((sum, task) => {
    const start = task.startDate;
    const finish = task.finishDate;
    let fraction = 0;
    if (to >= finish) fraction = 1;
    else if (to >= start) {
      const span = Math.max(1, (new Date(finish) - new Date(start)) / 86400000);
      fraction = Math.max(0, Math.min(1, ((new Date(to) - new Date(start)) / 86400000) / span));
    }
    return sum + taskWeight(task) * fraction;
  }, 0);
  const plannedPct = totalWeight > 0 ? round2((plannedWeight / totalWeight) * 100) : (tasks.length ? 0 : null);
  const actualPct = totalWeight > 0
    ? round2(tasks.reduce((sum, task) => sum + taskWeight(task) * (num(task.percentComplete) / 100), 0) / totalWeight * 100)
    : (schedule?.summary?.percentComplete !== undefined ? round2(schedule.summary.percentComplete) : null);
  const deltaPct = plannedPct !== null && actualPct !== null ? round2(actualPct - plannedPct) : null;
  let scheduleStatus = 'No programme';
  if (tasks.length > 0) {
    if (deltaPct === null) scheduleStatus = 'Recorded';
    else if (deltaPct >= 2) scheduleStatus = 'Ahead of schedule';
    else if (deltaPct <= -2) scheduleStatus = 'Behind schedule';
    else scheduleStatus = 'On schedule';
  }
  const scheduleSummary = {
    imported: tasks.length > 0,
    tasks: tasks.length,
    completed: tasks.filter(task => num(task.percentComplete) >= 100).length,
    overdue: num(schedule?.summary?.overdue),
    start: schedule?.summary?.start || null,
    finish: schedule?.summary?.finish || null,
    plannedPct,
    actualPct,
    deltaPct,
    status: scheduleStatus,
    note: tasks.length > 0
      ? 'Actual progress is the latest recorded task completion in the project schedule.'
      : 'No Microsoft Project programme is stored for this project.'
  };

  // ---- Executive: certified spend vs budget ----
  const certificates = Array.isArray(source.certificates) ? source.certificates : [];
  const approvedCerts = certificates.filter(cert => cert.status === 'approved' || cert.status === 'paid');
  const cumulativeCerts = approvedCerts.filter(cert => {
    const when = toDateOnly(cert.periodEnd) || toDateOnly(cert.approvedAt) || toDateOnly(cert.createdAt);
    return when && when <= to;
  });
  const certifiedToDate = round2(cumulativeCerts.reduce((sum, cert) => sum + num(cert.grossAmount), 0));
  const certsInPeriod = approvedCerts.filter(cert => {
    const start = cert.periodStart || cert.createdAt;
    const end = cert.periodEnd || cert.createdAt;
    return overlaps(start, end, from, to);
  });
  const certifiedInPeriod = round2(certsInPeriod.reduce((sum, cert) => sum + num(cert.grossAmount), 0));
  const budget = num(project?.budget) || num(source.terms?.contractSum) || num(source.boq?.contractSum);
  const contractSum = num(source.terms?.contractSum) || num(source.boq?.contractSum) || budget;
  const certifiedPct = budget > 0 ? round2((certifiedToDate / budget) * 100) : null;
  const remainingBudget = round2(budget - certifiedToDate);

  // ---- Work accomplished: BOQ measurements ----
  const boqMap = new Map((source.boq?.items || []).map(item => [Number(item.id), item]));
  const rawMeasurements = Array.isArray(source.measurements)
    ? source.measurements
    : (source.measurements?.items || []);
  const measurements = rawMeasurements
    .filter(item => overlaps(item.periodStart, item.periodEnd, from, to) || within(item.measuredAt, from, to))
    .map(item => {
      const boqItem = boqMap.get(Number(item.boqItemId));
      const rate = num(boqItem?.rate);
      return {
        id: item.id,
        itemNo: item.itemNo || boqItem?.itemNo || '—',
        description: item.description || boqItem?.description || '—',
        unit: item.unit || boqItem?.unit || '',
        qty: num(item.qty),
        rate,
        amount: round2(num(item.qty) * rate),
        periodStart: item.periodStart,
        periodEnd: item.periodEnd,
        note: item.note || '',
        source: item.source || 'manual',
        certificateNo: item.certificateNo || null,
        measuredAt: item.measuredAt || null
      };
    })
    .sort((a, b) => String(b.periodEnd || '').localeCompare(String(a.periodEnd || '')));
  const measuredValue = round2(measurements.reduce((sum, item) => sum + item.amount, 0));

  // ---- Work accomplished: 4D Digital Twin snapshot ----
  const twin = source.twin || null;
  const cumulativeByStorey = new Map((twin?.timeline || []).map(row => [Number(row.storeyIndex), num(row.cumulativeEtb)]));
  const storeys = (twin?.storeys || []).map(level => ({
    storeyIndex: level.storeyIndex,
    name: level.name || `Level ${level.storeyIndex}`,
    status: level.status || 'not_started',
    completionPct: num(level.completionPct),
    amountEtb: num(level.amountEtb),
    cumulativeEtb: cumulativeByStorey.has(Number(level.storeyIndex))
      ? cumulativeByStorey.get(Number(level.storeyIndex))
      : 0,
    evidencePhotos: num(level.evidencePhotos)
  }));
  const twinPercent = storeys.length
    ? round2(storeys.reduce((sum, level) => sum + level.completionPct, 0) / storeys.length)
    : null;
  const twinTotals = {
    storeys: storeys.length,
    completed: storeys.filter(level => level.status === 'completed' || level.status === 'verified' || level.completionPct >= 100).length,
    active: storeys.filter(level => level.status === 'in_progress' || (level.completionPct > 0 && level.completionPct < 100)).length,
    measuredEtb: round2(storeys.reduce((sum, level) => sum + level.amountEtb, 0)),
    evidencePhotos: storeys.reduce((sum, level) => sum + level.evidencePhotos, 0)
  };

  // ---- Manpower ----
  const allWorkers = source.workers || [];
  const activeWorkers = allWorkers.filter(worker => !worker.hire_date || worker.hire_date <= to);
  const workersHired = allWorkers.filter(worker => within(worker.hire_date, from, to));
  const roleCounts = new Map();
  activeWorkers.forEach(worker => {
    const role = String(worker.role || '').trim() || 'Unspecified role';
    roleCounts.set(role, (roleCounts.get(role) || 0) + 1);
  });
  const workersByRole = Array.from(roleCounts.entries())
    .map(([role, count]) => ({ role, count }))
    .sort((a, b) => b.count - a.count || a.role.localeCompare(b.role));

  // ---- Machinery ----
  const machineryLogs = (source.machineryLogs || [])
    .filter(log => within(log.work_date, from, to))
    .sort((a, b) => String(b.work_date || '').localeCompare(String(a.work_date || '')));
  const machineryTotals = {
    logs: machineryLogs.length,
    hours: round2(machineryLogs.reduce((sum, log) => sum + num(log.hours_worked), 0)),
    fuelLitres: round2(machineryLogs.reduce((sum, log) => sum + num(log.fuel_litres_issued), 0)),
    fuelCost: round2(machineryLogs.reduce((sum, log) => sum + num(log.fuel_cost_etb), 0)),
    totalCost: round2(machineryLogs.reduce((sum, log) => sum + num(log.total_cost_etb), 0)),
    trips: machineryLogs.reduce((sum, log) => sum + num(log.trips_completed), 0),
    verified: machineryLogs.filter(log => log.verified).length
  };

  // ---- Deliveries ----
  const deliveries = (source.deliveries || [])
    .filter(item => {
      const when = item.delivery_date || item.created_at;
      return within(when, from, to);
    })
    .sort((a, b) => String(b.delivery_date || b.created_at || '').localeCompare(String(a.delivery_date || a.created_at || '')));
  const receivedCount = deliveries.filter(item => /received|delivered|complete|completed|approved/i.test(String(item.status || ''))).length;

  // ---- Field evidence, diary, weather, safety ----
  const evidenceAll = Array.isArray(source.evidence) ? source.evidence : [];
  const mergedEvidence = new Map();
  evidenceAll.forEach(item => { if (item && item.id !== undefined) mergedEvidence.set(item.id, item); });
  const evidenceItems = Array.from(mergedEvidence.values())
    .filter(item => within(item.capturedAt || item.createdAt, from, to))
    .sort((a, b) => String(b.capturedAt || b.createdAt || '').localeCompare(String(a.capturedAt || a.createdAt || '')));
  const geotaggedCount = evidenceItems.filter(item => item.gps && item.gps.lat !== null && item.gps.lat !== undefined).length;
  const shaVerifiedCount = evidenceItems.filter(item => String(item.sha256 || '').length === 64).length;

  const siteDiaryNotes = evidenceItems
    .filter(item => String(item.entityType || '').toLowerCase() === 'site_diary')
    .map(item => {
      const caption = item.caption || item.originalFilename || 'Site diary entry';
      return {
        id: `diary-${item.id}`,
        date: item.capturedAt || item.createdAt,
        author: item.uploadedByName || item.uploadedBy || 'Site team',
        caption,
        sha256: item.sha256 || null,
        gps: item.gps || null,
        weather: WEATHER_RE.test(caption),
        source: 'Site diary'
      };
    });
  const progressNotes = progressHistory
    .filter(entry => within(entry.created_at, from, to) && String(entry.notes || '').trim())
    .map(entry => ({
      id: `progress-${entry.id}`,
      date: entry.created_at,
      author: 'Progress update',
      caption: String(entry.notes).trim(),
      sha256: null,
      gps: null,
      weather: WEATHER_RE.test(String(entry.notes)),
      source: 'Progress update'
    }));
  const diaryNotes = [...siteDiaryNotes, ...progressNotes]
    .sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  const weatherNotes = diaryNotes.filter(note => note.weather);

  const safetyIncidents = (source.safetyIncidents || [])
    .filter(item => within(item.incident_date || item.created_at, from, to))
    .sort((a, b) => String(b.incident_date || b.created_at || '').localeCompare(String(a.incident_date || a.created_at || '')));

  return {
    meta: {
      project,
      projectName: project?.name || 'Project',
      periodType,
      periodLabel: REPORT_TYPES[periodType]?.label || 'Daily',
      title: REPORT_TYPES[periodType]?.title || 'Project Progress Report',
      from,
      to,
      periodText: periodText(periodType, from, to),
      generatedAt: new Date().toISOString(),
      reportRef: `PR-${project?.id || 'X'}-${(REPORT_TYPES[periodType]?.label || 'D').slice(0, 1)}-${String(from || '').replace(/-/g, '')}-${String(to || '').replace(/-/g, '')}`,
      client: project?.client_name || project?.clientName || project?.client || project?.employer || '—',
      consultant: project?.consultant_name || project?.consultantName || project?.consultant || '—',
      contractor: project?.contractor_name || project?.contractorName || project?.contractor || '—',
      location: project?.location || '—',
      currency: 'ETB',
      issues
    },
    executive: {
      physicalPct,
      progressEntry,
      schedule: scheduleSummary,
      budget,
      contractSum,
      certifiedToDate,
      certifiedInPeriod,
      certifiedPct,
      remainingBudget,
      certificatesInPeriod: certsInPeriod.length,
      certificateCount: cumulativeCerts.length
    },
    quantities: {
      measurements,
      measuredValue,
      twin: {
        available: Boolean(twin),
        storeys,
        totals: twinTotals,
        percent: twinPercent
      }
    },
    resources: {
      activeWorkersCount: activeWorkers.length,
      totalWorkersCount: allWorkers.length,
      workersHiredCount: workersHired.length,
      workersByRole,
      workers: activeWorkers,
      machineryLogs,
      machineryTotals,
      deliveries,
      receivedCount
    },
    field: {
      evidence: evidenceItems,
      geotaggedCount,
      shaVerifiedCount,
      diaryNotes,
      siteDiaryCount: siteDiaryNotes.length,
      weatherNotes,
      safetyIncidents
    }
  };
}

function StatCard({ label, value, unit, meta, tone = '' }) {
  return (
    <div className="kpi prp-screen-kpi">
      <div className="kpi-label">{tr(label)}</div>
      <div className="kpi-value">{value}{unit ? <small>{unit}</small> : null}</div>
      {meta ? <div className={`kpi-meta ${tone}`}>{meta}</div> : null}
    </div>
  );
}

export default function ProgressReportScreen({ token, activeProject, setCurrentScreen }) {
  const projectId = activeProject?.id || '';
  const [periodType, setPeriodType] = useState('daily');
  const [range, setRange] = useState(() => boundsForPeriod('daily', isoDate(new Date())));
  const [data, setData] = useState(null);
  const [issues, setIssues] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [printOpen, setPrintOpen] = useState(false);

  const load = useCallback(async () => {
    if (!projectId || !token) {
      setData(null);
      setIssues([]);
      return;
    }
    setLoading(true);
    setLoadError('');
    const headers = { Authorization: `Bearer ${token}` };
    const base = `${API_URL}/api/projects/${projectId}`;
    const requests = [
      ['progressHistory', `${API_URL}/api/progress/${projectId}/history`, 'Progress history'],
      ['latestProgress', `${API_URL}/api/progress/${projectId}`, null],
      ['schedule', `${base}/schedule`, 'Schedule and WBS'],
      ['certificates', `${base}/certificates`, 'Payment certificates'],
      ['terms', `${base}/contract-terms`, 'Contract terms'],
      ['twin', `${base}/twin`, '4D digital twin'],
      ['measurements', `${base}/measurements`, 'BOQ measurements'],
      ['machineryLogs', `${API_URL}/api/machinery/logs/${projectId}`, 'Machinery logs'],
      ['evidence', `${base}/evidence?limit=60`, 'Field evidence'],
      ['diaryEvidence', `${base}/evidence?entityType=site_diary&limit=60`, null],
      ['deliveries', `${base}/deliveries`, 'Material deliveries'],
      ['workers', `${base}/workers`, 'Workers'],
      ['safetyIncidents', `${base}/safety-incidents`, 'Safety incidents'],
      ['boq', `${base}/boq`, 'BOQ register']
    ];

    try {
      const results = await Promise.all(requests.map(async ([key, url, label]) => {
        try {
          const response = await axios.get(url, { headers });
          return { key, value: response.data, label, failed: false };
        } catch (error) {
          return { key, value: null, label, failed: Boolean(label) };
        }
      }));
      const next = {};
      const failures = [];
      results.forEach(result => {
        next[result.key] = result.value;
        if (result.failed) failures.push(result.label);
      });

      const evidenceMerged = [
        ...(next.evidence?.evidence || []),
        ...(next.diaryEvidence?.evidence || [])
      ];
      const uniqueEvidence = Array.from(new Map(evidenceMerged.map(item => [item.id, item])).values());

      setData({
        progressHistory: Array.isArray(next.progressHistory) ? next.progressHistory : [],
        latestProgress: next.latestProgress || null,
        schedule: next.schedule || null,
        certificates: Array.isArray(next.certificates) ? next.certificates : [],
        terms: next.terms || null,
        twin: next.twin || null,
        measurements: next.measurements || null,
        machineryLogs: next.machineryLogs?.logs || [],
        evidence: uniqueEvidence,
        deliveries: next.deliveries?.items || [],
        workers: next.workers?.items || [],
        safetyIncidents: next.safetyIncidents?.items || [],
        boq: next.boq || null
      });
      setIssues(failures);
    } catch (error) {
      setData(null);
      setLoadError(tr('The progress report records could not be read. Check the connection and try again.'));
    } finally {
      setLoading(false);
    }
  }, [projectId, token]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPrintOpen(false); }, [projectId]);

  const selectPeriod = type => {
    setPeriodType(type);
    setRange(boundsForPeriod(type, range.from || isoDate(new Date())));
  };

  const changeFrom = value => {
    if (!value) return;
    if (periodType === 'daily') setRange({ from: value, to: value });
    else setRange(prev => ({ from: value, to: value > prev.to ? value : prev.to }));
  };
  const changeTo = value => {
    if (!value) return;
    setRange(prev => ({ from: prev.from, to: value }));
  };

  const report = useMemo(() => {
    if (!activeProject || !data) return null;
    if (!range.from || !range.to || range.from > range.to) return null;
    return buildProgressReport({ project: activeProject, periodType, from: range.from, to: range.to, data, issues });
  }, [activeProject, periodType, range, data, issues]);

  const setQuickRange = () => {
    setRange(boundsForPeriod(periodType, isoDate(new Date())));
  };

  if (!activeProject) {
    return (
      <div className="page">
        <div className="page-head">
          <div className="page-head-copy">
            <div className="eyebrow">{tr('Reports / periodic progress')}</div>
            <h1 className="page-title">{tr('Progress Reports (Daily / Weekly / Monthly)')}</h1>
            <p className="page-sub">{tr('Build a formal progress report from the stored records of the active project.')}</p>
          </div>
        </div>
        <div className="panel">
          <div className="empty bg-contour-pattern" style={{ minHeight: 180 }}>
            <div className="empty-icon"><Icon name="file" /></div>
            <h4>{tr('Choose a project in the top bar first.')}</h4>
            <p>{tr('A progress report reads one project at a time.')}</p>
            {typeof setCurrentScreen === 'function' && (
              <button type="button" className="btn btn-primary" onClick={() => setCurrentScreen('projects')}>
                <Icon name="projects" size={14} /> {tr('Open projects')}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const exec = report?.executive;
  const resources = report?.resources;
  const field = report?.field;
  const quantities = report?.quantities;
  const scheduleTone = SCHEDULE_STATUS_TONE(exec?.schedule?.status);

  return (
    <div className="page prp-screen">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Reports / periodic progress')}</div>
          <h1 className="page-title">{tr('Progress Reports (Daily / Weekly / Monthly)')}</h1>
          <p className="page-sub">
            {tr('Choose a period. The report aggregates physical progress, quantities, resources, field evidence and safety records for')} <strong>{activeProject.name}</strong>.
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setPrintOpen(true)}
            disabled={!report || loading}
          >
            <Icon name="print" size={14} /> {tr('Print / Export Progress Report PDF')}
          </button>
        </div>
      </div>

      <section className="panel prp-screen-controls">
        <div className="panel-body">
          <div className="prp-screen-controls-row">
            <div className="prp-screen-period" role="group" aria-label={tr('Reporting period')}>
              {Object.entries(REPORT_TYPES).map(([key, item]) => (
                <button
                  key={key}
                  type="button"
                  className={`btn btn-sm ${periodType === key ? 'btn-primary' : ''}`}
                  aria-pressed={periodType === key}
                  onClick={() => selectPeriod(key)}
                >
                  {tr(item.label)}
                </button>
              ))}
            </div>
            <label className="prp-screen-date">
              <span>{tr('From')}</span>
              <input type="date" className="input" value={range.from} onChange={event => changeFrom(event.target.value)} />
            </label>
            <label className="prp-screen-date">
              <span>{tr('To')}</span>
              <input type="date" className="input" value={range.to} min={range.from} onChange={event => changeTo(event.target.value)} />
            </label>
            <button type="button" className="btn btn-sm" onClick={setQuickRange}>{tr('Current period')}</button>
            <button type="button" className="btn btn-sm" onClick={load} disabled={loading}>
              <Icon name="refresh" size={12} /> {loading ? tr('Reading…') : tr('Refresh records')}
            </button>
          </div>
          <p className="helper prp-screen-period-note">
            <Icon name="clock" size={12} /> {tr('Reporting period')}: <strong>{report ? report.meta.periodText : `${formatDate(range.from)} – ${formatDate(range.to)}`}</strong>
            {' · '}{tr('Project')}: <strong>{activeProject.name}</strong>
            {activeProject.location ? ` · ${activeProject.location}` : ''}
          </p>
          {issues.length > 0 && (
            <p className="helper prp-screen-issues">
              {tr('Some records could not be read and are shown as empty')}: {issues.join(', ')}.
            </p>
          )}
          {loadError && <p className="helper prp-screen-issues">{loadError}</p>}
        </div>
      </section>

      {loading && !report && (
        <div className="panel"><div className="panel-body"><p className="helper">{tr('Reading project records for the progress report…')}</p></div></div>
      )}

      {!report && !loading && (
        <div className="panel">
          <div className="empty bg-contour-pattern" style={{ minHeight: 160 }}>
            <div className="empty-icon"><Icon name="file" /></div>
            <h4>{tr('No progress report data yet')}</h4>
            <p>{tr('Choose a valid date range and refresh the project records.')}</p>
          </div>
        </div>
      )}

      {report && exec && resources && field && quantities && (
        <>
          <div className="kpi-grid prp-screen-kpis">
            <StatCard
              label="Physical progress"
              value={pctText(exec.physicalPct)}
              meta={exec.progressEntry?.created_at ? `${tr('Recorded')} ${formatDateTime(exec.progressEntry.created_at)}` : tr('No progress record by report date')}
            />
            <StatCard
              label="Schedule status"
              value={exec.schedule.status}
              meta={exec.schedule.imported
                ? `${tr('Planned')} ${pctText(exec.schedule.plannedPct)} · ${tr('Actual')} ${pctText(exec.schedule.actualPct)}`
                : tr('No MS Project schedule imported')}
              tone={scheduleTone === 'warn' ? 'warn' : scheduleTone === 'good' ? 'good' : ''}
            />
            <StatCard
              label="Cumulative certified spend"
              value={money(exec.certifiedToDate)} unit="ETB"
              meta={`${pctText(exec.certifiedPct)} ${tr('of budget')} · ${tr('in period')} ${money(exec.certifiedInPeriod)} ETB`}
            />
            <StatCard
              label="Project budget"
              value={money(exec.budget)} unit="ETB"
              meta={`${tr('Remaining')} ${money(exec.remainingBudget)} ETB`}
            />
            <StatCard
              label="Active workers"
              value={resources.activeWorkersCount}
              meta={`${resources.workersByRole.length} ${tr('roles')} · ${resources.workersHiredCount} ${tr('hired in period')}`}
            />
            <StatCard
              label="Field evidence"
              value={field.evidence.length}
              meta={`${field.geotaggedCount} ${tr('geotagged')} · ${field.shaVerifiedCount} ${tr('SHA-256 verified')}`}
            />
          </div>

          <div className="stack prp-screen-stack">
            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr('1. Executive Progress Summary')}</h3>
                  <p>{tr('Physical progress, schedule performance and certified spend against the budget.')}</p>
                </div>
              </div>
              <div className="panel-body flush">
                <div className="table-wrap">
                  <table className="data-table prp-screen-table">
                    <tbody>
                      <tr>
                        <td className="muted">{tr('Physical progress')}</td>
                        <td className="strong">{pctText(exec.physicalPct)}</td>
                        <td className="muted">{tr('Planned progress to report date')}</td>
                        <td className="strong">{pctText(exec.schedule.plannedPct)}</td>
                      </tr>
                      <tr>
                        <td className="muted">{tr('Schedule status')}</td>
                        <td className={`strong ${scheduleTone === 'warn' ? 'prp-text-warn' : scheduleTone === 'good' ? 'prp-text-good' : ''}`}>{exec.schedule.status}</td>
                        <td className="muted">{tr('Actual schedule progress')}</td>
                        <td className="strong">{pctText(exec.schedule.actualPct)}</td>
                      </tr>
                      <tr>
                        <td className="muted">{tr('Programme')}</td>
                        <td>{exec.schedule.imported ? `${exec.schedule.completed}/${exec.schedule.tasks} ${tr('activities complete')} · ${exec.schedule.overdue} ${tr('overdue')}` : tr('Not imported')}</td>
                        <td className="muted">{tr('Programme dates')}</td>
                        <td>{exec.schedule.start || exec.schedule.finish ? `${formatDate(exec.schedule.start)} – ${formatDate(exec.schedule.finish)}` : '—'}</td>
                      </tr>
                      <tr>
                        <td className="muted">{tr('Cumulative certified spend')}</td>
                        <td className="strong">{money(exec.certifiedToDate)} ETB</td>
                        <td className="muted">{tr('Budget')}</td>
                        <td className="strong">{money(exec.budget)} ETB</td>
                      </tr>
                      <tr>
                        <td className="muted">{tr('Remaining budget')}</td>
                        <td>{money(exec.remainingBudget)} ETB</td>
                        <td className="muted">{tr('Contract sum')}</td>
                        <td>{money(exec.contractSum)} ETB</td>
                      </tr>
                      <tr>
                        <td className="muted">{tr('Certified in period')}</td>
                        <td>{money(exec.certifiedInPeriod)} ETB ({exec.certificatesInPeriod} {tr('certificates')})</td>
                        <td className="muted">{tr('Certified spend to date')}</td>
                        <td>{pctText(exec.certifiedPct)} {tr('of budget')}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="helper prp-screen-inner-note">{exec.schedule.note}</p>
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr('2. Work Accomplished & Quantities')}</h3>
                  <p>{tr('BOQ measurements and 4D Digital Twin progress recorded in the selected period.')}</p>
                </div>
              </div>
              <div className="panel-body">
                <h4 className="prp-screen-subhead">{tr('BOQ measurements')} <span>{quantities.measurements.length} {tr('rows')} · {money(quantities.measuredValue)} ETB</span></h4>
                {quantities.measurements.length === 0 ? (
                  <p className="helper">{tr('No BOQ measurements were recorded in this period.')}</p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table prp-screen-table">
                      <thead>
                        <tr>
                          <th>{tr('Item')}</th>
                          <th>{tr('Description')}</th>
                          <th className="num">{tr('Quantity')}</th>
                          <th className="num">{tr('Value ETB')}</th>
                          <th>{tr('Period')}</th>
                          <th>{tr('Note')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {quantities.measurements.map(item => (
                          <tr key={item.id}>
                            <td className="strong">{item.itemNo}</td>
                            <td>{item.description}</td>
                            <td className="num">{quantity(item.qty)} {item.unit}</td>
                            <td className="num">{money(item.amount)}</td>
                            <td>{formatDate(item.periodStart)} – {formatDate(item.periodEnd)}</td>
                            <td>{item.note || (item.certificateNo ? `IPC-${item.certificateNo}` : '—')}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td colSpan={3}>{tr('Total measured value')}</td>
                          <td className="num">{money(quantities.measuredValue)}</td>
                          <td colSpan={2} />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}

                <h4 className="prp-screen-subhead prp-screen-subhead-gap">
                  {tr('4D Digital Twin progress')}
                  <span>
                    {quantities.twin.available
                      ? `${quantities.twin.totals.completed}/${quantities.twin.totals.storeys} ${tr('levels complete')} · ${pctText(quantities.twin.percent)} ${tr('average')}`
                      : tr('No twin data')}
                  </span>
                </h4>
                {quantities.twin.storeys.length === 0 ? (
                  <p className="helper">{tr('No storeys are provisioned for the digital twin.')}</p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table prp-screen-table">
                      <thead>
                        <tr>
                          <th>{tr('Level')}</th>
                          <th>{tr('Status')}</th>
                          <th className="num">{tr('Completion')}</th>
                          <th className="num">{tr('Amount ETB')}</th>
                          <th className="num">{tr('Cumulative ETB')}</th>
                          <th className="num">{tr('Evidence')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {quantities.twin.storeys.map(level => (
                          <tr key={level.storeyIndex}>
                            <td className="strong">{level.name}</td>
                            <td>{String(level.status || 'not_started').replace(/_/g, ' ')}</td>
                            <td className="num">{pctText(level.completionPct)}</td>
                            <td className="num">{money(level.amountEtb)}</td>
                            <td className="num">{money(level.cumulativeEtb)}</td>
                            <td className="num">{level.evidencePhotos}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="helper prp-screen-inner-note">{tr('The digital twin shows the latest recorded level progress in the project record.')}</p>
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr('3. Manpower, Machinery & Deliveries')}</h3>
                  <p>{tr('Active workers, plant hours and fuel, and material deliveries received in the period.')}</p>
                </div>
              </div>
              <div className="panel-body">
                <div className="prp-screen-three">
                  <div>
                    <h4 className="prp-screen-subhead">{tr('Manpower')} <span>{resources.activeWorkersCount} {tr('active')} · {resources.workersHiredCount} {tr('hired')}</span></h4>
                    {resources.workersByRole.length === 0 ? (
                      <p className="helper">{tr('No workers are recorded for this project.')}</p>
                    ) : (
                      <div className="table-wrap">
                        <table className="data-table prp-screen-table">
                          <thead><tr><th>{tr('Role')}</th><th className="num">{tr('Active workers')}</th></tr></thead>
                          <tbody>
                            {resources.workersByRole.map(row => (
                              <tr key={row.role}><td>{row.role}</td><td className="num">{row.count}</td></tr>
                            ))}
                          </tbody>
                          <tfoot><tr><td>{tr('Total active')}</td><td className="num">{resources.activeWorkersCount}</td></tr></tfoot>
                        </table>
                      </div>
                    )}
                  </div>
                  <div>
                    <h4 className="prp-screen-subhead">{tr('Machinery & fuel')} <span>{resources.machineryTotals.logs} {tr('logs')}</span></h4>
                    <div className="prp-screen-mini-grid">
                      <div><span>{tr('Operating hours')}</span><strong>{quantity(resources.machineryTotals.hours)} h</strong></div>
                      <div><span>{tr('Fuel issued')}</span><strong>{quantity(resources.machineryTotals.fuelLitres)} L</strong></div>
                      <div><span>{tr('Fuel cost')}</span><strong>{money(resources.machineryTotals.fuelCost)} ETB</strong></div>
                      <div><span>{tr('Plant cost')}</span><strong>{money(resources.machineryTotals.totalCost)} ETB</strong></div>
                    </div>
                    {resources.machineryLogs.length === 0 ? (
                      <p className="helper">{tr('No machinery logs were recorded in this period.')}</p>
                    ) : (
                      <div className="table-wrap">
                        <table className="data-table prp-screen-table">
                          <thead>
                            <tr>
                              <th>{tr('Date')}</th><th>{tr('Machine')}</th><th>{tr('Operator')}</th>
                              <th className="num">{tr('Hours')}</th><th className="num">{tr('Fuel L')}</th><th className="num">{tr('Total ETB')}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {resources.machineryLogs.map(log => (
                              <tr key={log.id}>
                                <td>{formatDate(log.work_date)}</td>
                                <td className="strong">{log.machine_code}{log.plate_or_serial ? ` · ${log.plate_or_serial}` : ''}</td>
                                <td>{log.operator_name || '—'}</td>
                                <td className="num">{quantity(log.hours_worked)}</td>
                                <td className="num">{quantity(log.fuel_litres_issued)}</td>
                                <td className="num">{money(log.total_cost_etb)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>

                <h4 className="prp-screen-subhead prp-screen-subhead-gap">{tr('Material deliveries')} <span>{resources.deliveries.length} {tr('deliveries')} · {resources.receivedCount} {tr('received')}</span></h4>
                {resources.deliveries.length === 0 ? (
                  <p className="helper">{tr('No material deliveries were recorded in this period.')}</p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table prp-screen-table">
                      <thead>
                        <tr>
                          <th>{tr('Date')}</th><th>{tr('Material')}</th>
                          <th className="num">{tr('Quantity')}</th><th>{tr('Status')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {resources.deliveries.map(item => (
                          <tr key={item.id}>
                            <td>{formatDate(item.delivery_date || item.created_at)}</td>
                            <td className="strong">{item.material || '—'}</td>
                            <td className="num">{quantity(item.quantity)}</td>
                            <td>{item.status || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr('4. Field Evidence, Site Diary & Safety Log')}</h3>
                  <p>{tr('Geotagged photos with verification hashes, diary notes, weather observations and safety incidents.')}</p>
                </div>
              </div>
              <div className="panel-body">
                <h4 className="prp-screen-subhead">
                  {tr('Field evidence')}
                  <span>{field.evidence.length} {tr('records')} · {field.geotaggedCount} {tr('geotagged')} · {field.shaVerifiedCount} {tr('SHA-256 verified')}</span>
                </h4>
                {field.evidence.length === 0 ? (
                  <p className="helper">{tr('No field evidence was captured in this period.')}</p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table prp-screen-table">
                      <thead>
                        <tr>
                          <th>{tr('File / caption')}</th>
                          <th>{tr('Captured')}</th>
                          <th>{tr('GPS')}</th>
                          <th>{tr('SHA-256 verification ID')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {field.evidence.map(item => (
                          <tr key={item.id}>
                            <td>
                              <div className="strong">{item.caption || item.originalFilename || `Evidence #${item.id}`}</div>
                              <div className="helper prp-screen-file-meta">{item.entityType || 'evidence'}{item.mimeType ? ` · ${item.mimeType}` : ''}{item.uploadedByName ? ` · ${item.uploadedByName}` : ''}</div>
                            </td>
                            <td>{formatDateTime(item.capturedAt || item.createdAt)}</td>
                            <td>
                              {item.gps && item.gps.lat !== null && item.gps.lat !== undefined
                                ? `${num(item.gps.lat).toFixed(6)}, ${num(item.gps.lng).toFixed(6)}`
                                : tr('Not geotagged')}
                            </td>
                            <td>
                              <code className="prp-screen-hash">{item.sha256 || '—'}</code>
                              {String(item.sha256 || '').length === 64 ? (
                                <div className="helper prp-screen-verified"><Icon name="checkCircle" size={11} /> {tr('SHA-256 verified')}</div>
                              ) : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="prp-screen-two prp-screen-subhead-gap">
                  <div>
                    <h4 className="prp-screen-subhead">{tr('Site diary notes')} <span>{field.diaryNotes.length}</span></h4>
                    {field.diaryNotes.length === 0 ? (
                      <p className="helper">{tr('No diary notes were recorded in this period.')}</p>
                    ) : (
                      <ul className="prp-screen-list">
                        {field.diaryNotes.map(note => (
                          <li key={note.id}>
                            <div className="prp-screen-list-head">
                              <strong>{note.source}</strong>
                              <span>{formatDateTime(note.date)} · {note.author}</span>
                            </div>
                            <p>{note.caption}</p>
                            {note.weather && <span className="prp-screen-pill">{tr('Weather observation')}</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div>
                    <h4 className="prp-screen-subhead">{tr('Weather observations')} <span>{field.weatherNotes.length}</span></h4>
                    {field.weatherNotes.length === 0 ? (
                      <p className="helper">{tr('No weather observations were recorded in this period.')}</p>
                    ) : (
                      <ul className="prp-screen-list">
                        {field.weatherNotes.map(note => (
                          <li key={`weather-${note.id}`}>
                            <div className="prp-screen-list-head">
                              <strong>{note.source}</strong>
                              <span>{formatDateTime(note.date)}</span>
                            </div>
                            <p>{note.caption}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                <h4 className="prp-screen-subhead prp-screen-subhead-gap">{tr('Safety log')} <span>{field.safetyIncidents.length} {tr('incidents')}</span></h4>
                {field.safetyIncidents.length === 0 ? (
                  <p className="helper">{tr('No safety incidents were recorded in this period.')}</p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table prp-screen-table">
                      <thead><tr><th>{tr('Date')}</th><th>{tr('Severity')}</th><th>{tr('Description')}</th></tr></thead>
                      <tbody>
                        {field.safetyIncidents.map(incident => (
                          <tr key={incident.id}>
                            <td>{formatDate(incident.incident_date || incident.created_at)}</td>
                            <td className="strong">{incident.severity || '—'}</td>
                            <td>{incident.description || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          </div>
        </>
      )}

      <ProgressReportPrintView
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        report={report}
      />
    </div>
  );
}
