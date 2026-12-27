export function mergeCapture(server: any, local: any): any {
  const base = server ? { ...server } : {};
  if (!local) return base;
  const pick = (field: string) => {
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