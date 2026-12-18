import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import Icon from '../ui/Icon';
import BrandMark from '../icons/logo-mark';
import LogoIcon from '../icons/logo-icon';
import FeatureGuidePopup from '../ui/FeatureGuidePopup';
import { answerQuestion } from '../ai/siteAi';
import { buildHostedContext, conversationForModel, draftFromAnswer, shouldUseHostedAi } from '../ai/hosted';
import CommandBar from './CommandBar';
import GuidedTourDrawer from '../components/GuidedTourDrawer';
import SettingsModal from '../components/SettingsModal';
import OfflineQueueDrawer from '../components/OfflineQueueDrawer';
import { getWorkspaceSettings, updateWorkspaceSettings } from './workspaceSettings';
import { runGlobalSave } from './syncStatus';
import { tr } from '../i18n/ui';

const API_URL = process.env.REACT_APP_API_URL || '';

// `labelKey` is what the screen renders; `label` stays as the English fallback so anything
// that reads this constant outside a React tree (tests, command entries) still has a string.
export const NAV_SECTIONS = [
  {
    label: 'Operations',
    labelKey: 'nav.section.operations',
    items: [
      { id: 'dashboard', label: 'Overview', icon: 'overview' },
      { id: 'projects', label: 'Projects', icon: 'projects' },
      { id: 'gis', label: 'Map intelligence', icon: 'map' },
      { id: '3d-viewer', label: 'Digital twin', icon: 'cube' }
    ]
  },
  {
    label: 'Delivery',
    labelKey: 'nav.section.delivery',
    items: [
      { id: 'surveying', label: 'Field survey', icon: 'compass' },
      { id: 'quantity-survey', label: 'Quantity survey', icon: 'clipboard' },
      { id: 'measurements', label: 'Measurements', icon: 'ruler' },
      { id: 'certificates', label: 'Certificates', icon: 'receipt' },
      { id: 'contract-terms', label: 'Contract terms', icon: 'settings' },
      { id: 'machinery', label: 'Machinery & fleet', icon: 'route' },
      { id: 'project-dashboard', label: 'Progress & budget', icon: 'chart' },
      { id: 'schedule', label: 'Schedule & WBS', icon: 'clock' }
    ]
  },
  {
    label: 'Assurance',
    labelKey: 'nav.section.assurance',
    items: [
      { id: 'fraud', label: 'Risk & fraud', icon: 'shield' },
      { id: 'tax-audit', label: 'MoR tax audit', icon: 'receipt' },
      { id: 'api-webhooks', label: 'API webhooks', icon: 'key' },
      { id: 'fayda', label: 'Fayda sign-off', icon: 'shield' },
      { id: 'materials', label: 'Materials', icon: 'box' }
    ]
  },
  {
    label: 'Workspace',
    labelKey: 'nav.section.workspace',
    items: [
      { id: 'bim-import', label: 'BIM import', icon: 'upload' },
      { id: 'team', label: 'Team & access', icon: 'team' },
      { id: 'audit', label: 'Audit trail', icon: 'receipt' },
      { id: 'account', label: 'Account', icon: 'key' }
    ]
  }
];

// Screen ids do not always match their translation key (Map intelligence is `gis`, the
// digital twin is `3d-viewer`), so the pairing is written out rather than guessed.
export const SCREEN_LABEL_KEYS = {
  dashboard: 'nav.dashboard',
  projects: 'nav.projects',
  'project-details': 'nav.projectRecord',
  'new-project': 'nav.newProject',
  gis: 'nav.map',
  '3d-viewer': 'nav.twin',
  surveying: 'nav.survey',
  'quantity-survey': 'nav.qs',
  measurements: 'nav.measurements',
  certificates: 'nav.certificates',
  'contract-terms': 'nav.contractTerms',
  machinery: 'nav.machinery',
  'project-dashboard': 'nav.progress',
  fraud: 'nav.fraud',
  'tax-audit': 'nav.taxAudit',
  'api-webhooks': 'nav.webhooks',
  fayda: 'nav.fayda',
  schedule: 'nav.schedule',
  materials: 'nav.materials',
  'bim-import': 'nav.bim',
  team: 'nav.team',
  audit: 'nav.audit',
  account: 'nav.account'
};

