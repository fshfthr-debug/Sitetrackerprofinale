// Shared schedule variance and S-curve calculations for the Schedule & WBS screen and the
// Overview dashboard. All functions are pure so the same rules drive both views.

export const DAY_MS = 86400000;
const pad = value => String(value).padStart(2, '0');

export const isoDay = value => {
  if (!value) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

export const todayIso = (now = new Date()) => isoDay(now);

export const dayNumber = value => {
  const iso = isoDay(value);
  if (!iso) return null;
  const [year, month, day] = iso.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / DAY_MS;
};

export const addDays = (value, days) => {
  const number = dayNumber(value);
  if (number === null) return null;
  return new Date((number + days) * DAY_MS).toISOString().slice(0, 10);
};

const round2 = value => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
const num = value => {
  const parsed = typeSafeNumber(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
function typeSafeNumber(value) {
  return typeof value === 'number' ? value : parseFloat(value);
}

export function taskWeight(task) {
  const explicit = num(task?.durationDays);
  if (explicit > 0) return explicit;
  const start = dayNumber(task?.startDate);
  const finish = dayNumber(task?.finishDate);
  if (start === null || finish === null) return 1;
  return Math.max(1, finish - start + 1);
}

export function plannedFraction(task, onDate) {
  const point = dayNumber(onDate);
  const start = dayNumber(task?.startDate);
  const finish = dayNumber(task?.finishDate);
  if (point === null || start === null || finish === null) return 0;
  if (point < start) return 0;
  if (point >= finish) return 1;
  return Math.max(0, Math.min(1, (point - start) / Math.max(1, finish - start)));
}

export function plannedProgressAt(tasks, onDate) {
  const leaf = (tasks || []).filter(task => !task.isSummary && task.startDate && task.finishDate);
  const totalWeight = leaf.reduce((sum, task) => sum + taskWeight(task), 0);
  if (totalWeight <= 0) return null;
  const planned = leaf.reduce((sum, task) => sum + taskWeight(task) * plannedFraction(task, onDate), 0);
  return round2((planned / totalWeight) * 100);
}

export function actualProgressAt(history, onDate) {
  const target = isoDay(onDate);
  if (!target) return null;
  const rows = (history || [])
    .filter(entry => isoDay(entry.created_at) && isoDay(entry.created_at) <= target)
    .sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
  if (rows.length === 0) return null;
  const latest = rows[rows.length - 1];
  return Math.round((num(latest.progress_percent) + Number.EPSILON) * 100) / 100;
}

export function certifiedSpendAt(certificates, onDate) {
  const target = isoDay(onDate);
  if (!target) return 0;
  return round2((certificates || [])
    .filter(cert => cert.status === 'approved' || cert.status === 'paid')
    .filter(cert => {
      const when = isoDay(cert.periodEnd) || isoDay(cert.approvedAt) || isoDay(cert.createdAt);
      return Boolean(when) && when <= target;
    })
    .reduce((sum, cert) => sum + num(cert.grossAmount), 0));
}

/**
 * One WBS activity's baseline delay state.
 * - Delayed: finish date has passed and completion is below 100%.
 * - At Risk: finish date is today or within the next 7 days and completion is below 100%.
 */
export function getTaskFlag(task, today = todayIso()) {
  if (!task || task.isSummary) {
    return { status: 'none', daysBehind: 0, daysToFinish: null, percentComplete: num(task?.percentComplete), finishDate: isoDay(task?.finishDate) };
  }
  const percentComplete = num(task.percentComplete);
  const finishDate = isoDay(task.finishDate);
  if (!finishDate || percentComplete >= 100) {
    return {
      status: percentComplete >= 100 ? 'complete' : 'none',
      daysBehind: 0,
      daysToFinish: null,
      percentComplete,
      finishDate
    };
  }
  const finish = dayNumber(finishDate);
  const current = dayNumber(today);
  if (finish === null || current === null) {
    return { status: 'none', daysBehind: 0, daysToFinish: null, percentComplete, finishDate };
  }
  if (finish < current) {
    const daysBehind = Math.max(1, Math.round(current - finish));
    return { status: 'delayed', daysBehind, daysToFinish: 0, percentComplete, finishDate };
  }
  const daysToFinish = Math.round(finish - current);
  if (daysToFinish <= 7) {
    return { status: 'at_risk', daysBehind: 0, daysToFinish, percentComplete, finishDate };
  }
  return { status: 'on_track', daysBehind: 0, daysToFinish, percentComplete, finishDate };
}

export function summarizeScheduleVariance(tasks = [], today = todayIso()) {
  const leaf = (tasks || []).filter(task => !task.isSummary);
  const evaluated = leaf.map(task => ({ task, flag: getTaskFlag(task, today) }));
  const delayed = evaluated
    .filter(entry => entry.flag.status === 'delayed')
    .sort((a, b) => b.flag.daysBehind - a.flag.daysBehind || String(a.task.finishDate || '').localeCompare(String(b.task.finishDate || '')) || String(a.task.wbs || '').localeCompare(String(b.task.wbs || '')));
  const atRisk = evaluated
    .filter(entry => entry.flag.status === 'at_risk')
    .sort((a, b) => a.flag.daysToFinish - b.flag.daysToFinish || String(a.task.finishDate || '').localeCompare(String(b.task.finishDate || '')) || String(a.task.wbs || '').localeCompare(String(b.task.wbs || '')));
  const flagged = [...delayed, ...atRisk];

  const scheduled = leaf.filter(task => task.startDate && task.finishDate);
  const totalWeight = scheduled.reduce((sum, task) => sum + taskWeight(task), 0);
  const plannedPct = plannedProgressAt(scheduled, today);
  const actualPct = totalWeight > 0
    ? round2(scheduled.reduce((sum, task) => sum + taskWeight(task) * (Math.max(0, Math.min(100, num(task.percentComplete))) / 100), 0) / totalWeight * 100)
    : null;
  const sv = plannedPct !== null && actualPct !== null ? round2(actualPct - plannedPct) : null;

  return {
    delayed,
    atRisk,
    flagged,
    delayedCount: delayed.length,
    atRiskCount: atRisk.length,
    flaggedCount: flagged.length,
    plannedPct,
    actualPct,
    sv,
    leafCount: leaf.length
  };
}

const shortPointLabel = iso => {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' });
};

function extentDates(planStart, rangeEnd, granularity) {
  const dates = [];
  const push = value => { if (value && !dates.includes(value)) dates.push(value); };
  push(planStart);
  if (granularity === 'monthly') {
    let cursor = planStart;
    let guard = 0;
    while (cursor < rangeEnd && guard < 240) {
      const [year, month] = cursor.split('-').map(Number);
      const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
      const next = monthEnd <= rangeEnd ? monthEnd : rangeEnd;
      push(next);
      if (next >= rangeEnd) break;
      cursor = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
      guard += 1;
    }
  } else {
    for (let cursor = addDays(planStart, 7); cursor && cursor < rangeEnd; cursor = addDays(cursor, 7)) {
      push(cursor);
    }
    push(rangeEnd);
  }
  return dates;
}

/**
 * Cumulative planned vs actual series across the project timeline.
 * Planned lines run across the full plan (and flat after plan finish when the plan is late).
 * Actual progress and certified spend stop at today, because no future actuals exist yet.
 */
export function buildSCurveSeries({ tasks = [], progressHistory = [], certificates = [], budget = 0, granularity = 'weekly', today = todayIso() } = {}) {
  const leaf = (tasks || []).filter(task => !task.isSummary && task.startDate && task.finishDate);
  const starts = leaf.map(task => dayNumber(task.startDate)).filter(value => value !== null);
  const finishes = leaf.map(task => dayNumber(task.finishDate)).filter(value => value !== null);
  const budgetAmount = Math.max(0, num(budget));
  if (starts.length === 0 || finishes.length === 0) {
    return {
      points: [],
      planStart: null,
      planFinish: null,
      rangeEnd: null,
      budget: budgetAmount,
      plannedToday: null,
      latestActualPct: null,
      latestCertifiedSpend: null,
      svToday: null,
      hasProgress: (progressHistory || []).length > 0,
      hasCertificates: (certificates || []).some(cert => cert.status === 'approved' || cert.status === 'paid')
    };
  }

  const planStart = new Date(Math.min(...starts) * DAY_MS).toISOString().slice(0, 10);
  const planFinish = new Date(Math.max(...finishes) * DAY_MS).toISOString().slice(0, 10);
  const current = isoDay(today) || planStart;
  const rangeEnd = current > planFinish ? current : planFinish;
  const monthly = granularity === 'monthly';
  const pointDates = extentDates(planStart, rangeEnd, monthly ? 'monthly' : 'weekly');

  // Add today as an explicit point so actual curves end at the real report date, not at the next
  // future bucket boundary.
  if (current > planStart && current < rangeEnd && !pointDates.includes(current)) pointDates.push(current);
  pointDates.sort((a, b) => (dayNumber(a) || 0) - (dayNumber(b) || 0));

  const todayNumber = dayNumber(current);
  const points = pointDates.map(date => {
    const dateNumber = dayNumber(date);
    const plannedPct = plannedProgressAt(leaf, date);
    const isPast = dateNumber !== null && todayNumber !== null && dateNumber <= todayNumber;
    const actualPct = isPast ? actualProgressAt(progressHistory, date) : null;
    const actualSpend = isPast ? certifiedSpendAt(certificates, date) : null;
    return {
      date,
      label: shortPointLabel(date),
      plannedPct: plannedPct === null ? 0 : plannedPct,
      plannedSpend: round2((budgetAmount * (plannedPct || 0)) / 100),
      actualPct,
      actualSpend
    };
  });

  const latestProgressPoint = [...points].reverse().find(point => point.actualPct !== null && point.actualPct !== undefined);
  const latestCertPoint = [...points].reverse().find(point => point.actualSpend !== null && point.actualSpend !== undefined);
  const plannedToday = plannedProgressAt(leaf, current);
  const latestActualPct = latestProgressPoint ? latestProgressPoint.actualPct : null;
  const svToday = plannedToday !== null && latestActualPct !== null ? round2(latestActualPct - plannedToday) : null;

  return {
    points,
    planStart,
    planFinish,
    rangeEnd,
    budget: budgetAmount,
    plannedToday,
    latestActualPct,
    latestCertifiedSpend: latestCertPoint ? latestCertPoint.actualSpend : (certificates || []).length === 0 ? null : 0,
    svToday,
    hasProgress: points.some(point => point.actualPct !== null && point.actualPct !== undefined),
    hasCertificates: points.some(point => point.actualSpend !== null && point.actualSpend !== undefined)
  };
}
