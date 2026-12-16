import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';
import { downloadCsv, todayStamp } from '../csv';
import { resetGisToolbarLayout } from '../gis/DockableToolbar';
import { CRS_CHOICES, getWorkspaceSettings, updateWorkspaceSettings } from '../shell/workspaceSettings';
import { clearPendingEdit, registerPendingEdit } from '../shell/syncStatus';

const API_URL = process.env.REACT_APP_API_URL || '';

const TAB_GROUPS = [
  {
    id: 'personal',
    label: 'User Preferences',
    tabs: [
      { id: 'profile', label: 'Profile & Display', icon: 'user' },
      { id: 'notifications', label: 'Notifications & Alerts', icon: 'bell' }
    ]
  },
  {
    id: 'organization',
    label: 'Project & Organization',
    tabs: [
      { id: 'workspace', label: 'Workspace & GIS', icon: 'map' },
      { id: 'commercial', label: 'Commercial & Tax Rules', icon: 'receipt' },
      { id: 'security', label: 'Fayda ID & Security', icon: 'shield' },
      { id: 'integrations', label: 'Webhooks & Integrations', icon: 'route' },
      { id: 'team', label: 'Team & Audit Trail', icon: 'team' },
      { id: 'engineering', label: 'Engineering Defaults & Storage', icon: 'database' }
    ]
  }
];

const formatBytes = bytes => {
  const value = Number(bytes) || 0;
  if (value <= 0) return '0 B';
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
};

// Existing project GET endpoints read into one JSON backup file on the client.
const BACKUP_ENDPOINTS = [
  ['project', id => `/api/projects/${id}`],
  ['contractTerms', id => `/api/projects/${id}/contract-terms`],
  ['boq', id => `/api/projects/${id}/boq`],
  ['measurements', id => `/api/projects/${id}/measurements`],
  ['certificates', id => `/api/projects/${id}/certificates`],
  ['schedule', id => `/api/projects/${id}/schedule`],
  ['twin', id => `/api/projects/${id}/twin`],
  ['storeys', id => `/api/projects/${id}/storeys`],
  ['progress', id => `/api/progress/${id}`],
  ['progressHistory', id => `/api/progress/${id}/history`],
  ['bimModels', id => `/api/bim/${id}`],
  ['gisDatasets', id => `/api/gis/datasets/${id}`],
  ['gisWorkspaces', id => `/api/gis/workspaces/${id}`],
  ['gisSurveyPoints', id => `/api/gis/survey-points/${id}`],
  ['terrainSurveys', id => `/api/terrain/${id}`],
  ['controlPoints', id => `/api/surveying/${id}/control-points`],
  ['earthworks', id => `/api/earthworks/${id}`],
  ['quantitySurvey', id => `/api/quantity-survey/${id}`],
  ['materials', id => `/api/materials/${id}`],
  ['machineryLogs', id => `/api/machinery/logs/${id}`],
  ['evidence', id => `/api/projects/${id}/evidence`]
];

const ROLES = [
  { value: 'viewer', label: 'Viewer' },
  { value: 'analyst', label: 'Analyst' },
  { value: 'admin', label: 'Admin' }
];

const AUDIT_FILTERS = [
  { value: '', label: 'Everything' },
  { value: 'auth.', label: 'Sign-ins' },
  { value: 'user.', label: 'Accounts and roles' },
  { value: 'upload.', label: 'Uploads' },
  { value: 'delete.', label: 'Deletions' },
  { value: 'audit.', label: 'Retention' }
];

const roleLabel = value => (ROLES.find(item => item.value === value) || ROLES[0]).label;

const when = value => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const errorText = (err, fallback, forbidden) => {
  if (err && err.response && err.response.status === 403) {
    return forbidden || tr('This section is limited to administrators. Everything else in SiteTrackerPro still works for your account.');
  }
  return (err && err.response && err.response.data && err.response.data.error) || fallback;
};