const SCREEN_META = {
  dashboard: { label: 'Overview', section: 'Operations', icon: 'overview' },
  projects: { label: 'Projects', section: 'Operations', icon: 'projects' },
  'project-details': { label: 'Project record', section: 'Projects', icon: 'projects' },
  'new-project': { label: 'New project', section: 'Projects', icon: 'plus' },
  gis: { label: 'Map intelligence', section: 'Operations', icon: 'map' },
  '3d-viewer': { label: 'Digital twin', section: 'Operations', icon: 'cube' },
  surveying: { label: 'Field survey', section: 'Delivery', icon: 'compass' },
  'quantity-survey': { label: 'Quantity survey', section: 'Delivery', icon: 'clipboard' },
  measurements: { label: 'Measurements', section: 'Delivery', icon: 'ruler' },
  certificates: { label: 'Certificates', section: 'Delivery', icon: 'receipt' },
  'contract-terms': { label: 'Contract terms', section: 'Delivery', icon: 'settings' },
  machinery: { label: 'Machinery & fleet', section: 'Delivery', icon: 'route' },
  'project-dashboard': { label: 'Progress & budget', section: 'Delivery', icon: 'chart' },
  fraud: { label: 'Risk & fraud', section: 'Assurance', icon: 'shield' },
  'tax-audit': { label: 'MoR tax audit', section: 'Assurance', icon: 'receipt' },
  'api-webhooks': { label: 'API webhooks', section: 'Assurance', icon: 'key' },
  fayda: { label: 'Fayda sign-off', section: 'Assurance', icon: 'shield' },
  schedule: { label: 'Schedule & WBS', section: 'Delivery', icon: 'clock' },
  materials: { label: 'Materials', section: 'Assurance', icon: 'box' },
  'bim-import': { label: 'BIM import', section: 'Workspace', icon: 'upload' },
  team: { label: 'Team & access', section: 'Workspace', icon: 'team' },
  audit: { label: 'Audit trail', section: 'Workspace', icon: 'receipt' },
  account: { label: 'Account', section: 'Workspace', icon: 'key' }
};

export function Brand({ size = 40, withSub = true }) {
  return (
    <div className="brand">
      <div className="brand-mark brand-mark--vector" style={{ width: size, height: size }}>
        <BrandMark />
      </div>
      <div>
        <span className="brand-word">SiteTracker<span>Pro</span></span>
        {withSub && <span className="brand-sub">{tr('Infrastructure intelligence')}</span>}
      </div>
    </div>
  );
}

function compactMoney(value) {
  const amount = Number(value) || 0;
  if (amount >= 1e9) return `${(amount / 1e9).toFixed(1)}B`;
  if (amount >= 1e6) return `${(amount / 1e6).toFixed(1)}M`;
  if (amount >= 1e3) return `${(amount / 1e3).toFixed(0)}k`;
  return amount.toFixed(0);
}

