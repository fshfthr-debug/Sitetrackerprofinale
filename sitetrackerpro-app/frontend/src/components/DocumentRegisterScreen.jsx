import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import axios from 'axios';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';
import './DocumentRegisterScreen.css';

const API_URL = process.env.REACT_APP_API_URL || '';

export const DISCIPLINES = [
  { value: 'architectural', label: 'Architectural', code: 'ARC' },
  { value: 'structural', label: 'Structural', code: 'STR' },
  { value: 'civil_road', label: 'Civil / Road', code: 'CIV' },
  { value: 'mep', label: 'MEP', code: 'MEP' },
  { value: 'contractual', label: 'Contractual', code: 'CON' },
  { value: 'correspondence_rfi', label: 'Correspondence / RFI', code: 'RFI' }
];

export const REVISIONS = ['Rev 0', 'Rev 1', 'Rev 2', 'IFC'];

export const APPROVAL_STATUSES = [
  { value: 'draft', label: 'Draft' },
  { value: 'under_review', label: 'Under Review' },
  { value: 'approved_ifc', label: 'Approved / IFC' },
  { value: 'superseded', label: 'Superseded' }
];

export const CORRESPONDENCE_TYPES = [
  { value: 'rfi', label: 'RFI' },
  { value: 'site_instruction', label: 'Site Instruction' },
  { value: 'variation_notice', label: 'Variation Notice' },
  { value: 'transmittal', label: 'Transmittal' }
];

export const RESPONSE_STATUSES = [
  { value: 'awaiting', label: 'Awaiting Response' },
  { value: 'responded', label: 'Responded' },
  { value: 'closed', label: 'Closed' }
];

const EMPTY_FILTERS = {
  search: '',
  code: '',
  author: '',
  discipline: 'all',
  revision: 'all',
  status: 'all',
  type: 'all',
  response: 'all',
  from: '',
  to: ''
};

const pad = value => String(value).padStart(2, '0');
const isoDate = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const todayIso = () => isoDate(new Date());

const labelFor = (list, value) => {
  const found = list.find(item => item.value === value);
  return found ? tr(found.label) : (value || '—');
};