export default function SettingsModal({ open, onClose, token, activeProject, navigate, theme, onToggleTheme }) {
  const [tab, setTab] = useState('workspace');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token}` } }), [token]);

  // ---- shared account state ----
  const [me, setMe] = useState(null);
  const [mfa, setMfa] = useState(null);

  // ---- workspace & GIS ----
  const [crs, setCrs] = useState(() => getWorkspaceSettings().defaultCrs);
  const [offlineMap, setOfflineMap] = useState({ state: 'loading', size: null });
  const [toolbarNote, setToolbarNote] = useState('');

  // ---- commercial & tax rules ----
  const [rules, setRules] = useState(() => {
    const current = getWorkspaceSettings();
    return {
      vatPercent: current.vatPercent,
      withholdingPercent: current.withholdingPercent,
      retentionPercent: current.retentionPercent,
      currency: current.currency
    };
  });
  const [rulesSaved, setRulesSaved] = useState(() => {
    const current = getWorkspaceSettings();
    return {
      vatPercent: current.vatPercent,
      withholdingPercent: current.withholdingPercent,
      retentionPercent: current.retentionPercent,
      currency: current.currency
    };
  });
  const rulesDirty = JSON.stringify(rules) !== JSON.stringify(rulesSaved);
  const rulesRef = useRef(null);
  const persistRules = useCallback(() => {
    const next = {
      vatPercent: String(rules.vatPercent) === '' ? '0' : String(rules.vatPercent),
      withholdingPercent: String(rules.withholdingPercent) === '' ? '0' : String(rules.withholdingPercent),
      retentionPercent: String(rules.retentionPercent) === '' ? '0' : String(rules.retentionPercent),
      currency: rules.currency || 'ETB'
    };
    updateWorkspaceSettings(next);
    setRules(next);
    setRulesSaved(next);
    clearPendingEdit('settings-commercial');
    return true;
  }, [rules]);
  rulesRef.current = persistRules;

  useEffect(() => {
    if (!open) { clearPendingEdit('settings-commercial'); return undefined; }
    if (!rulesDirty) { clearPendingEdit('settings-commercial'); return undefined; }
    registerPendingEdit('settings-commercial', {
      label: 'Commercial & tax rules',
      save: async () => {
        if (!rulesRef.current()) throw new Error('Could not save the commercial rules.');
      }
    });
    return () => clearPendingEdit('settings-commercial');
  }, [open, rulesDirty]);

  // ---- security / Fayda ----
  const [faydaStatus, setFaydaStatus] = useState(null);
  const [signoffs, setSignoffs] = useState([]);
  const [faydaError, setFaydaError] = useState('');
  const [faydaLoading, setFaydaLoading] = useState(false);

  // ---- integrations ----
  const [webhooks, setWebhooks] = useState({ endpoints: [], events: [], maxEndpoints: 10 });
  const [webhookError, setWebhookError] = useState('');
  const [webhookLoading, setWebhookLoading] = useState(false);
  const [deliveries, setDeliveries] = useState({});
  const [feed, setFeed] = useState({ prices: [], error: '', loading: false });
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncResult, setSyncResult] = useState('');

  // ---- team & audit ----
  const [users, setUsers] = useState([]);
  const [teamError, setTeamError] = useState('');
  const [teamLoading, setTeamLoading] = useState(false);
  const [roleBusy, setRoleBusy] = useState(null);
  const [auditFilters, setAuditFilters] = useState({ action: '', actor: '', from: '', to: '' });
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditNote, setAuditNote] = useState('');

  const isAdmin = me && me.role === 'admin';

  const flash = message => {
    setError('');
    setNotice(message);
  };

  // Reset transient messages whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    setNotice('');
    setError('');
    setTab(current => current || 'workspace');
  }, [open]);

  // ---- profile & display (stored on this device workspace) ----
  const profileTouched = useRef(false);
  const [profile, setProfile] = useState(() => {
    const current = getWorkspaceSettings();
    return {
      displayName: current.displayName || '',
      professionalTitle: current.professionalTitle || '',
      defaultLanding: current.defaultLanding,
      coordinateFormat: current.coordinateFormat
    };
  });
  const [profileSaved, setProfileSaved] = useState(() => {
    const current = getWorkspaceSettings();
    return {
      displayName: current.displayName || '',
      professionalTitle: current.professionalTitle || '',
      defaultLanding: current.defaultLanding,
      coordinateFormat: current.coordinateFormat
    };
  });
  const profileDirty = JSON.stringify(profile) !== JSON.stringify(profileSaved);
  const profileRef = useRef(null);
  const persistProfile = useCallback(() => {
    const next = {
      displayName: String(profile.displayName || '').trim().slice(0, 80),
      professionalTitle: String(profile.professionalTitle || '').trim().slice(0, 80),
      defaultLanding: profile.defaultLanding === 'gis' ? 'gis' : 'dashboard',
      coordinateFormat: profile.coordinateFormat === 'latlng' ? 'latlng' : 'utm'
    };
    updateWorkspaceSettings(next);
    setProfile(next);
    setProfileSaved(next);
    profileTouched.current = false;
    clearPendingEdit('settings-profile');
    return true;
  }, [profile]);
  profileRef.current = persistProfile;

  useEffect(() => {
    if (!open) { profileTouched.current = false; return undefined; }
    if (profileTouched.current) return undefined;
    const current = getWorkspaceSettings();
    const next = {
      displayName: current.displayName || (me && me.full_name) || '',
      professionalTitle: current.professionalTitle || '',
      defaultLanding: current.defaultLanding,
      coordinateFormat: current.coordinateFormat
    };
    setProfile(next);
    setProfileSaved(next);
    return undefined;
  }, [open, me]);

  useEffect(() => {
    if (!open) { clearPendingEdit('settings-profile'); return undefined; }
    if (!profileDirty) { clearPendingEdit('settings-profile'); return undefined; }
    registerPendingEdit('settings-profile', {
      label: 'Profile & display',
      save: async () => {
        if (!profileRef.current()) throw new Error('Could not save the profile and display preferences.');
      }
    });
    return () => clearPendingEdit('settings-profile');
  }, [open, profileDirty]);

  // ---- notifications & alerts ----
  const readNotificationSettings = () => {
    const current = getWorkspaceSettings();
    return {
      notifyHighRisk: current.notifyHighRisk,
      highRiskThreshold: current.highRiskThreshold,
      notifyIpcApproval: current.notifyIpcApproval,
      notifyFieldEvidence: current.notifyFieldEvidence
    };
  };
  const [notifications, setNotifications] = useState(readNotificationSettings);
  useEffect(() => { if (open) setNotifications(readNotificationSettings()); }, [open]);

  // ---- engineering defaults, storage & backup ----
  const readEngineeringSettings = () => {
    const current = getWorkspaceSettings();
    return {
      defaultClashClearance: current.defaultClashClearance,
      wasteFactor: current.wasteFactor
    };
  };
  const [engineering, setEngineering] = useState(readEngineeringSettings);
  const [engineeringSaved, setEngineeringSaved] = useState(readEngineeringSettings);
  const engineeringDirty = JSON.stringify(engineering) !== JSON.stringify(engineeringSaved);
  useEffect(() => {
    if (!open) return;
    const next = readEngineeringSettings();
    setEngineering(next);
    setEngineeringSaved(next);
  }, [open]);
  const engineeringRef = useRef(null);
  const persistEngineering = useCallback(() => {
    const clearance = Number(engineering.defaultClashClearance);
    const waste = Number(engineering.wasteFactor);
    const next = {
      defaultClashClearance: String(Number.isFinite(clearance) && clearance > 0 ? Math.min(500, clearance) : 15),
      wasteFactor: String(Number.isFinite(waste) && waste >= 0 ? Math.min(100, waste) : 5)
    };
    updateWorkspaceSettings(next);
    setEngineering(next);
    setEngineeringSaved(next);
    clearPendingEdit('settings-engineering');
    return true;
  }, [engineering]);
  engineeringRef.current = persistEngineering;
  useEffect(() => {
    if (!open) { clearPendingEdit('settings-engineering'); return undefined; }
    if (!engineeringDirty) { clearPendingEdit('settings-engineering'); return undefined; }
    registerPendingEdit('settings-engineering', {
      label: 'Engineering defaults',
      save: async () => {
        if (!engineeringRef.current()) throw new Error('Could not save the engineering defaults.');
      }
    });
    return () => clearPendingEdit('settings-engineering');
  }, [open, engineeringDirty]);

  const [storage, setStorage] = useState({ state: 'idle', items: [], totalBytes: 0, error: '' });
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNote, setBackupNote] = useState('');
  useEffect(() => { if (open) setBackupNote(''); }, [open]);

  const loadStorage = useCallback(() => {
    if (!token || !activeProject || !activeProject.id) {
      setStorage({ state: 'idle', items: [], totalBytes: 0, error: '' });
      return;
    }
    const id = activeProject.id;
    setStorage({ state: 'loading', items: [], totalBytes: 0, error: '' });
    Promise.allSettled([
      axios.get(`${API_URL}/api/bim/${id}`, auth),
      axios.get(`${API_URL}/api/terrain/${id}`, auth),
      axios.get(`${API_URL}/api/projects/${id}/evidence`, auth),
      axios.get(`${API_URL}/api/gis/datasets/${id}`, auth)
    ]).then(([bimResult, terrainResult, evidenceResult, gisResult]) => {
      const missing = [];
      const models = bimResult.status === 'fulfilled' && Array.isArray(bimResult.value.data) ? bimResult.value.data : [];
      if (bimResult.status === 'rejected') missing.push(tr('BIM models'));
      const surveys = terrainResult.status === 'fulfilled' && Array.isArray(terrainResult.value.data) ? terrainResult.value.data : [];
      if (terrainResult.status === 'rejected') missing.push(tr('terrain surveys'));
      const evidence = evidenceResult.status === 'fulfilled' && evidenceResult.value.data && Array.isArray(evidenceResult.value.data.evidence)
        ? evidenceResult.value.data.evidence : [];
      if (evidenceResult.status === 'rejected') missing.push(tr('field evidence'));
      const datasets = gisResult.status === 'fulfilled' && Array.isArray(gisResult.value.data) ? gisResult.value.data : [];
      if (gisResult.status === 'rejected') missing.push(tr('GIS datasets'));

      const terrainBytes = surveys.reduce((sum, survey) => sum + (Number(survey.fileBytes) || 0), 0);
      const evidenceBytes = evidence.reduce((sum, item) => sum + (Number(item.fileSizeBytes) || 0), 0);
      const bimBytes = models.reduce((sum, model) => sum + (Number(
        model.sizeBytes ?? model.size_bytes ?? model.file_size_bytes ?? model.fileBytes
      ) || 0), 0);

      const items = [
        { key: 'terrain', label: tr('Terrain surveys'), count: surveys.length, unit: tr('surveys'), size: formatBytes(terrainBytes) },
        { key: 'evidence', label: tr('Field evidence files'), count: evidence.length, unit: tr('files'), size: formatBytes(evidenceBytes) },
        { key: 'bim', label: tr('BIM models'), count: models.length, unit: tr('models'), size: bimBytes > 0 ? formatBytes(bimBytes) : (models.length > 0 ? tr('Not reported') : '0 B') },
        { key: 'gis', label: tr('GIS datasets'), count: datasets.length, unit: tr('datasets'), size: tr('In project database') }
      ];
      setStorage({
        state: 'ready',
        items,
        totalBytes: terrainBytes + evidenceBytes + bimBytes,
        error: missing.length ? `${tr('Some storage details could not be read:')} ${missing.join(', ')}.` : ''
      });
    });
  }, [token, auth, activeProject]);

  useEffect(() => {
    if (open && tab === 'engineering') loadStorage();
  }, [open, tab, loadStorage]);

  // Account + two-factor status.
  useEffect(() => {
    if (!open || !token) return undefined;
    let cancelled = false;
    axios.get(`${API_URL}/auth/me`, auth)
      .then(response => { if (!cancelled) setMe(response.data); })
      .catch(() => { if (!cancelled) setMe(null); });
    axios.get(`${API_URL}/auth/mfa`, auth)
      .then(response => { if (!cancelled) setMfa(response.data); })
      .catch(() => { if (!cancelled) setMfa(null); });
    return () => { cancelled = true; };
  }, [open, token, auth]);

  // Offline Addis map status (the shipped extract the GIS workspace loads in the background).
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setOfflineMap({ state: 'loading', size: null });
    axios.head(`${API_URL}/basemaps/addis-osm.json`)
      .then(response => {
        if (cancelled) return;
        const length = Number(response.headers && response.headers['content-length']);
        setOfflineMap({ state: 'ready', size: Number.isFinite(length) && length > 0 ? length : null });
      })
      .catch(() => { if (!cancelled) setOfflineMap({ state: 'missing', size: null }); });
    return () => { cancelled = true; };
  }, [open]);

  // Fayda status and sign-off list for the active project.
  const loadFayda = useCallback(() => {
    if (!token) return;
    setFaydaLoading(true);
    setFaydaError('');
    const calls = [axios.get(`${API_URL}/api/fayda/status`, auth).catch(err => ({ __error: err }))];
    if (activeProject && activeProject.id) {
      calls.push(axios.get(`${API_URL}/api/fayda/${activeProject.id}`, auth).catch(err => ({ __error: err })));
    } else {
      calls.push(Promise.resolve(null));
    }
    Promise.all(calls).then(([statusResponse, listResponse]) => {
      if (statusResponse && statusResponse.__error) {
        setFaydaError(errorText(statusResponse.__error, tr('The Fayda status could not be read.')));
        setFaydaStatus(null);
      } else {
        setFaydaStatus(statusResponse && statusResponse.data ? statusResponse.data : null);
      }
      if (listResponse && listResponse.__error) {
        setFaydaError(errorText(listResponse.__error, tr('The sign-off list could not be read.')));
        setSignoffs([]);
      } else {
        setSignoffs(listResponse && listResponse.data && Array.isArray(listResponse.data.signoffs) ? listResponse.data.signoffs : []);
      }
    }).finally(() => setFaydaLoading(false));
  }, [token, auth, activeProject]);

  useEffect(() => {
    if (open && tab === 'security') loadFayda();
  }, [open, tab, loadFayda]);

  // Webhooks + market price feed.
  const loadIntegrations = useCallback(() => {
    if (!token) return;
    setWebhookLoading(true);
    setWebhookError('');
    axios.get(`${API_URL}/api/webhooks`, auth)
      .then(response => {
        setWebhooks({
          endpoints: Array.isArray(response.data.endpoints) ? response.data.endpoints : [],
          events: Array.isArray(response.data.events) ? response.data.events : [],
          maxEndpoints: response.data.maxEndpoints || 10
        });
      })
      .catch(err => {
        setWebhooks({ endpoints: [], events: [], maxEndpoints: 10 });
        setWebhookError(errorText(err, tr('The webhook list could not be read.')));
      })
      .finally(() => setWebhookLoading(false));

    setFeed(current => ({ ...current, loading: true, error: '' }));
    Promise.all([
      axios.get(`${API_URL}/api/market/prices`, { ...auth, params: { limit: 50 } }),
      axios.get(`${API_URL}/api/market/stats`, { ...auth, params: { limit: 50 } })
    ]).then(([pricesResponse, statsResponse]) => {
      setFeed({
        prices: Array.isArray(pricesResponse.data) ? pricesResponse.data : [],
        stats: Array.isArray(statsResponse.data) ? statsResponse.data : [],
        error: '',
        loading: false
      });
    }).catch(err => {
      setFeed({ prices: [], stats: [], error: errorText(err, tr('The market price feed could not be read.')), loading: false });
    });
  }, [token, auth]);

  useEffect(() => {
    if (open && tab === 'integrations') loadIntegrations();
  }, [open, tab, loadIntegrations]);

  const loadDeliveries = async endpoint => {
    if (deliveries[endpoint.id]) {
      setDeliveries(current => {
        const next = { ...current };
        delete next[endpoint.id];
        return next;
      });
      return;
    }
    try {
      const response = await axios.get(`${API_URL}/api/webhooks/${endpoint.id}/deliveries`, auth);
      setDeliveries(current => ({ ...current, [endpoint.id]: response.data.deliveries || [] }));
    } catch (err) {
      setWebhookError(errorText(err, tr('The delivery history could not be read.')));
    }
  };

  const runMarketSync = async () => {
    setSyncBusy(true);
    setSyncResult('');
    setFeed(current => ({ ...current, error: '' }));
    try {
      const response = await axios.post(`${API_URL}/api/admin/sync-market-prices`, {}, auth);
      const data = response.data || {};
      setSyncResult(`${tr('Conmart refresh finished:')} ${data.status || 'OK'} · ${data.inserted ?? 0} ${tr('stored')}`);
      loadIntegrations();
    } catch (err) {
      setSyncResult(errorText(err, tr('The Conmart refresh could not run.'), tr('Only an administrator can refresh the Conmart index.')));
    } finally {
      setSyncBusy(false);
    }
  };

  // Team members.
  const loadTeam = useCallback(() => {
    if (!token) return;
    setTeamLoading(true);
    setTeamError('');
    axios.get(`${API_URL}/api/users`, auth)
      .then(response => {
        setUsers(Array.isArray(response.data) ? response.data : []);
      })
      .catch(err => {
        setUsers([]);
        setTeamError(errorText(err, tr('The team list could not be read.')));
      })
      .finally(() => setTeamLoading(false));
  }, [token, auth]);

  useEffect(() => {
    if (open && tab === 'team') loadTeam();
  }, [open, tab, loadTeam]);

  const changeRole = async (user, role) => {
    setRoleBusy(user.id);
    setTeamError('');
    setNotice('');
    try {
      const response = await axios.patch(`${API_URL}/api/users/${user.id}/role`, { role }, auth);
      const updated = response.data.user;
      setUsers(list => list.map(item => (item.id === updated.id ? { ...item, ...updated } : item)));
      flash(`${updated.full_name || updated.email} — ${roleLabel(role)}`);
    } catch (err) {
      setTeamError(errorText(err, tr('Could not change that role. Please try again.')));
    } finally {
      setRoleBusy(null);
    }
  };

  const exportAudit = async () => {
    setAuditBusy(true);
    setAuditNote('');
    setError('');
    try {
      const params = {
        action: auditFilters.action || undefined,
        actor: auditFilters.actor.trim() || undefined,
        from: auditFilters.from || undefined,
        to: auditFilters.to ? auditFilters.to + 'T23:59:59' : undefined
      };
      const response = await axios.get(`${API_URL}/api/audit/export.csv`, { ...auth, params, responseType: 'text' });
      downloadCsv(`sitetrackerpro-audit-${todayStamp()}.csv`, response.data);
      setAuditNote(response.headers && response.headers['x-export-truncated'] === 'true'
        ? tr('The file holds the newest 20,000 events. Narrow the dates to download the older ones as well.')
        : tr('The audit trail has been downloaded.'));
    } catch (err) {
      setAuditNote(errorText(err, tr('Could not create the download. Check your connection and try again.'), tr('The audit trail export is limited to administrators.')));
    } finally {
      setAuditBusy(false);
    }
  };

  if (!open) return null;

  const go = screen => {
    onClose();
    navigate(screen);
  };

  const setTheme = next => {
    if (next !== theme) onToggleTheme();
    flash(next === 'light' ? tr('Light GIS theme selected.') : tr('Dark GIS theme selected.'));
  };

  const changeCrs = value => {
    setCrs(value);
    updateWorkspaceSettings({ defaultCrs: value });
    flash(`${tr('Default CRS saved')}: ${value}`);
  };

  const resetToolbar = () => {
    resetGisToolbarLayout();
    setToolbarNote(tr('Toolbar layout reset. Toolbars return to their default docks.'));
  };

  const applyRules = event => {
    if (event) event.preventDefault();
    persistRules();
    flash(tr('Commercial and tax rules saved on this device.'));
  };

  const applyProfile = event => {
    if (event) event.preventDefault();
    persistProfile();
    profileTouched.current = false;
    flash(tr('Profile and display preferences saved on this device.'));
  };

  const updateNotification = patch => {
    const next = { ...notifications, ...patch };
    setNotifications(next);
    updateWorkspaceSettings(next);
    flash(tr('Notification preferences saved on this device.'));
  };

  const changeThreshold = value => {
    setNotifications(current => ({ ...current, highRiskThreshold: value }));
    const numeric = Number(value);
    if (value !== '' && Number.isFinite(numeric) && numeric >= 0 && numeric <= 100) {
      updateWorkspaceSettings({ highRiskThreshold: String(Math.round(numeric)) });
    }
  };

  const commitThreshold = () => {
    const numeric = Number(notifications.highRiskThreshold);
    const clamped = notifications.highRiskThreshold !== '' && Number.isFinite(numeric)
      ? Math.min(100, Math.max(0, Math.round(numeric)))
      : 70;
    const next = { ...notifications, highRiskThreshold: String(clamped) };
    setNotifications(next);
    updateWorkspaceSettings({ highRiskThreshold: next.highRiskThreshold });
  };

  const applyEngineering = event => {
    if (event) event.preventDefault();
    persistEngineering();
    flash(tr('Engineering defaults saved on this device.'));
  };

  const runBackup = async () => {
    if (!activeProject || !activeProject.id || backupBusy) return;
    setBackupBusy(true);
    setBackupNote('');
    setError('');
    const projectId = activeProject.id;
    try {
      const results = await Promise.allSettled(
        BACKUP_ENDPOINTS.map(([, path]) => axios.get(`${API_URL}${path(projectId)}`, auth))
      );
      const sections = {};
      const skipped = [];
      results.forEach((result, index) => {
        const key = BACKUP_ENDPOINTS[index][0];
        if (result.status === 'fulfilled') sections[key] = result.value.data;
        else skipped.push(key);
      });
      if (Object.keys(sections).length === 0) {
        setError(tr('The backup could not be created. Check your connection and try again.'));
        return;
      }
      const payload = {
        app: 'SiteTrackerPro',
        exportType: 'project-backup',
        exportedAt: new Date().toISOString(),
        exportedBy: getWorkspaceSettings().displayName || (me && me.email) || null,
        projectId,
        projectName: activeProject.name || null,
        note: 'Project records and metadata. Stored files (BIM models, terrain rasters, evidence attachments) remain on the server.',
        sections,
        skippedSections: skipped
      };
      const json = JSON.stringify(payload, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const slug = String(activeProject.name || projectId).replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || String(projectId);
      link.href = url;
      link.download = `sitetrackerpro-backup-${slug}-${todayStamp()}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      const sizeKb = Math.max(1, Math.round(blob.size / 1024));
      setBackupNote(`${tr('Backup exported:')} ${Object.keys(sections).length} ${tr('sections')}${skipped.length ? ` · ${skipped.length} ${tr('skipped')}` : ''} · ${sizeKb} KB`);
    } catch (err) {
      setError(tr('The backup could not be created. Check your connection and try again.'));
    } finally {
      setBackupBusy(false);
    }
  };

  const seatUsed = me && me.plan ? me.plan.seatsUsed : users.length;
  const seatMax = me && me.plan ? me.plan.maxSeats : null;

  return (
    <div className="pop-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="pop-card pop-lg settings-modal" role="dialog" aria-modal="true" aria-label={tr('Settings')}>
        <div className="pop-head">
          <span className="pop-head-icon"><Icon name="settings" size={17} /></span>
          <div className="pop-head-copy">
            <div className="pop-kicker">{tr('Workspace settings')}</div>
            <h3>{tr('Settings')}</h3>
            <p className="settings-sub">{activeProject ? activeProject.name : tr('Portfolio · all projects')}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tr('Close settings')}>
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="settings-layout">
          <nav className="settings-tabs" role="tablist" aria-label={tr('Settings sections')}>
            {TAB_GROUPS.map(group => (
              <div className="settings-group" key={group.id} role="presentation">
                <div className="settings-group-label">{tr(group.label)}</div>
                {group.tabs.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === item.id}
                    className={`settings-tab${tab === item.id ? ' active' : ''}`}
                    onClick={() => { setTab(item.id); setNotice(''); setError(''); }}
                  >
                    <Icon name={item.icon} size={15} />
                    <span>{tr(item.label)}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>

          <div className="settings-pane" role="tabpanel">
            {error && <div className="settings-alert error" role="alert"><Icon name="alert" size={13} /> {error}</div>}
            {notice && <div className="settings-alert ok" role="status"><Icon name="checkCircle" size={13} /> {notice}</div>}

            {tab === 'profile' && (
              <form className="settings-section" onSubmit={applyProfile}>
                <div className="settings-head">
                  <h4>{tr('Profile & Display')}</h4>
                  <p>{tr('Your display name, professional title, starting screen, coordinate readout and theme.')}</p>
                </div>

                <div className="settings-grid">
                  <label className="settings-field" htmlFor="settings-display-name">
                    <span>{tr('Display name')}</span>
                    <input
                      id="settings-display-name"
                      className="input"
                      type="text"
                      maxLength={80}
                      placeholder={tr('Your name')}
                      value={profile.displayName}
                      onChange={event => {
                        profileTouched.current = true;
                        setProfile(current => ({ ...current, displayName: event.target.value }));
                      }}
                    />
                  </label>
                  <label className="settings-field" htmlFor="settings-professional-title">
                    <span>{tr('Professional title')}</span>
                    <input
                      id="settings-professional-title"
                      className="input"
                      type="text"
                      maxLength={80}
                      placeholder={tr('e.g. Site Engineer')}
                      value={profile.professionalTitle}
                      onChange={event => {
                        profileTouched.current = true;
                        setProfile(current => ({ ...current, professionalTitle: event.target.value }));
                      }}
                    />
                  </label>
                  <label className="settings-field" htmlFor="settings-default-landing">
                    <span>{tr('Default landing page')}</span>
                    <select
                      id="settings-default-landing"
                      className="input"
                      value={profile.defaultLanding}
                      onChange={event => {
                        profileTouched.current = true;
                        setProfile(current => ({ ...current, defaultLanding: event.target.value }));
                      }}
                    >
                      <option value="dashboard">{tr('Overview')}</option>
                      <option value="gis">{tr('Map & GIS')}</option>
                    </select>
                  </label>
                  <label className="settings-field" htmlFor="settings-coordinate-format">
                    <span>{tr('Coordinate readout format')}</span>
                    <select
                      id="settings-coordinate-format"
                      className="input"
                      value={profile.coordinateFormat}
                      onChange={event => {
                        profileTouched.current = true;
                        setProfile(current => ({ ...current, coordinateFormat: event.target.value }));
                      }}
                    >
                      <option value="utm">{tr('UTM 37N / 38N')}</option>
                      <option value="latlng">{tr('Lat / Lng')}</option>
                    </select>
                  </label>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('Theme')}</strong>
                    <span>{tr('Dark uses Highland Basalt & Survey Teal. Light uses Addis Daylight & Blueprint Slate.')}</span>
                  </div>
                  <div className="settings-choice" role="group" aria-label={tr('Theme')}>
                    <button
                      type="button"
                      className={`settings-choice-btn${theme === 'dark' ? ' active' : ''}`}
                      onClick={() => setTheme('dark')}
                      aria-pressed={theme === 'dark'}
                    >
                      <Icon name="moon" size={13} /> {tr('Dark')}
                    </button>
                    <button
                      type="button"
                      className={`settings-choice-btn${theme === 'light' ? ' active' : ''}`}
                      onClick={() => setTheme('light')}
                      aria-pressed={theme === 'light'}
                    >
                      <Icon name="sun" size={13} /> {tr('Light')}
                    </button>
                  </div>
                </div>

                <div className="settings-actions">
                  <button type="submit" className="btn btn-primary btn-sm" disabled={!profileDirty}>
                    <Icon name="save" size={12} /> {profileDirty ? tr('Save profile') : tr('Profile saved')}
                  </button>
                  {profileDirty && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        profileTouched.current = false;
                        const current = getWorkspaceSettings();
                        setProfile({
                          displayName: current.displayName || (me && me.full_name) || '',
                          professionalTitle: current.professionalTitle || '',
                          defaultLanding: current.defaultLanding,
                          coordinateFormat: current.coordinateFormat
                        });
                      }}
                    >
                      {tr('Discard changes')}
                    </button>
                  )}
                  <span className="settings-hint">
                    {tr('Display name and title are stored for this browser workspace. Your sign-in account keeps its own name.')}
                    {me && me.email ? ` · ${tr('Signed in as')} ${me.email}` : ''}
                  </span>
                </div>
              </form>
            )}

            {tab === 'notifications' && (
              <div className="settings-section">
                <div className="settings-head">
                  <h4>{tr('Notifications & Alerts')}</h4>
                  <p>{tr('Choose which alerts matter in this workspace and when an invoice is treated as high risk.')}</p>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('High-risk invoice alerts')}</strong>
                    <span>{tr('Flag invoices whose fraud score reaches the blocking threshold.')}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={notifications.notifyHighRisk}
                    aria-label={tr('High-risk invoice alerts')}
                    className="settings-toggle"
                    onClick={() => updateNotification({ notifyHighRisk: !notifications.notifyHighRisk })}
                  >
                    <span />
                  </button>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('Blocking threshold (fraud score)')}</strong>
                    <span>{tr('Score from 0 to 100. Invoices at or above this score are high risk. Default is 70.')}</span>
                  </div>
                  <input
                    id="settings-high-risk-threshold"
                    className="input settings-input settings-input--sm"
                    type="number"
                    min="0"
                    max="100"
                    step="1"
                    aria-label={tr('Blocking threshold (fraud score)')}
                    value={notifications.highRiskThreshold}
                    onChange={event => changeThreshold(event.target.value)}
                    onBlur={commitThreshold}
                  />
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('IPC approval updates')}</strong>
                    <span>{tr('Alert when an interim payment certificate is submitted, approved or returned.')}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={notifications.notifyIpcApproval}
                    aria-label={tr('IPC approval updates')}
                    className="settings-toggle"
                    onClick={() => updateNotification({ notifyIpcApproval: !notifications.notifyIpcApproval })}
                  >
                    <span />
                  </button>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('Safety & field evidence uploads')}</strong>
                    <span>{tr('Alert when safety records or field evidence files are uploaded.')}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={notifications.notifyFieldEvidence}
                    aria-label={tr('Safety & field evidence uploads')}
                    className="settings-toggle"
                    onClick={() => updateNotification({ notifyFieldEvidence: !notifications.notifyFieldEvidence })}
                  >
                    <span />
                  </button>
                </div>

                <p className="settings-hint">{tr('Notification preferences are saved on this device and apply to this workspace.')}</p>
              </div>
            )}

            {tab === 'workspace' && (
              <div className="settings-section">
                <div className="settings-head">
                  <h4>{tr('Workspace & GIS')}</h4>
                  <p>{tr('Defaults for mapping, coordinate reference systems and the GIS workspace.')}</p>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('Default CRS')}</strong>
                    <span>{tr('Used as the starting CRS for georeferencing and new GIS workspaces.')}</span>
                  </div>
                  <select
                    id="settings-default-crs"
                    className="input settings-input"
                    value={crs}
                    onChange={event => changeCrs(event.target.value)}
                    aria-label={tr('Default CRS')}
                  >
                    {CRS_CHOICES.map(choice => (
                      <option key={choice.value} value={choice.value}>{choice.label}</option>
                    ))}
                  </select>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('GIS theme')}</strong>
                    <span>{tr('Dark uses Highland Basalt & Survey Teal. Light uses Addis Daylight & Blueprint Slate.')}</span>
                  </div>
                  <div className="settings-choice" role="group" aria-label={tr('GIS theme')}>
                    <button
                      type="button"
                      className={`settings-choice-btn${theme === 'dark' ? ' active' : ''}`}
                      onClick={() => setTheme('dark')}
                      aria-pressed={theme === 'dark'}
                    >
                      <Icon name="moon" size={13} /> {tr('Dark')}
                    </button>
                    <button
                      type="button"
                      className={`settings-choice-btn${theme === 'light' ? ' active' : ''}`}
                      onClick={() => setTheme('light')}
                      aria-pressed={theme === 'light'}
                    >
                      <Icon name="sun" size={13} /> {tr('Light')}
                    </button>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('Toolbar layout')}</strong>
                    <span>{toolbarNote || tr('Move toolbars around the map workspace and reset them here.')}</span>
                  </div>
                  <button type="button" className="btn btn-sm" onClick={resetToolbar}>
                    <Icon name="refresh" size={12} /> {tr('Reset toolbar layout')}
                  </button>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('Offline Addis Ababa map')}</strong>
                    <span>{tr('The shipped vector extract used as the offline basemap when no tile host is reachable.')}</span>
                  </div>
                  <span className={`settings-status ${offlineMap.state === 'ready' ? 'ok' : offlineMap.state === 'missing' ? 'warn' : ''}`}>
                    <Icon name={offlineMap.state === 'ready' ? 'checkCircle' : offlineMap.state === 'missing' ? 'alert' : 'refresh'} size={13} />
                    {offlineMap.state === 'ready'
                      ? `${tr('Available offline')}${offlineMap.size ? ` · ${(offlineMap.size / 1024).toFixed(0)} KB` : ''}`
                      : offlineMap.state === 'missing'
                        ? tr('Not available on this server')
                        : tr('Checking…')}
                  </span>
                </div>
              </div>
            )}

            {tab === 'commercial' && (
              <form className="settings-section" onSubmit={applyRules}>
                <div className="settings-head">
                  <h4>{tr('Commercial & Tax Rules')}</h4>
                  <p>{tr('Workspace defaults for contract terms, certificates and tax working papers. Each project keeps its own saved contract terms.')}</p>
                </div>

                <div className="settings-grid">
                  <label className="settings-field" htmlFor="settings-vat">
                    <span>{tr('Default VAT %')}</span>
                    <input
                      id="settings-vat"
                      className="input"
                      type="number"
                      min="0"
                      max="100"
                      step="0.001"
                      value={rules.vatPercent}
                      onChange={event => setRules(current => ({ ...current, vatPercent: event.target.value }))}
                    />
                  </label>
                  <label className="settings-field" htmlFor="settings-withholding">
                    <span>{tr('Withholding %')}</span>
                    <input
                      id="settings-withholding"
                      className="input"
                      type="number"
                      min="0"
                      max="100"
                      step="0.001"
                      value={rules.withholdingPercent}
                      onChange={event => setRules(current => ({ ...current, withholdingPercent: event.target.value }))}
                    />
                  </label>
                  <label className="settings-field" htmlFor="settings-retention">
                    <span>{tr('Retention %')}</span>
                    <input
                      id="settings-retention"
                      className="input"
                      type="number"
                      min="0"
                      max="100"
                      step="0.001"
                      value={rules.retentionPercent}
                      onChange={event => setRules(current => ({ ...current, retentionPercent: event.target.value }))}
                    />
                  </label>
                  <label className="settings-field" htmlFor="settings-currency">
                    <span>{tr('Currency')}</span>
                    <select
                      id="settings-currency"
                      className="input"
                      value={rules.currency}
                      onChange={event => setRules(current => ({ ...current, currency: event.target.value }))}
                    >
                      <option value="ETB">ETB — Ethiopian birr</option>
                    </select>
                  </label>
                </div>

                <div className="settings-actions">
                  <button type="submit" className="btn btn-primary btn-sm" disabled={!rulesDirty}>
                    <Icon name="save" size={12} /> {rulesDirty ? tr('Save rules') : tr('Rules saved')}
                  </button>
                  {rulesDirty && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        const current = getWorkspaceSettings();
                        setRules({
                          vatPercent: current.vatPercent,
                          withholdingPercent: current.withholdingPercent,
                          retentionPercent: current.retentionPercent,
                          currency: current.currency
                        });
                      }}
                    >
                      {tr('Discard changes')}
                    </button>
                  )}
                  <span className="settings-hint">{tr('Saving uses the same pending save as Ctrl+S / ⌘S.')}</span>
                </div>
              </form>
            )}

            {tab === 'security' && (
              <div className="settings-section">
                <div className="settings-head">
                  <h4>{tr('Fayda ID & Security')}</h4>
                  <p>{tr('Two-factor sign-in, password management and the Fayda sign-off verification list.')}</p>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('Two-factor authentication (2FA)')}</strong>
                    <span>
                      {mfa
                        ? mfa.enabled
                          ? `${tr('On for this account')} · ${mfa.recoveryCodesLeft} ${tr('recovery codes left')}${mfa.requiredForRole ? ' · ' + tr('required for your role') : ''}`
                          : `${tr('Off for this account')}${mfa.requiredForRole ? ' · ' + tr('required for your role') : ''}`
                        : tr('Status unavailable.')}
                    </span>
                  </div>
                  <span className={`settings-status ${mfa && mfa.enabled ? 'ok' : 'warn'}`}>
                    <Icon name={mfa && mfa.enabled ? 'shield' : 'alert'} size={13} />
                    {mfa ? (mfa.enabled ? tr('On') : tr('Off')) : '—'}
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => go('account')}>
                    <Icon name="mfa" size={12} /> {tr('Manage 2FA')}
                  </button>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('Password management')}</strong>
                    <span>{tr('Change your password in Account & security. The server checks the current password first.')}</span>
                  </div>
                  <button type="button" className="btn btn-sm" onClick={() => go('account')}>
                    <Icon name="key" size={12} /> {tr('Change password')}
                  </button>
                </div>

                <div className="settings-subhead">
                  <strong>{tr('Fayda sign-off verification list')}</strong>
                  <span>
                    {faydaStatus
                      ? faydaStatus.providerConnected
                        ? tr('Fayda provider connected. References are checked when recorded.')
                        : tr('No Fayda provider is connected. A sign-off is stored as recorded, not machine-checked.')
                      : tr('Verification status unavailable.')}
                  </span>
                </div>

                {faydaError && <div className="settings-alert error" role="alert"><Icon name="alert" size={13} /> {faydaError}</div>}
                {faydaLoading && <p className="settings-hint">{tr('Reading sign-offs…')}</p>}
                {!faydaLoading && signoffs.length === 0 && !faydaError && (
                  <div className="settings-empty">
                    <Icon name="shield" size={16} />
                    <span>{activeProject ? tr('No Fayda sign-off recorded for this project yet.') : tr('Choose a project in the top bar to see its sign-offs.')}</span>
                  </div>
                )}
                {signoffs.length > 0 && (
                  <div className="settings-table-wrap">
                    <table className="data-table settings-table">
                      <thead>
                        <tr>
                          <th>{tr('Person')}</th>
                          <th>{tr('Role')}</th>
                          <th>{tr('ID type')}</th>
                          <th>{tr('Reference')}</th>
                          <th>{tr('Status')}</th>
                          <th>{tr('Recorded')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {signoffs.slice(0, 12).map(row => (
                          <tr key={row.id}>
                            <td className="strong">{row.subjectName || '—'}{row.idEnding ? ` · …${row.idEnding}` : ''}</td>
                            <td>{tr(String(row.subjectRole || '—'))}</td>
                            <td>{row.idType || 'FIN'}</td>
                            <td className="mono">{row.reference || '—'}</td>
                            <td><span className={`settings-pill ${row.status === 'verified' ? 'ok' : row.status === 'failed' ? 'warn' : ''}`}>{tr(String(row.status || 'recorded'))}</span></td>
                            <td>{when(row.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="settings-actions">
                  <button type="button" className="btn btn-sm" onClick={() => go('fayda')}>
                    <Icon name="shield" size={12} /> {tr('Open Fayda sign-off')}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={loadFayda} disabled={faydaLoading}>
                    <Icon name="refresh" size={12} /> {tr('Refresh')}
                  </button>
                </div>
              </div>
            )}

            {tab === 'integrations' && (
              <div className="settings-section">
                <div className="settings-head">
                  <h4>{tr('Webhooks & Integrations')}</h4>
                  <p>{tr('Company webhook endpoints, delivery logs and the KoboToolbox supplier price feed.')}</p>
                </div>

                <div className="settings-subhead">
                  <strong>{tr('Company webhook endpoints')}</strong>
                  <span>
                    {webhookLoading
                      ? tr('Reading endpoints…')
                      : `${webhooks.endpoints.length} ${tr('of')} ${webhooks.maxEndpoints} ${tr('used')}`}
                  </span>
                </div>
                {webhookError && <div className="settings-alert error" role="alert"><Icon name="alert" size={13} /> {webhookError}</div>}
                {!webhookLoading && webhooks.endpoints.length === 0 && !webhookError && (
                  <div className="settings-empty">
                    <Icon name="route" size={16} />
                    <span>{tr('No webhook endpoint yet. Add one in API webhooks.')}</span>
                  </div>
                )}
                {webhooks.endpoints.map(endpoint => (
                  <div className="settings-endpoint" key={endpoint.id}>
                    <div className="settings-endpoint-head">
                      <div className="settings-row-copy">
                        <strong>{endpoint.description || endpoint.url}</strong>
                        <span className="mono settings-url">{endpoint.url}</span>
                      </div>
                      <span className={`settings-pill ${endpoint.active ? 'ok' : 'warn'}`}>
                        {endpoint.active ? tr('Active') : tr('Paused')}
                      </span>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => loadDeliveries(endpoint)}>
                        <Icon name={deliveries[endpoint.id] ? 'minus' : 'clock'} size={12} />
                        {deliveries[endpoint.id] ? tr('Hide deliveries') : tr('Delivery logs')}
                      </button>
                    </div>
                    <span className="settings-hint">
                      {tr('Last delivery')}: {endpoint.lastDeliveryAt ? when(endpoint.lastDeliveryAt) : tr('never')}
                      {endpoint.lastStatus != null ? ` · HTTP ${endpoint.lastStatus}` : ''}
                      {endpoint.events && endpoint.events.length ? ` · ${endpoint.events.join(', ')}` : ` · ${tr('all events')}`}
                    </span>
                    {deliveries[endpoint.id] && (
                      <div className="settings-table-wrap">
                        {deliveries[endpoint.id].length === 0 ? (
                          <p className="settings-hint">{tr('No delivery attempt recorded yet.')}</p>
                        ) : (
                          <table className="data-table settings-table">
                            <thead>
                              <tr><th>{tr('When')}</th><th>{tr('Event')}</th><th>{tr('Status')}</th><th>{tr('Answer')}</th></tr>
                            </thead>
                            <tbody>
                              {deliveries[endpoint.id].slice(0, 8).map(row => (
                                <tr key={row.id}>
                                  <td>{when(row.createdAt)}</td>
                                  <td>{row.event}</td>
                                  <td><span className={`settings-pill ${row.status === 'delivered' ? 'ok' : 'warn'}`}>{tr(String(row.status || '—'))}</span></td>
                                  <td>{row.responseCode != null ? `HTTP ${row.responseCode}` : (row.error || '—')}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                <div className="settings-actions">
                  <button type="button" className="btn btn-sm" onClick={() => go('api-webhooks')}>
                    <Icon name="key" size={12} /> {tr('Manage webhooks')}
                  </button>
                </div>

                <div className="settings-divider" />

                <div className="settings-subhead">
                  <strong>{tr('KoboToolbox supplier price feed')}</strong>
                  <span>{tr('Supplier quotes sent from the KoboToolbox form into the live market benchmark.')}</span>
                </div>
                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('Webhook address')}</strong>
                    <span className="mono settings-url">
                      {typeof window !== 'undefined' ? window.location.origin : ''}/api/kobo-price-webhook
                    </span>
                    <span className="settings-hint">{tr('Send the x-kobo-secret header. The secret is set on the server as KOBO_WEBHOOK_SECRET.')}</span>
                  </div>
                  <span className={`settings-status ${(feed.prices || []).length > 0 ? 'ok' : ''}`}>
                    <Icon name="activity" size={13} />
                    {feed.loading
                      ? tr('Checking…')
                      : `${(feed.prices || []).filter(row => row.source_type === 'KOBO').length} ${tr('recent Kobo quotes')} · ${(feed.stats || []).length} ${tr('benchmark rows')}`}
                  </span>
                </div>
                {feed.error && <div className="settings-alert error" role="alert"><Icon name="alert" size={13} /> {feed.error}</div>}
                <div className="settings-actions">
                  <button type="button" className="btn btn-sm" onClick={() => go('materials')}>
                    <Icon name="activity" size={12} /> {tr('Open live market price benchmarks')}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={runMarketSync} disabled={syncBusy || !isAdmin} title={isAdmin ? '' : tr('Only an administrator can refresh the Conmart index.')}>
                    <Icon name="sync" size={12} /> {syncBusy ? tr('Refreshing…') : tr('Refresh Conmart index')}
                  </button>
                  {syncResult && <span className="settings-hint">{syncResult}</span>}
                </div>
              </div>
            )}

            {tab === 'team' && (
              <div className="settings-section">
                <div className="settings-head">
                  <h4>{tr('Team & Audit Trail')}</h4>
                  <p>{tr('Role management, seat usage and the filterable audit log export.')}</p>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>{tr('Seat usage')}</strong>
                    <span>
                      {me && me.plan
                        ? `${seatUsed} ${tr('of')} ${seatMax == null ? tr('unlimited') : seatMax} ${tr('seats used')} · ${tr(String(me.plan.tier || ''))} ${tr('plan')}`
                        : `${users.length} ${tr('accounts in this workspace')}`}
                    </span>
                  </div>
                  <span className="settings-status">
                    <Icon name="team" size={13} /> {seatUsed}{seatMax == null ? '' : ` / ${seatMax}`}
                  </span>
                </div>

                <div className="settings-subhead settings-subhead--row">
                  <div className="settings-subhead-copy">
                    <strong>{tr('Role management')}</strong>
                    <span>{tr('Viewer reads records, Analyst adds and edits project data, Admin also deletes records and manages access.')}</span>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => go('team')}>
                    <Icon name="team" size={12} /> {tr('Open team & access')}
                  </button>
                </div>
                {teamError && <div className="settings-alert error" role="alert"><Icon name="alert" size={13} /> {teamError}</div>}
                {teamLoading && <p className="settings-hint">{tr('Reading accounts…')}</p>}
                {!teamLoading && users.length > 0 && (
                  <div className="settings-table-wrap">
                    <table className="data-table settings-table">
                      <thead>
                        <tr><th>{tr('Account')}</th><th>{tr('Projects')}</th><th>{tr('Role')}</th></tr>
                      </thead>
                      <tbody>
                        {users.map(user => (
                          <tr key={user.id}>
                            <td>
                              <strong>{user.full_name || user.email}</strong>
                              <span className="settings-subline">{user.email}</span>
                            </td>
                            <td>{user.project_count ?? 0}</td>
                            <td>
                              <select
                                className="input settings-input settings-input--sm"
                                value={user.role}
                                disabled={roleBusy === user.id || (me && me.id === user.id)}
                                aria-label={`${tr('Role')} · ${user.email}`}
                                onChange={event => changeRole(user, event.target.value)}
                              >
                                {ROLES.map(choice => <option key={choice.value} value={choice.value}>{tr(choice.label)}</option>)}
                              </select>
                              {me && me.id === user.id && <span className="settings-subline">{tr('Your own role')}</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="settings-divider" />

                <div className="settings-subhead">
                  <strong>{tr('Filterable audit log export')}</strong>
                  <span>{tr('Export the append-only audit trail as a CSV file for the chosen filters.')}</span>
                </div>
                <div className="settings-grid settings-grid--four">
                  <label className="settings-field" htmlFor="settings-audit-action">
                    <span>{tr('Kind of event')}</span>
                    <select
                      id="settings-audit-action"
                      className="input"
                      value={auditFilters.action}
                      onChange={event => setAuditFilters(current => ({ ...current, action: event.target.value }))}
                    >
                      {AUDIT_FILTERS.map(group => <option key={group.value} value={group.value}>{tr(group.label)}</option>)}
                    </select>
                  </label>
                  <label className="settings-field" htmlFor="settings-audit-actor">
                    <span>{tr('Person')}</span>
                    <input
                      id="settings-audit-actor"
                      className="input"
                      type="text"
                      placeholder={tr('email or name')}
                      value={auditFilters.actor}
                      onChange={event => setAuditFilters(current => ({ ...current, actor: event.target.value }))}
                    />
                  </label>
                  <label className="settings-field" htmlFor="settings-audit-from">
                    <span>{tr('From')}</span>
                    <input
                      id="settings-audit-from"
                      className="input"
                      type="date"
                      value={auditFilters.from}
                      onChange={event => setAuditFilters(current => ({ ...current, from: event.target.value }))}
                    />
                  </label>
                  <label className="settings-field" htmlFor="settings-audit-to">
                    <span>{tr('To')}</span>
                    <input
                      id="settings-audit-to"
                      className="input"
                      type="date"
                      value={auditFilters.to}
                      onChange={event => setAuditFilters(current => ({ ...current, to: event.target.value }))}
                    />
                  </label>
                </div>
                {auditNote && <p className="settings-hint" role="status">{auditNote}</p>}
                <div className="settings-actions settings-actions--audit">
                  <button type="button" className="btn btn-primary btn-sm" onClick={exportAudit} disabled={auditBusy}>
                    <Icon name="download" size={12} /> {auditBusy ? tr('Preparing…') : tr('Download audit CSV')}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => go('audit')}>
                    <Icon name="receipt" size={12} /> {tr('Open audit trail')}
                  </button>
                </div>
              </div>
            )}

            {tab === 'engineering' && (
              <div className="settings-section">
                <div className="settings-head">
                  <h4>{tr('Engineering Defaults & Storage')}</h4>
                  <p>{tr('Default values for engineering checks, storage use for the active project and a full project data backup.')}</p>
                </div>

                <div className="settings-subhead">
                  <strong>{tr('Engineering defaults')}</strong>
                  <span>{tr('Starting values for new checks and Site AI quantity take-offs. You can still change them in each panel.')}</span>
                </div>
                <form className="settings-form" onSubmit={applyEngineering}>
                  <div className="settings-grid">
                    <label className="settings-field" htmlFor="settings-clash-clearance">
                      <span>{tr('Default clash clearance (m)')}</span>
                      <input
                        id="settings-clash-clearance"
                        className="input"
                        type="number"
                        min="0.1"
                        max="500"
                        step="0.1"
                        value={engineering.defaultClashClearance}
                        onChange={event => setEngineering(current => ({ ...current, defaultClashClearance: event.target.value }))}
                      />
                    </label>
                    <label className="settings-field" htmlFor="settings-waste-factor">
                      <span>{tr('Default material waste factor (%)')}</span>
                      <input
                        id="settings-waste-factor"
                        className="input"
                        type="number"
                        min="0"
                        max="100"
                        step="0.1"
                        value={engineering.wasteFactor}
                        onChange={event => setEngineering(current => ({ ...current, wasteFactor: event.target.value }))}
                      />
                    </label>
                  </div>
                  <div className="settings-actions">
                    <button type="submit" className="btn btn-primary btn-sm" disabled={!engineeringDirty}>
                      <Icon name="save" size={12} /> {engineeringDirty ? tr('Save defaults') : tr('Defaults saved')}
                    </button>
                    {engineeringDirty && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          const current = getWorkspaceSettings();
                          setEngineering({
                            defaultClashClearance: current.defaultClashClearance,
                            wasteFactor: current.wasteFactor
                          });
                        }}
                      >
                        {tr('Discard changes')}
                      </button>
                    )}
                    <span className="settings-hint">{tr('Saved on this device and used as the default in engineering panels.')}</span>
                  </div>
                </form>

                <div className="settings-divider" />

                <div className="settings-subhead settings-subhead--row">
                  <div className="settings-subhead-copy">
                    <strong>{tr('Storage usage')}</strong>
                    <span>
                      {activeProject && activeProject.id
                        ? `${tr('Files and records stored for')} ${activeProject.name || activeProject.id}`
                        : tr('Choose a project in the top bar to see storage usage.')}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={loadStorage}
                    disabled={!activeProject || !activeProject.id || storage.state === 'loading'}
                  >
                    <Icon name="refresh" size={12} /> {storage.state === 'loading' ? tr('Reading…') : tr('Refresh')}
                  </button>
                </div>
                {storage.error && <div className="settings-alert error" role="alert"><Icon name="alert" size={13} /> {storage.error}</div>}
                {storage.state === 'loading' && <p className="settings-hint">{tr('Reading storage usage…')}</p>}
                {storage.state === 'ready' && (
                  <>
                    <div className="settings-storage">
                      {storage.items.map(item => (
                        <div className="settings-storage-item" key={item.key}>
                          <span className="settings-storage-label">{item.label}</span>
                          <strong>{item.count} {item.unit}</strong>
                          <span className="settings-storage-size">{item.size}</span>
                        </div>
                      ))}
                    </div>
                    <p className="settings-hint">
                      {tr('Tracked file storage:')} {formatBytes(storage.totalBytes)}. {tr('GIS vector datasets are stored in the project database; BIM model sizes show when the server reports them.')}
                    </p>
                  </>
                )}
                {storage.state === 'idle' && !(activeProject && activeProject.id) && (
                  <div className="settings-empty">
                    <Icon name="database" size={16} />
                    <span>{tr('No active project selected. Pick a project in the top bar, then refresh.')}</span>
                  </div>
                )}

                <div className="settings-divider" />

                <div className="settings-subhead">
                  <strong>{tr('Full project data backup')}</strong>
                  <span>{tr('Download one JSON file with the active project records and metadata. Stored files (BIM models, terrain rasters, evidence attachments) stay on the server.')}</span>
                </div>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={runBackup}
                    disabled={!activeProject || !activeProject.id || backupBusy}
                  >
                    <Icon name="download" size={12} /> {backupBusy ? tr('Preparing backup…') : tr('Export project backup (JSON)')}
                  </button>
                  {backupNote && <span className="settings-hint" role="status">{backupNote}</span>}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