function CommandPalette({ open, onClose, currentScreen, projects, onNavigate, onSelectProject, onOpenAI, onOpenSettings, sections = NAV_SECTIONS }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const inputRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    const timer = setTimeout(() => inputRef.current?.focus(), 40);
    return () => clearTimeout(timer);
  }, [open]);

  const navResults = useMemo(() => {
    const term = query.trim().toLowerCase();
    return sections.flatMap(section => section.items.map(item => ({ ...item, section: section.label })))
      .filter(item => !term || item.label.toLowerCase().includes(term) || item.section.toLowerCase().includes(term));
  }, [query, sections]);

  const projectResults = useMemo(() => {
    const term = query.trim().toLowerCase();
    return projects.filter(project => !term || String(project.name).toLowerCase().includes(term) || String(project.location || '').toLowerCase().includes(term));
  }, [projects, query]);

  if (!open) return null;

  return (
    <div className="overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="command" role="dialog" aria-modal="true" aria-label={t('nav.dashboard') + ' · ' + t('common.project')}>
        <div className="command-search">
          <Icon name="search" size={17} />
          <input
            ref={inputRef}
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') onClose();
              if (event.key === 'Enter' && navResults[0]) onNavigate(navResults[0].id);
              if (event.key === 'Enter' && !navResults[0] && projectResults[0]) onSelectProject(projectResults[0]);
            }}
            placeholder={tr('Go to a screen, project or action…')}
            aria-label={tr('Search screens and projects')}
          />
          <kbd>ESC</kbd>
        </div>

        <div className="command-list">
          {navResults.length > 0 && (
            <>
              <div className="command-section">{tr('Navigate')}</div>
              {navResults.map(item => (
                <button
                  key={item.id}
                  className="command-item"
                  data-active={currentScreen === item.id ? 'true' : undefined}
                  onClick={() => onNavigate(item.id)}
                >
                  <Icon name={item.icon} size={15} />
                  <span className="command-item-copy">
                    <span className="command-item-title">{item.label}</span>
                    <span className="command-item-sub">{item.section}</span>
                  </span>
                  {currentScreen === item.id && <span className="project-status neutral">{tr("Current")}</span>}
                </button>
              ))}
            </>
          )}

          {projectResults.length > 0 && (
            <>
              <div className="command-section">{tr("Projects")}</div>
              {projectResults.slice(0, 6).map(project => (
                <button key={project.id} className="command-item" onClick={() => onSelectProject(project)}>
                  <Icon name="building" size={15} />
                  <span className="command-item-copy">
                    <span className="command-item-title">{project.name}</span>
                    <span className="command-item-sub">{project.location || tr('No location')} · ETB {compactMoney(project.budget)}</span>
                  </span>
                </button>
              ))}
            </>
          )}

          {!query && (
            <>
              <div className="command-section">{tr("Actions")}</div>
              <button className="command-item" onClick={() => { onClose(); onOpenAI(); }}>
                <Icon name="sparkles" size={15} />
                <span className="command-item-copy">
                  <span className="command-item-title">{tr("Ask Site AI")}</span>
                  <span className="command-item-sub">{tr("Brief, risks and next actions from portfolio data")}</span>
                </span>
              </button>
              <button className="command-item" onClick={() => onNavigate('new-project')}>
                <Icon name="plus" size={15} />
                <span className="command-item-copy">
                  <span className="command-item-title">{tr("Create a project")}</span>
                  <span className="command-item-sub">{tr('Set budget, location and delivery window')}</span>
                </span>
              </button>
              <button className="command-item" onClick={() => { onClose(); onOpenSettings?.(); }}>
                <Icon name="settings" size={15} />
                <span className="command-item-copy">
                  <span className="command-item-title">{tr("Settings")}</span>
                  <span className="command-item-sub">{tr('Workspace, tax rules, security, integrations, team and audit')}</span>
                </span>
              </button>
            </>
          )}

          {navResults.length === 0 && projectResults.length === 0 && (
            <div className="empty bg-contour-pattern" style={{ margin: 8 }}>
              <div className="empty-icon"><Icon name="search" /></div>
              <h4>{tr("Nothing matched")}</h4>
              <p>{tr('Try a module name, a project name or a location.')}</p>
            </div>
          )}
        </div>

        <div className="command-footer">
          <span><kbd>↵</kbd> {tr('open')}</span>
          <span><kbd>ESC</kbd> {tr('close')}</span>
          <span style={{ marginLeft: 'auto' }}>{tr('Search across the workspace')}</span>
        </div>
      </div>
    </div>
  );
}

