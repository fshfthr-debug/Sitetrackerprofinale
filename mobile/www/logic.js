export function mergeCapture(server, local) {
  const base = server ? { ...server } : {};
  if (!local) return base;
  const pick = (field) => {
    const v = local[field];
    if (v === undefined || v === null) return;
    if (typeof v === 'string' && v.trim() === '') return;
    base[field] = v;
  };
  ['activityId', 'reportingDate', 'percentComplete', 'actualStartDate', 'actualFinishDate',
    'pointId', 'x', 'y', 'z', 'kind', 'notes', 'photo', 'gps'].forEach(pick);
  if (local.data && typeof local.data === 'object') {
    base.data = { ...(base.data || {}), ...local.data };
  }
  if (server && server.notes && local.notes && server.notes !== local.notes) {
    base.notes = server.notes + '\n---\n' + local.notes;
  }
  if (!local.photo && server && server.photo) base.photo = server.photo;
  base.conflict = false;
  delete base.conflictWith;
  return base;
}

export function validateProgress(item) {
  if (!item.activityId) return 'Activity ID is required';
  if (!Number.isFinite(item.percentComplete) || item.percentComplete < 0 || item.percentComplete > 100) return 'Percent complete must be 0-100';
  if (item.actualStartDate && isNaN(Date.parse(item.actualStartDate))) return 'Invalid actual start date';
  if (item.actualFinishDate && isNaN(Date.parse(item.actualFinishDate))) return 'Invalid actual finish date';
  return null;
}

export function validateSurvey(item) {
  if (!item.pointId) return 'Point ID is required';
  if (!Number.isFinite(item.x) || !Number.isFinite(item.y)) return 'X and Y are required';
  if (item.z !== null && !Number.isFinite(item.z)) return 'Z must be a number';
  return null;
}

export function validateCustomForm(form, values) {
  for (const f of form || []) {
    const v = values ? values[f.name] : '';
    const label = f.label || f.name;
    if (f.required) {
      if (v === undefined || v === null || String(v).trim() === '') return label + ' is required';
    }
    if (v === undefined || v === null || String(v).trim() === '') continue;
    const text = String(v).trim();
    if (f.type === 'number') {
      if (!Number.isFinite(Number(text))) return label + ' must be a number';
      const n = Number(text);
      if (f.min !== undefined && f.min !== '' && n < Number(f.min)) return label + ' must be at least ' + f.min;
      if (f.max !== undefined && f.max !== '' && n > Number(f.max)) return label + ' must be at most ' + f.max;
    }
    if (f.type === 'email') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return label + ' must be a valid email';
    }
    if (f.type === 'date') {
      if (isNaN(Date.parse(text))) return label + ' must be a valid date';
    }
    if (f.minLength && text.length < Number(f.minLength)) return label + ' is too short';
    if (f.maxLength && text.length > Number(f.maxLength)) return label + ' is too long';
  }
  return null;
}

export function conflictDiffRows(server, client) {
  const s = server && typeof server === 'object' ? server : {};
  const c = client && typeof client === 'object' ? client : {};
  const skip = new Set(['conflict', 'conflictWith', 'id']);
  const rows = [];
  const keys = [...new Set([...Object.keys(s), ...Object.keys(c)])];
  for (const key of keys) {
    if (skip.has(key)) continue;
    const sv = s[key];
    const cv = c[key];
    const bothObjects = sv && typeof sv === 'object' && !Array.isArray(sv) && cv && typeof cv === 'object' && !Array.isArray(cv);
    if (bothObjects) {
      const subKeys = [...new Set([...Object.keys(sv), ...Object.keys(cv)])];
      for (const sub of subKeys) {
        rows.push({ key: key + '.' + sub, server: sv[sub], client: cv[sub], differ: JSON.stringify(sv[sub]) !== JSON.stringify(cv[sub]) });
      }
    } else {
      rows.push({ key, server: sv, client: cv, differ: JSON.stringify(sv) !== JSON.stringify(cv) });
    }
  }
  return rows;
}

export function buildCustomCapture(form, values) {
  const data = {};
  for (const f of form || []) data[f.name] = values && values[f.name] !== undefined ? values[f.name] : '';
  return { id: 'custom_' + Date.now(), type: 'custom', form: (form || []).map((f) => f.name), data, createdAt: new Date().toISOString() };
}

export function validateAttribute(item, pairs) {
  for (const p of pairs) {
    const idx = p.indexOf('=');
    if (idx <= 0) return 'Use key=value format, one per line';
  }
  if (pairs.length === 0 && !item.notes) return 'Add at least one data pair or notes';
  if (item.x !== null && !Number.isFinite(item.x)) return 'X must be a number';
  if (item.y !== null && !Number.isFinite(item.y)) return 'Y must be a number';
  return null;
}