const formatDate = value => {
  if (!value) return '—';
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

const formatBytes = bytes => {
  const size = Number(bytes) || 0;
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
};

const isHttpLink = value => /^https?:\/\//i.test(String(value || ''));

const nextRevision = (current, used = []) => {
  const usedSet = new Set(used);
  const order = current === 'Rev 0'
    ? ['Rev 1', 'IFC', 'Rev 2']
    : current === 'Rev 1'
      ? ['IFC', 'Rev 2']
      : current === 'IFC'
        ? ['Rev 2']
        : ['IFC', 'Rev 1', 'Rev 0'];
  return order.find(value => !usedSet.has(value))
    || REVISIONS.find(value => !usedSet.has(value))
    || REVISIONS[0];
};

const makeRevisionForm = doc => {
  const used = (doc.revisionHistory || []).map(item => item.revision);
  const revision = nextRevision(doc.revision, used);
  return {
    revision,
    issueDate: todayIso(),
    approvalStatus: revision === 'IFC' ? 'approved_ifc' : 'under_review',
    authorCompany: doc.authorCompany || '',
    description: '',
    externalLink: '',
    file: null
  };
};

export function isOverdue(entry, today = todayIso()) {
  if (!entry || entry.kind !== 'correspondence') return false;
  if (entry.responseStatus !== 'awaiting') return false;
  return Boolean(entry.dueDate) && String(entry.dueDate).slice(0, 10) < today;
}

function daysOverdue(entry, today = todayIso()) {
  if (!isOverdue(entry, today)) return 0;
  const due = new Date(`${String(entry.dueDate).slice(0, 10)}T00:00:00Z`).getTime();
  const now = new Date(`${today}T00:00:00Z`).getTime();
  return Math.max(1, Math.round((now - due) / 86400000));
}

const makeForm = kind => ({
  kind,
  docCode: '',
  title: '',
  discipline: kind === 'correspondence' ? 'correspondence_rfi' : 'architectural',
  revision: 'Rev 0',
  issueDate: todayIso(),
  authorCompany: '',
  approvalStatus: 'draft',
  description: '',
  correspondenceType: 'rfi',
  sender: '',
  recipient: '',
  dueDate: '',
  responseStatus: 'awaiting',
  linkedReference: '',
  externalLink: '',
  file: null
});

const codePlaceholder = discipline => {
  const found = DISCIPLINES.find(item => item.value === discipline);
  const prefix = discipline === 'correspondence_rfi' ? 'RFI' : (found?.code || 'DOC');
  return `e.g. ${prefix}-001`;
};

export default function DocumentRegisterScreen({ token, activeProject, setCurrentScreen }) {
  const projectId = activeProject?.id || '';
  const today = todayIso();

  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [activeTab, setActiveTab] = useState('documents');
  const [filters, setFilters] = useState({ ...EMPTY_FILTERS });
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(() => makeForm('document'));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [downloadingId, setDownloadingId] = useState(null);
  const [linkOptions, setLinkOptions] = useState({ boq: [], wbs: [] });
  const [linkLoading, setLinkLoading] = useState(false);
  const [historyDocId, setHistoryDocId] = useState(null);
  const [revisionForm, setRevisionForm] = useState(() => makeRevisionForm({ revision: 'Rev 0', revisionHistory: [] }));
  const [revisionSaving, setRevisionSaving] = useState(false);
  const [revisionError, setRevisionError] = useState('');

  const authHeaders = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);

  const load = useCallback(async () => {
    if (!projectId || !token) {
      setEntries([]);
      setError('');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await axios.get(`${API_URL}/api/projects/${projectId}/documents`, { headers: authHeaders });
      setEntries(Array.isArray(response.data?.documents) ? response.data.documents : []);
    } catch (err) {
      setEntries([]);
      setError(err.response?.data?.error || tr('The document register could not be read. Check the connection and try again.'));
    } finally {
      setLoading(false);
    }
  }, [projectId, token, authHeaders]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    setNotice('');
    setError('');
    setFormOpen(false);
    setHistoryDocId(null);
    setRevisionError('');
    setFilters({ ...EMPTY_FILTERS });
    setActiveTab('documents');
  }, [projectId]);

  useEffect(() => {
    if (!formOpen) return undefined;
    const onKey = event => {
      if (event.key === 'Escape' && !saving) setFormOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [formOpen, saving]);

  useEffect(() => {
    if (!historyDocId) return undefined;
    const onKey = event => {
      if (event.key === 'Escape' && !revisionSaving) {
        setHistoryDocId(null);
        setRevisionError('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [historyDocId, revisionSaving]);

  // The linked reference is chosen from the project's real BOQ lines and WBS tasks, so a
  // correspondence entry points at a record the rest of the project already uses.
  useEffect(() => {
    if (!formOpen || !projectId || !token) return undefined;
    let cancelled = false;
    setLinkLoading(true);
    Promise.allSettled([
      axios.get(`${API_URL}/api/projects/${projectId}/boq`, { headers: authHeaders }),
      axios.get(`${API_URL}/api/projects/${projectId}/schedule`, { headers: authHeaders })
    ]).then(([boqResult, scheduleResult]) => {
      if (cancelled) return;
      const boqItems = boqResult.status === 'fulfilled' && Array.isArray(boqResult.value.data?.items)
        ? boqResult.value.data.items
            .filter(item => item && item.itemNo && item.status !== 'cancelled')
            .map(item => ({
              value: `BOQ ${item.itemNo}`,
              label: `BOQ ${item.itemNo} — ${item.description || ''}`.trim()
            }))
        : [];
      const wbsTasks = scheduleResult.status === 'fulfilled' && Array.isArray(scheduleResult.value.data?.tasks)
        ? scheduleResult.value.data.tasks
            .filter(task => task && (task.wbs || task.taskId || task.id))
            .map(task => {
              const code = task.wbs || task.taskId || String(task.id);
              return {
                value: `WBS ${code}`,
                label: `WBS ${code} — ${task.name || ''}`.trim()
              };
            })
        : [];
      setLinkOptions({ boq: boqItems, wbs: wbsTasks });
    }).finally(() => {
      if (!cancelled) setLinkLoading(false);
    });
    return () => { cancelled = true; };
  }, [formOpen, projectId, token, authHeaders]);

  const documents = useMemo(() => entries.filter(entry => entry.kind === 'document'), [entries]);
  const correspondence = useMemo(() => entries.filter(entry => entry.kind === 'correspondence'), [entries]);
  const historyDoc = useMemo(() => documents.find(doc => doc.id === historyDocId) || null, [documents, historyDocId]);

  const approvedDocuments = useMemo(
    () => documents.filter(entry => entry.approvalStatus === 'approved_ifc').length,
    [documents]
  );
  const awaitingResponses = useMemo(
    () => correspondence.filter(entry => entry.responseStatus === 'awaiting').length,
    [correspondence]
  );
  const overdueResponses = useMemo(
    () => correspondence.filter(entry => isOverdue(entry, today)).length,
    [correspondence, today]
  );
  const attachedFiles = useMemo(
    () => entries.filter(entry => entry.hasAttachment).length,
    [entries]
  );

  const filteredDocuments = useMemo(() => {
    const search = filters.search.trim().toLowerCase();
    const code = filters.code.trim().toLowerCase();
    const author = filters.author.trim().toLowerCase();
    return documents.filter(doc => {
      const history = doc.revisionHistory || [];
      const historyText = history.map(item => `${item.revision || ''} ${item.description || ''}`).join(' ');
      if (search && !`${doc.title || ''} ${doc.description || ''} ${doc.revision || ''} ${historyText}`.toLowerCase().includes(search)) return false;
      if (code && !String(doc.docCode || '').toLowerCase().includes(code)) return false;
      if (author && !String(doc.authorCompany || '').toLowerCase().includes(author)) return false;
      if (filters.discipline !== 'all' && doc.discipline !== filters.discipline) return false;
      if (filters.revision !== 'all' && doc.revision !== filters.revision && !history.some(item => item.revision === filters.revision)) return false;
      if (filters.status !== 'all' && doc.approvalStatus !== filters.status) return false;
      const issued = String(doc.issueDate || '').slice(0, 10);
      if (filters.from && (!issued || issued < filters.from)) return false;
      if (filters.to && (!issued || issued > filters.to)) return false;
      return true;
    });
  }, [documents, filters]);

  const filteredCorrespondence = useMemo(() => {
    const search = filters.search.trim().toLowerCase();
    return correspondence.filter(entry => {
      if (search && !`${entry.docCode || ''} ${entry.title || ''} ${entry.sender || ''} ${entry.recipient || ''} ${entry.description || ''} ${entry.linkedReference || ''}`.toLowerCase().includes(search)) return false;
      if (filters.discipline !== 'all' && entry.discipline !== filters.discipline) return false;
      if (filters.type !== 'all' && entry.correspondenceType !== filters.type) return false;
      if (filters.response === 'overdue') {
        if (!isOverdue(entry, today)) return false;
      } else if (filters.response !== 'all' && entry.responseStatus !== filters.response) {
        return false;
      }
      const due = String(entry.dueDate || '').slice(0, 10);
      if (filters.from && (!due || due < filters.from)) return false;
      if (filters.to && (!due || due > filters.to)) return false;
      return true;
    });
  }, [correspondence, filters, today]);

  const activeFilterCount = useMemo(() => {
    if (activeTab === 'documents') {
      return ['search', 'code', 'author', 'from', 'to'].filter(key => filters[key]).length
        + ['discipline', 'revision', 'status'].filter(key => filters[key] !== 'all').length;
    }
    return ['search', 'from', 'to'].filter(key => filters[key]).length
      + ['discipline', 'type', 'response'].filter(key => filters[key] !== 'all').length;
  }, [activeTab, filters]);

  const setFilter = (key, value) => setFilters(prev => ({ ...prev, [key]: value }));
  const clearFilters = () => setFilters({ ...EMPTY_FILTERS });

  const switchTab = tab => {
    setActiveTab(tab);
    setFilters({ ...EMPTY_FILTERS });
  };

  const openForm = kind => {
    setForm(makeForm(kind));
    setFormError('');
    setNotice('');
    setFormOpen(true);
  };

  const updateField = (key, value) => setForm(prev => ({ ...prev, [key]: value }));

  const submitForm = async event => {
    event.preventDefault();
    if (saving || !projectId) return;
    setFormError('');

    if (!form.docCode.trim()) {
      setFormError(form.kind === 'correspondence' ? tr('Enter a reference number.') : tr('Enter a document code.'));
      return;
    }
    if (!form.title.trim()) {
      setFormError(tr('Enter a title or subject.'));
      return;
    }
    if (form.kind === 'correspondence' && (!form.sender.trim() || !form.recipient.trim())) {
      setFormError(tr('Enter both the sender and the recipient.'));
      return;
    }

    const payload = new FormData();
    payload.append('kind', form.kind);
    payload.append('docCode', form.docCode.trim());
    payload.append('title', form.title.trim());
    payload.append('discipline', form.discipline);
    payload.append('issueDate', form.issueDate || todayIso());
    payload.append('description', form.description.trim());
    payload.append('externalLink', form.externalLink.trim());

    if (form.kind === 'document') {
      payload.append('revision', form.revision);
      payload.append('authorCompany', form.authorCompany.trim());
      payload.append('approvalStatus', form.approvalStatus);
    } else {
      payload.append('correspondenceType', form.correspondenceType);
      payload.append('sender', form.sender.trim());
      payload.append('recipient', form.recipient.trim());
      payload.append('dueDate', form.dueDate || '');
      payload.append('responseStatus', form.responseStatus);
      payload.append('linkedReference', form.linkedReference.trim());
    }
    if (form.file) payload.append('file', form.file);

    setSaving(true);
    try {
      const response = await axios.post(`${API_URL}/api/projects/${projectId}/documents`, payload, {
        headers: authHeaders
      });
      const created = response.data?.document;
      if (created) setEntries(prev => [created, ...prev]);
      setActiveTab(form.kind === 'correspondence' ? 'correspondence' : 'documents');
      setFilters({ ...EMPTY_FILTERS });
      setFormOpen(false);
      setNotice(form.kind === 'correspondence' ? tr('Correspondence logged.') : tr('Document logged.'));
    } catch (err) {
      setFormError(err.response?.data?.error || tr('The register entry could not be saved. Try again.'));
    } finally {
      setSaving(false);
    }
  };

  const updateStatus = async (entry, patch) => {
    if (!projectId || busyId) return;
    setBusyId(entry.id);
    setError('');
    setNotice('');
    try {
      const response = await axios.patch(`${API_URL}/api/projects/${projectId}/documents/${entry.id}`, patch, {
        headers: authHeaders
      });
      const updated = response.data?.document;
      if (updated) setEntries(prev => prev.map(item => (item.id === updated.id ? updated : item)));
      setNotice(tr('Status updated.'));
    } catch (err) {
      setError(err.response?.data?.error || tr('The status could not be updated.'));
    } finally {
      setBusyId(null);
    }
  };

  const deleteEntry = async entry => {
    if (!projectId || busyId) return;
    const prompt = `${tr('Remove')} ${entry.docCode} ${tr('from the register? This also removes its attachment.')}`;
    if (typeof window !== 'undefined' && !window.confirm(prompt)) return;
    setBusyId(entry.id);
    setError('');
    setNotice('');
    try {
      await axios.delete(`${API_URL}/api/projects/${projectId}/documents/${entry.id}`, { headers: authHeaders });
      setEntries(prev => prev.filter(item => item.id !== entry.id));
      setNotice(`${entry.docCode} ${tr('removed from the register.')}`);
    } catch (err) {
      setError(err.response?.data?.error || tr('The register entry could not be removed.'));
    } finally {
      setBusyId(null);
    }
  };

  const downloadAttachment = async entry => {
    if (!projectId || !entry.hasAttachment || downloadingId) return;
    setDownloadingId(entry.id);
    setError('');
    try {
      const response = await axios.get(`${API_URL}/api/projects/${projectId}/documents/${entry.id}/file`, {
        headers: authHeaders,
        responseType: 'blob'
      });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = entry.fileName || `${entry.docCode || 'attachment'}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err.response?.data?.error || tr('The attachment could not be downloaded.'));
    } finally {
      setDownloadingId(null);
    }
  };

  const openHistory = doc => {
    setHistoryDocId(doc.id);
    setRevisionForm(makeRevisionForm(doc));
    setRevisionError('');
    setNotice('');
    setError('');
  };

  const closeHistory = () => {
    if (revisionSaving) return;
    setHistoryDocId(null);
    setRevisionError('');
  };

  const updateRevisionField = (key, value) => setRevisionForm(prev => {
    const next = { ...prev, [key]: value };
    if (key === 'revision') {
      if (value === 'IFC') next.approvalStatus = 'approved_ifc';
      else if (prev.approvalStatus === 'approved_ifc') next.approvalStatus = 'under_review';
    }
    return next;
  });

  const submitRevision = async event => {
    event.preventDefault();
    if (revisionSaving || !historyDoc || !projectId) return;
    setRevisionError('');
    if (!revisionForm.revision) {
      setRevisionError(tr('Choose a revision.'));
      return;
    }

    const payload = new FormData();
    payload.append('revision', revisionForm.revision);
    payload.append('issueDate', revisionForm.issueDate || todayIso());
    payload.append('approvalStatus', revisionForm.approvalStatus);
    payload.append('authorCompany', revisionForm.authorCompany.trim());
    payload.append('description', revisionForm.description.trim());
    payload.append('externalLink', revisionForm.externalLink.trim());
    if (revisionForm.file) payload.append('file', revisionForm.file);

    setRevisionSaving(true);
    try {
      const response = await axios.post(
        `${API_URL}/api/projects/${projectId}/documents/${historyDoc.id}/revisions`,
        payload,
        { headers: authHeaders }
      );
      const updated = response.data?.document;
      if (updated) {
        setEntries(prev => prev.map(item => (item.id === updated.id ? updated : item)));
        setRevisionForm(makeRevisionForm(updated));
        setNotice(`${tr('Revision')} ${updated.revision} ${tr('added to')} ${updated.docCode}.`);
      }
    } catch (err) {
      setRevisionError(err.response?.data?.error || tr('The revision could not be saved. Try again.'));
    } finally {
      setRevisionSaving(false);
    }
  };

  const downloadRevisionAttachment = async (doc, revision) => {
    if (!projectId || !revision.hasAttachment || downloadingId) return;
    const key = `rev-${revision.id}`;
    setDownloadingId(key);
    setError('');
    try {
      const response = await axios.get(
        `${API_URL}/api/projects/${projectId}/documents/${doc.id}/revisions/${revision.id}/file`,
        { headers: authHeaders, responseType: 'blob' }
      );
      const url = URL.createObjectURL(response.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = revision.fileName || `${doc.docCode || 'attachment'}-${revision.revision}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err.response?.data?.error || tr('The revision attachment could not be downloaded.'));
    } finally {
      setDownloadingId(null);
    }
  };

  if (!activeProject) {
    return (
      <div className="page doc-reg-page">
        <div className="page-head">
          <div className="page-head-copy">
            <div className="eyebrow">{tr('Delivery / document control')}</div>
            <h1 className="page-title">{tr('Document & Correspondence Register')}</h1>
            <p className="page-sub">{tr('Control drawings, contract documents, RFIs and site correspondence for the active project.')}</p>
          </div>
        </div>
        <div className="panel">
          <div className="empty bg-contour-pattern" style={{ minHeight: 180 }}>
            <div className="empty-icon"><Icon name="file" /></div>
            <h4>{tr('Choose a project first')}</h4>
            <p>{tr('The register is kept per project. Select a project, then log its controlled documents and correspondence.')}</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setCurrentScreen?.('projects')}>
              <Icon name="projects" size={13} /> {tr('Open projects')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isDocumentsTab = activeTab === 'documents';
  const visibleCount = isDocumentsTab ? filteredDocuments.length : filteredCorrespondence.length;
  const totalCount = isDocumentsTab ? documents.length : correspondence.length;
  const historyEntries = historyDoc ? (historyDoc.revisionHistory || []) : [];

  return (
    <div className="page doc-reg-page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Delivery / document control')}</div>
          <h1 className="page-title">{tr('Document & Correspondence Register')}</h1>
          <p className="page-sub">
            {tr('Control drawings, contract documents, RFIs and site correspondence for')} <strong>{activeProject.name}</strong>
            {activeProject.location ? ` · ${activeProject.location}` : ''}
          </p>
        </div>
        <div className="page-actions doc-head-actions">
          <button type="button" className="btn btn-sm" onClick={load} disabled={loading}>
            <Icon name="refresh" size={13} /> {tr('Refresh')}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => openForm(isDocumentsTab ? 'document' : 'correspondence')}>
            <Icon name="plus" size={13} /> {isDocumentsTab ? tr('Log document') : tr('Log correspondence')}
          </button>
        </div>
      </div>

      {notice && (
        <div className="doc-banner is-success" role="status">
          <Icon name="checkCircle" size={15} />
          <span>{notice}</span>
          <button type="button" className="doc-banner-close" onClick={() => setNotice('')} aria-label={tr('Dismiss')}>
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {error && (
        <div className="doc-banner is-danger" role="alert">
          <Icon name="alert" size={15} />
          <span>{error}</span>
          <button type="button" className="doc-banner-close" onClick={() => setError('')} aria-label={tr('Dismiss')}>
            <Icon name="x" size={12} />
          </button>
        </div>
      )}

      <div className="doc-kpi-grid">
        <div className="kpi">
          <div className="kpi-label"><Icon name="file" size={13} /> {tr('Controlled documents')}</div>
          <div className="kpi-value">{documents.length}</div>
          <div className="kpi-meta">{tr('Drawings, contracts and specifications')}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><Icon name="checkCircle" size={13} /> {tr('Approved / IFC')}</div>
          <div className="kpi-value">{approvedDocuments}</div>
          <div className="kpi-meta">{tr('Current approved issue')}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><Icon name="route" size={13} /> {tr('Awaiting response')}</div>
          <div className="kpi-value">{awaitingResponses}</div>
          <div className="kpi-meta">{tr('RFIs, instructions, notices and transmittals')}</div>
        </div>
        <div className={`kpi${overdueResponses > 0 ? ' is-alert' : ''}`}>
          <div className="kpi-label"><Icon name="clock" size={13} /> {tr('Overdue responses')}</div>
          <div className="kpi-value">{overdueResponses}</div>
          <div className="kpi-meta">{attachedFiles} {tr('entries with file attachments')}</div>
        </div>
      </div>

      <div className="doc-tabs" role="tablist" aria-label={tr('Document register sections')}>
        <button
          type="button"
          role="tab"
          aria-selected={isDocumentsTab}
          className={`doc-tab${isDocumentsTab ? ' is-active' : ''}`}
          onClick={() => switchTab('documents')}
        >
          <Icon name="file" size={14} /> {tr('Controlled Documents')}
          <span className="doc-tab-count">{documents.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!isDocumentsTab}
          className={`doc-tab${!isDocumentsTab ? ' is-active' : ''}`}
          onClick={() => switchTab('correspondence')}
        >
          <Icon name="route" size={14} /> {tr('Correspondence & RFI')}
          <span className="doc-tab-count">{correspondence.length}</span>
          {overdueResponses > 0 && <span className="doc-tab-alert">{overdueResponses} {tr('overdue')}</span>}
        </button>
      </div>

      <section className="panel doc-register-panel">
        <div className="doc-toolbar">
          <div className="doc-filter-grid">
            <label className="doc-filter-field doc-filter-search">
              <span>{isDocumentsTab ? tr('Search title / notes') : tr('Search subject / reference')}</span>
              <input
                className="input"
                type="search"
                value={filters.search}
                onChange={event => setFilter('search', event.target.value)}
                placeholder={isDocumentsTab ? tr('Title, notes or revision') : tr('Reference, subject or person')}
              />
            </label>

            {isDocumentsTab && (
              <>
                <label className="doc-filter-field">
                  <span>{tr('Document code')}</span>
                  <input
                    className="input"
                    type="text"
                    value={filters.code}
                    onChange={event => setFilter('code', event.target.value)}
                    placeholder={tr('e.g. ARC-001')}
                  />
                </label>
                <label className="doc-filter-field">
                  <span>{tr('Author / company')}</span>
                  <input
                    className="input"
                    type="text"
                    value={filters.author}
                    onChange={event => setFilter('author', event.target.value)}
                    placeholder={tr('Consultant, contractor…')}
                  />
                </label>
              </>
            )}

            <label className="doc-filter-field">
              <span>{tr('Discipline')}</span>
              <select className="input" value={filters.discipline} onChange={event => setFilter('discipline', event.target.value)}>
                <option value="all">{tr('All disciplines')}</option>
                {DISCIPLINES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
              </select>
            </label>

            {isDocumentsTab ? (
              <>
                <label className="doc-filter-field">
                  <span>{tr('Revision')}</span>
                  <select className="input" value={filters.revision} onChange={event => setFilter('revision', event.target.value)}>
                    <option value="all">{tr('All revisions')}</option>
                    {REVISIONS.map(value => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
                <label className="doc-filter-field">
                  <span>{tr('Approval status')}</span>
                  <select className="input" value={filters.status} onChange={event => setFilter('status', event.target.value)}>
                    <option value="all">{tr('All statuses')}</option>
                    {APPROVAL_STATUSES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
                  </select>
                </label>
              </>
            ) : (
              <>
                <label className="doc-filter-field">
                  <span>{tr('Type')}</span>
                  <select className="input" value={filters.type} onChange={event => setFilter('type', event.target.value)}>
                    <option value="all">{tr('All correspondence types')}</option>
                    {CORRESPONDENCE_TYPES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
                  </select>
                </label>
                <label className="doc-filter-field">
                  <span>{tr('Response status')}</span>
                  <select className="input" value={filters.response} onChange={event => setFilter('response', event.target.value)}>
                    <option value="all">{tr('All response statuses')}</option>
                    {RESPONSE_STATUSES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
                    <option value="overdue">{tr('Overdue')}</option>
                  </select>
                </label>
              </>
            )}

            <label className="doc-filter-field">
              <span>{isDocumentsTab ? tr('Issued from') : tr('Due from')}</span>
              <input className="input" type="date" value={filters.from} onChange={event => setFilter('from', event.target.value)} />
            </label>
            <label className="doc-filter-field">
              <span>{isDocumentsTab ? tr('Issued to') : tr('Due to')}</span>
              <input className="input" type="date" value={filters.to} onChange={event => setFilter('to', event.target.value)} />
            </label>
          </div>

          <div className="doc-toolbar-foot">
            <span className="doc-result-count">
              {tr('Showing')} <strong>{visibleCount}</strong> {tr('of')} <strong>{totalCount}</strong> {isDocumentsTab ? tr('controlled documents') : tr('correspondence entries')}
              {activeFilterCount > 0 ? ` · ${activeFilterCount} ${tr(activeFilterCount === 1 ? 'filter' : 'filters')} ${tr('active')}` : ''}
            </span>
            {activeFilterCount > 0 && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>
                <Icon name="x" size={12} /> {tr('Clear filters')}
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <div className="empty bg-contour-pattern doc-loading" style={{ minHeight: 180 }}>
            <div className="empty-icon"><Icon name="clock" /></div>
            <h4>{tr('Reading the register…')}</h4>
            <p>{tr('Loading controlled documents and site correspondence for this project.')}</p>
          </div>
        ) : visibleCount === 0 ? (
          <div className="empty bg-contour-pattern doc-loading" style={{ minHeight: 190 }}>
            <div className="empty-icon"><Icon name={isDocumentsTab ? 'file' : 'route'} /></div>
            <h4>{totalCount === 0
              ? (isDocumentsTab ? tr('No controlled documents yet') : tr('No site correspondence yet'))
              : tr('No entries match these filters')}</h4>
            <p>{totalCount === 0
              ? (isDocumentsTab
                ? tr('Log drawings, contract documents and specifications with their revision, issue date and approval status.')
                : tr('Log RFIs, site instructions, variation notices and transmittals with sender, recipient and due date.'))
              : tr('Change or clear the filters to see more entries.')}</p>
            {totalCount === 0 ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => openForm(isDocumentsTab ? 'document' : 'correspondence')}>
                <Icon name="plus" size={13} /> {isDocumentsTab ? tr('Log document') : tr('Log correspondence')}
              </button>
            ) : (
              <button type="button" className="btn btn-sm" onClick={clearFilters}>{tr('Clear filters')}</button>
            )}
          </div>
        ) : isDocumentsTab ? (
          <div className="table-wrap">
            <table className="data-table doc-table doc-table-documents">
              <thead>
                <tr>
                  <th>{tr('Document code')}</th>
                  <th>{tr('Title')}</th>
                  <th>{tr('Discipline')}</th>
                  <th>{tr('Revision')}</th>
                  <th>{tr('Issue date')}</th>
                  <th>{tr('Author / company')}</th>
                  <th>{tr('Approval status')}</th>
                  <th>{tr('Attachment')}</th>
                  <th aria-label={tr('Actions')} />
                </tr>
              </thead>
              <tbody>
                {filteredDocuments.map(doc => (
                  <tr key={doc.id} className={`doc-row is-${doc.approvalStatus}`}>
                    <td data-label={tr('Document code')}><span className="doc-code">{doc.docCode}</span></td>
                    <td data-label={tr('Title')}>
                      <div className="doc-title-cell">
                        <strong>{doc.title}</strong>
                        {doc.description && <span>{doc.description}</span>}
                      </div>
                    </td>
                    <td data-label={tr('Discipline')}><span className="doc-discipline">{labelFor(DISCIPLINES, doc.discipline)}</span></td>
                    <td data-label={tr('Revision')}>
                      <div className="doc-revision-cell">
                        <span className={`doc-revision${doc.revision === 'IFC' ? ' is-ifc' : ''}`}>{doc.revision || '—'}</span>
                        {(doc.revisionHistory || []).length > 0 && (
                          <div className="doc-revision-track" aria-label={`${tr('Revision history')} ${doc.docCode}`}>
                            {(doc.revisionHistory || []).map((rev, index) => (
                              <React.Fragment key={rev.id}>
                                {index > 0 && <span className="doc-revision-arrow" aria-hidden="true">→</span>}
                                <button
                                  type="button"
                                  className={`doc-rev-chip${rev.revision === 'IFC' ? ' is-ifc' : ''}${rev.revision === doc.revision ? ' is-current' : ''}`}
                                  onClick={() => openHistory(doc)}
                                  title={`${rev.revision} · ${formatDate(rev.issueDate)} · ${labelFor(APPROVAL_STATUSES, rev.approvalStatus)}`}
                                >
                                  {rev.revision}
                                </button>
                              </React.Fragment>
                            ))}
                          </div>
                        )}
                        <button
                          type="button"
                          className="doc-history-btn"
                          onClick={() => openHistory(doc)}
                          aria-label={`${tr('Revision history')} ${doc.docCode}`}
                        >
                          <Icon name="clock" size={11} /> {tr('History')}{(doc.revisionHistory || []).length ? ` (${doc.revisionHistory.length})` : ''}
                        </button>
                      </div>
                    </td>
                    <td data-label={tr('Issue date')}>{formatDate(doc.issueDate)}</td>
                    <td data-label={tr('Author / company')}><span className="doc-muted">{doc.authorCompany || '—'}</span></td>
                    <td data-label={tr('Approval status')}>
                      <select
                        className={`doc-status-select is-${doc.approvalStatus}`}
                        value={doc.approvalStatus}
                        disabled={busyId === doc.id}
                        onChange={event => updateStatus(doc, { approvalStatus: event.target.value })}
                        aria-label={`${tr('Approval status')} ${doc.docCode}`}
                      >
                        {APPROVAL_STATUSES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
                      </select>
                    </td>
                    <td data-label={tr('Attachment')}>
                      {doc.hasAttachment || isHttpLink(doc.externalLink) ? (
                        <div className="doc-attachments">
                          {doc.hasAttachment && (
                            <button
                              type="button"
                              className="doc-file-btn"
                              onClick={() => downloadAttachment(doc)}
                              disabled={downloadingId === doc.id}
                              title={`${doc.fileName}${doc.fileSize ? ` · ${formatBytes(doc.fileSize)}` : ''}`}
                            >
                              <Icon name="download" size={12} />
                              <span>{doc.fileName}</span>
                            </button>
                          )}
                          {isHttpLink(doc.externalLink) && (
                            <a
                              className="doc-file-btn doc-link-btn"
                              href={doc.externalLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={doc.externalLink}
                            >
                              <Icon name="globe" size={12} />
                              <span>{tr('Open link')}</span>
                            </a>
                          )}
                        </div>
                      ) : (
                        <span className="doc-muted">{tr('None')}</span>
                      )}
                    </td>
                    <td data-label={tr('Actions')} className="doc-actions-cell">
                      <button
                        type="button"
                        className="doc-icon-btn is-danger"
                        onClick={() => deleteEntry(doc)}
                        disabled={busyId === doc.id}
                        aria-label={`${tr('Remove')} ${doc.docCode}`}
                        title={tr('Remove')}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table doc-table doc-table-correspondence">
              <thead>
                <tr>
                  <th>{tr('Reference')}</th>
                  <th>{tr('Subject')}</th>
                  <th>{tr('Sender / recipient')}</th>
                  <th>{tr('Issue / due date')}</th>
                  <th>{tr('Linked BOQ / WBS')}</th>
                  <th>{tr('Response status')}</th>
                  <th>{tr('Attachment')}</th>
                  <th aria-label={tr('Actions')} />
                </tr>
              </thead>
              <tbody>
                {filteredCorrespondence.map(entry => {
                  const overdue = isOverdue(entry, today);
                  return (
                    <tr key={entry.id} className={`doc-row is-${entry.responseStatus}${overdue ? ' is-overdue' : ''}`}>
                      <td data-label={tr('Reference')}>
                        <div className="doc-ref-cell">
                          <span className="doc-code">{entry.docCode}</span>
                          <span className={`doc-type-badge is-${entry.correspondenceType}`}>
                            {labelFor(CORRESPONDENCE_TYPES, entry.correspondenceType)}
                          </span>
                          <span className="doc-ref-discipline">{labelFor(DISCIPLINES, entry.discipline)}</span>
                        </div>
                      </td>
                      <td data-label={tr('Subject')}>
                        <div className="doc-title-cell">
                          <strong>{entry.title}</strong>
                          {entry.description && <span>{entry.description}</span>}
                        </div>
                      </td>
                      <td data-label={tr('Sender / recipient')}>
                        <div className="doc-party-cell">
                          <span><small>{tr('From')}</small> {entry.sender || '—'}</span>
                          <span><small>{tr('To')}</small> {entry.recipient || '—'}</span>
                        </div>
                      </td>
                      <td data-label={tr('Issue / due date')}>
                        <div className="doc-date-cell">
                          <span className="doc-date-main">{entry.dueDate ? formatDate(entry.dueDate) : '—'}</span>
                          {overdue ? (
                            <span className="doc-overdue">
                              {tr('Overdue')} · {daysOverdue(entry, today)} {tr(daysOverdue(entry, today) === 1 ? 'day' : 'days')}
                            </span>
                          ) : (
                            <span className="doc-date-sub">{tr('Issued')} {formatDate(entry.issueDate)}</span>
                          )}
                        </div>
                      </td>
                      <td data-label={tr('Linked BOQ / WBS')}>
                        {entry.linkedReference
                          ? <span className="doc-linked">{entry.linkedReference}</span>
                          : <span className="doc-muted">—</span>}
                      </td>
                      <td data-label={tr('Response status')}>
                        <select
                          className={`doc-status-select is-response-${entry.responseStatus}${overdue ? ' is-overdue' : ''}`}
                          value={entry.responseStatus}
                          disabled={busyId === entry.id}
                          onChange={event => updateStatus(entry, { responseStatus: event.target.value })}
                          aria-label={`${tr('Response status')} ${entry.docCode}`}
                        >
                          {RESPONSE_STATUSES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
                        </select>
                      </td>
                      <td data-label={tr('Attachment')}>
                        {entry.hasAttachment || isHttpLink(entry.externalLink) ? (
                          <div className="doc-attachments">
                            {entry.hasAttachment && (
                              <button
                                type="button"
                                className="doc-file-btn"
                                onClick={() => downloadAttachment(entry)}
                                disabled={downloadingId === entry.id}
                                title={`${entry.fileName}${entry.fileSize ? ` · ${formatBytes(entry.fileSize)}` : ''}`}
                              >
                                <Icon name="download" size={12} />
                                <span>{entry.fileName}</span>
                              </button>
                            )}
                            {isHttpLink(entry.externalLink) && (
                              <a
                                className="doc-file-btn doc-link-btn"
                                href={entry.externalLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={entry.externalLink}
                              >
                                <Icon name="globe" size={12} />
                                <span>{tr('Open link')}</span>
                              </a>
                            )}
                          </div>
                        ) : (
                          <span className="doc-muted">{tr('None')}</span>
                        )}
                      </td>
                      <td data-label={tr('Actions')} className="doc-actions-cell">
                        <button
                          type="button"
                          className="doc-icon-btn is-danger"
                          onClick={() => deleteEntry(entry)}
                          disabled={busyId === entry.id}
                          aria-label={`${tr('Remove')} ${entry.docCode}`}
                          title={tr('Remove')}
                        >
                          <Icon name="trash" size={13} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {formOpen && (
        <div
          className="overlay doc-modal-overlay"
          onMouseDown={event => { if (event.target === event.currentTarget && !saving) setFormOpen(false); }}
        >
          <div className="doc-modal" role="dialog" aria-modal="true" aria-labelledby="doc-modal-title">
            <div className="doc-modal-head">
              <div>
                <div className="eyebrow">{form.kind === 'correspondence' ? tr('Site correspondence & RFI log') : tr('Controlled document register')}</div>
                <h3 id="doc-modal-title">{form.kind === 'correspondence' ? tr('Log correspondence') : tr('Log controlled document')}</h3>
              </div>
              <button type="button" className="doc-icon-btn" onClick={() => setFormOpen(false)} disabled={saving} aria-label={tr('Close')}>
                <Icon name="x" size={15} />
              </button>
            </div>

            <form className="doc-modal-form" onSubmit={submitForm}>
              <div className="doc-form-grid">
                <label className="field">
                  <span>{form.kind === 'correspondence' ? tr('Reference number') : tr('Document code')}</span>
                  <input
                    className="input"
                    type="text"
                    value={form.docCode}
                    onChange={event => updateField('docCode', event.target.value)}
                    placeholder={form.kind === 'correspondence'
                      ? (form.correspondenceType === 'rfi' ? 'e.g. RFI-014' : 'e.g. SI-007, VN-003, TR-021')
                      : codePlaceholder(form.discipline)}
                    required
                  />
                </label>

                <label className="field doc-field-wide">
                  <span>{tr('Title / subject')}</span>
                  <input
                    className="input"
                    type="text"
                    value={form.title}
                    onChange={event => updateField('title', event.target.value)}
                    placeholder={form.kind === 'correspondence' ? tr('Subject of the RFI or instruction') : tr('Drawing or document title')}
                    required
                  />
                </label>

                {form.kind === 'document' ? (
                  <>
                    <label className="field">
                      <span>{tr('Discipline')}</span>
                      <select className="input" value={form.discipline} onChange={event => updateField('discipline', event.target.value)}>
                        {DISCIPLINES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span>{tr('Revision')}</span>
                      <select className="input" value={form.revision} onChange={event => updateField('revision', event.target.value)}>
                        {REVISIONS.map(value => <option key={value} value={value}>{value}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span>{tr('Issue date')}</span>
                      <input
                        className="input"
                        type="date"
                        value={form.issueDate}
                        onChange={event => updateField('issueDate', event.target.value)}
                        required
                      />
                    </label>
                    <label className="field">
                      <span>{tr('Author / company')}</span>
                      <input
                        className="input"
                        type="text"
                        value={form.authorCompany}
                        onChange={event => updateField('authorCompany', event.target.value)}
                        placeholder={tr('e.g. Mesfin Engineering PLC')}
                      />
                    </label>
                    <label className="field">
                      <span>{tr('Approval status')}</span>
                      <select className="input" value={form.approvalStatus} onChange={event => updateField('approvalStatus', event.target.value)}>
                        {APPROVAL_STATUSES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
                      </select>
                    </label>
                  </>
                ) : (
                  <>
                    <label className="field">
                      <span>{tr('Correspondence type')}</span>
                      <select
                        className="input"
                        value={form.correspondenceType}
                        onChange={event => updateField('correspondenceType', event.target.value)}
                      >
                        {CORRESPONDENCE_TYPES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span>{tr('Discipline')}</span>
                      <select className="input" value={form.discipline} onChange={event => updateField('discipline', event.target.value)}>
                        {DISCIPLINES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span>{tr('Sender')}</span>
                      <input
                        className="input"
                        type="text"
                        value={form.sender}
                        onChange={event => updateField('sender', event.target.value)}
                        placeholder={tr('Company or person sending')}
                        required
                      />
                    </label>
                    <label className="field">
                      <span>{tr('Recipient')}</span>
                      <input
                        className="input"
                        type="text"
                        value={form.recipient}
                        onChange={event => updateField('recipient', event.target.value)}
                        placeholder={tr('Consultant, contractor or client')}
                        required
                      />
                    </label>
                    <label className="field">
                      <span>{tr('Issue date')}</span>
                      <input
                        className="input"
                        type="date"
                        value={form.issueDate}
                        onChange={event => updateField('issueDate', event.target.value)}
                        required
                      />
                    </label>
                    <label className="field">
                      <span>{tr('Due date')}</span>
                      <input
                        className="input"
                        type="date"
                        value={form.dueDate}
                        onChange={event => updateField('dueDate', event.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>{tr('Response status')}</span>
                      <select className="input" value={form.responseStatus} onChange={event => updateField('responseStatus', event.target.value)}>
                        {RESPONSE_STATUSES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span>{tr('Linked BOQ / WBS reference')}</span>
                      <select
                        className="input"
                        value={form.linkedReference}
                        onChange={event => updateField('linkedReference', event.target.value)}
                        disabled={linkLoading}
                      >
                        <option value="">{linkLoading ? tr('Loading BOQ and WBS…') : tr('No link')}</option>
                        {form.linkedReference
                          && !linkOptions.boq.some(option => option.value === form.linkedReference)
                          && !linkOptions.wbs.some(option => option.value === form.linkedReference) && (
                          <option value={form.linkedReference}>{form.linkedReference}</option>
                        )}
                        {linkOptions.boq.length > 0 && (
                          <optgroup label={tr('BOQ items')}>
                            {linkOptions.boq.map((option, index) => (
                              <option key={`boq-${option.value}-${index}`} value={option.value}>{option.label}</option>
                            ))}
                          </optgroup>
                        )}
                        {linkOptions.wbs.length > 0 && (
                          <optgroup label={tr('WBS tasks')}>
                            {linkOptions.wbs.map((option, index) => (
                              <option key={`wbs-${option.value}-${index}`} value={option.value}>{option.label}</option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                      {!linkLoading && linkOptions.boq.length === 0 && linkOptions.wbs.length === 0 && (
                        <small className="doc-link-hint">{tr('This project has no BOQ items or WBS tasks yet.')}</small>
                      )}
                    </label>
                  </>
                )}

                <label className="field doc-field-wide">
                  <span>{tr('Notes')}</span>
                  <textarea
                    className="input doc-textarea"
                    rows={3}
                    value={form.description}
                    onChange={event => updateField('description', event.target.value)}
                    placeholder={tr('Purpose, scope or response details')}
                  />
                </label>

                <label className="field doc-field-wide">
                  <span>{tr('External link')} <small>{tr('Optional · link to a document stored elsewhere')}</small></span>
                  <input
                    className="input"
                    type="text"
                    inputMode="url"
                    value={form.externalLink}
                    onChange={event => updateField('externalLink', event.target.value)}
                    placeholder="https://example.com/documents/ARC-001"
                  />
                </label>

                <label className="field doc-field-wide doc-file-field">
                  <span>{tr('File attachment')} <small>{tr('Optional · max 100 MB · PDF, Office, DWG, DXF, IFC, images or ZIP')}</small></span>
                  <input
                    className="input"
                    type="file"
                    onChange={event => updateField('file', event.target.files && event.target.files[0] ? event.target.files[0] : null)}
                  />
                  {form.file && (
                    <span className="doc-file-picked">
                      <Icon name="file" size={12} /> {form.file.name} · {formatBytes(form.file.size)}
                    </span>
                  )}
                </label>
              </div>

              {formError && (
                <div className="doc-banner is-danger doc-form-error" role="alert">
                  <Icon name="alert" size={14} /> <span>{formError}</span>
                </div>
              )}

              <div className="doc-modal-actions">
                <button type="button" className="btn btn-sm" onClick={() => setFormOpen(false)} disabled={saving}>
                  {tr('Cancel')}
                </button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                  <Icon name={saving ? 'clock' : 'upload'} size={13} />
                  {saving ? tr('Saving…') : (form.kind === 'correspondence' ? tr('Log correspondence') : tr('Log document'))}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {historyDoc && createPortal(
        <div
          className="overlay doc-modal-overlay"
          onMouseDown={event => { if (event.target === event.currentTarget) closeHistory(); }}
        >
          <div className="doc-modal doc-history-modal" role="dialog" aria-modal="true" aria-labelledby="doc-history-title">
            <div className="doc-modal-head">
              <div>
                <div className="eyebrow">{tr('Revision history')}</div>
                <h3 id="doc-history-title">{historyDoc.docCode} · {historyDoc.title}</h3>
                <p className="doc-history-sub">
                  {labelFor(DISCIPLINES, historyDoc.discipline)} · {tr('Current revision')} <strong>{historyDoc.revision || '—'}</strong>
                </p>
              </div>
              <button type="button" className="doc-icon-btn" onClick={closeHistory} disabled={revisionSaving} aria-label={tr('Close')}>
                <Icon name="x" size={15} />
              </button>
            </div>

            <div className="doc-history-body">
              <div className="doc-history-section-head">
                <h4>{tr('Issues over time')}</h4>
                <span>{historyEntries.length} {tr(historyEntries.length === 1 ? 'issue' : 'issues')}</span>
              </div>

              {historyEntries.length > 0 ? (
                <ol className="doc-rev-timeline">
                  {historyEntries.map(rev => {
                    const isCurrent = rev.revision === historyDoc.revision;
                    return (
                      <li key={rev.id} className={`doc-rev-item${isCurrent ? ' is-current' : ''}`}>
                        <span className="doc-rev-dot" aria-hidden="true" />
                        <div className="doc-rev-card">
                          <div className="doc-rev-card-head">
                            <span className={`doc-revision${rev.revision === 'IFC' ? ' is-ifc' : ''}`}>{rev.revision}</span>
                            <span className={`doc-rev-status is-${rev.approvalStatus}`}>{labelFor(APPROVAL_STATUSES, rev.approvalStatus)}</span>
                            {isCurrent && <span className="doc-rev-current">{tr('Current')}</span>}
                            <span className="doc-rev-date">{formatDate(rev.issueDate)}</span>
                          </div>
                          {rev.authorCompany && <div className="doc-rev-author">{rev.authorCompany}</div>}
                          {rev.description && <p className="doc-rev-notes">{rev.description}</p>}
                          {(rev.hasAttachment || isHttpLink(rev.externalLink)) && (
                            <div className="doc-attachments doc-rev-files">
                              {rev.hasAttachment && (
                                <button
                                  type="button"
                                  className="doc-file-btn"
                                  onClick={() => downloadRevisionAttachment(historyDoc, rev)}
                                  disabled={downloadingId === `rev-${rev.id}`}
                                  title={`${rev.fileName}${rev.fileSize ? ` · ${formatBytes(rev.fileSize)}` : ''}`}
                                >
                                  <Icon name="download" size={12} />
                                  <span>{rev.fileName}</span>
                                </button>
                              )}
                              {isHttpLink(rev.externalLink) && (
                                <a
                                  className="doc-file-btn doc-link-btn"
                                  href={rev.externalLink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={rev.externalLink}
                                >
                                  <Icon name="globe" size={12} />
                                  <span>{tr('Open link')}</span>
                                </a>
                              )}
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <div className="doc-history-empty">{tr('No revision history is recorded yet.')}</div>
              )}

              <form className="doc-revision-form" onSubmit={submitRevision}>
                <div className="doc-history-section-head">
                  <h4>{tr('Add a new revision')}</h4>
                  <span>{tr('Log the next issue and keep the earlier issues in the timeline.')}</span>
                </div>
                <div className="doc-form-grid">
                  <label className="field">
                    <span>{tr('Revision')}</span>
                    <select className="input" value={revisionForm.revision} onChange={event => updateRevisionField('revision', event.target.value)}>
                      {REVISIONS.map(value => <option key={value} value={value}>{value}</option>)}
                    </select>
                  </label>
                  <label className="field">
                    <span>{tr('Issue date')}</span>
                    <input
                      className="input"
                      type="date"
                      value={revisionForm.issueDate}
                      onChange={event => updateRevisionField('issueDate', event.target.value)}
                      required
                    />
                  </label>
                  <label className="field">
                    <span>{tr('Approval status')}</span>
                    <select className="input" value={revisionForm.approvalStatus} onChange={event => updateRevisionField('approvalStatus', event.target.value)}>
                      {APPROVAL_STATUSES.map(item => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
                    </select>
                  </label>
                  <label className="field">
                    <span>{tr('Author / company')}</span>
                    <input
                      className="input"
                      type="text"
                      value={revisionForm.authorCompany}
                      onChange={event => updateRevisionField('authorCompany', event.target.value)}
                      placeholder={tr('e.g. Mesfin Engineering PLC')}
                    />
                  </label>
                  <label className="field doc-field-wide">
                    <span>{tr('Notes')} <small>{tr('What changed in this revision')}</small></span>
                    <textarea
                      className="input doc-textarea"
                      rows={2}
                      value={revisionForm.description}
                      onChange={event => updateRevisionField('description', event.target.value)}
                      placeholder={tr('Changes, comments or approval conditions')}
                    />
                  </label>
                  <label className="field doc-field-wide">
                    <span>{tr('External link')} <small>{tr('Optional · link to a document stored elsewhere')}</small></span>
                    <input
                      className="input"
                      type="text"
                      inputMode="url"
                      value={revisionForm.externalLink}
                      onChange={event => updateRevisionField('externalLink', event.target.value)}
                      placeholder="https://example.com/documents/ARC-001-rev1"
                    />
                  </label>
                  <label className="field doc-field-wide doc-file-field">
                    <span>{tr('File attachment')} <small>{tr('Optional · max 100 MB · PDF, Office, DWG, DXF, IFC, images or ZIP')}</small></span>
                    <input
                      className="input"
                      type="file"
                      onChange={event => updateRevisionField('file', event.target.files && event.target.files[0] ? event.target.files[0] : null)}
                    />
                    {revisionForm.file && (
                      <span className="doc-file-picked">
                        <Icon name="file" size={12} /> {revisionForm.file.name} · {formatBytes(revisionForm.file.size)}
                      </span>
                    )}
                  </label>
                </div>

                {revisionError && (
                  <div className="doc-banner is-danger doc-form-error" role="alert">
                    <Icon name="alert" size={14} /> <span>{revisionError}</span>
                  </div>
                )}

                <div className="doc-modal-actions">
                  <button type="button" className="btn btn-sm" onClick={closeHistory} disabled={revisionSaving}>
                    {tr('Close')}
                  </button>
                  <button type="submit" className="btn btn-primary btn-sm" disabled={revisionSaving}>
                    <Icon name={revisionSaving ? 'clock' : 'plus'} size={13} />
                    {revisionSaving ? tr('Saving…') : tr('Add revision')}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