function IntelligenceDock({ open, onClose, token, projects, activeProject, onNavigate }) {
  const { i18n } = useTranslation();
  const [stats, setStats] = useState(null);
  const [workspace, setWorkspace] = useState({});
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(false);
  const [shareContext, setShareContext] = useState(true);
  const busyRef = useRef(false);
  const threadRef = useRef(null);
  const project = activeProject || projects[0] || null;

  // Escape closes the chat. There is no backdrop any more, so the workspace
  // stays usable behind it and the keyboard still has a way out.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = event => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !token) return;
    let cancelled = false;
    axios.get(`${API_URL}/api/dashboard`, { headers: { Authorization: `Bearer ${token}` } })
      .then(response => { if (!cancelled) setStats(response.data); })
      .catch(() => { if (!cancelled) setStats(null); });
    return () => { cancelled = true; };
  }, [open, token]);

  // Load the records behind the active project so answers cite real progress,
  // quantities, materials, survey points and risk flags rather than a generic brief.
  useEffect(() => {
    if (!open || !token || !project?.id) {
      setWorkspace({});
      return undefined;
    }

    let cancelled = false;
    const headers = { Authorization: `Bearer ${token}` };
    const optional = (url) => axios.get(url, { headers }).catch(() => null);

    setWorkspace({});
    Promise.all([
      optional(`${API_URL}/api/progress/${project.id}`),
      optional(`${API_URL}/api/progress/${project.id}/history`),
      optional(`${API_URL}/api/quantity-survey/${project.id}`),
      optional(`${API_URL}/api/bim/components/${project.id}`),
      optional(`${API_URL}/api/surveying/${project.id}/control-points`),
      optional(`${API_URL}/api/fraud-detection/${project.id}`),
      optional(`${API_URL}/api/bim/${project.id}`),
      optional(`${API_URL}/api/budget/forecast/${project.id}`)
    ]).then(([progress, history, survey, components, points, alerts, models, forecast]) => {
      if (cancelled) return;
      setWorkspace({
        progress: progress?.data || null,
        history: Array.isArray(history?.data) ? history.data : [],
        quantitySurvey: Array.isArray(survey?.data?.items) ? survey.data : null,
        components: Array.isArray(components?.data) ? components.data : [],
        controlPoints: Array.isArray(points?.data) ? points.data : [],
        alerts: Array.isArray(alerts?.data) ? alerts.data : [],
        models: Array.isArray(models?.data) ? models.data : [],
        forecast: forecast?.data || null
      });
    });

    return () => { cancelled = true; };
  }, [open, token, project?.id]);

  useEffect(() => {
    if (threadRef.current) threadRef.current.scrollTop = threadRef.current.scrollHeight;
  }, [messages]);

  const alertCount = Number(stats?.activeAlerts) || 0;
  const totalBudget = projects.reduce((sum, item) => sum + (Number(item.budget) || 0), 0);

  const answerFor = (prompt) => answerQuestion(prompt, {
    projects,
    project,
    stats,
    ...workspace
  });

  const ask = async (prompt) => {
    const question = String(prompt || '').trim();
    if (!question || busyRef.current) return;

    const local = answerFor(question);
    const history = conversationForModel(messages);
    setMessages(current => [...current, { role: 'user', text: question }]);
    setInput('');

    // Record lookups, app help and engineering maths stay deterministic. Open-ended
    // construction practice and unmatched questions go to the hosted model.
    if (!shouldUseHostedAi(local) || !token) {
      setMessages(current => [...current, { role: 'assistant', ...local }]);
      return;
    }

    busyRef.current = true;
    setThinking(true);
    try {
      const response = await axios.post(`${API_URL}/api/ai/chat`, {
        question,
        context: shareContext ? buildHostedContext({ projects, project, stats, ...workspace }) : null,
        history: shareContext ? history : [],
        // Site AI answers in the language the interface is in; the server mirrors it when the
        // question itself is written in Amharic or Afaan Oromo.
        language: i18n.resolvedLanguage || i18n.language || 'en',
        draft: shareContext ? draftFromAnswer(local) : ''
      }, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 45000
      });

      const hosted = {
        text: response.data?.answer || 'The hosted AI returned an empty answer.',
        bullets: Array.isArray(response.data?.bullets) ? response.data.bullets.slice(0, 8) : [],
        followups: local.followups || [],
        tag: shareContext ? `Hosted AI · ${response.data?.model || 'GLM'}` : 'Hosted AI · question only'
      };
      setMessages(current => [...current, { role: 'assistant', ...hosted }]);
    } catch (error) {
      const reason = error.response?.data?.error || 'The hosted AI is unavailable right now.';
      const fallback = local.tag === 'Not enough records'
        ? { ...local, text: `${local.text} ${reason}`, tag: 'Hosted AI unavailable' }
        : { ...local, bullets: [...(local.bullets || []), reason], tag: local.tag };
      setMessages(current => [...current, { role: 'assistant', ...fallback }]);
    } finally {
      busyRef.current = false;
      setThinking(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
      <motion.aside
        className="drawer drawer--chat"
        role="dialog"
        aria-label={tr('Site AI assistant')}
        initial={{ x: 28, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: 28, opacity: 0 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="drawer-head">
          <div className="brand-mark brand-mark--vector brand-mark--icon" style={{ width: 34, height: 34, borderRadius: 10 }}>
            <LogoIcon />
          </div>
          <div className="drawer-head-copy">
            <h3>Site AI</h3>
            <div className="drawer-sub"><span className="status-dot" /> {tr('Grounded records · hosted AI for open questions')}</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label={tr("Close assistant")}><Icon name="x" /></button>
        </div>

        <div className="drawer-body" ref={threadRef}>
          <div className="ai-greeting">
            <span className="ai-greeting-avatar"><Icon name="sparkles" size={15} /></span>
            <div className="ai-greeting-copy">
              <strong>{tr('What can I help you with?')}</strong>
              <p>{tr("Ask about progress, quantities, risk, a take-off or the records behind them.")}</p>
            </div>
          </div>

          <div className="ai-context">
            <div className="ai-context-label"><Icon name="sparkles" size={12} /> {tr('Operational context')}</div>
            <p>{project ? `${project.name} — ${tr('is active. Ask for progress, quantities, risk or an engineering take-off.')}` : tr('No project is active yet. Ask about the workspace or create your first project.')}</p>
            <div className="ai-context-meta">
              <span className="chip">{projects.length} {tr(projects.length === 1 ? 'project' : 'projects')}</span>
              <span className="chip">ETB {compactMoney(totalBudget)}</span>
              <span className="chip">{alertCount} {tr(alertCount === 1 ? 'risk flag' : 'risk flags')}</span>
            </div>
          </div>

          <label className="ai-privacy">
            <input
              type="checkbox"
              checked={shareContext}
              onChange={event => setShareContext(event.target.checked)}
            />
            <span>
              <strong>{tr('Share project summary')}</strong>
              <small>{tr('Progress notes are never sent. Turn this off to send only your question and no chat history.')}</small>
            </span>
          </label>

          {messages.length === 0 && (
            <>
              <div className="ai-suggestions">
                {[
                  'Cost performance of the active project',
                  'Concrete for 10 m³ C25',
                  'Quantities on the active project',
                  'What needs attention?',
                  'Draft an inspection checklist'
                ].map(prompt => (
                  <button key={prompt} className="ai-suggestion" onClick={() => ask(prompt)} disabled={thinking}>
                    <Icon name={prompt.includes('inspection') ? 'clipboard' : prompt.includes('attention') ? 'alert' : prompt.includes('Concrete') ? 'box' : prompt.includes('Quantities') ? 'database' : 'activity'} size={14} />
                    {prompt}
                  </button>
                ))}
              </div>

              <div className="ai-signals">
                <div className="ai-signals-label">{tr('Live signals')}</div>
                <div className="ai-signal">
                  <span className="twin-row-icon done"><Icon name="database" size={12} /></span>
                  <span className="twin-row-copy"><strong>{tr('Portfolio value')}</strong><span>ETB {totalBudget.toLocaleString(undefined, { maximumFractionDigits: 0 })} {tr('across active budgets')}</span></span>
                </div>
                <div className="ai-signal">
                  <span className="twin-row-icon"><Icon name="mapPin" size={12} /></span>
                  <span className="twin-row-copy"><strong>{tr('Site context')}</strong><span>{projects.filter(project => project.location).length} {tr('of')} {projects.length} {tr('projects have a location')}</span></span>
                </div>
                <div className="ai-signal">
                  <span className={`twin-row-icon ${alertCount > 0 ? '' : 'done'}`}><Icon name={alertCount > 0 ? 'alert' : 'shield'} size={12} /></span>
                  <span className="twin-row-copy"><strong>{tr('Payment assurance')}</strong><span>{alertCount > 0 ? `${alertCount} ${tr('risk flags need review')}` : tr('No open payment risk flags')}</span></span>
                </div>
              </div>
            </>
          )}

          <div className="ai-thread" aria-live="polite">
            {messages.map((message, index) => (
              <div key={index} className={`ai-message ${message.role}`}>
                {message.role === 'assistant' ? (
                  <>
                    <p>{message.text}</p>
                    {message.bullets?.length > 0 && (
                      <ul>{message.bullets.map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}</ul>
                    )}
                    {message.tag && <div className="ai-tag">{message.tag}</div>}
                    {message.followups?.length > 0 && (
                      <div className="ai-followup">
                        {message.followups.map(followup => (
                          <button key={followup} onClick={() => ask(followup)}>{followup}</button>
                        ))}
                      </div>
                    )}
                  </>
                ) : message.text}
              </div>
            ))}
            {thinking && (
              <div className="ai-message assistant ai-thinking">
                <span className="ai-dot" /><span className="ai-dot" /><span className="ai-dot" />
                <span>{tr("Asking the hosted AI…")}</span>
              </div>
            )}
          </div>
        </div>

        <form className="ai-compose" onSubmit={event => { event.preventDefault(); if (!thinking) ask(input); }}>
          <textarea
            value={input}
            onChange={event => setInput(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                if (!thinking) ask(input);
              }
            }}
            placeholder={tr("Ask anything about the project or construction…")}
            aria-label={tr('Message Site AI')}
            rows={1}
          />
          <button type="submit" className="ai-send" disabled={!input.trim() || thinking} aria-label={tr('Send message')}><Icon name="arrowRight" size={16} /></button>
        </form>
        <div className="ai-disclaimer">{tr('Grounded in workspace records, with hosted AI for open questions. Progress notes stay out of hosted requests. Verify before acting or certifying work.')}</div>

        {!project && (
          <div style={{ padding: '0 14px 12px' }}>
            <button className="btn btn-primary btn-sm" style={{ width: '100%' }} onClick={() => { onClose(); onNavigate('new-project'); }}>
              <Icon name="plus" size={13} /> {tr('Create a project')}
            </button>
          </div>
        )}
      </motion.aside>
      )}
    </AnimatePresence>
  );
}

const TAB_FOR_SCREEN = {
  dashboard: 'overview',
  gis: 'map',
  '3d-viewer': 'bim',
  surveying: 'terrain',
  'quantity-survey': 'cost',
  'project-dashboard': 'payment'
};

export default function AppShell({
  children,
  currentScreen,
  setCurrentScreen,
  token,
  projects,
  activeProject,
  onSelectProject,
  onLogout,
  onDemoSeeded,
  onOpenEvidence
}) {
  const [commandOpen, setCommandOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [offlineQueueOpen, setOfflineQueueOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourPercent, setTourPercent] = useState(null);
  const [tourRefresh, setTourRefresh] = useState(0);
  const [guideTrigger, setGuideTrigger] = useState(0);
  const { t } = useTranslation();
  const [theme, setTheme] = useState(() => getWorkspaceSettings().gisTheme);
  const [activeTab, setActiveTab] = useState(() => TAB_FOR_SCREEN[currentScreen] || '');
  const baseMeta = SCREEN_META[currentScreen] || SCREEN_META.dashboard;
  const meta = { ...baseMeta, label: t(SCREEN_LABEL_KEYS[currentScreen] || 'nav.dashboard') };

  // Navigation is translated once here so the modules menu, the command palette and the
  // breadcrumb cannot drift apart.
  const navSections = useMemo(() => NAV_SECTIONS.map(section => ({
    ...section,
    label: t(section.labelKey),
    items: section.items.map(item => ({ ...item, label: t(SCREEN_LABEL_KEYS[item.id] || 'nav.dashboard') }))
  })), [t]);

  // The theme is a document-level attribute so the map, glass panels and telemetry bar all
  // re-style together, including the MapLibre controls.
  useEffect(() => {
    document.documentElement.dataset.gisTheme = theme;
    document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
    return () => {
      delete document.documentElement.dataset.gisTheme;
      delete document.documentElement.dataset.theme;
    };
  }, [theme]);

  useEffect(() => {
    const onKey = event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen(true);
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        setAiOpen(true);
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        runGlobalSave();
      }
      if (event.key === '?' && !event.metaKey && !event.ctrlKey) {
        const tag = String(event.target?.tagName || '').toLowerCase();
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          event.preventDefault();
          setGuideTrigger(value => value + 1);
        }
      }
      if (event.key === 'Escape') {
        setCommandOpen(false);
        setAiOpen(false);
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The header shows how far the active project has come, so the guide does not have to be opened
  // to read it. Completion is read from the same endpoint the drawer uses — the records behind the
  // project, never a local counter — and refreshed when the project or the screen changes.
  useEffect(() => {
    if (!token || !activeProject?.id) {
      setTourPercent(null);
      return undefined;
    }
    let cancelled = false;
    axios.get(`${API_URL}/api/demo-tour/${activeProject.id}`, {
      headers: { Authorization: `Bearer ${token}` }
    })
      .then(response => { if (!cancelled) setTourPercent(Number(response.data?.percent) || 0); })
      .catch(() => { if (!cancelled) setTourPercent(null); });
    return () => { cancelled = true; };
  }, [token, activeProject?.id, currentScreen, projects.length, tourRefresh]);

  const locked = commandOpen || aiOpen || settingsOpen;
  useEffect(() => {
    if (!locked) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [locked]);

  const navigate = (screen, tabId) => {
    setCurrentScreen(screen);
    setActiveTab(tabId || TAB_FOR_SCREEN[screen] || '');
    setCommandOpen(false);
    setAiOpen(false);
    setSettingsOpen(false);
  };

  const selectProject = (project) => {
    onSelectProject(project);
    navigate('project-details');
  };

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    updateWorkspaceSettings({ gisTheme: next });
    // Keep the basemap in step unless the operator chose imagery on purpose.
    const current = getWorkspaceSettings().basemap;
    if (['dark', 'light', 'street'].includes(current)) {
      updateWorkspaceSettings({ basemap: next === 'dark' ? 'dark' : 'street' });
    }
  };

  return (
    <div className="app-shell app-shell--command">
      <CommandBar
        token={token}
        currentScreen={currentScreen}
        navigate={navigate}
        meta={meta}
        navSections={navSections}
        projects={projects}
        activeProject={activeProject}
        onSelectProject={selectProject}
        onLogout={onLogout}
        onOpenCommand={() => setCommandOpen(true)}
        onOpenAI={() => setAiOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenEvidence={onOpenEvidence}
        onOpenOfflineQueue={() => setOfflineQueueOpen(true)}
        onOpenGuide={() => setGuideTrigger(value => value + 1)}
        onOpenTour={() => setTourOpen(true)}
        tourPercent={tourPercent}
        theme={theme}
        onToggleTheme={toggleTheme}
        activeTab={activeTab}
      />

      <main className={`app-main${currentScreen === 'gis' ? ' app-main--gis' : ''}${currentScreen === 'dashboard' ? ' app-main--dashboard bg-contour-pattern' : ''}`}>{children}</main>

      <GuidedTourDrawer
        open={tourOpen}
        onClose={() => { setTourOpen(false); setTourRefresh(value => value + 1); }}
        token={token}
        activeProject={activeProject}
        onNavigate={navigate}
        onDemoSeeded={onDemoSeeded}
      />

      <nav className="mobile-bottom" aria-label={tr('Field navigation')}>
        {[
          ['dashboard', t('nav.dashboard'), 'overview'],
          ['gis', t('nav.map'), 'map'],
          ['3d-viewer', t('nav.twin'), 'cube'],
          ['surveying', t('nav.survey'), 'compass']
        ].map(([screen, label, icon]) => (
          <button key={screen} className={`mobile-tab ${currentScreen === screen ? 'active' : ''}`} onClick={() => navigate(screen)}>
            <Icon name={icon} size={18} />
            {label}
          </button>
        ))}
        <button className="mobile-tab" onClick={() => setAiOpen(true)}>
          <Icon name="sparkles" size={18} />
          {tr('Site AI')}
        </button>
      </nav>

      {/* The floating assistant stays on the map workspace only, where it has room beside the
          map. On every other screen it is a ribbon button and a menu item, never over text. */}
      {!aiOpen && currentScreen === 'gis' && (
        <div className="ai-launcher-wrap">
          <div className="ai-launcher-bubble" role="status">{tr('What can I help you with?')}</div>
          <button
            type="button"
            className="ai-launcher"
            onClick={() => setAiOpen(true)}
            aria-label={tr('Open Site AI chat')}
            title={tr("Site AI (Ctrl+J)")}
          >
            <Icon name="sparkles" size={22} />
          </button>
        </div>
      )}

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        currentScreen={currentScreen}
        projects={projects}
        onNavigate={navigate}
        onSelectProject={selectProject}
        onOpenAI={() => setAiOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        sections={navSections}
      />
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        token={token}
        activeProject={activeProject}
        navigate={navigate}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
      <OfflineQueueDrawer open={offlineQueueOpen} onClose={() => setOfflineQueueOpen(false)} />
      <IntelligenceDock
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        token={token}
        projects={projects}
        activeProject={activeProject}
        onNavigate={navigate}
      />
      <FeatureGuidePopup screen={currentScreen} trigger={guideTrigger} onNavigate={navigate} />
    </div>
  );
}
