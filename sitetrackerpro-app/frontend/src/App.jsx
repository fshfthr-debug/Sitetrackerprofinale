
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import GisWorkspace from './gis/GisWorkspace';
import AppShell, { Brand } from './shell/AppShell';
import { clearPendingEdit, registerPendingEdit } from './shell/syncStatus';
import { readOfflineCache, writeOfflineCache } from './offline/fieldSync';
import { getWorkspaceSettings } from './shell/workspaceSettings';
import Icon from './ui/Icon';
import FullScreenButton from './ui/FullScreenButton';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { buildCsv, downloadCsv, safeFilePart, todayStamp } from './csv';
import { CONTROL_POINT_STATUSES, INITIAL_CONTROL_POINT_STATUSES, parseControlPointText, statusLabel } from './controlPoints';
import { loadTwinModelWithConversion, twinModelKind, twinModelUrl } from './bim/twinModel';
import { addStageEnvironment } from './bim/stageEnvironment';
import { sitePointFromTwin } from './bim/siteCoordinates';
import TwinProgressStage from './bim/TwinProgressStage';
import moduleGisPhoto from './assets/module-gis.jpg';
import moduleBimPhoto from './assets/module-bim.jpg';
import moduleSurveyPhoto from './assets/module-survey.jpg';
import moduleCostPhoto from './assets/module-cost.jpg';
import moduleAssurancePhoto from './assets/module-assurance.jpg';
import { tr } from './i18n/ui';
import BaselineTerrainButton from './terrain/BaselineTerrainButton';
import TaxAuditScreen from './components/TaxAuditScreen';
import ScheduleScreen from './components/ScheduleScreen';
import MeasurementScreen from './components/MeasurementScreen';
import EarthworkCalculationDrawer from './components/EarthworkCalculationDrawer';
import CertificatesScreen from './components/CertificatesScreen';
import ProgressReportScreen from './components/ProgressReportScreen';
import DocumentRegisterScreen from './components/DocumentRegisterScreen';
import ContractTermsScreen from './components/ContractTermsScreen';
import FieldEvidenceDrawer from './components/FieldEvidenceDrawer';
import WebhooksScreen from './components/WebhooksScreen';
import FaydaScreen from './components/FaydaScreen';
import { summarizeScheduleVariance, todayIso } from './lib/scheduleVariance';

const BimViewer = React.lazy(() => import('./BimViewer'));

// Relative by default: the CRA dev server proxies /api and /auth to the backend
// (see "proxy" in package.json), and in production the build is served from the
// same origin as the API. Set REACT_APP_API_URL only to point at a separate host.
const API_URL = process.env.REACT_APP_API_URL || '';

// PostgreSQL returns DECIMAL/NUMERIC columns as strings (e.g. "6000.00"), and a
// string has no .toFixed(). Coerce anything before formatting it.
const num = (value) => {
  const parsed = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const fmt = (value, decimals = 0) => num(value).toFixed(decimals);
const money = (value) => num(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ratesMissing = (lines) => (lines || []).some(line => !line.priced);

// ===================== MAIN APPLICATION COMPONENT =====================
export default function SiteTrackerPro() {
  const [currentScreen, setCurrentScreen] = useState(() => (getWorkspaceSettings().defaultLanding === 'gis' ? 'gis' : 'dashboard'));
  // Field evidence is global rather than a screen: on site it is opened over whatever is shown.
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [token, setToken] = useState(localStorage.getItem('token'));
  const [projects, setProjects] = useState([]);
  const [selectedProject, setSelectedProject] = useState(null);
  const [scheduleFocus, setScheduleFocus] = useState(null);
  const [projectsError, setProjectsError] = useState('');
  const [sessionExpired, setSessionExpired] = useState(false);

  // A reset link opens the app as /?reset=<token>. That screen comes first, even
  // when an old session is still stored, so the link always does what it says.
  const [resetToken, setResetToken] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('reset') || '';
  });
  const [resetNotice, setResetNotice] = useState('');

  // Subscribe the root to the language so a switch re-renders the screens too. The shell
  // re-render alone is not enough: its children are elements created here, and React bails
  // out of re-rendering them while those elements keep the same identity, which left every
  // `tr()` call inside a screen showing the previous language until the screen remounted.
  useTranslation();

  const finishReset = (notice = '') => {
    window.history.replaceState({}, '', window.location.pathname);
    setResetToken('');
    setResetNotice(notice);
  };

  useEffect(() => {
    if (token) {
      fetchProjects();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads only when this key changes; the loader is rebuilt every render.
  }, [token]);

  // A token that has expired must send the user back to sign-in. Without this the
  // portfolio simply looked empty, which reads as "my projects are gone". A wrong
  // current password also answers 401, so only the token errors end the session.
  useEffect(() => {
    const interceptor = axios.interceptors.response.use(
      (response) => response,
      (error) => {
        const status = error.response?.status;
        const message = error.response?.data?.error;
        if (status === 401 && (message === 'Invalid token' || message === 'No token')) {
          localStorage.removeItem('token');
          setSessionExpired(true);
          setToken(null);
        }
        return Promise.reject(error);
      }
    );
    return () => axios.interceptors.response.eject(interceptor);
  }, []);

  const fetchProjects = async () => {
    try {
      const response = await axios.get(`${API_URL}/api/projects`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setProjects(response.data);
      writeOfflineCache('projects', response.data);
      setProjectsError('');
      return response.data;
    } catch (err) {
      const cached = readOfflineCache('projects');
      if (Array.isArray(cached) && cached.length > 0) {
        setProjects(cached);
        setProjectsError('');
        return cached;
      }
      console.error('Error fetching projects:', err);
      setProjectsError(err.response?.data?.error || 'Could not load your projects. Check the connection and try again.');
      return null;
    }
  };

  if (resetToken) {
    return <ResetPasswordScreen token={resetToken} onDone={finishReset} />;
  }

  if (!token) {
    return (
      <AuthScreen
        setToken={(nextToken) => { setSessionExpired(false); setResetNotice(''); setToken(nextToken); }}
        sessionExpired={sessionExpired}
        notice={resetNotice}
      />
    );
  }

  const activeProject = selectedProject || projects[0] || null;

  return (
    <AppShell
      currentScreen={currentScreen}
      setCurrentScreen={setCurrentScreen}
      token={token}
      projects={projects}
      activeProject={activeProject}
      onSelectProject={setSelectedProject}
      onOpenEvidence={activeProject ? () => setEvidenceOpen(true) : undefined}
      onLogout={() => { localStorage.removeItem('token'); setToken(null); }}
      onDemoSeeded={(project) => {
        // The reference project arrives after the page loaded, so adopt it straight away: make it
        // the active project and refresh the top-bar list without a reload.
        setSelectedProject(project);
        fetchProjects();
        setCurrentScreen('project-details');
      }}
    >
      {currentScreen === 'dashboard' && (
        <DashboardScreen
          token={token}
          projects={projects}
          activeProject={activeProject}
          setSelectedProject={setSelectedProject}
          setCurrentScreen={setCurrentScreen}
          onOpenDelayedTasks={(project, filter = 'delayed') => {
            if (project) setSelectedProject(project);
            setScheduleFocus({ filter, at: Date.now() });
            setCurrentScreen('schedule');
          }}
        />
      )}
      {currentScreen === 'projects' && <ProjectsScreen token={token} projects={projects} projectsError={projectsError} fetchProjects={fetchProjects} setSelectedProject={setSelectedProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'project-details' && (
        <ProjectDetailsScreen
          token={token}
          project={selectedProject}
          setCurrentScreen={setCurrentScreen}
          onProjectUpdated={(updated) => { setSelectedProject(updated); fetchProjects(); }}
          onProjectDeleted={(id) => {
            setSelectedProject(null);
            setProjects((list) => list.filter((item) => item.id !== id));
            setCurrentScreen('projects');
          }}
        />
      )}
      {currentScreen === 'new-project' && <NewProjectScreen token={token} fetchProjects={fetchProjects} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'bim-import' && <BimImportScreen token={token} projects={projects} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'quantity-survey' && <QuantitySurveyScreen token={token} projects={projects} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'project-dashboard' && <ProjectDashboardScreen token={token} projects={projects} activeProject={activeProject} setCurrentScreen={setCurrentScreen} setSelectedProject={setSelectedProject} />}
      {currentScreen === 'surveying' && <SurveyingControlPointsScreen token={token} projects={projects} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === '3d-viewer' && <ThreeDViewerScreen token={token} projects={projects} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'gis' && (
        <GisWorkspace
          token={token}
          projects={projects}
          activeProject={activeProject}
          onCreateProject={() => setCurrentScreen('new-project')}
          onOpenEvidence={activeProject ? () => setEvidenceOpen(true) : undefined}
        />
      )}
      {currentScreen === 'materials' && <MaterialsDatabaseScreen token={token} projects={projects} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'machinery' && <MachineryFleetScreen token={token} projects={projects} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'fraud' && <FraudDetectionScreen token={token} projects={projects} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'tax-audit' && <TaxAuditScreen token={token} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'api-webhooks' && <WebhooksScreen token={token} />}
      {currentScreen === 'fayda' && <FaydaScreen token={token} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'schedule' && (
        <ScheduleScreen
          token={token}
          activeProject={activeProject}
          setCurrentScreen={setCurrentScreen}
          focus={scheduleFocus}
          onFocusHandled={() => setScheduleFocus(null)}
        />
      )}
      {currentScreen === 'measurements' && <MeasurementScreen token={token} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'certificates' && <CertificatesScreen token={token} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'progress-reports' && <ProgressReportScreen token={token} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'document-register' && <DocumentRegisterScreen token={token} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'contract-terms' && <ContractTermsScreen token={token} activeProject={activeProject} setCurrentScreen={setCurrentScreen} />}
      {currentScreen === 'team' && <TeamScreen token={token} />}
      {currentScreen === 'audit' && <AuditScreen token={token} />}
      {currentScreen === 'account' && <AccountScreen token={token} />}

      {activeProject && (
        <FieldEvidenceDrawer
          token={token}
          projectId={activeProject.id}
          projectName={activeProject.name}
          open={evidenceOpen}
          onClose={() => setEvidenceOpen(false)}
        />
      )}
    </AppShell>
  );
}

// ===================== NO ACTIVE PROJECT =====================
// One explanation for every screen that needs a project. It says where the project comes from
// (the top bar) and gives the two ways out, instead of leaving a screen blank or a form disabled.
function NoProjectState({ icon = 'projects', title, detail, setCurrentScreen }) {
  return (
    <div className="empty bg-contour-pattern">
      <div className="empty-icon"><Icon name={icon} /></div>
      <h4>{title}</h4>
      <p>{detail}</p>
      <p className="helper" style={{ marginTop: 6 }}>
        {tr('No project is active. Choose one from the project list in the top bar — everything on this screen follows it — or create a project first.')}
      </p>
      {setCurrentScreen && (
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 10, flexWrap: 'wrap' }}>
          <button className="btn btn-primary btn-sm" onClick={() => setCurrentScreen('new-project')}>
            <Icon name="plus" size={13} /> {tr('Create a project')}
          </button>
          <button className="btn btn-sm" onClick={() => setCurrentScreen('projects')}>{tr('Open projects')}</button>
        </div>
      )}
    </div>
  );
}

// ===================== AUTHENTICATION SCREEN =====================
function AuthScreen({ setToken, sessionExpired = false, notice = '' }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [company, setCompany] = useState('');
  const [isLogin, setIsLogin] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [resetMessage, setResetMessage] = useState('');
  const [resetDelivery, setResetDelivery] = useState('');
  // Second-factor states: a password-only sign-in lands in one of these instead of the app.
  const [challenge, setChallenge] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [enrollment, setEnrollment] = useState(null);
  const [enrollCode, setEnrollCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState(null);
  const [pendingToken, setPendingToken] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const endpoint = isLogin ? '/auth/login' : '/auth/register';
      const response = await axios.post(`${API_URL}${endpoint}`, {
        email,
        password,
        fullName: !isLogin ? fullName : undefined,
        company: !isLogin ? company.trim() || undefined : undefined
      });

      const data = response.data || {};

      // A password is only the first factor for an account with an authenticator; a role that
      // must use one but has not enrolled yet gets a session that can only finish the setup.
      if (data.mfaRequired) {
        setChallenge(data.challenge);
        setMfaCode('');
        return;
      }
      if (data.mfaSetupRequired) {
        await beginEnrollment(data.token);
        return;
      }

      localStorage.setItem('token', data.token);
      setToken(data.token);
    } catch (err) {
      // The server can return several password problems at once; show them all.
      const data = err.response?.data;
      const detail = Array.isArray(data?.problems) && data.problems.length > 1
        ? data.problems.join(' ')
        : data?.error || err.message;
      setError(detail);
    } finally {
      setBusy(false);
    }
  };

  // Sends the reset link. The reply is the same whether or not the address has an
  // account, so this form cannot be used to discover who is registered.
  const handleForgot = async (e) => {
    e.preventDefault();
    setError('');
    setResetMessage('');
    setBusy(true);
    try {
      const response = await axios.post(`${API_URL}/auth/forgot-password`, { email: email.trim() });
      setResetMessage(response.data?.message || 'If that email address has an account, a reset link is on its way.');
      setResetDelivery(response.data?.delivery || '');
    } catch (err) {
      const data = err.response?.data;
      setError(data?.error || 'Could not send the reset link. Check the connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  // Where to look for the link when mail could not be sent from this deployment.
  const deliveryHint = (delivery) => {
    if (delivery === 'log' || delivery === 'failed') {
      return 'Email sending is not set up on this server, so the link was written to its log. ' +
        'Open the service in Render, choose Logs, and copy the line that starts with [password-reset]. ' +
        'It expires in one hour.';
    }
    return 'The link works once and expires in one hour. If it has not arrived in a few minutes, check your spam folder.';
  };

  const beginEnrollment = async (authToken) => {
    setSetupToken(authToken);
    const response = await axios.post(`${API_URL}/auth/mfa/setup`, {}, {
      headers: { Authorization: `Bearer ${authToken}` }
    });
    setEnrollment(response.data);
  };

  const submitTotp = async (event) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const response = await axios.post(`${API_URL}/auth/login/mfa`, { challenge, code: mfaCode });
      localStorage.setItem('token', response.data.token);
      setToken(response.data.token);
    } catch (err) {
      setError(err.response?.data?.error || 'That code was not accepted. Use the next one from your app.');
    } finally {
      setBusy(false);
    }
  };

  const confirmEnrollment = async (event) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const response = await axios.post(`${API_URL}/auth/mfa/enable`, { code: enrollCode }, {
        headers: { Authorization: `Bearer ${setupToken}` }
      });
      setRecoveryCodes(response.data.recoveryCodes || []);
      setPendingToken(response.data.token);
    } catch (err) {
      setError(err.response?.data?.error || 'That code was not accepted. Wait for the next one and try again.');
    } finally {
      setBusy(false);
    }
  };

  // Administrators finish here rather than in the app, because until they do, their session
  // is allowed to do nothing else.
  if (challenge) {
    return (
      <div className="auth auth-single">
        <section className="auth-panel">
          <div className="auth-form">
            <Brand size={42} />
            <h2>{tr("Enter your code")}</h2>
            <p className="auth-form-sub">
              Open your authenticator app and type the 6-digit code for {email}.
            </p>
            <form onSubmit={submitTotp}>
              <div className="field">
                <label htmlFor="mfa-code">{tr("Authenticator code")}</label>
                <input
                  id="mfa-code"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={11}
                  placeholder="123 456"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  autoFocus
                  required
                />
              </div>
              {error && <div className="auth-error" role="alert">{error}</div>}
              <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
                {busy ? 'Checking…' : 'Sign in'}
              </button>
            </form>
            <div className="auth-switch">
              <button onClick={() => { setChallenge(''); setMfaCode(''); setError(''); }}>
                Use a different account
              </button>
            </div>
            <p className="auth-legal">
              Lost your phone? A recovery code works in the same box, once each.
            </p>
          </div>
        </section>
      </div>
    );
  }

  if (setupToken && enrollment) {
    if (recoveryCodes) {
      return (
        <div className="auth auth-single">
          <section className="auth-panel">
            <div className="auth-form">
              <Brand size={42} />
              <h2>{tr("Save your recovery codes")}</h2>
              <p className="auth-form-sub">{tr("Each one works once, if you lose your phone. They are shown this once only.")}</p>
              <div style={mfaStyles.codes}>
                {recoveryCodes.map(value => <code key={value} style={mfaStyles.code}>{value}</code>)}
              </div>
              <button
                className="btn btn-primary auth-submit"
                onClick={() => {
                  localStorage.setItem('token', pendingToken);
                  setToken(pendingToken);
                }}
              >
                I have saved these — continue <Icon name="arrowRight" size={14} />
              </button>
            </div>
          </section>
        </div>
      );
    }

    return (
      <div className="auth auth-single">
        <section className="auth-panel">
          <div className="auth-form">
            <Brand size={42} />
            <h2>{tr("Set up two-factor")}</h2>
            <p className="auth-form-sub">
              Administrator accounts need a second step at sign-in. Add this key to your
              authenticator app, then type the code it shows.
            </p>
            <div className="field">
              <label>{tr('Setup key for')} {enrollment.account}</label>
              <div style={mfaStyles.secretRow}>
                <code style={mfaStyles.secret}>{enrollment.secret}</code>
                <button type="button" className="btn btn-sm" onClick={() => copyText(enrollment.secret)}>{tr('Copy')}</button>
              </div>
              <span style={mfaStyles.help}>
                In Google Authenticator, Authy, 1Password or Microsoft Authenticator choose
                “enter a setup key”, then “time based”. Keep the app's time to automatic.
              </span>
            </div>
            <form onSubmit={confirmEnrollment}>
              <div className="field">
                <label htmlFor="enroll-code">{tr("Code from the app")}</label>
                <input
                  id="enroll-code"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={11}
                  placeholder="123 456"
                  value={enrollCode}
                  onChange={(e) => setEnrollCode(e.target.value)}
                  required
                />
              </div>
              {error && <div className="auth-error" role="alert">{error}</div>}
              <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
                {busy ? tr('Checking…') : tr('Turn on two-factor')}
              </button>
            </form>
          </div>
        </section>
      </div>
    );
  }

  if (forgot) {
    return (
      <div className="auth auth-single">
        <section className="auth-panel">
          <div className="auth-form">
            <Brand size={42} />
            <h2>{tr("Reset your password")}</h2>
            <p className="auth-form-sub">
              {resetMessage
                ? 'If that address has an account, a link is on its way.'
                : 'Enter the email address you sign in with and we will send a link to choose a new password.'}
            </p>

            {resetMessage ? (
              <>
                <div className="section-note" role="status" style={{ marginBottom: 14 }}>
                  <Icon name="key" size={13} /> {deliveryHint(resetDelivery)}
                </div>
                <button
                  type="button"
                  className="btn btn-primary auth-submit"
                  onClick={() => { setForgot(false); setResetMessage(''); setResetDelivery(''); }}
                >
                  {tr("Back to sign in")}
                </button>
              </>
            ) : (
              <form onSubmit={handleForgot} className="auth-fields">
                <div className="field">
                  <label htmlFor="forgot-email">{tr('Work email')}</label>
                  <input
                    id="forgot-email"
                    className="input"
                    type="email"
                    placeholder="you@company.com"
                    name="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>

                {error && <div className="auth-error" role="alert">{error}</div>}

                <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
                  {busy ? 'Sending…' : 'Send reset link'}
                  {!busy && <Icon name="arrowRight" size={14} />}
                </button>
              </form>
            )}

            {!resetMessage && (
              <div className="auth-switch">
                <button onClick={() => { setForgot(false); setError(''); }}>{tr("Back to sign in")}</button>
              </div>
            )}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="auth bg-contour-pattern">
      <section className="auth-brand">
        <div className="auth-brand-top">
          <Brand size={48} />
        </div>

        <div className="auth-copy">
          <div className="auth-kicker">{tr("Infrastructure intelligence platform")}</div>
          <h1>{tr("Ground truth,")}<br />{tr("meet")} <em>{tr("operational clarity.")}</em></h1>
          <p>
            {tr("One command surface for field evidence, geospatial records, digital twins and commercial assurance. Built for teams accountable for what happens on site.")}
          </p>
          <div className="auth-proof">
            <div><strong>{tr("Field")}</strong><span>{tr("Control points, observations and evidence capture")}</span></div>
            <div><strong>{tr("Spatial")}</strong><span>{tr("Georeferenced layers, terrain and map workflows")}</span></div>
            <div><strong>{tr("Control")}</strong><span>{tr("Quantities, progress and payment risk in one chain")}</span></div>
          </div>
        </div>

        <div className="auth-foot">{tr("SiteTrackerPro · Addis Ababa · Infrastructure operations")}</div>
      </section>

      <section className="auth-panel">
        <div className="auth-form">
          <Brand size={42} />
          <h2>{isLogin ? tr('Welcome back') : tr('Create your workspace')}</h2>
          <p className="auth-form-sub">
            {isLogin ? tr('Sign in to the operating picture.') : tr('Start with a project, then bring your field data into context.')}
          </p>

          {notice && !error && (
            <div className="section-note" style={{ background: 'var(--amber-soft)', borderColor: '#e8d4ae', color: '#7b4a0d' }} role="status">
              <Icon name="key" size={13} /> {notice}
            </div>
          )}

          {sessionExpired && !error && (
            <div className="section-note" style={{ background: 'var(--amber-soft)', borderColor: '#e8d4ae', color: '#7b4a0d' }} role="status">
              <Icon name="clock" size={13} /> {tr("Your session expired. Sign in again to continue where you left off.")}
            </div>
          )}

          <form onSubmit={handleSubmit} className="auth-fields">
            {!isLogin && (
              <div className="field">
                <label htmlFor="auth-name">{tr("Full name")}</label>
                <input
                  id="auth-name"
                  className="input"
                  type="text"
                  placeholder="e.g. Selam Bekele"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  required
                />
              </div>
            )}
            {!isLogin && (
              <div className="field">
                <label htmlFor="auth-company">{tr("Company")}</label>
                <input
                  id="auth-company"
                  className="input"
                  type="text"
                  placeholder="e.g. Timona Geospatial and Survey"
                  autoComplete="organization"
                  value={company}
                  onChange={(e) => setCompany(e.target.value)}
                />
              </div>
            )}
            <div className="field">
              <label htmlFor="auth-email">{tr("Work email")}</label>
              <input
                id="auth-email"
                className="input"
                type="email"
                placeholder="you@company.com"
                name="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="auth-password">{tr("Password")}</label>
              <input
                id="auth-password"
                className="input"
                type="password"
                placeholder="••••••••••••"
                name="password"
                autoComplete={isLogin ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={isLogin ? undefined : 12}
                maxLength={72}
                required
              />
              {!isLogin && (
                <span style={{ color: 'var(--ink-3)', fontSize: 9.5, lineHeight: 1.4 }}>
                  {tr("At least 12 characters. Avoid your email, common passwords or repeated characters.")}
                </span>
              )}
            </div>

            {error && <div className="auth-error" role="alert">{error}</div>}

            <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
              {busy ? tr('Connecting…') : isLogin ? tr('Enter workspace') : tr('Create workspace')}
              {!busy && <Icon name="arrowRight" size={14} />}
            </button>
          </form>

          <div className="auth-switch">
            {isLogin ? tr("Don't have a workspace? ") : tr('Already have a workspace? ')}
            <button onClick={() => { setIsLogin(!isLogin); setError(''); }}>
              {isLogin ? tr('Create one') : tr('Sign in')}
            </button>
          </div>

          {isLogin && (
            <div className="auth-switch" style={{ marginTop: 6 }}>
              <button onClick={() => { setForgot(true); setError(''); }}>{tr("Forgot your password?")}</button>
            </div>
          )}

          <p className="auth-legal">{tr("Access is logged. Survey observations and commercial records remain the authoritative source.")}</p>
        </div>
      </section>
    </div>
  );
}

// ===================== RESET PASSWORD (EMAILED LINK) =====================
// Opened from the link in the reset email: /?reset=<token>. The server decides
// whether the token is still good; this screen collects the new password and
// mirrors the rules so the person sees a problem before the request is sent.
function ResetPasswordScreen({ token, onDone }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problems, setProblems] = useState([]);
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setProblems([]);

    const localProblems = [];
    if (Array.from(password).length < 12) localProblems.push('Use at least 12 characters.');
    if (password !== confirm) localProblems.push('The two passwords do not match.');
    if (localProblems.length > 0) {
      setProblems(localProblems);
      return;
    }

    setBusy(true);
    try {
      const response = await axios.post(`${API_URL}/auth/reset-password`, { token, newPassword: password });
      setSuccess(response.data?.message || 'Password updated. Sign in with your new password.');
      setPassword('');
      setConfirm('');
    } catch (err) {
      const data = err.response?.data;
      setProblems(
        Array.isArray(data?.problems) && data.problems.length > 0
          ? data.problems
          : [data?.error || 'Could not set the new password. The link may have expired - request a new one.']
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth auth-single">
      <section className="auth-panel">
        <div className="auth-form">
          <Brand size={42} />
          <h2>{success ? 'Password set' : 'Choose a new password'}</h2>
          <p className="auth-form-sub">
            {success
              ? 'You can now sign in with the password you just chose.'
              : 'This link works once. Pick something you do not use anywhere else.'}
          </p>

          {success ? (
            <>
              <div className="section-note" role="status" style={{ marginBottom: 14 }}>
                <Icon name="key" size={13} /> {success}
              </div>
              <button
                type="button"
                className="btn btn-primary auth-submit"
                onClick={() => onDone('Your password was updated. Sign in with the new one.')}
              >
                {tr("Back to sign in")}
              </button>
            </>
          ) : (
            <form onSubmit={handleSubmit} className="auth-fields">
              <div className="field">
                <label htmlFor="reset-password">{tr('New password')}</label>
                <input
                  id="reset-password"
                  className="input"
                  type="password"
                  placeholder="••••••••••••"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  minLength={12}
                  maxLength={72}
                  required
                />
                <span style={{ color: 'var(--ink-3)', fontSize: 9.5, lineHeight: 1.4 }}>
                  {tr("At least 12 characters. Avoid your email, common passwords or repeated characters.")}
                </span>
              </div>
              <div className="field">
                <label htmlFor="reset-confirm">{tr("Confirm new password")}</label>
                <input
                  id="reset-confirm"
                  className="input"
                  type="password"
                  placeholder="••••••••••••"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  minLength={12}
                  maxLength={72}
                  required
                />
              </div>

              {problems.length > 0 && (
                <div className="auth-error" role="alert">
                  {problems.length === 1 ? problems[0] : problems.join(' ')}
                </div>
              )}

              <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
                {busy ? 'Saving…' : 'Set new password'}
                {!busy && <Icon name="arrowRight" size={14} />}
              </button>
            </form>
          )}

          {!success && (
            <div className="auth-switch">
              <button onClick={() => onDone('')}>{tr("Back to sign in")}</button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

// ===================== ACCOUNT / CHANGE PASSWORD =====================
// Rotating your own password. The server enforces the same rules; the checks here
// exist so the person sees the problem before the request is sent.
// ===================== TEAM & ACCESS =====================
// Administrators assign one of three roles per account. This screen is a thin client over
// GET /api/users and PATCH /api/users/:id/role; the API is what actually enforces them.
const ROLE_CHOICES = [
  { value: 'viewer', label: 'Viewer', hint: 'Reads every project record, changes nothing.' },
  { value: 'analyst', label: 'Analyst', hint: 'Adds and edits project data, runs analysis and imports.' },
  { value: 'admin', label: 'Admin', hint: 'Also deletes records and manages team access.' }
];

const mfaStyles = {
  secretRow: { display: 'flex', gap: '8px', alignItems: 'center' },
  secret: {
    flex: 1,
    padding: '8px 10px',
    border: '1px solid var(--line)',
    borderRadius: '7px',
    background: 'var(--surface-2)',
    fontSize: '12px',
    letterSpacing: '0.08em',
    wordBreak: 'break-all'
  },
  help: { color: 'var(--ink-3)', fontSize: '9.5px', lineHeight: 1.4 },
  codes: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px', margin: '4px 0 14px' },
  code: {
    padding: '6px 8px',
    border: '1px solid var(--line)',
    borderRadius: '6px',
    background: 'var(--surface-2)',
    fontSize: '11.5px',
    letterSpacing: '0.06em',
    textAlign: 'center'
  }
};

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(String(value));
    return true;
  } catch (err) {
    return false;
  }
}

const EMPTY_MEMBER = { email: '', fullName: '', company: '', role: 'viewer', password: '' };

// Readable words rather than random characters: an administrator has to pass this on, and
// a phrase is easier to hand over accurately than a string of letters and symbols.
const TEMP_WORDS = [
  'orbit', 'gravel', 'lantern', 'copper', 'willow', 'harbor', 'cobalt', 'meadow',
  'bramble', 'saddle', 'quarry', 'pylon', 'tundra', 'marble', 'sorrel', 'ember'
];

function randomIndex(length) {
  const buffer = new Uint32Array(1);
  if (typeof window !== 'undefined' && window.crypto && window.crypto.getRandomValues) {
    window.crypto.getRandomValues(buffer);
    return buffer[0] % length;
  }
  return Math.floor(Math.random() * length);
}

function suggestPassword() {
  const word = () => TEMP_WORDS[randomIndex(TEMP_WORDS.length)];
  return `${word()}-${word()}-${word()}-${100 + randomIndex(900)}`;
}

function roleLabel(role) {
  return tr((ROLE_CHOICES.find(choice => choice.value === role) || ROLE_CHOICES[0]).label);
}

// ===================== AUDIT TRAIL =====================
// Who signed in, who uploaded or deleted what, who changed a role. Administrators only: the
// API refuses everyone else, and this screen says so rather than showing an empty table that
// would look like "nothing has happened".
const AUDIT_LABELS = {
  'auth.login': 'Signed in',
  'auth.login_failed': 'Failed sign-in',
  'auth.mfa_login': 'Signed in with authenticator',
  'auth.mfa_enabled': 'Two-factor turned on',
  'auth.mfa_disabled': 'Two-factor turned off',
  'user.created': 'Account created',
  'user.role_changed': 'Role changed',
  'upload.bim': 'BIM / take-off upload',
  'upload.gis_dataset': 'GIS dataset upload',
  'upload.survey_points': 'Survey points upload',
  'upload.control_points': 'Control points upload',
  'upload.schedule': 'Programme schedule imported',
  'delete.project': 'Project deleted',
  'delete.bim_components': 'Take-off rows deleted',
  'delete.gis_dataset': 'GIS dataset deleted',
  'delete.gis_query': 'Saved query deleted',
  'delete.alignment_point': 'Alignment point deleted',
  'earthwork.calculation_saved': 'Earthwork calculation saved',
  'earthwork.recalculated': 'Earthwork calculation recalculated',
  'earthwork.version_created': 'Earthwork calculation version created',
  'earthwork.linked': 'Earthwork calculation linked to BOQ',
  'earthwork.link_explained': 'Earthwork variance explained',
  'earthwork.link_reviewed': 'Earthwork variance reviewed',
  'earthwork.link_voided': 'Earthwork link voided',
  'earthwork.calculation_voided': 'Earthwork calculation voided',
  'earthwork.settings_updated': 'Earthwork variance settings updated',
  'audit.purge': 'Old audit entries removed'
};

const AUDIT_GROUPS = [
  { value: '', label: 'Everything' },
  { value: 'auth.', label: 'Sign-ins' },
  { value: 'user.', label: 'Accounts and roles' },
  { value: 'upload.', label: 'Uploads' },
  { value: 'delete.', label: 'Deletions' },
  { value: 'earthwork.', label: 'Earthwork evidence' },
  { value: 'audit.', label: 'Retention' }
];

const AUDIT_PAGE_SIZE = 50;

function auditWhen(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

function AuditScreen({ token }) {
  const [events, setEvents] = useState([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState({ action: '', actor: '', from: '', to: '' });
  const [applied, setApplied] = useState({ action: '', actor: '', from: '', to: '' });
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');

  const queryFor = (filters, offset) => ({
    action: filters.action || undefined,
    actor: filters.actor.trim() || undefined,
    from: filters.from || undefined,
    // The end date is a whole day, so a filter of "today" includes what happened this evening.
    to: filters.to ? filters.to + 'T23:59:59' : undefined,
    limit: AUDIT_PAGE_SIZE,
    offset
  });

  useEffect(() => {
    let cancelled = false;
    const headers = { Authorization: `Bearer ${token}` };
    setLoading(true);
    setError('');

    (async () => {
      try {
        const response = await axios.get(`${API_URL}/api/audit`, { headers, params: queryFor(applied, 0) });
        if (cancelled) return;
        setEvents(response.data.events || []);
        setTotal(response.data.total || 0);
        setHasMore(Boolean(response.data.hasMore));
      } catch (err) {
        if (cancelled) return;
        setError(err.response?.status === 403
          ? tr('The audit trail is limited to administrators. Everything else in SiteTrackerPro still works for your account.')
          : (err.response?.data?.error || tr('Could not load the audit trail. Check your connection and try again.')));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [token, applied]);

  const loadMore = async () => {
    setLoadingMore(true);
    setError('');
    try {
      const response = await axios.get(`${API_URL}/api/audit`, {
        headers: { Authorization: `Bearer ${token}` },
        params: queryFor(applied, events.length)
      });
      setEvents(list => list.concat(response.data.events || []));
      setTotal(response.data.total || 0);
      setHasMore(Boolean(response.data.hasMore));
    } catch (err) {
      setError(err.response?.data?.error || tr('Could not load the next page. Please try again.'));
    } finally {
      setLoadingMore(false);
    }
  };

  // The file is built on the server from the filters the screen is showing, so a client receives
  // the whole range rather than the one page that happens to be loaded.
  const exportCsv = async () => {
    setExporting(true);
    setError('');
    setNotice('');
    try {
      const params = queryFor(applied, 0);
      delete params.limit;
      delete params.offset;
      const response = await axios.get(`${API_URL}/api/audit/export.csv`, {
        headers: { Authorization: `Bearer ${token}` },
        params,
        responseType: 'text'
      });
      downloadCsv(`sitetrackerpro-audit-${todayStamp()}.csv`, response.data);
      setNotice(response.headers && response.headers['x-export-truncated'] === 'true'
        ? tr('The file holds the newest 20,000 events. Narrow the dates to download the older ones as well.')
        : tr('The audit trail has been downloaded.'));
    } catch (err) {
      setError(err.response?.data?.error || tr('Could not create the download. Check your connection and try again.'));
    } finally {
      setExporting(false);
    }
  };

  const apply = (event) => {
    event.preventDefault();
    setNotice('');
    setApplied({ ...draft });
  };

  const clear = () => {
    const empty = { action: '', actor: '', from: '', to: '' };
    setNotice('');
    setDraft(empty);
    setApplied(empty);
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Workspace / accountability')}</div>
          <h1 className="page-title">{tr("Audit Trail")}</h1>
          <p className="page-sub">
            {tr('Every sign-in, upload, deletion and role change, newest first. The record is append-only: nothing in the app can edit or remove an entry, and a deleted account leaves its history behind.')}
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setApplied({ ...applied })} disabled={loading}>
            {tr('Refresh')}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={exportCsv} disabled={exporting || loading}>
            <Icon name="download" size={12} /> {exporting ? tr('Preparing…') : tr('Download CSV')}
          </button>
        </div>
      </div>

      <form onSubmit={apply} style={auditStyles.filters}>
        <label style={auditStyles.field}>
          <span style={auditStyles.label}>{tr('Kind of event')}</span>
          <select
            className="input"
            value={draft.action}
            onChange={event => setDraft({ ...draft, action: event.target.value })}
          >
            {AUDIT_GROUPS.map(group => <option key={group.value} value={group.value}>{tr(group.label)}</option>)}
          </select>
        </label>
        <label style={auditStyles.field}>
          <span style={auditStyles.label}>{tr('Person')}</span>
          <input
            className="input"
            value={draft.actor}
            placeholder={tr('email or name')}
            onChange={event => setDraft({ ...draft, actor: event.target.value })}
          />
        </label>
        <label style={auditStyles.field}>
          <span style={auditStyles.label}>{tr('From')}</span>
          <input
            className="input"
            type="date"
            value={draft.from}
            onChange={event => setDraft({ ...draft, from: event.target.value })}
          />
        </label>
        <label style={auditStyles.field}>
          <span style={auditStyles.label}>{tr('To')}</span>
          <input
            className="input"
            type="date"
            value={draft.to}
            onChange={event => setDraft({ ...draft, to: event.target.value })}
          />
        </label>
        <div style={auditStyles.buttons}>
          <button type="submit" className="btn btn-primary btn-sm" disabled={loading}>{tr("Apply")}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={clear}>{tr('Clear')}</button>
        </div>
      </form>

      {error && <p className="helper" style={auditStyles.error}>{error}</p>}
      {notice && !error && <p className="helper">{notice}</p>}

      {loading && <p className="helper">{tr("Loading the audit trail…")}</p>}

      {!loading && !error && events.length === 0 && (
        <div className="panel">
          <div className="panel-body">
            <p className="helper">{tr("Nothing matches yet. Sign-ins, uploads, deletions and role changes appear here as they happen.")}</p>
          </div>
        </div>
      )}

      {!loading && events.length > 0 && (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{tr('When')}</th>
                <th>{tr('Who')}</th>
                <th>{tr("Event")}</th>
                <th>{tr('What happened')}</th>
                <th>{tr("Address")}</th>
              </tr>
            </thead>
            <tbody>
              {events.map(entry => (
                <tr key={entry.id}>
                  <td style={auditStyles.when}>{auditWhen(entry.createdAt)}</td>
                  <td>
                    <strong style={auditStyles.who}>{entry.actorName || entry.actorEmail || tr('Unknown')}</strong>
                    {entry.actorName && entry.actorEmail && (
                      <span style={auditStyles.sub}>{entry.actorEmail}</span>
                    )}
                    {entry.actorRole && <span style={auditStyles.role}>{roleLabel(String(entry.actorRole).toLowerCase())}</span>}
                  </td>
                  <td>
                    <span style={entry.outcome && entry.outcome !== 'success' ? auditStyles.flagged : undefined}>
                      {tr(AUDIT_LABELS[entry.action] || entry.action)}
                    </span>
                    {entry.outcome && entry.outcome !== 'success' && (
                      <span style={auditStyles.outcome}>{tr(entry.outcome.replace(/_/g, ' '))}</span>
                    )}
                  </td>
                  <td style={auditStyles.summary}>{entry.summary}</td>
                  <td style={auditStyles.when}>{entry.ip || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && events.length > 0 && (
        <div style={auditStyles.footer}>
          <span className="helper">
            {fillTemplate(
              tr(total === 1 ? 'Showing {shown} of {total} event.' : 'Showing {shown} of {total} events.'),
              { shown: events.length, total }
            )}
          </span>
          {hasMore && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? tr('Loading…') : tr('Load older events')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const auditStyles = {
  filters: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    gap: '10px',
    marginBottom: '14px'
  },
  field: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '130px' },
  label: {
    fontSize: '9.5px',
    fontWeight: 600,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    color: 'var(--ink-3)'
  },
  buttons: { display: 'flex', gap: '6px' },
  error: { color: 'var(--danger, #b3261e)' },
  when: { whiteSpace: 'nowrap', fontSize: '11px', color: 'var(--ink-2)', fontVariantNumeric: 'tabular-nums' },
  who: { display: 'block', fontSize: '12px' },
  sub: { display: 'block', fontSize: '10.5px', color: 'var(--ink-3)' },
  role: {
    display: 'inline-block',
    marginTop: '3px',
    fontSize: '9px',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    background: 'var(--surface-2)',
    color: 'var(--ink-3)',
    borderRadius: '4px',
    padding: '1px 5px'
  },
  summary: { fontSize: '11.5px', color: 'var(--ink)' },
  flagged: { color: 'var(--copper-strong)', fontWeight: 600 },
  outcome: {
    display: 'inline-block',
    marginLeft: '6px',
    fontSize: '9px',
    textTransform: 'uppercase',
    color: 'var(--ink-3)'
  },
  footer: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '10px' }
};

function TeamScreen({ token }) {
  const [users, setUsers] = useState([]);
  const [me, setMe] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [draft, setDraft] = useState(EMPTY_MEMBER);
  const [adding, setAdding] = useState(false);
  const [invite, setInvite] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const headers = { Authorization: `Bearer ${token}` };

    (async () => {
      try {
        const [meResponse, usersResponse] = await Promise.all([
          axios.get(`${API_URL}/auth/me`, { headers }),
          axios.get(`${API_URL}/api/users`, { headers })
        ]);
        if (cancelled) return;
        setMe(meResponse.data);
        setUsers(usersResponse.data);
      } catch (err) {
        if (cancelled) return;
        setError(err.response?.status === 403
          ? tr('Team access is limited to administrators. Everything else in SiteTrackerPro still works for your account.')
          : (err.response?.data?.error || tr('Could not load the team. Check your connection and try again.')));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [token]);

  const assign = async (user, role) => {
    setError('');
    setNotice('');
    setSavingId(user.id);
    try {
      const response = await axios.patch(
        `${API_URL}/api/users/${user.id}/role`,
        { role },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const updated = response.data.user;
      setUsers(list => list.map(item => (item.id === updated.id ? { ...item, ...updated } : item)));
      const label = tr((ROLE_CHOICES.find(choice => choice.value === role) || ROLE_CHOICES[0]).label);
      setNotice(fillTemplate(tr('{name} is now {role}.'), {
        name: updated.full_name || updated.email,
        role: label
      }));
    } catch (err) {
      setError(err.response?.data?.error || tr('Could not change that role. Please try again.'));
    } finally {
      setSavingId(null);
    }
  };

  const createAccount = async (event) => {
    event.preventDefault();
    setError('');
    setNotice('');
    setInvite(null);

    const localProblems = [];
    if (!draft.email.trim()) localProblems.push(tr('Enter the email address they will sign in with.'));
    if (Array.from(draft.password).length < 12) localProblems.push(tr('Use at least 12 characters for the temporary password.'));
    if (localProblems.length > 0) {
      setError(localProblems.join(' '));
      return;
    }

    setAdding(true);
    try {
      const response = await axios.post(
        `${API_URL}/api/users`,
        {
          email: draft.email.trim(),
          fullName: draft.fullName.trim() || undefined,
          company: draft.company.trim() || undefined,
          role: draft.role,
          password: draft.password
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      const user = response.data.user;
      setUsers(list => [...list, { ...user, project_count: 0 }]);
      setInvite({ email: user.email, password: draft.password });
      setNotice(fillTemplate(tr('{name} is now a member, as {role}.'), {
        name: user.full_name || user.email,
        role: roleLabel(user.role)
      }));
      setDraft(EMPTY_MEMBER);
      setShowAdd(false);
    } catch (err) {
      const data = err.response?.data;
      setError(Array.isArray(data?.problems) && data.problems.length > 1
        ? data.problems.join(' ')
        : (data?.error || tr('Could not create that account. Please try again.')));
    } finally {
      setAdding(false);
    }
  };

  const copyInvite = async (details) => {
    const text = 'SiteTrackerPro\n' +
      (typeof window !== 'undefined' ? window.location.origin : '') + '\n' +
      tr('Email: ') + details.email + '\n' +
      tr('Temporary password: ') + details.password;
    try {
      await navigator.clipboard.writeText(text);
      setNotice(tr('Copied. Send it to them over a channel you trust, and ask them to change it in Account.'));
    } catch (err) {
      setError(tr('Could not copy automatically — select the password above and copy it yourself.'));
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr("Workspace / access control")}</div>
          <h1 className="page-title">{tr("Team & Access")}</h1>
          <p className="page-sub">
            {tr('One role per account. Viewers read every record, analysts add and edit project data, admins also delete records and assign roles. The API refuses anything the role does not allow, whatever the screen offers.')}
          </p>
        </div>
        <div className="page-actions">
          <button
            className={showAdd ? 'btn' : 'btn btn-primary'}
            onClick={() => { setShowAdd(!showAdd); setError(''); }}
          >
            <Icon name={showAdd ? 'minus' : 'plus'} size={14} /> {showAdd ? tr('Cancel') : tr('Add member')}
          </button>
        </div>
      </div>

      {showAdd && (
        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr("Add a member")}</h3>
              <p>{tr('Give them a temporary password and a role. They can sign in straight away and change the password in Account.')}</p>
            </div>
            <span className="panel-eyebrow">{tr("Admin only")}</span>
          </div>
          <div className="panel-body">
            <form onSubmit={createAccount}>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="member-email">{tr("Email they sign in with")}</label>
                  <input
                    id="member-email"
                    className="input"
                    type="email"
                    autoComplete="off"
                    value={draft.email}
                    onChange={event => setDraft(item => ({ ...item, email: event.target.value }))}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="member-role">{tr('Role')}</label>
                  <select
                    id="member-role"
                    style={teamStyles.select}
                    value={draft.role}
                    onChange={event => setDraft(item => ({ ...item, role: event.target.value }))}
                  >
                    {ROLE_CHOICES.map(choice => (
                      <option key={choice.value} value={choice.value}>{tr(choice.label)}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="member-name">{tr('Full name (optional)')}</label>
                  <input
                    id="member-name"
                    className="input"
                    type="text"
                    maxLength={255}
                    value={draft.fullName}
                    onChange={event => setDraft(item => ({ ...item, fullName: event.target.value }))}
                  />
                </div>
                <div className="field">
                  <label htmlFor="member-company">{tr("Company (optional)")}</label>
                  <input
                    id="member-company"
                    className="input"
                    type="text"
                    maxLength={255}
                    value={draft.company}
                    onChange={event => setDraft(item => ({ ...item, company: event.target.value }))}
                  />
                </div>
                <div className="field full">
                  <label htmlFor="member-password">{tr('Temporary password')}</label>
                  <input
                    id="member-password"
                    className="input"
                    type="text"
                    autoComplete="new-password"
                    minLength={12}
                    maxLength={72}
                    value={draft.password}
                    onChange={event => setDraft(item => ({ ...item, password: event.target.value }))}
                    required
                  />
                  <span style={teamStyles.hint}>
                    {tr('At least 12 characters, and not built from their email address. Nothing is emailed — you pass it on yourself, and they change it in Account after signing in.')}
                  </span>
                </div>
              </div>
              <div className="form-actions">
                <button type="submit" className="btn btn-primary" disabled={adding}>
                  <Icon name="plus" size={13} /> {adding ? tr('Creating…') : tr('Create account')}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setDraft(item => ({ ...item, password: suggestPassword() }))}
                >
                  {tr('Suggest a password')}
                </button>
                <span className="toolbar-note">{tr('The role can be changed later in the list below.')}</span>
              </div>
            </form>
          </div>
        </section>
      )}

      {invite && (
        <div style={teamStyles.invite} role="status">
          <div>
            <strong>{invite.email}</strong> {tr('can sign in now. Temporary password:')}
            <code style={teamStyles.code}>{invite.password}</code>
            <span style={teamStyles.hint}>
              {tr('Send it over a channel you trust. They should change it in Account after their first sign-in.')}
            </span>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => copyInvite(invite)}>
            <Icon name="key" size={12} /> {tr('Copy details')}
          </button>
        </div>
      )}

      {error && (
        <div role="alert" style={teamStyles.error}>{error}</div>
      )}
      {notice && <div style={teamStyles.notice}>{notice}</div>}
      {loading && <p style={teamStyles.helper}>{tr('Loading accounts…')}</p>}

      {!loading && me && me.plan && (
        <div style={teamStyles.card} className="team-plan">
          <div style={teamStyles.headRow} className="team-headrow">
            <span>{tr('Plan & access')}</span>
            <span />
            <span />
          </div>
          <div style={{ padding: '12px 16px' }}>
            <strong style={teamStyles.name}>{planLabel(me.plan.tier)} {tr('plan')}</strong>
            <span style={teamStyles.email}>
              {fillTemplate(tr('{used} of {max} seats used'), {
                used: me.plan.seatsUsed,
                max: me.plan.maxSeats == null ? tr('unlimited') : me.plan.maxSeats
              })}
              {' · '}
              {tr('Status:')} {planStatusLabel(me.plan.subscriptionStatus)}
            </span>
            <p style={teamStyles.helper}>
              {me.plan.plansEnforced === false
                ? tr('No plan restriction is switched on for this deployment. Every module below is open.')
                : tr('A module must be in your plan to open. This is what your plan includes today.')}
            </p>
            <div style={planStyles.grid}>
              {me.plan.features.map(feature => (
                <div key={feature.key} style={planStyles.item}>
                  <span style={{ color: feature.included ? 'var(--success)' : 'var(--danger)', fontWeight: 600 }}>
                    {feature.included ? '\u2713' : '\u2717'}
                  </span>
                  <span>{tr(FEATURE_LABELS[feature.key] || feature.key)}</span>
                  {!feature.included && (
                    <span style={planStyles.min}>{tr('needs')} {planLabel(feature.minTier)}</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {!loading && users.length > 0 && (
        <div style={teamStyles.card} className="team-card">
          <div style={teamStyles.headRow} className="team-headrow">
            <span>{tr('Account')}</span>
            <span>{tr("Projects")}</span>
            <span>{tr('Role')}</span>
          </div>
          {users.map(user => {
            const isMe = me && me.id === user.id;
            const saving = savingId === user.id;
            return (
              <div key={user.id} style={teamStyles.row} className="team-row">
                <div style={{ minWidth: 0 }}>
                  <strong style={teamStyles.name}>
                    {user.full_name || user.email.split('@')[0]}
                    {isMe && <span style={teamStyles.you}>{tr('you')}</span>}
                  </strong>
                  <span style={teamStyles.email}>{user.email}</span>
                  {user.company && <span style={teamStyles.email}>{user.company}</span>}
                </div>
                <div style={teamStyles.count} className="team-count">{user.project_count}</div>
                <div className="team-role">
                  <select
                    aria-label={fillTemplate(tr('Role for {email}'), { email: user.email })}
                    value={user.role}
                    disabled={isMe || saving}
                    onChange={event => assign(user, event.target.value)}
                    style={teamStyles.select}
                  >
                    {ROLE_CHOICES.map(choice => (
                      <option key={choice.value} value={choice.value}>{tr(choice.label)}</option>
                    ))}
                  </select>
                  <span style={teamStyles.hint}>
                    {isMe
                      ? tr('Your own role cannot be changed here.')
                      : tr((ROLE_CHOICES.find(choice => choice.value === user.role) || ROLE_CHOICES[0]).hint)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && !error && users.length === 0 && (
        <p style={teamStyles.helper}>{tr('No accounts yet.')}</p>
      )}

      <div style={teamStyles.legend}>
        {ROLE_CHOICES.map(choice => (
          <div key={choice.value} style={teamStyles.legendItem}>
            <strong>{tr(choice.label)}</strong>
            <span>{tr(choice.hint)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

const FEATURE_LABELS = {
  core_gis: 'Core GIS',
  survey_points: 'Survey points',
  materials_bilingual: 'Bilingual materials',
  progress_logs: 'Progress logs',
  machinery_logs: 'Machinery logs',
  project_register: 'Project register',
  cad_bim: '3D BIM / CAD',
  dwg_convert: 'DWG convert',
  dem_terrain: 'Terrain (DEM)',
  field_evidence: 'Field evidence',
  cris_export: 'CRIS export',
  local_rules_ai: 'Local rules AI',
  fraud_engine: 'Risk & fraud',
  market_price_benchmarks: 'Market prices',
  api_webhooks: 'API webhooks',
  fayda_signoff: 'Fayda sign-off'
};

// Plan names as they are sold, so no screen prints a raw tier code.
function planLabel(tier) {
  const labels = { pro: 'Pro', premium: 'Premium', enterprise: 'Enterprise' };
  return labels[tier] || String(tier || '\u2014');
}

function planStatusLabel(status) {
  const labels = { active: 'Active', trial: 'Trial', past_due: 'Payment overdue', suspended: 'Suspended', cancelled: 'Cancelled' };
  return tr(labels[status] || 'Unknown');
}

// A plan refusal carries the module and the plan that includes it. Turn it into one
// sentence, so the screen says what is missing instead of printing a status code.
function tierLockNote(err, fallback) {
  const data = err && err.response && err.response.data;
  if (data && data.code === 'tier_feature_locked') {
    const feature = tr(FEATURE_LABELS[data.feature] || String(data.feature || 'This module').replace(/_/g, ' '));
    return fillTemplate(
      tr('{feature} is part of the {required} plan. Your company is on {current}.'),
      { feature, required: planLabel(data.requiredTier), current: planLabel(data.currentTier) }
    );
  }
  return (data && data.error) || (err && err.message) || fallback;
}

// The plan of the signed-in account. A screen uses it to say what is missing before the user
// fills a form the server cannot accept. Null until it arrives, which reads as "do not block".
function usePlanInfo(token) {
  const [plan, setPlan] = useState(null);
  useEffect(() => {
    let cancelled = false;
    if (!token) return undefined;
    axios.get(`${API_URL}/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
      .then(response => {
        if (!cancelled) setPlan(response.data && response.data.plan ? response.data.plan : null);
      })
      .catch(() => { if (!cancelled) setPlan(null); });
    return () => { cancelled = true; };
  }, [token]);
  return plan;
}

// Unknown feature or unknown plan reads as included, so an older server never locks a screen.
function planIncludes(plan, key) {
  if (!plan || !Array.isArray(plan.features)) return true;
  const feature = plan.features.find(entry => entry.key === key);
  return feature ? feature.included : true;
}

function planNeedsNote(plan, key) {
  const feature = plan && Array.isArray(plan.features)
    ? plan.features.find(entry => entry.key === key)
    : null;
  return fillTemplate(tr('{feature} is part of the {required} plan. Your company is on {current}.'), {
    feature: tr(FEATURE_LABELS[key] || key),
    required: planLabel(feature && feature.minTier),
    current: planLabel(plan && plan.tier)
  });
}

const planStyles = {
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
    gap: '6px 18px',
    marginTop: 8
  },
  item: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--ink)' },
  min: { color: 'var(--ink-3)', fontSize: 10 }
};

const teamStyles = {
  card: {
    background: 'var(--surface)',
    border: '1px solid var(--line)',
    borderRadius: 'var(--radius-md)',
    boxShadow: 'var(--shadow-xs)',
    overflow: 'hidden'
  },
  headRow: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) 90px minmax(200px, 260px)',
    gap: '12px',
    padding: '10px 16px',
    background: 'var(--surface-2)',
    borderBottom: '1px solid var(--line)',
    fontSize: '10px',
    fontWeight: 600,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    color: 'var(--ink-3)'
  },
  row: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) 90px minmax(200px, 260px)',
    gap: '12px',
    alignItems: 'center',
    padding: '14px 16px',
    borderTop: '1px solid var(--line)'
  },
  name: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px' },
  you: {
    fontSize: '9px',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    background: 'var(--copper-soft)',
    color: 'var(--copper-strong)',
    borderRadius: '4px',
    padding: '1px 5px'
  },
  email: { display: 'block', fontSize: '10.5px', color: 'var(--ink-3)', marginTop: '2px' },
  count: { fontSize: '12px', fontVariantNumeric: 'tabular-nums', color: 'var(--ink-2)' },
  select: {
    width: '100%',
    padding: '7px 9px',
    border: '1px solid var(--line-strong)',
    borderRadius: '7px',
    background: 'var(--surface)',
    color: 'var(--ink)',
    fontSize: '11.5px'
  },
  hint: { display: 'block', fontSize: '9.5px', color: 'var(--ink-3)', marginTop: '5px', lineHeight: 1.4 },
  helper: { fontSize: '11px', color: 'var(--ink-3)' },
  error: {
    background: 'var(--danger-soft)',
    border: '1px solid #ecc9c4',
    color: 'var(--danger)',
    padding: '10px 12px',
    borderRadius: '8px',
    fontSize: '11.5px',
    marginBottom: '12px'
  },
  notice: {
    background: 'var(--signal-soft)',
    border: '1px solid #bcdccd',
    color: 'var(--signal-strong)',
    padding: '10px 12px',
    borderRadius: '8px',
    fontSize: '11.5px',
    marginBottom: '12px'
  },
  invite: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: '12px',
    background: 'var(--signal-soft)',
    border: '1px solid #bcdccd',
    color: 'var(--signal-strong)',
    padding: '12px 14px',
    borderRadius: '8px',
    fontSize: '11.5px',
    marginBottom: '12px'
  },
  code: {
    display: 'inline-block',
    marginLeft: '6px',
    padding: '2px 6px',
    borderRadius: '5px',
    background: 'var(--surface)',
    border: '1px solid var(--line)',
    color: 'var(--ink)',
    fontFamily: 'var(--font-mono, monospace)',
    fontSize: '11.5px'
  },
  legend: { display: 'grid', gap: '8px', marginTop: '16px' },
  legendItem: { display: 'flex', gap: '10px', alignItems: 'baseline', fontSize: '10.5px', color: 'var(--ink-3)' }
};

// Two-factor status and enrolment for the signed-in account. Administrators are required to
// keep it on, so this card explains that instead of offering a switch that would refuse.
function TwoFactorPanel({ token }) {
  const [status, setStatus] = useState(null);
  const [enrollment, setEnrollment] = useState(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState(null);
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);

  const headers = { Authorization: `Bearer ${token}` };

  const load = async () => {
    try {
      const response = await axios.get(`${API_URL}/auth/mfa`, { headers });
      setStatus(response.data);
    } catch (err) {
      setProblem(err.response?.data?.error || tr('Could not read the two-factor status.'));
    }
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads only when this key changes; the loader is rebuilt every render.
  useEffect(() => { load(); }, [token]);

  const start = async () => {
    setProblem('');
    setDone('');
    setCodes(null);
    try {
      const response = await axios.post(`${API_URL}/auth/mfa/setup`, {}, { headers });
      setEnrollment(response.data);
    } catch (err) {
      setProblem(err.response?.data?.error || tr('Could not start the setup. Try again.'));
    }
  };

  const confirm = async (event) => {
    event.preventDefault();
    setProblem('');
    setBusy(true);
    try {
      const response = await axios.post(`${API_URL}/auth/mfa/enable`, { code }, { headers });
      setCodes(response.data.recoveryCodes || []);
      setEnrollment(null);
      setCode('');
      setDone(tr('Two-factor is on for this account.'));
      await load();
    } catch (err) {
      setProblem(err.response?.data?.error || tr('That code was not accepted. Wait for the next one.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <div className="panel-head-copy">
          <h3>{tr("Two-factor authentication")}</h3>
          <p>{status ? (status.enabled ? tr('On for this account.') : tr('Off.')) : tr('Checking…')}</p>
        </div>
        <span className="panel-eyebrow">{status && status.requiredForRole ? tr('Required') : tr('Optional')}</span>
      </div>
      <div className="panel-body">
        {problem && (
          <div className="section-note" role="alert" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4', marginBottom: 12 }}>
            <Icon name="alert" size={13} /> {problem}
          </div>
        )}
        {done && (
          <div className="section-note" role="status" style={{ color: 'var(--signal-strong)', background: 'var(--signal-soft)', borderColor: '#b9ddcd', marginBottom: 12 }}>
            <Icon name="checkCircle" size={13} /> {done}
          </div>
        )}

        {status && status.enabled && (
          <p className="helper" style={{ marginTop: 0 }}>
            {status.recoveryCodesLeft} {tr('recovery codes left. A code works once, if you lose your phone.')}
            {status.requiredForRole ? ` ${tr('Administrators must keep this on.')}` : ''}
          </p>
        )}

        {codes && (
          <div style={{ marginBottom: 12 }}>
            <div className="helper" style={{ marginTop: 0 }}>{tr('Save these now — they will not be shown again.')}</div>
            <div style={mfaStyles.codes}>
              {codes.map(value => <code key={value} style={mfaStyles.code}>{value}</code>)}
            </div>
            <button type="button" className="btn btn-sm" onClick={() => copyText(codes.join('\n'))}>
              {tr('Copy all codes')}
            </button>
          </div>
        )}

        {enrollment ? (
          <form onSubmit={confirm}>
            <div className="field">
              <label>{tr('Setup key for')} {enrollment.account}</label>
              <div style={mfaStyles.secretRow}>
                <code style={mfaStyles.secret}>{enrollment.secret}</code>
                <button type="button" className="btn btn-sm" onClick={() => copyText(enrollment.secret)}>{tr('Copy')}</button>
              </div>
              <span style={mfaStyles.help}>
                {tr("Add it to your authenticator app as a time-based key, then type the 6-digit code here.")}
              </span>
            </div>
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="account-mfa-code">{tr("Code from the app")}</label>
              <input
                id="account-mfa-code"
                className="input"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={11}
                placeholder="123 456"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                required
              />
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? tr('Checking…') : tr('Turn on two-factor')}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setEnrollment(null); setProblem(''); }}>
                {tr("Cancel")}
              </button>
            </div>
          </form>
        ) : (
          !codes && (!status || !status.enabled) && (
            <div className="form-actions" style={{ marginTop: 0 }}>
              <button type="button" className="btn btn-primary" onClick={start}>
                <Icon name="shield" size={13} /> {tr('Set up two-factor')}
              </button>
              <span className="toolbar-note">{tr('Needs an authenticator app on your phone.')}</span>
            </div>
          )
        )}
      </div>
    </section>
  );
}

function AccountScreen({ token }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [problems, setProblems] = useState([]);
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const clearFields = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setProblems([]);
    setSuccess('');

    const localProblems = [];
    if (!currentPassword) localProblems.push(tr('Enter your current password.'));
    if (Array.from(newPassword).length < 12) localProblems.push(tr('Use at least 12 characters for the new password.'));
    if (newPassword !== confirmPassword) localProblems.push(tr('The two new passwords do not match.'));
    if (newPassword && newPassword === currentPassword) localProblems.push(tr('Choose a password that is different from your current one.'));
    if (localProblems.length > 0) {
      setProblems(localProblems);
      return;
    }

    setBusy(true);
    try {
      const response = await axios.post(
        `${API_URL}/auth/change-password`,
        { currentPassword, newPassword },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setSuccess(response.data?.message ? tr(response.data.message) : tr('Password updated.'));
      clearFields();
    } catch (err) {
      const data = err.response?.data;
      if (Array.isArray(data?.problems) && data.problems.length > 0) {
        setProblems(data.problems);
      } else {
        setProblems([data?.error || tr('Could not change the password. Please try again.')]);
      }
    } finally {
      setBusy(false);
    }
  };

  const passwordChecks = [
    { label: tr('At least 12 characters'), met: Array.from(newPassword).length >= 12 },
    { label: tr('Confirmation matches'), met: confirmPassword.length > 0 && newPassword === confirmPassword },
    { label: tr('Different from current password'), met: newPassword.length > 0 && newPassword !== currentPassword }
  ];
  const metChecks = passwordChecks.filter(check => check.met).length;

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr("Account / security")}</div>
          <h1 className="page-title">{tr('Account')}</h1>
          <p className="page-sub">
            {tr('Manage the credentials for this workspace. Password changes are verified by the server before they are saved.')}
          </p>
        </div>
      </div>

      <div className="screen-grid">
        <section className="panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr("Change password")}</h3>
              <p>{tr("Choose a password you do not use anywhere else.")}</p>
            </div>
            <Icon name="key" size={14} style={{ color: 'var(--copper)' }} />
          </div>
          <form onSubmit={handleSubmit} className="panel-body">
            <div className="form-grid">
              <div className="field full">
                <label htmlFor="current-password">{tr("Current password")}</label>
                <input
                  id="current-password"
                  className="input"
                  type="password"
                  name="current-password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  maxLength={72}
                  required
                />
              </div>
              <div className="field full">
                <label htmlFor="new-password">{tr('New password')}</label>
                <input
                  id="new-password"
                  className="input"
                  type="password"
                  name="new-password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  minLength={12}
                  maxLength={72}
                  required
                />
              </div>
              <div className="field full">
                <label htmlFor="confirm-password">{tr('Repeat new password')}</label>
                <input
                  id="confirm-password"
                  className="input"
                  type="password"
                  name="confirm-password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  minLength={12}
                  maxLength={72}
                  required
                />
              </div>
            </div>

            {problems.length > 0 && (
              <div className="section-note" role="alert" style={{ marginTop: 14, color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}>
                <Icon name="alert" size={13} />
                <div>
                  <strong>{problems.length > 1 ? tr('Please fix these:') : tr('Password not changed:')}</strong>
                  <ul style={{ margin: '5px 0 0 16px', padding: 0 }}>
                    {problems.map((problem, i) => <li key={i}>{problem}</li>)}
                  </ul>
                </div>
              </div>
            )}

            {success && (
              <div className="section-note" role="status" style={{ marginTop: 14, color: 'var(--signal-strong)', background: 'var(--signal-soft)', borderColor: '#b9ddcd' }}>
                <Icon name="checkCircle" size={13} /> {success}
              </div>
            )}

            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                <Icon name="key" size={13} /> {busy ? tr('Saving…') : tr('Change password')}
              </button>
              <span className="toolbar-note">{tr('You stay signed in on this device.')}</span>
            </div>
          </form>
        </section>

        <div className="stack">
          <TwoFactorPanel token={token} />

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy"><h3>{tr("Password requirements")}</h3><p>{metChecks} / {passwordChecks.length} {tr('met')}</p></div>
              <span className="panel-eyebrow">{tr('Local check')}</span>
            </div>
            <div className="panel-body">
              <div className="requirement-list">
                {passwordChecks.map(check => (
                  <div className={`requirement ${check.met ? 'met' : ''}`} key={check.label}>
                    <Icon name={check.met ? 'checkCircle' : 'minus'} size={12} /> {check.label}
                  </div>
                ))}
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy"><h3>{tr("Session")}</h3><p>{tr('How this change applies.')}</p></div>
              <Icon name="shield" size={14} style={{ color: 'var(--ink-3)' }} />
            </div>
            <div className="panel-body">
              <p className="helper" style={{ marginTop: 0 }}>
                {tr('You stay signed in here. Other devices already signed in keep their session until it expires (7 days).')}
              </p>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

// ===================== DASHBOARD SCREEN =====================
function compactValue(value) {
  const amount = Number(value) || 0;
  if (amount >= 1e9) return `${(amount / 1e9).toFixed(1)}B`;
  if (amount >= 1e6) return `${(amount / 1e6).toFixed(1)}M`;
  if (amount >= 1e3) return `${(amount / 1e3).toFixed(0)}k`;
  return amount.toFixed(0);
}

// Counts a headline number up from its previous value to the new one in 300ms.
// Reduced-motion users see the final value at once.
function CountUp({ value, format = v => String(Math.round(v)), duration = 0.3 }) {
  const reduce = useReducedMotion();
  const target = Number(value) || 0;
  const currentRef = useRef(reduce ? target : 0);
  const [display, setDisplay] = useState(() => (reduce ? target : 0));

  useEffect(() => {
    if (reduce) {
      currentRef.current = target;
      setDisplay(target);
      return undefined;
    }
    const from = currentRef.current;
    if (Math.abs(target - from) < 1e-9) {
      setDisplay(target);
      return undefined;
    }
    let frame;
    let start;
    const tick = now => {
      if (start === undefined) start = now;
      const t = Math.min(1, (now - start) / (duration * 1000));
      const eased = 1 - Math.pow(1 - t, 3);
      const next = from + (target - from) * eased;
      currentRef.current = next;
      setDisplay(next);
      if (t < 1) frame = requestAnimationFrame(tick);
      else { currentRef.current = target; setDisplay(target); }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, reduce, duration]);

  return <>{format(display)}</>;
}

// The module band on the overview: one tile per workspace the app actually opens.
const OVERVIEW_MODULES = [
  {
    screen: 'gis', icon: 'tile-map', photo: moduleGisPhoto, title: 'Map & GIS',
    copy: 'Basemaps, layers and georeferencing that place every record on the site.'
  },
  {
    screen: '3d-viewer', icon: 'tile-bim', photo: moduleBimPhoto, title: '3D BIM / IFC',
    copy: 'Open IFC and DWG models beside the field records they describe.'
  },
  {
    screen: 'surveying', icon: 'tile-terrain', photo: moduleSurveyPhoto, title: 'Terrain & Survey',
    copy: 'Control points, total-station work and ground truth captured in the field.'
  },
  {
    screen: 'quantity-survey', icon: 'tile-cost', photo: moduleCostPhoto, title: 'Cost & Quantities',
    copy: 'Quantities, takeoffs and budget control tied back to the modelled scope.'
  },
  {
    screen: 'fraud', icon: 'tile-assurance', photo: moduleAssurancePhoto, title: 'Payment Assurance',
    copy: 'Risk scoring that compares progress, spend and evidence before certification.'
  }
];

// Quick-action cards on the overview: every built feature that is not on the six-step
// ribbon gets a first-class entry point here.
const QUICK_ACTIONS = [
  {
    screen: 'progress-reports', icon: 'file', title: 'Progress Reports (Daily / Weekly / Monthly)',
    copy: 'One-click daily, weekly and monthly progress report packs with a black-on-white print and PDF view.'
  },
  {
    screen: 'document-register', icon: 'file', title: 'Document & Correspondence Register',
    copy: 'Log controlled drawings and contract documents, then track RFIs, site instructions, variation notices and transmittals with revisions, due dates and attachments.'
  },
  {
    screen: 'schedule', icon: 'clock', title: 'Schedule (MS Project XML)',
    copy: 'Import an MS Project XML plan and read the Gantt with tasks, dates and progress.'
  },
  {
    screen: 'machinery', icon: 'route', title: 'Machinery & fleet logs',
    copy: 'Hours, trips, fuel, rental rates and verification for plant on site.'
  },
  {
    screen: 'materials', icon: 'activity', title: 'Live market price benchmarks',
    copy: 'KoboToolbox supplier quotes and the Conmart index, with 14-day medians by zone.'
  },
  {
    screen: 'fayda', icon: 'shield', title: 'Fayda sign-offs',
    copy: 'Verification list for workers and signatories on the active project.'
  },
  {
    screen: 'tax-audit', icon: 'receipt', title: 'Ministry of Revenue & Peachtree',
    copy: 'MoR tax audit pack and the balanced Peachtree (Sage 50) journal export.'
  },
  {
    screen: 'audit', icon: 'file', title: 'Audit trail',
    copy: 'Append-only record of sign-ins, uploads, deletions and role changes, with CSV export.'
  },
  {
    screen: 'api-webhooks', icon: 'key', title: 'API webhooks',
    copy: 'Company endpoints, signing secrets, test deliveries and delivery logs.'
  },
  {
    screen: 'contract-terms', icon: 'settings', title: 'Contract terms',
    copy: 'Retention, advance recovery, VAT and withholding that value every certificate.'
  }
];

const overviewShortDate = value => {
  if (!value) return '—';
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

function DashboardScreen({ token, projects, activeProject, setSelectedProject, setCurrentScreen, onOpenDelayedTasks }) {
  const [stats, setStats] = useState(null);
  const [signals, setSignals] = useState({});
  const [signalsReady, setSignalsReady] = useState(false);
  const [delayBreakdownOpen, setDelayBreakdownOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    axios.get(`${API_URL}/api/dashboard`, { headers: { Authorization: `Bearer ${token}` } })
      .then(response => { if (!cancelled) setStats(response.data); })
      .catch(() => { if (!cancelled) setStats(null); });
    return () => { cancelled = true; };
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    if (projects.length === 0) {
      setSignals({});
      setSignalsReady(true);
      return undefined;
    }

    const authHeaders = { Authorization: `Bearer ${token}` };
    const optional = (url) => axios.get(url, { headers: authHeaders }).catch(() => null);

    Promise.all(projects.map(async project => {
      const [progressResponse, alertsResponse, scheduleResponse] = await Promise.all([
        optional(`${API_URL}/api/progress/${project.id}`),
        optional(`${API_URL}/api/fraud-detection/${project.id}`),
        optional(`${API_URL}/api/projects/${project.id}/schedule`)
      ]);
      const schedulePack = scheduleResponse?.data || null;
      const scheduleTasks = Array.isArray(schedulePack?.tasks) ? schedulePack.tasks : [];
      return [String(project.id), {
        progress: progressResponse?.data || null,
        alerts: Array.isArray(alertsResponse?.data) ? alertsResponse.data : [],
        variance: summarizeScheduleVariance(scheduleTasks, todayIso())
      }];
    })).then(entries => {
      if (cancelled) return;
      setSignals(Object.fromEntries(entries));
      setSignalsReady(true);
    });

    return () => { cancelled = true; };
  }, [projects, token]);

  const totalBudget = projects.reduce((sum, project) => sum + (Number(project.budget) || 0), 0);
  const projectAlerts = Object.values(signals).reduce((sum, signal) => sum + (signal.alerts?.length || 0), 0);
  const alertCount = Math.max(Number(stats?.activeAlerts) || 0, projectAlerts);
  const reported = projects.filter(project => signals[String(project.id)]?.progress).length;
  const coverage = projects.length ? Math.round((reported / projects.length) * 100) : 0;

  const attention = [];
  projects.forEach(project => {
    const signal = signals[String(project.id)] || {};
    if (!Number(project.budget)) {
      attention.push({
        kind: 'danger', icon: 'alert', title: `${project.name} has no budget`,
        detail: 'Cost performance cannot be measured until a budget is set.',
        action: 'Set budget', screen: 'project-dashboard'
      });
    }
    if (!project.location) {
      attention.push({
        kind: 'warn', icon: 'mapPin', title: `${project.name} has no site location`,
        detail: 'Add a location to anchor records and map context.',
        action: 'Open project', screen: 'project-details', project
      });
    }
    if (signalsReady && !signal.progress) {
      attention.push({
        kind: 'warn', icon: 'activity', title: `${project.name} has no field progress`,
        detail: 'Record physical progress before comparing spend or certifying work.',
        action: 'Record progress', screen: 'project-dashboard'
      });
    }
    if ((signal.alerts || []).length > 0) {
      attention.push({
        kind: 'danger', icon: 'shield', title: `${signal.alerts.length} payment risk flag${signal.alerts.length === 1 ? '' : 's'} on ${project.name}`,
        detail: 'Review the evidence trail before the next certification.',
        action: 'Review flags', screen: 'fraud'
      });
    }
    if (signal.variance && signal.variance.delayedCount > 0) {
      attention.push({
        kind: 'danger', icon: 'clock',
        title: `${signal.variance.delayedCount} delayed task${signal.variance.delayedCount === 1 ? '' : 's'} on ${project.name}`,
        detail: `${signal.variance.atRiskCount} at risk · baseline finish date has passed with work still open.`,
        action: 'View delayed', screen: 'schedule', project, filter: 'delayed'
      });
    } else if (signal.variance && signal.variance.atRiskCount > 0) {
      attention.push({
        kind: 'warn', icon: 'clock',
        title: `${signal.variance.atRiskCount} task${signal.variance.atRiskCount === 1 ? '' : 's'} at risk on ${project.name}`,
        detail: 'Baseline finish is within 7 days and the task is still under 100% complete.',
        action: 'View at risk', screen: 'schedule', project, filter: 'at_risk'
      });
    }
  });

  if (attention.length === 0 && signalsReady) {
    attention.push({
      kind: 'good', icon: 'checkCircle', title: 'No blocking issues in the operating picture',
      detail: 'Budgets, site context and field reporting are present for every active project.',
      action: 'Open portfolio', screen: 'projects'
    });
  }

  const openProject = (project) => {
    setSelectedProject(project);
    setCurrentScreen('project-details');
  };

  const leadProject = activeProject || projects[0];
  const delayEntries = projects.map(project => ({
    project,
    variance: signals[String(project.id)]?.variance || null
  })).filter(entry => entry.variance);
  const activeDelayEntry = delayEntries.find(entry => String(entry.project.id) === String(activeProject?.id)) || null;
  const flaggedDelayEntries = delayEntries
    .filter(entry => (entry.variance.delayedCount + entry.variance.atRiskCount) > 0)
    .sort((a, b) => (b.variance.delayedCount + b.variance.atRiskCount) - (a.variance.delayedCount + a.variance.atRiskCount) || b.variance.delayedCount - a.variance.delayedCount);
  const delayTargetEntry = (activeDelayEntry && (activeDelayEntry.variance.delayedCount + activeDelayEntry.variance.atRiskCount) > 0 ? activeDelayEntry : null)
    || flaggedDelayEntries[0]
    || activeDelayEntry
    || delayEntries[0]
    || null;
  const delayTargetProject = delayTargetEntry?.project || leadProject || null;
  const totalDelayedTasks = flaggedDelayEntries.reduce((sum, entry) => sum + entry.variance.delayedCount, 0);
  const totalAtRiskTasks = flaggedDelayEntries.reduce((sum, entry) => sum + entry.variance.atRiskCount, 0);
  const delayProjectLabel = flaggedDelayEntries.length > 0
    ? (flaggedDelayEntries.length === 1 ? flaggedDelayEntries[0].project.name : `${flaggedDelayEntries.length} ${tr('projects')}`)
    : (delayTargetProject ? delayTargetProject.name : tr('Portfolio'));
  const openScheduleTasks = (project, filter) => {
    if (typeof onOpenDelayedTasks === 'function') {
      onOpenDelayedTasks(project, filter);
    } else {
      if (project) setSelectedProject(project);
      setCurrentScreen('schedule');
    }
  };
  const leadProgress = leadProject ? signals[String(leadProject.id)]?.progress : null;
  const leadPct = leadProgress ? Math.max(0, Math.min(100, Number(leadProgress.progress_percent) || 0)) : null;
  const leadBudget = Number(leadProject?.budget) || 0;
  const leadSpent = Number(leadProgress?.budget_spent) || 0;
  const leadSpendPct = leadBudget > 0 ? Math.max(0, Math.min(100, (leadSpent / leadBudget) * 100)) : 0;
  const leadBurnGap = (leadPct || 0) - leadSpendPct;

  const reduceMotion = useReducedMotion();
  const cardVariants = reduceMotion
    ? { hidden: { opacity: 1 }, show: { opacity: 1 } }
    : {
        hidden: { opacity: 0, y: 10 },
        show: { opacity: 1, y: 0, transition: { duration: 0.28, ease: [0.22, 1, 0.36, 1] } }
      };
  const gridVariants = { hidden: {}, show: { transition: { staggerChildren: 0.045, delayChildren: 0.03 } } };

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr("Operations / live portfolio")}</div>
          <h1 className="page-title">{tr("Infrastructure Overview")}</h1>
          <p className="page-sub">
            {tr("One operating picture across field evidence, spatial records and commercial control.")}
            {' '}
            {new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}
          </p>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => setCurrentScreen('gis')}>
            <Icon name="map" size={14} /> {tr("Open map")}
          </button>
          <button className="btn btn-primary" onClick={() => setCurrentScreen('new-project')}>
            <Icon name="plus" size={14} /> {tr("New project")}
          </button>
        </div>
      </div>

      <motion.div className="kpi-grid" variants={gridVariants} initial="hidden" animate="show">
        <motion.div className="kpi" variants={cardVariants}>
          <div className="kpi-label"><Icon name="building" size={12} /> {tr("Active projects")}</div>
          <div className="kpi-value"><CountUp value={projects.length} /></div>
          <div className="kpi-meta"><strong>{projects.filter(project => project.location).length}</strong> {tr("with site context")}</div>
        </motion.div>
        <motion.div className="kpi" variants={cardVariants}>
          <div className="kpi-label"><Icon name="database" size={12} /> {tr("Portfolio value")}</div>
          <div className="kpi-value"><CountUp value={totalBudget} format={compactValue} /> <small>ETB</small></div>
          <div className="kpi-meta">{totalBudget > 0 ? tr('Across active budgets') : tr('No budgets recorded')}</div>
        </motion.div>
        <motion.div className="kpi" variants={cardVariants}>
          <div className="kpi-label"><Icon name="shield" size={12} /> {tr("Open risk flags")}</div>
          <div className="kpi-value"><CountUp value={alertCount} /></div>
          <div className={`kpi-meta ${alertCount > 0 ? 'warn' : ''}`}>
            <span className={alertCount > 0 ? 'warn' : 'good'}>{alertCount > 0 ? tr('Review required') : tr('All clear')}</span>
            {alertCount > 0 ? ` · ${tr('payment assurance')}` : ` · ${tr('no payment blocks')}`}
          </div>
        </motion.div>
        <motion.div className="kpi" variants={cardVariants}>
          <div className="kpi-label"><Icon name="activity" size={12} /> {tr("Field reporting")}</div>
          <div className="kpi-value"><CountUp value={coverage} /><small>%</small></div>
          <div className="kpi-meta"><strong>{reported}</strong> {tr("of")} {projects.length} {tr("projects reporting")}</div>
        </motion.div>
      </motion.div>

      {delayTargetProject && (
        <div className="overview-delay-wrap">
          <button
            type="button"
            className={`overview-delay-counter${totalDelayedTasks > 0 ? ' is-danger' : totalAtRiskTasks > 0 ? ' is-warn' : ''}`}
            aria-expanded={delayBreakdownOpen}
            aria-controls="overview-delay-breakdown"
            onClick={() => setDelayBreakdownOpen(open => !open)}
            title={delayBreakdownOpen ? tr('Hide delayed and at-risk tasks') : tr('Show delayed and at-risk tasks by project')}
          >
            <span className="overview-delay-counter-icon"><Icon name="alert" size={15} /></span>
            <span className="overview-delay-counter-copy">
              <strong>{tr('Delayed Tasks')}</strong>
              <span>
                {delayProjectLabel} · {totalDelayedTasks > 0
                  ? `${totalDelayedTasks} ${tr('past baseline finish')}`
                  : tr('No delayed tasks')}
                {totalAtRiskTasks > 0 ? ` · ${totalAtRiskTasks} ${tr('at risk')}` : ''}
                {' · '}{delayBreakdownOpen ? tr('Hide breakdown') : tr('View breakdown')}
              </span>
            </span>
            <span className="overview-delay-counter-value">{totalDelayedTasks}</span>
            <Icon name={delayBreakdownOpen ? 'chevronDown' : 'chevronRight'} size={14} className="overview-delay-counter-arrow" />
          </button>

          {delayBreakdownOpen && (
            <div className="overview-delay-breakdown" id="overview-delay-breakdown">
              {!signalsReady ? (
                <div className="overview-delay-empty">
                  <Icon name="clock" size={14} /> {tr('Reading project schedules…')}
                </div>
              ) : flaggedDelayEntries.length === 0 ? (
                <div className="overview-delay-empty">
                  <Icon name="checkCircle" size={14} /> {tr('No delayed or at-risk tasks in the loaded projects.')}
                </div>
              ) : (
                flaggedDelayEntries.map(entry => {
                  const variance = entry.variance;
                  return (
                    <section className="overview-delay-project" key={entry.project.id}>
                      <div className="overview-delay-project-head">
                        <div className="overview-delay-project-name">
                          <strong>{entry.project.name}</strong>
                          <span>{entry.project.location || tr('No location')}</span>
                        </div>
                        <div className="overview-delay-project-actions">
                          <button
                            type="button"
                            className="overview-delay-chip is-delayed"
                            disabled={variance.delayedCount === 0}
                            onClick={() => openScheduleTasks(entry.project, 'delayed')}
                          >
                            {tr('Delayed')} {variance.delayedCount}
                          </button>
                          <button
                            type="button"
                            className="overview-delay-chip is-at-risk"
                            disabled={variance.atRiskCount === 0}
                            onClick={() => openScheduleTasks(entry.project, 'at_risk')}
                          >
                            {tr('At Risk')} {variance.atRiskCount}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => openScheduleTasks(entry.project, variance.delayedCount > 0 ? 'delayed' : 'at_risk')}
                          >
                            {tr('Open schedule')} <Icon name="chevronRight" size={11} />
                          </button>
                        </div>
                      </div>
                      <div className="overview-delay-task-list">
                        {variance.flagged.map(({ task, flag }) => (
                          <button
                            type="button"
                            key={task.id}
                            className={`overview-delay-task is-${flag.status}`}
                            onClick={() => openScheduleTasks(entry.project, flag.status)}
                            title={tr('Open this task in Schedule & WBS')}
                          >
                            <span className="overview-delay-task-wbs">{task.wbs || '—'}</span>
                            <span className="overview-delay-task-name">{task.name}{task.isMilestone ? ` · ${tr('Milestone')}` : ''}</span>
                            <span className="overview-delay-task-date">{tr('Baseline finish')} {overviewShortDate(task.finishDate)}</span>
                            <span className="overview-delay-task-pct">{Number(task.percentComplete || 0).toFixed(0)}%</span>
                            <span className={`sched-flag ${flag.status === 'delayed' ? 'is-delayed' : 'is-at-risk'}`}>
                              <i />{flag.status === 'delayed' ? tr('Delayed') : tr('At Risk')}
                            </span>
                            <span className={`overview-delay-task-detail is-${flag.status}`}>
                              {flag.status === 'delayed'
                                ? `${flag.daysBehind} ${tr(flag.daysBehind === 1 ? 'day' : 'days')} ${tr('behind')}`
                                : flag.daysToFinish === 0
                                  ? tr('Due today')
                                  : `${tr('Due in')} ${flag.daysToFinish} ${tr(flag.daysToFinish === 1 ? 'day' : 'days')}`}
                            </span>
                          </button>
                        ))}
                      </div>
                    </section>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      <section className="module-band">
        <div className="module-band-head">
          <div className="eyebrow">{tr("Modules")}</div>
          <h2 className="module-band-title">{tr("One platform, every stage of the site")}</h2>
          <p className="module-band-sub">
            {tr("Capture, georeference, model and certify in one connected record. Open a module to see the workspace behind the numbers above.")}
          </p>
        </div>
        <motion.div className="module-tiles" variants={gridVariants} initial="hidden" animate="show">
          {OVERVIEW_MODULES.map(module => (
            <motion.article className="module-tile" key={module.screen} variants={cardVariants}>
              <button
                className="module-tile-media"
                onClick={() => setCurrentScreen(module.screen)}
                aria-label={`Open ${module.title}`}
              >
                <img src={module.photo} alt={module.title} loading="lazy" />
                <span className="module-tile-icon"><Icon name={module.icon} size={19} /></span>
              </button>
              <h3 className="module-tile-title">{tr(module.title)}</h3>
              <p className="module-tile-copy">{tr(module.copy)}</p>
              <button className="module-tile-link" onClick={() => setCurrentScreen(module.screen)}>
                {tr("Learn more")} <Icon name="chevronRight" size={11} />
              </button>
            </motion.article>
          ))}
        </motion.div>
      </section>

      <section className="quick-actions" aria-label={tr('Quick actions')}>
        <div className="quick-actions-head">
          <div>
            <div className="eyebrow">{tr('Quick actions')}</div>
            <h2 className="module-band-title">{tr('Every built module, one click away')}</h2>
          </div>
          <p className="module-band-sub">
            {tr('Jump straight to schedules, fleet logs, market prices, sign-offs, tax exports, webhooks and the audit trail.')}
          </p>
        </div>
        <div className="quick-action-grid">
          {QUICK_ACTIONS.map(action => (
            <button
              type="button"
              className="quick-action-card"
              key={action.screen + action.title}
              onClick={() => setCurrentScreen(action.screen)}
            >
              <span className="quick-action-icon"><Icon name={action.icon} size={15} /></span>
              <span className="quick-action-copy">
                <strong>{tr(action.title)}</strong>
                <span>{tr(action.copy)}</span>
              </span>
              <Icon name="chevronRight" size={13} />
            </button>
          ))}
        </div>
      </section>

      <div className="dash-grid">
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Needs attention")}</h3>
                <p>{tr("What changed, what is missing and what to do next.")}</p>
              </div>
              <button className="panel-action" onClick={() => setCurrentScreen('fraud')}>
                {tr("Risk register")} <Icon name="chevronRight" size={12} />
              </button>
            </div>
            <div className="panel-body">
              {!signalsReady && projects.length > 0 ? (
                <div className="attention-item">
                  <div className="attention-icon"><Icon name="clock" size={14} /></div>
                  <div className="attention-copy">
                    <div className="attention-title">{tr("Reading field and commercial records…")}</div>
                    <div className="attention-detail">{tr("The attention list will update as records load.")}</div>
                  </div>
                </div>
              ) : attention.length === 0 ? (
                <div className="empty bg-contour-pattern">
                  <div className="empty-icon"><Icon name="checkCircle" /></div>
                  <h4>{tr("No active projects yet")}</h4>
                  <p>{tr("Create a project to start an evidence chain from field capture to payment assurance.")}</p>
                  <button className="btn btn-primary btn-sm" onClick={() => setCurrentScreen('new-project')}>
                    <Icon name="plus" size={13} /> {tr("Create project")}
                  </button>
                </div>
              ) : (
                <div className="attention-list">
                  {attention.slice(0, 4).map((item, index) => (
                    <div className="attention-item" key={`${item.title}-${index}`}>
                      <div className={`attention-icon ${item.kind === 'good' ? 'good' : item.kind}`}>
                        <Icon name={item.icon} size={14} />
                      </div>
                      <div className="attention-copy">
                        <div className="attention-title">{tr(item.title)}</div>
                        <div className="attention-detail">{tr(item.detail)}</div>
                      </div>
                      <button
                        className="attention-action"
                        onClick={() => {
                          if (item.screen === 'schedule' && typeof onOpenDelayedTasks === 'function') {
                            onOpenDelayedTasks(item.project, item.filter || 'delayed');
                            return;
                          }
                          if (item.project) setSelectedProject(item.project);
                          setCurrentScreen(item.screen);
                        }}
                      >
                        {tr(item.action)}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Project portfolio")}</h3>
                <p>{tr("Operational status, value and the next action for each site.")}</p>
              </div>
              <button className="panel-action" onClick={() => setCurrentScreen('projects')}>
                {tr("View all")} <Icon name="chevronRight" size={12} />
              </button>
            </div>
            <div className="panel-body flush">
              {projects.length === 0 ? (
                <div className="empty bg-contour-pattern" style={{ margin: 14 }}>
                  <div className="empty-icon"><Icon name="projects" /></div>
                  <h4>{tr("Your portfolio is empty")}</h4>
                  <p>{tr("Add the first project to give field, spatial and commercial records a home.")}</p>
                  <button className="btn btn-primary btn-sm" onClick={() => setCurrentScreen('new-project')}>
                    <Icon name="plus" size={13} /> {tr('New project')}
                  </button>
                </div>
              ) : (
                <div className="project-list">
                  {projects.slice(0, 6).map((project, index) => {
                    const signal = signals[String(project.id)] || {};
                    const progress = signal.progress;
                    const pct = progress ? Math.max(0, Math.min(100, Number(progress.progress_percent) || 0)) : null;
                    const needsAttention = !Number(project.budget) || (signalsReady && !progress) || (signal.alerts || []).length > 0 || Boolean(signal.variance && (signal.variance.delayedCount + signal.variance.atRiskCount) > 0);
                    return (
                      <button className="project-row" key={project.id} onClick={() => openProject(project)}>
                        <div className="project-avatar">
                          <Icon name={index % 3 === 0 ? 'building' : index % 3 === 1 ? 'mapPin' : 'route'} size={16} />
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="project-name">{project.name}</div>
                          <div className="project-meta">
                            <span>{project.location || tr('Location missing')}</span>
                            <span>·</span>
                            <span>{pct === null ? tr('Progress not recorded') : `${fmt(pct, 0)}${tr('% complete')}`}</span>
                          </div>
                        </div>
                        <div className="project-money">
                          {Number(project.budget) ? `${compactValue(project.budget)}` : '—'}
                          <span>{tr("ETB budget")}</span>
                        </div>
                        <span className={`project-status ${needsAttention ? 'attention' : ''}`}>
                          <span className="status-dot" style={{ width: 4, height: 4, boxShadow: 'none', background: needsAttention ? 'currentColor' : undefined }} />
                          {needsAttention ? tr('Attention') : tr('On track')}
                        </span>
                        <Icon name="chevronRight" size={15} className="project-arrow" />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Commercial control")}</h3>
                <p>{tr("Physical progress against recorded spend")}{leadProject ? ` · ${leadProject.name}` : ''}.</p>
              </div>
              <button className="panel-action" onClick={() => setCurrentScreen('project-dashboard')}>
                {tr("Open ledger")} <Icon name="chevronRight" size={12} />
              </button>
            </div>
            <div className="panel-body">
              <div className="meter-block">
                <div className="meter-head"><span>{tr("Physical progress")}</span><strong>{leadPct === null ? tr('Not recorded') : `${fmt(leadPct, 1)}%`}</strong></div>
                <div className="meter-track"><div className="meter-fill" style={{ width: `${leadPct || 0}%` }} /></div>
              </div>
              <div className="meter-block">
                <div className="meter-head"><span>{tr("Budget used")}</span><strong>{leadBudget > 0 ? `${fmt(leadSpendPct, 1)}%` : tr('No budget')}</strong></div>
                <div className="meter-track"><div className={`meter-fill ${leadSpendPct > (leadPct || 0) ? 'warn' : 'copper'}`} style={{ width: `${leadSpendPct}%` }} /></div>
              </div>
              <div className={`commercial-note ${leadPct === null || leadBurnGap < -1 ? 'warn' : ''}`}>
                <Icon name={leadPct === null ? 'alert' : leadBurnGap < -1 ? 'alert' : 'checkCircle'} size={12} />
                <span>
                  {leadPct === null
                    ? tr('No physical progress has been recorded, so cost performance cannot be certified.')
                    : leadBurnGap < -1
                      ? `${tr('Spend is')} ${fmt(Math.abs(leadBurnGap), 1)} ${tr('points ahead of physical progress. Review before certification.')}`
                      : tr('Physical progress and recorded spend are broadly aligned.')}
                </span>
              </div>
            </div>
          </section>
        </div>

        <div className="stack">
          <section className="panel brief">
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Operational brief")}</h3>
                <p>{tr("Site AI · grounded in current records")}</p>
              </div>
              <div className="brief-label"><span className="brief-live" /> {tr("Live")}</div>
            </div>
            <div className="panel-body">
              <div className="brief-copy">
                {leadProject ? (
                  <>
                    <em>{leadProject.name}</em> {tr("is the active site.")}
                    {leadPct === null
                      ? ` ${tr('Field progress is not recorded yet, so cost performance cannot be certified.')}`
                      : ` ${tr('Work is')} ${fmt(leadPct, 0)}${tr('% complete and the evidence chain is available for review.')}`}
                  </>
                ) : (
                  <>{tr("The workspace is ready. Add a project to begin the evidence chain from ground control to payment assurance.")}</>
                )}
              </div>

              <div className="brief-checks">
                <div className={`brief-check ${alertCount > 0 ? 'warn' : ''}`}>
                  <Icon name={alertCount > 0 ? 'alert' : 'checkCircle'} size={13} />
                  <span><strong>{alertCount > 0 ? `${alertCount} risk flag${alertCount === 1 ? '' : 's'}` : tr('Payment assurance')}</strong> {alertCount > 0 ? tr('need review before the next certificate.') : tr('is clear across the active portfolio.')}</span>
                </div>
                <div className={`brief-check ${reported < projects.length ? 'warn' : ''}`}>
                  <Icon name={reported < projects.length ? 'clock' : 'checkCircle'} size={13} />
                  <span><strong>{tr("Field reporting")}</strong> {reported < projects.length ? `is missing on ${projects.length - reported} project${projects.length - reported === 1 ? '' : 's'}.` : tr('is current for every active project.')}</span>
                </div>
                <div className="brief-check">
                  <Icon name="map" size={13} />
                  <span><strong>{tr("Spatial evidence")}</strong> {projects.some(project => project.location) ? tr('has a site anchor in the portfolio.') : tr('needs a site location before maps can be trusted.')}</span>
                </div>
              </div>

              <div className="brief-actions">
                <button className="btn btn-light btn-sm" onClick={() => setCurrentScreen(leadProject ? 'project-dashboard' : 'new-project')}>
                  {leadProject ? tr('Review progress') : tr('Create project')} <Icon name="arrowRight" size={12} />
                </button>
                <button className="btn btn-dark btn-sm" onClick={() => setCurrentScreen('fraud')}>
                  {tr("Review risk")}
                </button>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Evidence chain")}</h3>
                <p>{tr("Follow the record from ground to payment.")}</p>
              </div>
            </div>
            <div className="panel-body">
              <div className="twin-list">
                {[
                  ['surveying', 'compass', 'Field capture', 'Control points and observations'],
                  ['gis', 'map', 'Spatial context', 'Layers, terrain and georeferencing'],
                  ['3d-viewer', 'cube', 'Digital twin', 'Model, terrain and asset records'],
                  ['fraud', 'shield', 'Payment assurance', 'Risk scoring and evidence review']
                ].map(([screen, icon, title, copy]) => (
                  <button className="twin-row" key={screen} onClick={() => setCurrentScreen(screen)} style={{ background: 'none', borderWidth: 0, borderRight: 0, borderBottom: 0, borderLeft: 0, textAlign: 'left', width: '100%' }}>
                    <span className="twin-row-icon"><Icon name={icon} size={12} /></span>
                    <span className="twin-row-copy"><strong>{tr(title)}</strong><span>{tr(copy)}</span></span>
                    <Icon name="chevronRight" size={12} style={{ color: 'var(--line-strong)' }} />
                  </button>
                ))}
              </div>
            </div>
          </section>
        </div>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div className="panel-head-copy">
            <h3>{tr("Operating model")}</h3>
            <p>{tr("Every record stays connected to the decision it supports.")}</p>
          </div>
        </div>
        <div className="panel-body">
          <div className="stage-grid">
            {[
              ['01', 'Capture', 'Observe the site and preserve field evidence.'],
              ['02', 'Georeference', 'Place every record in a trusted coordinate frame.'],
              ['03', 'Model', 'Connect quantities, terrain and asset identity.'],
              ['04', 'Assure', 'Compare progress, cost and evidence before payment.']
            ].map(([number, title, copy]) => (
              <div className="stage" key={number}>
                <div className="stage-number">{number}</div>
                <div className="stage-title">{tr(title)}</div>
                <div className="stage-copy">{tr(copy)}</div>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

// ===================== BIM IMPORT SCREEN (NEW) =====================
function BimImportScreen({ token, projects, activeProject, setCurrentScreen }) {
  // The project is chosen once, in the command bar; this screen reads it.
  const projectId = activeProject?.id || '';
  const [file, setFile] = useState(null);
  const [paste, setPaste] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);
  const [components, setComponents] = useState([]);

  const authHeaders = { Authorization: `Bearer ${token}` };

  const loadComponents = async (id) => {
    if (!id) { setComponents([]); return; }

    try {
      const response = await axios.get(`${API_URL}/api/bim/components/${id}`, { headers: authHeaders });
      setComponents(response.data);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    }
  };

  useEffect(() => {
    loadComponents(projectId);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads only when this key changes; the loader is rebuilt every render.
  }, [projectId]);

  const handleUpload = async (e) => {
    e.preventDefault();
    if (!projectId) { setError(tr('Choose a project in the top bar first.')); return; }
    if (!file) { setError(tr('Choose a CSV or TSV take-off file first.')); return; }

    const form = new FormData();
    form.append('file', file);
    form.append('projectId', projectId);

    setBusy(true); setError(''); setReport(null);

    try {
      const response = await axios.post(`${API_URL}/api/bim/import`, form, { headers: authHeaders });
      setReport({ source: file.name, ...response.data.parsed });
      setFile(null);
      e.target.reset();
      await loadComponents(projectId);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  };

  const handlePaste = async (e) => {
    e.preventDefault();
    if (!projectId) { setError(tr('Choose a project in the top bar first.')); return; }
    if (!paste.trim()) { setError(tr('Paste some take-off rows first.')); return; }

    setBusy(true); setError(''); setReport(null);

    try {
      const response = await axios.post(`${API_URL}/api/bim/components`, { projectId, raw: paste }, { headers: authHeaders });
      setReport({ source: 'pasted rows', ...response.data.parsed });
      setPaste('');
      await loadComponents(projectId);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
      setReport(err.response?.data?.parsed || null);
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    if (!projectId) return;
    if (!window.confirm(tr('Delete every component in this project? The quantity survey, BOM and 3D viewer will be empty again.'))) return;

    setBusy(true); setError(''); setReport(null);

    try {
      await axios.delete(`${API_URL}/api/bim/components/${projectId}`, { headers: authHeaders });
      await loadComponents(projectId);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  };

  const downloadTemplate = () => {
    const csv = [
      'Component,Material Type,Quantity,Unit,Phase',
      'Ground floor slab,Concrete,24.50,m3,Substructure',
      'Column C1 (300x300),Concrete,1.80,m3,Superstructure',
      'External wall,CMU Blocks,410,units,Superstructure',
      'Distribution board,Electrical,1,units,MEP'
    ].join('\n');

    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'bim-components-template.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  // Totals grouped by material *and* unit, mirroring the quantity-survey API.
  const totals = Object.values(components.reduce((acc, row) => {
    const key = `${row.material_type}|${row.unit}`;
    if (!acc[key]) acc[key] = { materialType: row.material_type, unit: row.unit, quantity: 0, count: 0 };
    acc[key].quantity += num(row.quantity);
    acc[key].count += 1;
    return acc;
  }, {})).sort((a, b) => String(a.materialType).localeCompare(String(b.materialType)));

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr("Delivery / model input")}</div>
          <h1 className="page-title">{tr("BIM Import")}</h1>
          <p className="page-sub">
            {tr('Bring a quantity take-off from Revit, ArchiCAD, Navisworks or any IFC tool into the evidence chain. Imported components feed the quantity survey, BOM and digital twin.')}
          </p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="building" size={13} />
            <label>{tr('Project')}</label>
            <strong>{activeProject?.name || tr('None — set it in the top bar')}</strong>
          </div>
          <button onClick={downloadTemplate} className="btn" type="button">
            <Icon name="download" size={13} /> {tr("CSV template")}
          </button>
        </div>
      </div>

      {error && <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}

      {!projectId ? (
        <NoProjectState
          icon="upload"
          title={tr("No project to import a take-off into")}
          detail={tr("Components are stored against one project, then shared with the quantity survey and digital twin.")}
          setCurrentScreen={setCurrentScreen}
        />
      ) : (
        <>
          <div className="kpi-grid">
            <div className="kpi">
              <div className="kpi-label"><Icon name="box" size={12} /> {tr("Components")}</div>
              <div className="kpi-value">{components.length}</div>
              <div className="kpi-meta">{tr('Imported take-off rows')}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="layers" size={12} /> {tr('Material lines')}</div>
              <div className="kpi-value">{totals.length}</div>
              <div className="kpi-meta">{tr('Grouped by material and unit')}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="activity" size={12} /> {tr('Import status')}</div>
              <div className="kpi-value" style={{ fontSize: 24 }}>{components.length ? tr('Ready') : tr('Waiting')}</div>
              <div className={`kpi-meta ${components.length ? '' : 'warn'}`}>
                {components.length ? tr('Available to survey and twin') : tr('No components imported')}
              </div>
            </div>
          </div>

          <div className="split-grid">
            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr("Upload a file")}</h3>
                  <p>{tr("CSV, TSV or TXT. Extra columns are ignored.")}</p>
                </div>
                <span className="panel-eyebrow">01</span>
              </div>
              <form onSubmit={handleUpload} className="panel-body">
                <div className="upload-zone">
                  <Icon name="upload" size={22} style={{ color: 'var(--copper)', marginBottom: 8 }} />
                  <input
                    type="file"
                    accept=".csv,.tsv,.txt,text/csv,text/plain"
                    onChange={(e) => setFile(e.target.files?.[0] || null)}
                  />
                  <span style={{ marginTop: 7, color: 'var(--ink-3)', fontSize: 9.5 }}>
                    {tr("Component · Material Type · Quantity · Unit · Phase")}
                  </span>
                </div>
                <div className="form-actions">
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    <Icon name="upload" size={13} /> {busy ? tr('Importing…') : tr('Import take-off')}
                  </button>
                </div>
              </form>
            </section>

            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr("Paste from Excel")}</h3>
                  <p>{tr('Select a range, copy it, and paste the rows here.')}</p>
                </div>
                <span className="panel-eyebrow">02</span>
              </div>
              <form onSubmit={handlePaste} className="panel-body">
                <textarea
                  className="code-area"
                  placeholder={'Component\tMaterial Type\tQuantity\tUnit\tPhase\nGround floor slab\tConcrete\t24.5\tm3\tSubstructure'}
                  value={paste}
                  onChange={(e) => setPaste(e.target.value)}
                />
                <div className="form-actions">
                  <button type="submit" className="btn btn-copper" disabled={busy}>
                    <Icon name="clipboard" size={13} /> {busy ? tr('Importing…') : tr('Import pasted rows')}
                  </button>
                </div>
              </form>
            </section>
          </div>

          {report && (
            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr("Import report")}</h3>
                  <p>{report.source === 'pasted rows' ? tr('Pasted rows') : `${tr('Source:')} ${report.source}`}</p>
                </div>
                <span className={`project-status ${report.skipped ? 'attention' : ''}`}>
                  {report.skipped ? tr('Review skipped rows') : tr('Import complete')}
                </span>
              </div>
              <div className="panel-body">
                <div className="toolbar-row" style={{ marginBottom: report.errors?.length ? 14 : 0 }}>
                  <span className="context-line"><strong>{report.imported}</strong> {tr('imported')}</span>
                  <span className="context-line"><strong>{report.skipped}</strong> {tr('skipped')}</span>
                  <span className="context-line"><strong>{report.rowsFound}</strong> {tr('rows read')}</span>
                </div>
                {report.errors && report.errors.length > 0 && (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead><tr><th>{tr('Line')}</th><th>{tr('Reason')}</th></tr></thead>
                      <tbody>
                        {report.errors.map((issue, index) => (
                          <tr key={index}><td className="num">{issue.row || '-'}</td><td>{issue.message}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Material totals")}</h3>
                <p>{tr('Grouped exactly as the quantity survey will read them.')}</p>
              </div>
              <span className="panel-eyebrow">{tr('{n} lines').replace('{n}', totals.length)}</span>
            </div>
            <div className="panel-body flush">
              {components.length === 0 ? (
                <div className="empty bg-contour-pattern" style={{ margin: 14 }}>
                  <div className="empty-icon"><Icon name="box" /></div>
                  <h4>{tr("No components yet")}</h4>
                  <p>{tr('Import a take-off above and the quantity survey and digital twin will have data to work with.')}</p>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                                          <thead><tr><th>{tr('Material')}</th><th>{tr('Unit')}</th><th className="num">{tr('Total quantity')}</th><th className="num">{tr("Components")}</th></tr></thead>
                    <tbody>
                      {totals.map((row, index) => (
                        <tr key={index}>
                          <td className="strong">{row.materialType}</td>
                          <td>{row.unit}</td>
                          <td className="num">{num(row.quantity).toLocaleString()}</td>
                          <td className="num">{row.count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          {components.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr("Imported components")}</h3>
                  <p>{tr('{n} rows currently feed the digital twin.').replace('{n}', components.length)}</p>
                </div>
                <button onClick={handleClear} className="btn btn-danger btn-sm" disabled={busy}>
                  <Icon name="x" size={12} /> {tr("Clear take-off")}
                </button>
              </div>
              <div className="panel-body flush">
                <div className="table-wrap">
                  <table className="data-table">
                                          <thead><tr><th>{tr("Component")}</th><th>{tr('Material')}</th><th className="num">{tr('Quantity')}</th><th>{tr('Unit')}</th><th>{tr('Phase')}</th></tr></thead>
                    <tbody>
                      {components.map(row => (
                        <tr key={row.id}>
                          <td className="strong">{row.component_name}</td>
                          <td>{row.material_type}</td>
                          <td className="num">{num(row.quantity).toLocaleString()}</td>
                          <td>{row.unit}</td>
                          <td>{row.phase || tr('Unassigned')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

// ===================== PROGRESS TREND CHART =====================
function ProgressTrendChart({ rows, budget }) {
  const width = 720;
  const height = 220;
  const padLeft = 46;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 30;

  const progressOf = (row) => Math.max(0, num(row.progress_percent));
  const spendOf = (row) => (budget > 0 ? (num(row.budget_spent) / budget) * 100 : 0);

  // The axis fits 100% by default, and stretches when spending has gone past budget.
  const peak = Math.max(100, ...rows.map(spendOf), ...rows.map(progressOf));
  const domainMax = Math.max(100, Math.ceil(peak / 25) * 25);

  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;

  const x = (index) => (rows.length === 1
    ? padLeft + plotWidth / 2
    : padLeft + (index / (rows.length - 1)) * plotWidth);
  const y = (value) => padTop + plotHeight - (Math.max(0, Math.min(domainMax, value)) / domainMax) * plotHeight;
  const path = (values) => values
    .map((value, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)},${y(value).toFixed(1)}`)
    .join(' ');

  const gridValues = [];
  for (let value = 0; value <= domainMax; value += 25) gridValues.push(value);

  const progressValues = rows.map(progressOf);
  const spendValues = rows.map(spendOf);

  // Several entries often land on one day, so label by time unless the series spans longer.
  const firstTime = new Date(rows[0].created_at).getTime();
  const lastTime = new Date(rows[rows.length - 1].created_at).getTime();
  const sameDay = lastTime - firstTime < 24 * 60 * 60 * 1000;
  const labelStep = Math.max(1, Math.ceil(rows.length / 7));

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={tr('Progress and budget used over time')}
      style={{width: '100%', height: 'auto', display: 'block', marginTop: '10px'}}
    >
      {gridValues.map((value) => (
        <g key={value}>
          <line
            x1={padLeft} x2={width - padRight} y1={y(value)} y2={y(value)}
            stroke="#e7edf4" strokeWidth="1"
          />
          <text x={padLeft - 8} y={y(value) + 4} textAnchor="end" fontSize="11" fill="#6b7785">
            {value}%
          </text>
        </g>
      ))}

      <line x1={padLeft} x2={width - padRight} y1={height - padBottom} y2={height - padBottom} stroke="#c3cdd8" strokeWidth="1" />

      <path d={path(spendValues)} fill="none" stroke="#FF6B35" strokeWidth="2.5" strokeLinejoin="round" />
      <path d={path(progressValues)} fill="none" stroke="#06a77d" strokeWidth="2.5" strokeLinejoin="round" />

      {rows.map((row, index) => (
        <g key={row.id ?? index}>
          <circle cx={x(index)} cy={y(spendOf(row))} r="3.5" fill="#FF6B35" />
          <circle cx={x(index)} cy={y(progressOf(row))} r="3.5" fill="#06a77d" />
        </g>
      ))}

      {rows.map((row, index) => {
        if (index % labelStep !== 0 && index !== rows.length - 1) return null;

        return (
          <text
            key={`label-${row.id ?? index}`}
            x={x(index)} y={height - padBottom + 16}
            textAnchor="middle" fontSize="10" fill="#6b7785"
          >
            {sameDay
              ? new Date(row.created_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
              : new Date(row.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
          </text>
        );
      })}
    </svg>
  );
}

// ===================== PROJECT DASHBOARD (PROGRESS vs BUDGET + FRAUD ALERTS) =====================
function ProjectDashboardScreen({ token, projects, activeProject, setCurrentScreen, setSelectedProject }) {
  const { t } = useTranslation();
  const projectId = activeProject?.id || '';
  const [project, setProject] = useState(null);
  const [progress, setProgress] = useState(null);
  const [history, setHistory] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [forecast, setForecast] = useState(null);
  const [estimate, setEstimate] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ progressPercent: '', budgetSpent: '', notes: '' });

  const authHeaders = { Authorization: `Bearer ${token}` };

  const load = async (id) => {
    if (!id) {
      setProject(null); setProgress(null); setHistory([]); setAlerts([]); setForecast(null); setEstimate(null);
      return;
    }

    try {
      // Progress, survey and forecast all 404 until something has been recorded,
      // so they are optional rather than failures of the screen.
      const optional = (url) => axios.get(url, { headers: authHeaders }).catch(() => null);

      const [projectResponse, progressResponse, historyResponse, alertsResponse, surveyResponse, forecastResponse] = await Promise.all([
        axios.get(`${API_URL}/api/projects/${id}`, { headers: authHeaders }),
        optional(`${API_URL}/api/progress/${id}`),
        optional(`${API_URL}/api/progress/${id}/history`),
        axios.get(`${API_URL}/api/fraud-detection/${id}`, { headers: authHeaders }),
        optional(`${API_URL}/api/quantity-survey/${id}`),
        optional(`${API_URL}/api/budget/forecast/${id}`)
      ]);

      setProject(projectResponse.data);
      setProgress(progressResponse?.data || null);
      setHistory(Array.isArray(historyResponse?.data) ? historyResponse.data : []);
      setAlerts(alertsResponse.data || []);
      setEstimate(surveyResponse?.data || null);
      setForecast(forecastResponse?.data || null);

      const latest = progressResponse?.data || {};
      setForm({
        progressPercent: latest.progress_percent == null ? '' : String(num(latest.progress_percent)),
        budgetSpent: latest.budget_spent == null ? '' : String(num(latest.budget_spent)),
        notes: latest.notes || ''
      });
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    }
  };

  useEffect(() => {
    setError(''); setNotice('');
    load(projectId);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads only when this key changes; the loader is rebuilt every render.
  }, [projectId]);

  const saveProgress = async (e) => {
    e.preventDefault();

    const percent = form.progressPercent === '' ? null : Number(form.progressPercent);
    const spent = form.budgetSpent === '' ? null : Number(form.budgetSpent);

    if (percent === null || !Number.isFinite(percent) || percent < 0 || percent > 100) {
      setError(tr('Progress must be a number between 0 and 100.'));
      return;
    }
    if (spent === null || !Number.isFinite(spent) || spent < 0) {
      setError(tr('Budget spent must be zero or more.'));
      return;
    }

    setBusy(true); setError(''); setNotice('');

    try {
      await axios.post(`${API_URL}/api/progress/update`, {
        projectId,
        progressPercent: percent,
        budgetSpent: spent,
        notes: form.notes
      }, { headers: authHeaders });

      setNotice(tr('Progress recorded.'));
      await load(projectId);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  };

  const generateForecast = async () => {
    const budget = num(project?.budget);

    if (!budget || budget <= 0) {
      setError(tr('This project has no budget set, so there is nothing to split.'));
      return;
    }

    setBusy(true); setError(''); setNotice('');

    try {
      await axios.post(`${API_URL}/api/budget/forecast`, { projectId, totalBudget: budget }, { headers: authHeaders });
      setNotice(tr('Budget forecast generated.'));
      await load(projectId);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  };

  const budget = num(project?.budget);
  const spent = num(progress?.budget_spent);
  const progressPct = Math.max(0, Math.min(100, num(progress?.progress_percent)));
  const spentPct = budget > 0 ? (spent / budget) * 100 : 0;
  const remaining = budget - spent;
  const burnGap = spentPct - progressPct;
  const estimateTotal = num(estimate?.totalAmount);
  const blockedAlerts = alerts.filter(a => String(a.recommendation).toUpperCase() === 'BLOCK_PAYMENT').length;

  const readDetails = (value) => {
    try { return JSON.parse(value) || {}; } catch (err) { return {}; }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{t('progress.eyebrow')}</div>
          <h1 className="page-title">{t('progress.title')}</h1>
<p className="page-sub">{t('progress.subtitle')}</p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="chart" size={13} />
            <label>{tr('Project')}</label>
            <strong>{activeProject?.name || tr('None — set it in the top bar')}</strong>
          </div>
          {projectId && (
            <button
              className="btn"
              onClick={() => {
                const current = projects.find(p => String(p.id) === String(projectId));
                if (current) setSelectedProject(current);
                setCurrentScreen('project-details');
              }}
            >
              <Icon name="projects" size={13} /> {tr('Project record')}
            </button>
          )}
          <FullScreenButton className="btn btn-sm" />
        </div>
      </div>

      {error && <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}
      {notice && <div className="section-note"><Icon name="checkCircle" size={13} /> {notice}</div>}

      {!projectId ? (
        <NoProjectState
          icon="chart"
          title={t('progress.noProject')}
          detail={tr("Progress entries are kept over time so the burn gap and forecast can be reviewed.")}
          setCurrentScreen={setCurrentScreen}
        />
      ) : (
        <>
          <div className="kpi-grid">
            <div className="kpi">
              <div className="kpi-label"><Icon name="database" size={12} /> {t('progress.budget')}</div>
              <div className="kpi-value">{compactValue(budget)} <small>ETB</small></div>
              <div className="kpi-meta">{project?.name}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="activity" size={12} /> {t('progress.spent')}</div>
              <div className="kpi-value">{compactValue(spent)} <small>ETB</small></div>
              <div className="kpi-meta">{fmt(spentPct, 1)}% {tr('of budget')}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="database" size={12} /> {t('progress.remaining')}</div>
              <div className="kpi-value" style={{ color: remaining < 0 ? 'var(--danger)' : 'var(--ink)' }}>{compactValue(remaining)} <small>ETB</small></div>
              <div className={`kpi-meta ${remaining < 0 ? 'warn' : ''}`}>{remaining < 0 ? t('progress.overBudget') : t('progress.leftToSpend')}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="checkCircle" size={12} /> {t('progress.progress')}</div>
              <div className="kpi-value">{fmt(progressPct, 1)}<small>%</small></div>
              <div className="kpi-meta">{progress ? tr('Recorded {date}').replace('{date}', new Date(progress.created_at).toLocaleDateString()) : t('progress.notRecorded')}</div>
            </div>
          </div>

          <div className="dash-grid">
            <div className="stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-head-copy">
                    <h3>{t('progress.progressVsBudget')}</h3>
                    <p>{t('progress.progressVsBudgetSub')}</p>
                  </div>
                  <span className={`project-status ${spentPct > progressPct + 1 ? 'attention' : ''}`}>
                    {spentPct > progressPct + 1 ? t('progress.costAhead') : t('progress.inStep')}
                  </span>
                </div>
                <div className="panel-body">
                  <div className="meter-block">
                    <div className="meter-head"><span>{t('progress.workComplete')}</span><strong>{fmt(progressPct, 1)}%</strong></div>
                    <div className="meter-track"><div className="meter-fill" style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }} /></div>
                  </div>
                  <div className="meter-block">
                    <div className="meter-head"><span>{t('progress.budgetUsed')}</span><strong>{fmt(spentPct, 1)}%</strong></div>
                    <div className="meter-track"><div className={`meter-fill ${spentPct > progressPct ? 'warn' : 'copper'}`} style={{ width: `${Math.max(0, Math.min(100, spentPct))}%` }} /></div>
                  </div>
                  <div className={`commercial-note ${burnGap > 1 ? 'warn' : ''}`}>
                    <Icon name={burnGap > 1 ? 'alert' : 'checkCircle'} size={12} />
                    <span>
                      {burnGap > 1
                        ? t('progress.burnAhead', { points: fmt(burnGap, 1) })
                        : burnGap < -1
                          ? t('progress.burnBehind', { points: fmt(Math.abs(burnGap), 1) })
                          : t('progress.burnInStep')}
                    </span>
                  </div>
                  {estimateTotal > 0 && (
                    <div className="context-line" style={{ marginTop: 10 }}>
                      {t('progress.ratedTakeOff')}: <strong>{money(estimateTotal)} ETB</strong>
                      {budget > 0 && ` · ${t('progress.ofBudget', { pct: fmt((estimateTotal / budget) * 100, 1) })}`}
                    </div>
                  )}
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div className="panel-head-copy">
                    <h3>{tr("Progress and spend over time")}</h3>
                    <p>{history.length ? tr(history.length === 1 ? '{n} recorded entry, oldest first.' : '{n} recorded entries, oldest first.').replace('{n}', history.length) : tr('No trend yet.')}</p>
                  </div>
                  {history.length > 0 && (
                    <div className="toolbar-row">
                      <span className="context-line"><span style={{ color: 'var(--signal)' }}>●</span> {tr('Progress')}</span>
                      <span className="context-line"><span style={{ color: 'var(--copper)' }}>●</span> {tr('Budget used')}</span>
                    </div>
                  )}
                </div>
                <div className="panel-body">
                  {history.length === 0 ? (
                    <div className="empty bg-contour-pattern" style={{ minHeight: 170 }}>
                      <div className="empty-icon"><Icon name="activity" /></div>
                      <h4>{tr("No progress entries")}</h4>
                      <p>{tr("Each save in the form adds a point to this trend. Record the first entry to begin.")}</p>
                    </div>
                  ) : (
                    <ProgressTrendChart rows={history} budget={budget} />
                  )}
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div className="panel-head-copy">
                    <h3>{tr("Progress history")}</h3>
                    <p>{tr("Every progress record, newest first.")}</p>
                  </div>
                  <span className="panel-eyebrow">{tr('{n} entries').replace('{n}', history.length)}</span>
                </div>
                <div className="panel-body flush">
                  {history.length === 0 ? (
                    <p className="panel-body" style={{ color: 'var(--ink-3)', fontSize: 10.5 }}>{tr('No entries yet.')}</p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead><tr><th>{tr('Recorded')}</th><th className="num">{tr('Progress')}</th><th className="num">{tr('Spent (ETB)')}</th><th className="num">{tr('% of budget')}</th><th>{tr('Notes')}</th></tr></thead>
                        <tbody>
                          {[...history].reverse().map((entry) => {
                            const entryProgress = num(entry.progress_percent);
                            const entrySpent = num(entry.budget_spent);
                            const entrySpentPct = budget > 0 ? (entrySpent / budget) * 100 : 0;
                            return (
                              <tr key={entry.id}>
                                <td>{new Date(entry.created_at).toLocaleString()}</td>
                                <td className="num">{fmt(entryProgress, 1)}%</td>
                                <td className="num">{money(entrySpent)}</td>
                                <td className="num" style={{ color: entrySpentPct > entryProgress + 1 ? 'var(--danger)' : 'var(--signal)' }}>{fmt(entrySpentPct, 1)}%</td>
                                <td>{entry.notes || '—'}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </section>
            </div>

            <div className="stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-head-copy"><h3>{t('progress.recordProgress')}</h3><p>{tr("Adds a new dated entry.")}</p></div>
                  <Icon name="plus" size={14} style={{ color: 'var(--copper)' }} />
                </div>
                <form onSubmit={saveProgress} className="panel-body">
                  <div className="form-grid">
                    <div className="field">
                      <label htmlFor="progress-percent">{tr('Progress complete (%)')}</label>
                      <input
                        id="progress-percent" className="input" type="number" min="0" max="100" step="0.1"
                        value={form.progressPercent}
                        onChange={(e) => setForm({ ...form, progressPercent: e.target.value })}
                        required
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="progress-spent">{tr("Budget spent (ETB)")}</label>
                      <input
                        id="progress-spent" className="input" type="number" min="0" step="0.01"
                        value={form.budgetSpent}
                        onChange={(e) => setForm({ ...form, budgetSpent: e.target.value })}
                        required
                      />
                    </div>
                    <div className="field full">
                      <label htmlFor="progress-notes">{tr('Notes')}</label>
                      <textarea
                        id="progress-notes" className="input" style={{ height: 76, paddingTop: 9, resize: 'vertical' }}
                        placeholder={tr('What was completed, inspected or certified?')}
                        value={form.notes}
                        onChange={(e) => setForm({ ...form, notes: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-actions">
                    <button type="submit" className="btn btn-primary" disabled={busy}>
                      <Icon name="check" size={13} /> {busy ? t('common.saving') : t('progress.saveProgress')}
                    </button>
                  </div>
                  <p className="helper">{tr("Each save is kept. The overview uses the most recent entry.")}</p>
                </form>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div className="panel-head-copy"><h3>{tr("Fraud alerts")}</h3><p>{tr('{checks} checks · {blocked} blocked payment.').replace('{checks}', alerts.length).replace('{blocked}', blockedAlerts)}</p></div>
                  <Icon name="shield" size={14} style={{ color: blockedAlerts ? 'var(--danger)' : 'var(--signal)' }} />
                </div>
                <div className="panel-body flush">
                  {alerts.length === 0 ? (
                    <div className="empty bg-contour-pattern" style={{ margin: 14, minHeight: 120 }}>
                      <div className="empty-icon"><Icon name="shield" /></div>
                      <h4>{tr("No risk checks")}</h4>
                      <p>{tr('Run a check on Risk & fraud and its recommendation will appear here.')}</p>
                    </div>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead><tr><th>{tr("Checked")}</th><th className="num">{tr('Score')}</th><th>{tr("Decision")}</th><th className="num">{tr('Qty var.')}</th><th className="num">{tr('Price var.')}</th></tr></thead>
                        <tbody>
                          {alerts.map((alert) => {
                            const details = readDetails(alert.details);
                            const blocked = String(alert.recommendation).toUpperCase() === 'BLOCK_PAYMENT';
                            return (
                              <tr key={alert.id}>
                                <td>{new Date(alert.created_at).toLocaleDateString()}</td>
                                <td className="num" style={{ color: blocked ? 'var(--danger)' : 'var(--signal)' }}>{fmt(alert.fraud_score, 1)}%</td>
                                <td><span className={`project-status ${blocked ? 'attention' : ''}`}>{blocked ? tr('Block payment') : tr('Approve')}</span></td>
                                <td className="num">{details.qtyVariance == null ? '—' : fmt(num(details.qtyVariance) * 100, 1) + '%'}</td>
                                <td className="num">{details.priceVariance == null ? '—' : fmt(num(details.priceVariance) * 100, 1) + '%'}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div className="panel-head-copy"><h3>{tr("Budget forecast")}</h3><p>{forecast ? tr('Generated {date}').replace('{date}', new Date(forecast.created_at).toLocaleDateString()) : tr('Not generated yet.')}</p></div>
                  <Icon name="database" size={14} style={{ color: 'var(--ink-3)' }} />
                </div>
                <div className="panel-body">
                  {!forecast ? (
                    <p className="helper" style={{ marginTop: 0 }}>{tr("A forecast splits the project budget across materials, labour, equipment and contingency.")}</p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead><tr><th>{tr("Category")}</th><th className="num">{tr("Allocated")}</th><th className="num">{tr('Share')}</th></tr></thead>
                        <tbody>
                          {[['Materials', forecast.materials], ['Labour', forecast.labor], ['Equipment', forecast.equipment], ['Contingency', forecast.contingency]].map(([label, value]) => (
                            <tr key={label}>
                              <td className="strong">{tr(label)}</td>
                              <td className="num">{money(value)}</td>
                              <td className="num">{forecast.allocated > 0 ? fmt((num(value) / forecast.allocated) * 100, 1) + '%' : '—'}</td>
                            </tr>
                          ))}
                          {/* Machinery and fuel land on the Equipment line: committed is every
                              logged machine-day, verified is the part a supervisor signed off. */}
                          {forecast.equipmentActual != null && (
                            <>
                              <tr>
                                <td style={{ paddingLeft: 26 }}>{tr('↳ Machinery & fuel committed')}</td>
                                <td className="num">{money(forecast.equipmentActual)}</td>
                                <td className="num">{forecast.allocated > 0 ? fmt((num(forecast.equipmentActual) / forecast.allocated) * 100, 1) + '%' : '—'}</td>
                              </tr>
                              <tr>
                                <td style={{ paddingLeft: 26 }}>{tr('↳ Machinery & fuel verified')}</td>
                                <td className="num">{money(forecast.equipmentVerified)}</td>
                                <td className="num">{forecast.allocated > 0 ? fmt((num(forecast.equipmentVerified) / forecast.allocated) * 100, 1) + '%' : '—'}</td>
                              </tr>
                              <tr>
                                <td style={{ paddingLeft: 26 }}>{tr('↳ Equipment remaining')}</td>
                                <td className="num" style={{ color: num(forecast.equipmentRemaining) < 0 ? 'var(--danger)' : undefined }}>
                                  {money(forecast.equipmentRemaining)}
                                </td>
                                <td className="num">—</td>
                              </tr>
                            </>
                          )}
                        </tbody>
                        <tfoot><tr><td>{tr('Total allocated')}</td><td className="num">{money(forecast.allocated)}</td><td className="num">100%</td></tr></tfoot>
                      </table>
                    </div>
                  )}
                  <div className="form-actions">
                    <button onClick={generateForecast} className="btn btn-copper btn-sm" disabled={busy || !(budget > 0)}>
                      <Icon name="refresh" size={12} /> {busy ? tr('Working…') : forecast ? tr('Regenerate forecast') : tr('Generate forecast')}
                    </button>
                    <button type="button" onClick={() => setCurrentScreen('machinery')} className="btn btn-sm">
                      <Icon name="route" size={12} /> {tr('Machinery & fleet')}
                    </button>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ===================== SURVEYING CONTROL POINTS SCREEN (NEW) =====================
function SurveyingControlPointsScreen({ token, projects, activeProject, setCurrentScreen }) {
  const projectId = activeProject?.id || '';
  const [controlPointName, setControlPointName] = useState('BM-01');
  const [verticalDatum, setVerticalDatum] = useState('Project benchmark as recorded');
  const [pointStatus, setPointStatus] = useState('submitted');
  const [latitude, setLatitude] = useState('9.0320');
  const [longitude, setLongitude] = useState('38.7469');
  const [benchmarkElevation, setBenchmarkElevation] = useState('2355');
  const [groundLevel, setGroundLevel] = useState('2350');
  const [floorLevel, setFloorLevel] = useState('2360');
  const [foundationDepth, setFoundationDepth] = useState('2.5');
  const [buildingFootprint, setBuildingFootprint] = useState('2400');
  const [results, setResults] = useState(null);
  const [saved, setSaved] = useState(null);
  const [points, setPoints] = useState([]);
  const [pointsError, setPointsError] = useState('');
  const [updatingStatus, setUpdatingStatus] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [importFile, setImportFile] = useState(null);
  const [importParsed, setImportParsed] = useState(null);
  const [importReport, setImportReport] = useState(null);
  const [importError, setImportError] = useState('');
  const [importing, setImporting] = useState(false);
  const [importInputKey, setImportInputKey] = useState(0);
  const [defaultDatum, setDefaultDatum] = useState('Project benchmark as recorded');
  const [defaultStatus, setDefaultStatus] = useState('submitted');
  const [historyPoint, setHistoryPoint] = useState(null);
  const [historyEvents, setHistoryEvents] = useState([]);
  const [historyError, setHistoryError] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadPoints = useCallback(async (id) => {
    if (!id) { setPoints([]); return; }
    try {
      const response = await axios.get(`${API_URL}/api/surveying/${id}/control-points`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setPoints(Array.isArray(response.data) ? response.data : []);
      setPointsError('');
    } catch (err) {
      setPointsError(err.response?.data?.error || 'Control points could not be loaded.');
    }
  }, [token]);

  useEffect(() => {
    // Switching project must not leave the previous project's calculation on screen.
    setResults(null);
    setSaved(null);
    setError('');
    setPointsError('');
    setImportFile(null);
    setImportParsed(null);
    setImportReport(null);
    setImportError('');
    setImportInputKey(key => key + 1);
    setHistoryPoint(null);
    setHistoryEvents([]);
    setHistoryError('');
    loadPoints(projectId);
  }, [projectId, loadPoints]);

  const handleCalculate = async (e) => {
    e.preventDefault();
    if (!projectId) { setError('Choose a project in the top bar before calculating earthworks.'); return; }

    setBusy(true); setError(''); setSaved(null);
    try {
      // Save control points
      const saveResponse = await axios.post(`${API_URL}/api/surveying/control-points`, {
        projectId,
        name: controlPointName.trim() || null,
        isBenchmark: true,
        verticalDatum: verticalDatum.trim() || null,
        status: pointStatus,
        latitude: parseFloat(latitude),
        longitude: parseFloat(longitude),
        benchmarkElevation: parseFloat(benchmarkElevation),
        groundLevel: parseFloat(groundLevel),
        floorLevel: parseFloat(floorLevel),
        foundationDepth: parseFloat(foundationDepth),
        buildingFootprint: parseFloat(buildingFootprint)
      }, {
        headers: { Authorization: `Bearer ${token}` }
      });
      
      setSaved(saveResponse.data);

      // Calculate cut & fill
      const fillNeeded = parseFloat(floorLevel) - parseFloat(groundLevel);
      const calcResponse = await axios.post(`${API_URL}/api/earthworks/calculate`, {
        projectId,
        buildingFootprint: parseFloat(buildingFootprint),
        foundationDepth: parseFloat(foundationDepth),
        fillNeeded
      }, {
        headers: { Authorization: `Bearer ${token}` }
      });

      setResults(calcResponse.data);
      await loadPoints(projectId);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = async (event) => {
    const file = event.target.files?.[0] || null;
    setImportFile(file);
    setImportParsed(null);
    setImportReport(null);
    setImportError('');

    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setImportError('The control-point file must be smaller than 2 MB.');
      return;
    }

    try {
      const parsed = parseControlPointText(await file.text());
      setImportParsed(parsed);
    } catch (err) {
      setImportError(err.message || 'That file could not be read.');
    }
  };

  const handleImport = async () => {
    if (!projectId) { setImportError('Choose a project in the top bar before importing control points.'); return; }
    if (!importParsed || importParsed.rows.length === 0) {
      setImportError('Choose a valid CSV or TXT file first.');
      return;
    }

    setImporting(true);
    setImportError('');
    try {
      const response = await axios.post(`${API_URL}/api/surveying/control-points/import`, {
        projectId,
        points: importParsed.rows,
        defaultVerticalDatum: defaultDatum,
        defaultStatus
      }, {
        headers: { Authorization: `Bearer ${token}` }
      });

      setImportReport(response.data);
      await loadPoints(projectId);

      if (response.data.imported > 0) {
        setImportFile(null);
        setImportParsed(null);
        setImportInputKey(key => key + 1);
      }
    } catch (err) {
      setImportError(err.response?.data?.error || err.message);
    } finally {
      setImporting(false);
    }
  };

  const updatePointStatus = async (point, nextStatus) => {
    if (!projectId || !nextStatus || nextStatus === point.status) return;
    setUpdatingStatus(point.id);
    setPointsError('');
    try {
      const response = await axios.patch(`${API_URL}/api/surveying/control-points/${point.id}`, {
        projectId,
        status: nextStatus
      }, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setPoints(current => current.map(item => item.id === point.id ? response.data : item));
      if (historyPoint?.id === point.id) await loadPointHistory(point);
    } catch (err) {
      setPointsError(err.response?.data?.error || 'The control-point status could not be saved.');
    } finally {
      setUpdatingStatus(null);
    }
  };

  const loadPointHistory = async (point) => {
    if (!projectId || !point) return;
    setHistoryPoint(point);
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const response = await axios.get(`${API_URL}/api/surveying/control-points/${point.id}/history`, {
        params: { projectId },
        headers: { Authorization: `Bearer ${token}` }
      });
      setHistoryEvents(Array.isArray(response.data) ? response.data : []);
    } catch (err) {
      setHistoryEvents([]);
      setHistoryError(err.response?.data?.error || 'The status history could not be loaded.');
    } finally {
      setHistoryLoading(false);
    }
  };

  const downloadTemplate = () => {
    downloadCsv('control-point-template.csv', buildCsv(
      ['name', 'latitude', 'longitude', 'benchmark_elevation', 'vertical_datum', 'status', 'is_benchmark'],
      [
        ['BM-01', '9.055607', '38.972702', '2361.24', 'Project benchmark as recorded', 'submitted', 'yes'],
        ['CP-05', '9.053797', '38.970882', '2362.51', 'Project benchmark as recorded', 'draft', 'no']
      ]
    ));
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr("Field / survey control")}</div>
          <h1 className="page-title">{tr('Field Survey')}</h1>
          <p className="page-sub">
            Record the site control point and design levels, then derive excavation, fill and the
            material quantities that follow from the earthworks balance.
          </p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="locate" size={13} />
            <label>{tr('Project')}</label>
            <strong>{activeProject?.name || tr('None — set it in the top bar')}</strong>
          </div>
        </div>
      </div>

      {error && <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}

      {!projectId ? (
        <NoProjectState
          icon="locate"
          title={tr("No project to record survey control for")}
          detail={tr("Control points and earthwork calculations are stored against one project and shared with its twin.")}
          setCurrentScreen={setCurrentScreen}
        />
      ) : (
        <>
          <div className="screen-grid">
            <form onSubmit={handleCalculate} className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr("Survey control data")}</h3>
                  <p>{tr("Coordinates and levels are saved before the calculation runs.")}</p>
                </div>
                <span className="panel-eyebrow">MSL</span>
              </div>
              <div className="panel-body">
                <div className="form-grid">
                  <div className="field full">
                    <label htmlFor="survey-name">{tr("Control point name")}</label>
                    <input id="survey-name" className="input" type="text" maxLength="120" value={controlPointName} onChange={(e) => setControlPointName(e.target.value)} placeholder={tr('e.g. BM-01')} />
                  </div>
                  <div className="field">
                    <label htmlFor="survey-lat">{tr('Latitude (°N)')}</label>
                    <input id="survey-lat" className="input" type="number" step="0.0001" value={latitude} onChange={(e) => setLatitude(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="survey-lon">{tr('Longitude (°E)')}</label>
                    <input id="survey-lon" className="input" type="number" step="0.0001" value={longitude} onChange={(e) => setLongitude(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="survey-benchmark">{tr("Benchmark elevation (m)")}</label>
                    <input id="survey-benchmark" className="input" type="number" step="0.1" value={benchmarkElevation} onChange={(e) => setBenchmarkElevation(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="survey-ground">{tr("Current ground level (m)")}</label>
                    <input id="survey-ground" className="input" type="number" step="0.1" value={groundLevel} onChange={(e) => setGroundLevel(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="survey-floor">{tr("Designed floor level (m)")}</label>
                    <input id="survey-floor" className="input" type="number" step="0.1" value={floorLevel} onChange={(e) => setFloorLevel(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="survey-depth">{tr("Foundation depth (m)")}</label>
                    <input id="survey-depth" className="input" type="number" step="0.1" min="0" value={foundationDepth} onChange={(e) => setFoundationDepth(e.target.value)} required />
                  </div>
                  <div className="field full">
                    <label htmlFor="survey-footprint">{tr("Building footprint (m²)")}</label>
                    <input id="survey-footprint" className="input" type="number" step="1" min="0" value={buildingFootprint} onChange={(e) => setBuildingFootprint(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="survey-datum">{tr('Vertical datum')}</label>
                    <input id="survey-datum" className="input" type="text" maxLength="80" value={verticalDatum} onChange={(e) => setVerticalDatum(e.target.value)} placeholder={tr('e.g. Project benchmark as recorded')} required />
                  </div>
                  <div className="field">
                    <label htmlFor="survey-status">{tr('Status')}</label>
                    <select id="survey-status" className="input" value={pointStatus} onChange={(e) => setPointStatus(e.target.value)}>
                      {INITIAL_CONTROL_POINT_STATUSES.map(status => (
                        <option key={status} value={status}>{tr(statusLabel(status))}</option>
                      ))}
                    </select>
                    <span className="helper" style={{ marginTop: 6 }}>
                      Verification happens from the register after the point is saved.
                    </span>
                  </div>
                </div>
                <div className="form-actions">
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    <Icon name="calculator" size={13} /> {busy ? 'Calculating…' : tr('Calculate cut & fill')}
                  </button>
                  <span className="toolbar-note">{tr('Saves the control point and the earthworks result.')}</span>
                </div>
              </div>
            </form>

            <div className="stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-head-copy"><h3>{tr("Calculation path")}</h3><p>{tr('What this screen records.')}</p></div>
                  <Icon name="compass" size={14} style={{ color: 'var(--copper)' }} />
                </div>
                <div className="panel-body">
                  <div className="step-list">
                    <div className="step-item">
                      <span className="step-number">01</span>
                      <div><strong>{tr("Control point")}</strong><span>{tr('Latitude, longitude and benchmark elevation.')}</span></div>
                    </div>
                    <div className="step-item">
                      <span className="step-number">02</span>
                      <div><strong>{tr('Vertical design')}</strong><span>{tr('Ground, finished floor and foundation depth.')}</span></div>
                    </div>
                    <div className="step-item">
                      <span className="step-number">03</span>
                      <div><strong>{tr("Earthworks balance")}</strong><span>{tr("Cut, fill and net import from the footprint.")}</span></div>
                    </div>
                  </div>
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div className="panel-head-copy"><h3>{tr("Engineering note")}</h3><p>{tr('Quantities are derived, not surveyed.')}</p></div>
                  <Icon name="alert" size={14} style={{ color: 'var(--ink-3)' }} />
                </div>
                <div className="panel-body">
                  <p className="helper" style={{ marginTop: 0 }}>
                    The result is an estimate from the entered levels and footprint. It does not replace a
                    site survey or a geotechnical assessment, and the material split is an assumption,
                    not a measured take-off.
                  </p>
                </div>
              </section>
            </div>
          </div>

          <section className="panel" style={{ marginTop: 18 }}>
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Import control network")}</h3>
                <p>{tr("CSV or TXT. Valid rows are imported; invalid rows are listed and skipped.")}</p>
              </div>
              <span className="panel-eyebrow">{tr("CSV · TXT")}</span>
            </div>
            <div className="panel-body">
              <div className="form-grid">
                <div className="field full">
                  <label htmlFor="control-import-file">{tr("Control network file")}</label>
                  <input
                    key={importInputKey}
                    id="control-import-file"
                    className="input"
                    type="file"
                    accept=".csv,.txt,text/csv,text/plain"
                    onChange={handleImportFile}
                  />
                  <span className="helper" style={{ marginTop: 6 }}>
                    Required columns: name, latitude, longitude, benchmark_elevation. Optional: vertical_datum, status, is_benchmark.
                  </span>
                </div>
                <div className="field">
                  <label htmlFor="control-default-datum">{tr("Default vertical datum")}</label>
                  <input id="control-default-datum" className="input" type="text" maxLength="80" value={defaultDatum} onChange={(e) => setDefaultDatum(e.target.value)} placeholder={tr('Used when a row has none')} />
                </div>
                <div className="field">
                  <label htmlFor="control-default-status">{tr("Default status")}</label>
                  <select id="control-default-status" className="input" value={defaultStatus} onChange={(e) => setDefaultStatus(e.target.value)}>
                    {INITIAL_CONTROL_POINT_STATUSES.map(status => (
                      <option key={status} value={status}>{tr(statusLabel(status))}</option>
                    ))}
                  </select>
                  <span className="helper" style={{ marginTop: 6 }}>
                    New points can only be Draft or Submitted. The project owner verifies them from the register.
                  </span>
                </div>
              </div>
              <div className="form-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={downloadTemplate}>
                  <Icon name="download" size={12} /> {tr("CSV template")}
                </button>
                <button type="button" className="btn btn-primary" onClick={handleImport} disabled={importing || !importParsed}>
                  <Icon name="upload" size={13} /> {importing ? 'Importing…' : tr('Import control points')}
                </button>
                {importFile && (
                  <span className="toolbar-note">
                    {importFile.name} · {importParsed ? `${importParsed.rowsRead} ${tr('rows')} · ${importParsed.delimiter}${tr('-separated')}` : tr('not validated')}
                  </span>
                )}
              </div>

              {importError && (
                <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4', marginTop: 12 }}>
                  <Icon name="alert" size={13} /> {importError}
                </div>
              )}

              {importReport && (
                <div className="section-note" role="status" style={{ marginTop: 12, color: importReport.skipped > 0 ? 'var(--ink)' : 'var(--signal-strong)', background: importReport.skipped > 0 ? 'var(--surface-2)' : 'var(--signal-soft)', borderColor: importReport.skipped > 0 ? 'var(--line)' : '#b9ddcd' }}>
                  <Icon name={importReport.skipped > 0 ? 'alert' : 'checkCircle'} size={13} />
                  {importReport.imported} {tr('imported')} · {importReport.skipped} {tr('skipped')} · {importReport.rowsRead} {tr('rows read')}
                </div>
              )}

              {importReport?.errors?.length > 0 && (
                <div className="table-wrap" style={{ marginTop: 10 }}>
                  <table className="data-table">
                    <thead><tr><th>{tr('Row')}</th><th>{tr('Issue')}</th></tr></thead>
                    <tbody>
                      {importReport.errors.map((item, index) => (
                        <tr key={`${item.row}-${index}`}><td className="num">{item.row}</td><td>{item.message}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          <section className="panel" style={{ marginTop: 18 }}>
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Control point register")}</h3>
                <p>{tr('Every point recorded against this project, newest first. Only the project owner can change a status; every change is recorded.')}</p>
              </div>
              <span className="panel-eyebrow">{points.length} {tr('RECORDED')}</span>
            </div>
            <div className="panel-body flush">
              {pointsError ? (
                <p className="helper" style={{ padding: '16px 20px', margin: 0, color: 'var(--danger)' }}>{pointsError}</p>
              ) : points.length === 0 ? (
                <p className="helper" style={{ padding: '16px 20px', margin: 0 }}>{tr("No control points recorded yet. The point saved above will appear here.")}</p>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead><tr><th>{tr('Name')}</th><th>{tr('Status')}</th><th className="num">{tr('Latitude')}</th><th className="num">{tr('Longitude')}</th><th className="num">{tr("Benchmark (m)")}</th><th>{tr('Vertical datum')}</th><th>{tr('Recorded')}</th><th>{tr('History')}</th></tr></thead>
                    <tbody>
                      {points.map(point => (
                        <tr key={point.id}>
                          <td>
                            <strong>{point.name || `Point ${point.id}`}</strong>
                            <span className="table-sub">{point.is_benchmark ? tr('Benchmark') : tr('Control point')}</span>
                          </td>
                          <td>
                            <select
                              className={`status-select ${point.status || 'submitted'}`}
                              value={point.status || 'submitted'}
                              disabled={updatingStatus === point.id || point.can_change_status === false}
                              title={point.can_change_status === false ? tr('Only the project owner can change this status.') : tr('Changing a status records who made the change.')}
                              onChange={(e) => updatePointStatus(point, e.target.value)}
                              aria-label={`${tr('Status for')} ${point.name || `point ${point.id}`}`}
                            >
                              {CONTROL_POINT_STATUSES.map(status => (
                                <option key={status} value={status}>{tr(statusLabel(status))}</option>
                              ))}
                            </select>
                          </td>
                          <td className="num">{fmt(point.latitude, 6)}</td>
                          <td className="num">{fmt(point.longitude, 6)}</td>
                          <td className="num">{fmt(point.benchmark_elevation, 2)}</td>
                          <td>{point.vertical_datum || '—'}</td>
                          <td>{point.created_at ? new Date(point.created_at).toLocaleDateString() : '—'}</td>
                          <td>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => loadPointHistory(point)}>
                              History
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          {historyPoint && (
            <section className="panel" style={{ marginTop: 18 }}>
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr('Status history ·')} {historyPoint.name || `Point ${historyPoint.id}`}</h3>
                  <p>{tr("Append-only record of who changed this point, when, and from which status.")}</p>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setHistoryPoint(null); setHistoryEvents([]); setHistoryError(''); }}>
                  {tr("Close")}
                </button>
              </div>
              <div className="panel-body flush">
                {historyLoading ? (
                  <p className="helper" style={{ padding: '16px 20px', margin: 0 }}>{tr("Loading history…")}</p>
                ) : historyError ? (
                  <p className="helper" style={{ padding: '16px 20px', margin: 0, color: 'var(--danger)' }}>{historyError}</p>
                ) : historyEvents.length === 0 ? (
                  <p className="helper" style={{ padding: '16px 20px', margin: 0 }}>{tr("No status history recorded yet.")}</p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead><tr><th>{tr('When')}</th><th>{tr('From')}</th><th>{tr('To')}</th><th>{tr("Changed by")}</th><th>{tr('Source')}</th><th>{tr('Note')}</th></tr></thead>
                      <tbody>
                        {historyEvents.map(event => (
                          <tr key={event.id}>
                            <td>{event.changed_at ? new Date(event.changed_at).toLocaleString() : '—'}</td>
                            <td>{event.from_status ? tr(statusLabel(event.from_status)) : tr('Initial')}</td>
                            <td><span className={`status-chip ${event.to_status}`}>{tr(statusLabel(event.to_status))}</span></td>
                            <td>
                              {event.changed_by_name || event.changed_by_email || 'System'}
                              {event.changed_by_email && <span className="table-sub">{event.changed_by_email}</span>}
                            </td>
                            <td>{event.source}</td>
                            <td>{event.note || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          )}

          {saved && (
            <div className="section-note" role="status" style={{ color: 'var(--signal-strong)', background: 'var(--signal-soft)', borderColor: '#b9ddcd' }}>
              <Icon name="checkCircle" size={13} />
              Control point saved successfully. It is now available to the digital twin, earthworks reports and the register below.
            </div>
          )}

          {results && (
            <>
              <div className="kpi-grid three">
                <div className="kpi">
                  <div className="kpi-label"><Icon name="layers" size={12} /> {tr('Excavation volume')}</div>
                  <div className="kpi-value">{fmt(results.cutVolume)} <small>m³</small></div>
                  <div className="kpi-meta">{tr('Material to remove')}</div>
                </div>
                <div className="kpi">
                  <div className="kpi-label"><Icon name="database" size={12} /> {tr('Fill required')}</div>
                  <div className="kpi-value">{fmt(results.fillVolume)} <small>m³</small></div>
                  <div className="kpi-meta">{tr('Material needed on site')}</div>
                </div>
                <div className="kpi">
                  <div className="kpi-label"><Icon name="activity" size={12} /> {tr('Net import')}</div>
                  <div className="kpi-value" style={{ color: num(results.netImport) > 0 ? 'var(--danger)' : 'var(--signal)' }}>{fmt(results.netImport)} <small>m³</small></div>
                  <div className={`kpi-meta ${num(results.netImport) > 0 ? 'warn' : ''}`}>{num(results.netImport) > 0 ? tr('Import from outside') : tr('Export surplus')}</div>
                </div>
              </div>

              <section className="panel">
                <div className="panel-head">
                  <div className="panel-head-copy"><h3>{tr("Material requirements from excavation")}</h3><p>{tr("Assumed splits applied to the cut volume.")}</p></div>
                  <span className="panel-eyebrow">{fmt(results.cutVolume)} {tr('m³ cut')}</span>
                </div>
                <div className="panel-body flush">
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead><tr><th>{tr('Material')}</th><th>{tr('Unit')}</th><th className="num">{tr('Quantity')}</th><th>{tr('Notes')}</th></tr></thead>
                      <tbody>
                        <tr><td className="strong">{tr("Foundation concrete")}</td><td>m³</td><td className="num">{fmt(num(results.cutVolume) * 0.35)}</td><td>{tr('35% of excavation volume')}</td></tr>
                        <tr><td className="strong">{tr('Rebar steel (foundation)')}</td><td>kg</td><td className="num">{fmt(num(results.cutVolume) * 0.35 * 50)}</td><td>{tr('50 kg per m³ of concrete')}</td></tr>
                        <tr><td className="strong">{tr('PCC base course')}</td><td>m³</td><td className="num">{fmt(num(results.cutVolume) * 0.10)}</td><td>{tr('10% of excavation volume')}</td></tr>
                        <tr><td className="strong">{tr("Earth backfill")}</td><td>m³</td><td className="num">{fmt(num(results.fillVolume))}</td><td>{tr("Design fill requirement")}</td></tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}

// ===================== 3D VIEWER SCREEN (Three.js, built from imported components) =====================
// Stable colour per material name, so a material keeps its colour across reloads.
const MATERIAL_COLOURS = new Map();
const colourForMaterial = (name) => {
  const key = String(name || 'Unspecified');
  if (!MATERIAL_COLOURS.has(key)) {
    let hue = 0;
    for (let i = 0; i < key.length; i++) hue = (hue * 31 + key.charCodeAt(i)) % 360;
    MATERIAL_COLOURS.set(key, new THREE.Color().setHSL(hue / 360, 0.55, 0.5));
  }
  return MATERIAL_COLOURS.get(key);
};

function ChartViewerScreen({ token, projects, activeProject, embedded = false, setCurrentScreen }) {
  const projectId = activeProject?.id || '';
  const [modelData, setModelData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState(null);
  const [sitePoint, setSitePoint] = useState(null);
  const mountRef = useRef(null);

  // The twin draws the project's linked building model when it has one; the
  // quantity blocks stay available as their own view.
  const [twinView, setTwinView] = useState('model');
  const [twinModel, setTwinModel] = useState({ state: 'idle', message: '', warning: '' });
  // The twin panels pop out over the model instead of holding a column beside it.
  const [railOpen, setRailOpen] = useState(false);

  // DEM terrain layer (optional; the component blocks are unchanged).
  const [terrainSurveys, setTerrainSurveys] = useState([]);
  const [terrainSurveyId, setTerrainSurveyId] = useState('');
  const [terrain, setTerrain] = useState(null);
  const [terrainVisible, setTerrainVisible] = useState(true);
  const [exaggeration, setExaggeration] = useState(1);
  const [terrainBusy, setTerrainBusy] = useState('');
  const [terrainError, setTerrainError] = useState('');
  const [uploadPercent, setUploadPercent] = useState(0);
  const [verticalDatum, setVerticalDatum] = useState('');
  const [derivative, setDerivative] = useState(null);
  const [benchmarks, setBenchmarks] = useState(null);
  const terrainMeshRef = useRef(null);


  const authHeaders = { Authorization: `Bearer ${token}` };
  const components = modelData?.components || [];
  const phases = [...new Set(components.map(c => c.phase || 'Unassigned'))];
  const terrainKey = terrain ? `${terrain.surveyId}:${terrainVisible ? 'on' : 'off'}` : 'off';

  const loadModel = async (id) => {
    if (!id) { setModelData(null); return; }

    setLoading(true); setError(''); setSelected(null);

    try {
      const response = await axios.get(`${API_URL}/api/3d/model/${id}`, { headers: authHeaders });
      setModelData(response.data);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
      setModelData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadModel(projectId);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads only when this key changes; the loader is rebuilt every render.
  }, [projectId]);

  // The project's saved site position, so the 3D ground can show real satellite tiles.
  useEffect(() => {
    let cancelled = false;
    setSitePoint(null);
    if (!projectId) return undefined;
    axios.get(`${API_URL}/api/projects/${projectId}/twin`, { headers: authHeaders })
      .then((response) => { if (!cancelled) setSitePoint(sitePointFromTwin(response.data)); })
      .catch(() => { if (!cancelled) setSitePoint(null); });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only the project and token change the site.
  }, [projectId, token]);

  const refreshTerrainSurveys = async (id = projectId) => {
    if (!id) { setTerrainSurveys([]); return; }
    try {
      const response = await axios.get(`${API_URL}/api/terrain/${id}`, { headers: authHeaders });
      const rows = response.data || [];
      setTerrainSurveys(rows);
      // The newest ready DEM becomes the working surface, so cut & fill, slope hazards and the
      // twin completeness ring pick it up as soon as an upload or baseline clip finishes.
      setTerrainSurveyId(current => current || String((rows.find(row => row.status === 'ready') || {}).id || ''));
    } catch (err) {
      setTerrainError(err.response?.data?.error || err.message);
    }
  };

  useEffect(() => {
    setTerrain(null);
    setTerrainSurveyId('');
    setBenchmarks(null);
    setDerivative(null);
    setTerrainError('');
    refreshTerrainSurveys(projectId);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads only when this key changes; the loader is rebuilt every render.
  }, [projectId]);

  // Loads the <=512 px preview grid for the selected survey. The GeoTIFF itself is never
  // sent to the browser: only the decimated grid and its metadata.
  useEffect(() => {
    let cancelled = false;
    setBenchmarks(null);
    setDerivative(null);
    if (!projectId || !terrainSurveyId) { setTerrain(null); return undefined; }

    (async () => {
      setTerrainBusy('Loading terrain preview…');
      setTerrainError('');
      try {
        const meta = await axios.get(`${API_URL}/api/terrain/${projectId}/${terrainSurveyId}/preview`, { headers: authHeaders });
        const bin = await axios.get(`${API_URL}/api/terrain/${projectId}/${terrainSurveyId}/preview.bin`, { headers: authHeaders, responseType: 'arraybuffer' });
        if (cancelled) return;

        const width = meta.data.preview.width;
        const height = meta.data.preview.height;
        const grid = new Float32Array(bin.data);
        if (grid.length !== width * height) throw new Error('The preview grid does not match its metadata size.');

        setTerrain({
          surveyId: Number(terrainSurveyId),
          grid,
          width,
          height,
          bounds: meta.data.bounds,
          statistics: meta.data.statistics,
          cellSizeMetres: meta.data.cellSizeMetres,
          crs: meta.data.crs,
          verticalDatum: meta.data.verticalDatum,
          fullResolution: meta.data.fullResolution
        });
        setTerrainVisible(true);
      } catch (err) {
        if (!cancelled) setTerrainError(err.response?.data?.error || err.message);
      } finally {
        if (!cancelled) setTerrainBusy('');
      }
    })();

    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads only when this key changes; the loader is rebuilt every render.
  }, [projectId, terrainSurveyId]);

  const uploadTerrain = async (file) => {
    if (!file || !projectId) return;
    setTerrainBusy('Uploading GeoTIFF…');
    setTerrainError('');
    setUploadPercent(0);
    try {
      const body = new FormData();
      body.append('file', file);
      if (verticalDatum.trim()) body.append('verticalDatum', verticalDatum.trim());
      const response = await axios.post(`${API_URL}/api/terrain/${projectId}/upload`, body, {
        headers: authHeaders,
        onUploadProgress: event => {
          if (event.total) setUploadPercent(Math.round((event.loaded / event.total) * 100));
        }
      });
      await refreshTerrainSurveys();
      setTerrainSurveyId(String(response.data.survey.id));
    } catch (err) {
      setTerrainError(err.response?.data?.error || err.message);
      await refreshTerrainSurveys(); // rejected attempts are recorded with their reason
    } finally {
      setTerrainBusy('');
      setUploadPercent(0);
    }
  };

  const loadDerivative = async (kind) => {
    if (!terrain) return;
    setTerrainBusy(`Preparing ${kind}…`);
    setTerrainError('');
    try {
      if (kind === 'contours') {
        const response = await axios.get(`${API_URL}/api/terrain/${projectId}/${terrain.surveyId}/contours`, {
          headers: authHeaders,
          params: { interval: 10 }
        });
        setDerivative({ kind, count: response.data.features.length, metadata: response.data.metadata });
      } else {
        const response = await axios.get(`${API_URL}/api/terrain/${projectId}/${terrain.surveyId}/${kind}.png`, {
          headers: authHeaders,
          responseType: 'blob'
        });
        // The app's CSP allows data: images but not blob:, so encode the PNG as a data URL.
        const url = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error || new Error('Could not read the preview image.'));
          reader.readAsDataURL(response.data);
        });
        setDerivative({ kind, url });
      }
    } catch (err) {
      setTerrainError(err.response?.data?.error || err.message);
    } finally {
      setTerrainBusy('');
    }
  };

  const compareBenchmarks = async () => {
    if (!terrain) return;
    setTerrainBusy('Comparing with survey benchmarks…');
    setTerrainError('');
    try {
      const response = await axios.get(`${API_URL}/api/terrain/${projectId}/${terrain.surveyId}/benchmarks`, { headers: authHeaders });
      setBenchmarks(response.data);
    } catch (err) {
      setTerrainError(err.response?.data?.error || err.message);
    } finally {
      setTerrainBusy('');
    }
  };

  // Builds the scene from the project's components, and tears it down completely
  // when the data changes or the screen is left (Three.js objects are not GC'd).
  useEffect(() => {
    const mount = mountRef.current;
    const rows = modelData?.components || [];
    const hasTerrain = Boolean(terrain && terrainVisible);
    const bimModel = modelData?.bimModel || null;
    const modelKind = twinModelKind(bimModel?.file_name);
    const showModel = twinView === 'model' && Boolean(modelKind) && Boolean(bimModel?.id);
    if (!mount || (rows.length === 0 && !hasTerrain && !showModel)) return undefined;

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 6000);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.borderRadius = '0';
    mount.appendChild(renderer.domElement);

    // Real ground and sky: models sit on grass and soil under a daylight dome
    // instead of on a flat pale fill.
    const stage = addStageEnvironment(scene, { renderer });

    scene.add(new THREE.HemisphereLight(0xfffbf4, 0xa9a294, 1.08));
    const sun = new THREE.DirectionalLight(0xffffff, 0.85);
    sun.position.set(22, 38, 18);
    scene.add(sun);

    // One block per imported component. Blocks are sized relative to the largest
    // quantity in their own unit group, because 500 kg and 500 m³ are not
    // comparable magnitudes.
    const maxByUnit = rows.reduce((acc, row) => {
      const unit = row.unit || 'units';
      acc[unit] = Math.max(acc[unit] || 0, num(row.quantity));
      return acc;
    }, {});

    const byPhase = rows.reduce((acc, row) => {
      const phase = row.phase || 'Unassigned';
      (acc[phase] = acc[phase] || []).push(row);
      return acc;
    }, {});
    const phaseNames = Object.keys(byPhase).sort();

    const geometry = new THREE.BoxGeometry(1, 1, 1);
    geometry.translate(0, 0.5, 0); // blocks grow upward from the ground plane
    const materials = [];
    const blocks = new THREE.Group();
    const spacing = 2.8;

    phaseNames.forEach((phase, rowIndex) => {
      const row = byPhase[phase];
      const centring = (row.length - 1) / 2;

      row.forEach((component, columnIndex) => {
        const unit = component.unit || 'units';
        const share = maxByUnit[unit] > 0 ? num(component.quantity) / maxByUnit[unit] : 0;
        const side = Math.max(0.35, 2.7 * Math.cbrt(share)); // volume ∝ quantity

        const material = new THREE.MeshStandardMaterial({
          color: colourForMaterial(component.material_type),
          roughness: 0.45,
          metalness: 0.1
        });
        materials.push(material);

        const block = new THREE.Mesh(geometry, material);
        block.scale.set(side, side, side);
        block.position.set((columnIndex - centring) * spacing, 0, rowIndex * spacing);
        block.userData = component;
        blocks.add(block);
      });
    });

    // In model view the blocks stay in the scene but hidden, so switching back is instant.
    blocks.visible = !showModel;
    scene.add(blocks);

    const span = Math.max(12, phaseNames.length * spacing, Math.max(...phaseNames.map(p => byPhase[p].length)) * spacing);
    stage.setTileSize(Math.max(2, span / 4));
    const grid = new THREE.GridHelper(span * 1.6, 12, 0xf2f4e6, 0xf7f8ee);
    grid.material.transparent = true;
    grid.material.opacity = 0.28;
    grid.position.y = 0.01;
    scene.add(grid);

    // Optional DEM layer: one mesh built from the preview grid. Heights are scaled from the real
    // elevation range and the real cell size, so relief keeps its true proportions; the vertical
    // exaggeration multiplies only the vertical axis. Cells touching NoData are left open.
    const terrainGroup = new THREE.Group();
    terrainGroup.name = 'dem-terrain';
    if (terrain && terrainVisible) {
      const demGrid = terrain.grid;
      const pw = terrain.width;
      const ph = terrain.height;
      const spanX = Math.max(6, blocks.children.length > 0 ? span * 1.6 : 24);
      const realWidth = Math.max(1e-6, Math.abs(num(terrain.cellSizeMetres?.x) || 1) * Math.max(1, pw - 1));
      const realHeight = Math.max(1e-6, Math.abs(num(terrain.cellSizeMetres?.y) || 1) * Math.max(1, ph - 1));
      const planeWidth = realWidth >= realHeight ? spanX : spanX * (realWidth / realHeight);
      const planeDepth = realWidth >= realHeight ? spanX * (realHeight / realWidth) : spanX;
      const zMin = num(terrain.statistics?.min);
      const zRange = Math.max(1e-6, num(terrain.statistics?.max) - zMin);
      const vScale = planeWidth / realWidth; // display units per metre

      const positions = new Float32Array(pw * ph * 3);
      const colors = new Float32Array(pw * ph * 3);
      const palette = [new THREE.Color(0x1f5c3a), new THREE.Color(0x4f8f4a), new THREE.Color(0x9bbf62), new THREE.Color(0xc9a86a), new THREE.Color(0x8a5a3b)];

      for (let y = 0; y < ph; y += 1) {
        for (let x = 0; x < pw; x += 1) {
          const index = y * pw + x;
          const z = demGrid[index];
          positions[index * 3] = (x / Math.max(1, pw - 1) - 0.5) * planeWidth;
          positions[index * 3 + 1] = Number.isNaN(z) ? 0 : (z - zMin) * vScale;
          positions[index * 3 + 2] = (y / Math.max(1, ph - 1) - 0.5) * planeDepth;

          const t = Number.isNaN(z) ? 0 : Math.min(1, Math.max(0, (z - zMin) / zRange));
          const scaled = t * (palette.length - 1);
          const lower = Math.floor(scaled);
          const colour = palette[lower].clone().lerp(palette[Math.min(palette.length - 1, lower + 1)], scaled - lower);
          colors[index * 3] = colour.r;
          colors[index * 3 + 1] = colour.g;
          colors[index * 3 + 2] = colour.b;
        }
      }

      const indices = [];
      for (let y = 0; y < ph - 1; y += 1) {
        for (let x = 0; x < pw - 1; x += 1) {
          const a = y * pw + x;
          const b = a + 1;
          const c = a + pw;
          const d = c + 1;
          if ([demGrid[a], demGrid[b], demGrid[c], demGrid[d]].some(Number.isNaN)) continue;
          indices.push(a, c, b, b, c, d);
        }
      }

      const terrainGeometry = new THREE.BufferGeometry();
      terrainGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      terrainGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      terrainGeometry.setIndex(indices);
      terrainGeometry.computeVertexNormals();

      const terrainMaterial = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.95,
        metalness: 0,
        side: THREE.DoubleSide
      });

      const terrainMesh = new THREE.Mesh(terrainGeometry, terrainMaterial);
      terrainMesh.name = 'dem-terrain-layer';
      terrainMesh.scale.y = exaggeration;
      terrainMesh.userData = { kind: 'terrain', surveyId: terrain.surveyId };
      terrainGroup.add(terrainMesh);
      terrainMeshRef.current = terrainMesh;
      renderer.domElement.setAttribute('data-terrain-triangles', String(indices.length / 3));
      renderer.domElement.setAttribute('data-terrain-cells', `${pw}x${ph}`);
    } else {
      terrainMeshRef.current = null;
    }
    scene.add(terrainGroup);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.09;
    controls.maxPolarAngle = Math.PI / 2.02; // stay above the ground plane

    // Frame what is actually on screen: the building model when it is loaded,
    // otherwise the blocks and the terrain they sit in.
    const frame = (modelGroup) => {
      const bounds = new THREE.Box3();
      if (modelGroup) {
        bounds.expandByObject(modelGroup);
      } else {
        if (blocks.visible && blocks.children.length > 0) bounds.expandByObject(blocks);
        if (terrainGroup.children.length > 0) bounds.expandByObject(terrainGroup);
      }
      if (bounds.isEmpty()) bounds.set(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 8, 5));
      const centre = bounds.getCenter(new THREE.Vector3());
      const size = bounds.getSize(new THREE.Vector3());
      const radius = Math.max(size.x, size.y, size.z, 1);
      // Lower camera angle so the sky dome and horizon show above the model.
      camera.position.set(centre.x + radius * 1.15, centre.y + radius * 0.42, centre.z + radius * 1.4);
      camera.lookAt(centre);
      if (sitePoint) {
        stage.showSiteImagery({
          lat: sitePoint.lat,
          lng: sitePoint.lon,
          spanM: Math.max(radius * 2.4, 140)
        });
      }
      controls.target.copy(centre);
      controls.update();
    };
    frame(null);

    // The linked building model. Loaded after the scene exists so the blocks
    // disappear at once, and released in the cleanup (three.js objects are not
    // garbage-collected on their own).
    let cancelled = false;
    let modelRoot = null;
    let disposeModel = null;

    if (showModel) {
      setTwinModel({ state: 'loading', message: 'Loading the building model…', warning: '' });
      // A model over the browser's IFC limit is converted once on the server, then cached.
      loadTwinModelWithConversion(twinModelUrl(projectId, bimModel.id), {
        projectId,
        modelId: bimModel.id,
        fileName: bimModel.file_name,
        sizeBytes: bimModel.sizeBytes,
        authHeaders,
        onStatus: ({ state, message }) => {
          if (!cancelled && message) setTwinModel({ state: state === 'converting' ? 'converting' : 'loading', message, warning: '' });
        }
      })
        .then((loaded) => {
          if (cancelled) { loaded.dispose(); return; }
          disposeModel = loaded.dispose;
          modelRoot = loaded.group;
          scene.add(loaded.group);
          frame(loaded.group);
          const size = loaded.sizeMetres;
          setTwinModel({
            state: 'ready',
            message: `${Math.round(size.width)} × ${Math.round(size.depth)} × ${Math.round(size.height)} m · drag to rotate, scroll to zoom`,
            warning: loaded.warning || ''
          });
        })
        .catch((loadError) => {
          if (cancelled) return;
          setTwinModel({ state: 'error', message: loadError.message, warning: '' });
        });
    } else {
      setTwinModel({ state: 'idle', message: '', warning: '' });
    }

    const resize = () => {
      const { clientWidth, clientHeight } = mount;
      if (!clientWidth || !clientHeight) return;
      // Keep the canvas CSS size equal to the mount: with `false` the canvas keeps its device-pixel
      // size while the container stays in CSS pixels, so high-DPI screens showed only a quadrant.
      renderer.setSize(clientWidth, clientHeight);
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
    };
    resize();

    const observer = new ResizeObserver(resize);
    observer.observe(mount);

    // Clicking a block reads its component back out.
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const handleClick = (event) => {
      if (!blocks.visible) { setSelected(null); return; }
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(blocks.children, false)[0];
      setSelected(hit ? hit.object.userData : null);
    };
    renderer.domElement.addEventListener('click', handleClick);

    renderer.setAnimationLoop(() => {
      controls.update();
      renderer.render(scene, camera);
    });

    return () => {
      cancelled = true;
      if (disposeModel) {
        if (modelRoot) scene.remove(modelRoot);
        disposeModel();
      }
      renderer.setAnimationLoop(null);
      observer.disconnect();
      renderer.domElement.removeEventListener('click', handleClick);
      controls.dispose();
      geometry.dispose();
      materials.forEach(material => material.dispose());
      if (terrainMeshRef.current) {
        terrainMeshRef.current.geometry.dispose();
        terrainMeshRef.current.material.dispose();
        terrainMeshRef.current = null;
      }
      stage.dispose();
      if (renderer.domElement.parentNode === mount) mount.removeChild(renderer.domElement);
      renderer.dispose();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads only when this key changes; the loader is rebuilt every render.
  }, [modelData, terrainKey, twinView, projectId, sitePoint]);

  useEffect(() => {
    if (terrainMeshRef.current) terrainMeshRef.current.scale.y = exaggeration;
  }, [exaggeration, terrainKey]);

  const legend = Object.values(components.reduce((acc, row) => {
    const key = `${row.material_type}|${row.unit}`;
    if (!acc[key]) acc[key] = { material: row.material_type, unit: row.unit, quantity: 0, count: 0 };
    acc[key].quantity += num(row.quantity);
    acc[key].count += 1;
    return acc;
  }, {})).sort((a, b) => String(a.material).localeCompare(String(b.material)));

  const materialCount = new Set(components.map(component => component.material_type).filter(Boolean)).size;
  const twinChecks = [
    { label: tr('BIM model linked'), done: Boolean(modelData?.bimModel) },
    { label: tr('Components imported'), done: components.length > 0 },
    { label: 'Phases structured', done: phases.some(phase => phase && phase !== 'Unassigned') },
    { label: 'Terrain attached', done: Boolean(terrain) },
    { label: tr('Earthworks calculated'), done: Boolean(modelData?.earthworks) }
  ];
  const twinScore = Math.round((twinChecks.filter(check => check.done).length / twinChecks.length) * 100);
  const nextTwinAction = !components.length
    ? ['Import model components', 'Bring a BIM take-off into the project before reading the twin.']
    : !terrain
      ? ['Attach terrain', 'Upload a GeoTIFF so the model sits inside site relief.']
      : !modelData?.earthworks
        ? ['Calculate cut and fill', 'Derive earthworks before reviewing the vertical design.']
        : ['Review asset evidence', 'Connect inspections, photos and documents to close the evidence chain.'];

  const bimModel = modelData?.bimModel || null;
  const modelKind = twinModelKind(bimModel?.file_name);
  const showModel = twinView === 'model' && Boolean(modelKind) && Boolean(bimModel?.id);

  return (
    <div className={embedded ? 'stack' : 'page'}>
      {embedded ? (
        <div className="toolbar-row" style={{ justifyContent: 'space-between' }}>
          <div>
            <div className="panel-eyebrow">{tr("Component take-off chart")}</div>
            <p className="helper" style={{ marginTop: 3 }}>{tr("The linked building model, or one block per imported take-off row when the quantity view is on.")}</p>
          </div>
          <div className="gis-project is-readonly">
            <Icon name="cube" size={13} />
            <label>{tr('Project')}</label>
            <strong>{activeProject?.name || tr('None — set it in the top bar')}</strong>
          </div>
        </div>
      ) : (
        <div className="page-head">
          <div className="page-head-copy">
            <div className="eyebrow">{tr("Asset operations / digital twin")}</div>
            <h1 className="page-title">{tr("Digital Twin")}</h1>
            <p className="page-sub">
              Inspect the model, terrain and asset records as one operational object. A linked IFC, GLB
              or glTF is drawn as the building itself; the quantity blocks remain a separate view of the
              imported components.
            </p>
          </div>
          <div className="page-actions">
            <div className="gis-project is-readonly">
              <Icon name="cube" size={13} />
              <label>{tr('Project')}</label>
              <strong>{activeProject?.name || tr('None — set it in the top bar')}</strong>
            </div>
          </div>
        </div>
      )}

      {projectId && (
        <details className="panel" open>
          <summary style={{ padding: '16px 18px', cursor: 'pointer' }}>
            <div className="panel-head-copy" style={{ display: 'inline-block', maxWidth: 'calc(100% - 30px)' }}>
              <h3 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 14, fontWeight: 600, letterSpacing: '-0.02em' }}>{tr('Terrain (GeoTIFF)')}</h3>
              <p style={{ margin: '3px 0 0', color: 'var(--ink-3)', fontSize: 10.5 }}>{tr('Upload a .tif / .tiff DEM in EPSG:4326 or EPSG:32637, or clip the Addis Ababa baseline.')}</p>
            </div>
          </summary>
          <div className="disclosure-body">
            <div className="section-note" style={{ marginBottom: 14 }}>
              <Icon name="alert" size={12} />
              <span>
                The CRS must be WGS 84 (EPSG:4326) or a WGS 84 UTM zone. A raster without a CRS, or in
                another CRS, is refused rather than guessed. The viewer receives a preview of at most
                512 px per side for visualization only; it is not an engineering surface.
              </span>
            </div>

            <div className="form-grid">
              <div className="field full">
                <label htmlFor="terrain-upload">{tr('GeoTIFF file')}</label>
                <div className="upload-zone">
                  <Icon name="upload" size={20} style={{ color: 'var(--copper)', marginBottom: 7 }} />
                  <input
                    id="terrain-upload"
                    type="file"
                    accept=".tif,.tiff,image/tiff"
                    onChange={(event) => { uploadTerrain(event.target.files?.[0]); event.target.value = ''; }}
                  />
                  <span style={{ marginTop: 6, color: 'var(--ink-3)', fontSize: 9.5 }}>{tr('GeoTIFF · .tif / .tiff · EPSG:4326 or UTM 37N')}</span>
                </div>
              </div>
              <div className="field">
                <label htmlFor="vertical-datum">{tr('Vertical datum (optional)')}</label>
                <input
                  id="vertical-datum"
                  className="input"
                  value={verticalDatum}
                  onChange={(event) => setVerticalDatum(event.target.value)}
                  placeholder={tr('e.g. MSL')}
                />
              </div>
              {terrainSurveys.length > 0 && (
                <div className="field">
                  <label htmlFor="terrain-survey">{tr("DEM survey")}</label>
                  <select id="terrain-survey" className="input" value={terrainSurveyId} onChange={(event) => setTerrainSurveyId(event.target.value)}>
                    <option value="">{tr('None selected')}</option>
                    {terrainSurveys.map(survey => (
                      <option key={survey.id} value={survey.id}>
                        {survey.originalName} — {survey.status}{survey.epsg ? ` · EPSG:${survey.epsg}` : ''}{survey.noDataValue !== null ? ` · NoData ${survey.noDataValue}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <BaselineTerrainButton
              projectId={projectId}
              authHeaders={authHeaders}
              onLoaded={async (survey) => {
                await refreshTerrainSurveys();
                if (survey && survey.id) setTerrainSurveyId(String(survey.id));
              }}
            />

            {uploadPercent > 0 && (
              <div className="range-block">
                                  <label><span>{tr('Uploading GeoTIFF')}</span><strong>{uploadPercent}%</strong></label>
                <div className="meter-track"><div className="meter-fill copper" style={{ width: `${uploadPercent}%` }} /></div>
              </div>
            )}

            {terrainSurveys.filter(survey => survey.status === 'failed').map(survey => (
              <div key={survey.id} className="section-note" style={{ marginTop: 10 }}>
                <Icon name="alert" size={12} />
                <span><strong>{survey.originalName}</strong> — {survey.error}</span>
              </div>
            ))}

            {terrain && (
              <div style={{ marginTop: 14 }}>
                <div className="terrain-meta">
                  <div><span>{tr("CRS")}</span><strong>{terrain.crs}</strong></div>
                  <div><span>{tr('Preview grid')}</span><strong>{terrain.width} × {terrain.height} px</strong></div>
                  <div><span>{tr('Full resolution')}</span><strong>{terrain.fullResolution.width} × {terrain.fullResolution.height} cells</strong></div>
                  <div><span>{tr("Elevation range")}</span><strong>{num(terrain.statistics.min).toFixed(2)}–{num(terrain.statistics.max).toFixed(2)} m</strong></div>
                  <div style={{ gridColumn: '1 / -1' }}><span>{tr("Bounds")}</span><strong>[{terrain.bounds.map(value => Number(value).toFixed(2)).join(', ')}]</strong></div>
                  <div style={{ gridColumn: '1 / -1' }}><span>{tr('Vertical datum')}</span><strong>{terrain.verticalDatum || tr('Not recorded')}</strong></div>
                </div>

                <p className="helper" style={{ marginTop: 0 }}>
                  {tr("The footprint keeps the DEM's true aspect ratio but is scaled to the component blocks for display. Vertical relief keeps its true proportion at ×1; the slider exaggerates only the vertical axis, so horizontal distances in the viewer are schematic.")}
                </p>

                <div className="check-row">
                  <input id="terrain-visible" type="checkbox" checked={terrainVisible} onChange={(event) => setTerrainVisible(event.target.checked)} />
                  <label htmlFor="terrain-visible">{tr('Show terrain layer in the 3D viewer')}</label>
                </div>

                <div className="range-block">
                  <label htmlFor="terrain-exaggeration"><span>{tr('Vertical exaggeration')}</span><strong>×{exaggeration.toFixed(1)}</strong></label>
                  <input
                    id="terrain-exaggeration"
                    type="range" min="1" max="5" step="0.5" value={exaggeration}
                    onChange={(event) => setExaggeration(Number(event.target.value))}
                  />
                </div>

                <div className="toolbar-row" style={{ marginTop: 4 }}>
                  <button onClick={() => loadDerivative('hillshade')} className="btn btn-sm"><Icon name="layers" size={12} /> {tr('Hillshade')}</button>
                  <button onClick={() => loadDerivative('slope')} className="btn btn-sm"><Icon name="layers" size={12} /> {tr('Slope')}</button>
                  <button onClick={() => loadDerivative('aspect')} className="btn btn-sm"><Icon name="layers" size={12} /> {tr("Aspect")}</button>
                  <button onClick={() => loadDerivative('contours')} className="btn btn-sm"><Icon name="route" size={12} /> {tr('Contours 10 m')}</button>
                  <button onClick={compareBenchmarks} className="btn btn-sm"><Icon name="activity" size={12} /> {tr("Compare benchmarks")}</button>
                  <button onClick={() => { setTerrain(null); setDerivative(null); setBenchmarks(null); }} className="btn btn-sm btn-danger"><Icon name="x" size={12} /> {tr('Remove layer')}</button>
                </div>

                {terrainBusy && <div className="section-note" style={{ marginTop: 10 }}><Icon name="refresh" size={12} /> {terrainBusy}</div>}
                {terrainError && <div className="section-note" style={{ marginTop: 10, color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={12} /> {terrainError}</div>}

                {derivative?.url && (
                  <div style={{ marginTop: 12 }}>
                    <div className="panel-eyebrow" style={{ marginBottom: 6 }}>{fillTemplate(tr('Preview-derived {kind}'), { kind: derivative.kind })}</div>
                    <img
                      src={derivative.url}
                      alt={fillTemplate(tr('Preview-derived {kind} of the DEM'), { kind: derivative.kind })}
                      style={{ maxWidth: '100%', border: '1px solid var(--line)', borderRadius: 8 }}
                    />
                    <p className="helper">From the {terrain.width} × {terrain.height} grid, not full resolution.</p>
                  </div>
                )}

                {derivative?.kind === 'contours' && (
                  <p className="helper">
                    {derivative.count} contour segment{derivative.count === 1 ? '' : 's'} at {derivative.metadata?.interval} m from the preview grid
                    {derivative.metadata?.truncated ? ' (capped — raise the interval for fewer lines)' : ''}.
                    Preview-derived, not for engineering quantities.
                  </p>
                )}

                {benchmarks && (
                  <div style={{ marginTop: 14 }}>
                    <div className="panel-head" style={{ padding: '0 0 10px' }}>
                      <div className="panel-head-copy"><h3>{tr("DEM vs survey benchmarks")}</h3><p>{benchmarks.verticalDatumNote}</p></div>
                    </div>
                    {benchmarks.results.length === 0 ? (
                      <p className="helper">{tr("No surveying control points with coordinates exist for this project.")}</p>
                    ) : (
                      <>
                        <div className="table-wrap">
                          <table className="data-table">
                            <thead><tr><th>{tr('Point')}</th><th className="num">{tr("DEM (m)")}</th><th className="num">{tr("Benchmark (m)")}</th><th className="num">{tr("Difference (m)")}</th></tr></thead>
                            <tbody>
                              {benchmarks.results.map((row, index) => (
                                <tr key={index}>
                                  <td>#{row.pointId} <span className="muted">{row.status}</span></td>
                                  <td className="num">{row.demElevation === undefined ? '—' : Number(row.demElevation).toFixed(2)}</td>
                                  <td className="num">{row.benchmarkElevation === null || row.benchmarkElevation === undefined ? '—' : Number(row.benchmarkElevation).toFixed(2)}</td>
                                  <td className="num">{row.difference === null || row.difference === undefined ? '—' : Number(row.difference).toFixed(2)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <p className="helper">
                          {benchmarks.summary ? `Mean difference ${benchmarks.summary.meanDifference} m, spread ${benchmarks.summary.spread} m. ` : ''}
                          {benchmarks.note} Nothing has been shifted or normalised; a systematic offset may indicate a vertical datum difference for engineering review.
                        </p>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </details>
      )}

      {error && <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}

      {loading && (
        <div className="section-note"><Icon name="refresh" size={12} /> {tr('Loading model components…')}</div>
      )}

      {!projectId ? (
        <NoProjectState
          icon="cube"
          title={tr("No project to build a twin for")}
          detail={tr("The viewer combines imported components, site terrain and the records attached to them.")}
          setCurrentScreen={setCurrentScreen}
        />
      ) : components.length === 0 && !loading && !showModel && (!terrain || !terrainVisible) ? (
        <div className="empty bg-contour-pattern">
          <div className="empty-icon"><Icon name="box" /></div>
          <h4>{tr("No geometry yet")}</h4>
          <p>{tr('Import a take-off on BIM Import and each component will appear here as a block.')}</p>
        </div>
      ) : (
        <>
          {(components.length > 0 || showModel || (terrain && terrainVisible)) && (
            <div className="twin-grid">
              <div className="twin-stage">
                <div className="twin-topline">
                  <div className="twin-label"><span className="status-dot" /> {tr('Live twin')}</div>
                  {modelKind && (
                    <div className="viewer-modes twin-view-toggle">
                      <button
                        type="button"
                        className={twinView === 'model' ? 'viewer-mode active' : 'viewer-mode'}
                        onClick={() => { setTwinView('model'); setSelected(null); }}
                      >
                        {tr("Building model")}
                      </button>
                      <button
                        type="button"
                        className={twinView === 'blocks' ? 'viewer-mode active' : 'viewer-mode'}
                        onClick={() => { setTwinView('blocks'); setSelected(null); }}
                      >
                        {tr('Quantity blocks')}
                      </button>
                    </div>
                  )}
                  <div className="twin-label">{fillTemplate(tr('{blocks} components · {phases} {word}'), {
                    blocks: components.length,
                    phases: phases.length,
                    word: phases.length === 1 ? tr('phase') : tr('phases')
                  })}</div>
                </div>
                <div ref={mountRef} className="viewer-surface" />
                <div className="viewer-badge">
                  {showModel
                    ? twinModel.state === 'ready'
                      ? `${bimModel.file_name} · ${twinModel.message}`
                      : twinModel.state === 'error'
                        ? tr('Building model not shown')
                        : (twinModel.message || tr('Loading the building model…'))
                    : fillTemplate(tr('{blocks} blocks · {phases} {word}'), {
                        blocks: components.length,
                        phases: phases.length,
                        word: phases.length === 1 ? tr('phase') : tr('phases')
                      }) + (terrain && terrainVisible ? ' · ' + tr('DEM terrain') : '') + ' · ' + tr('drag to rotate, scroll to zoom')}
                </div>
                <button
                  type="button"
                  className={`twin-rail-tab${railOpen ? ' is-open' : ''}`}
                  onClick={() => setRailOpen(open => !open)}
                  aria-expanded={railOpen}
                  aria-controls="twin-rail-panels"
                >
                  {railOpen ? tr('Hide twin panels') : tr('Twin panels')}
                </button>
                {showModel && twinModel.state === 'converting' && (
                  <div className="twin-model-note is-warning"><Icon name="refresh" size={12} /> {twinModel.message}</div>
                )}
                {showModel && twinModel.state === 'error' && (
                  <div className="twin-model-note is-error">
                    <Icon name="alert" size={12} /> {twinModel.message}
                    <button type="button" className="btn btn-sm" style={{ marginLeft: 8 }} onClick={() => setTwinView('blocks')}>{tr('Show quantity blocks')}</button>
                  </div>
                )}
                {showModel && twinModel.warning && (
                  <div className="twin-model-note is-warning"><Icon name="alert" size={12} /> {twinModel.warning}</div>
                )}
              </div>

              <aside id="twin-rail-panels" className={`twin-rail${railOpen ? ' is-open' : ''}`} aria-hidden={!railOpen}>
                <section className="panel health-card">
                  <div className="panel-head" style={{ padding: '0 0 12px', border: 0 }}>
                    <div className="panel-head-copy">
                      <h3>{tr("Twin completeness")}</h3>
                      <p>{tr('Model, terrain and commercial context.')}</p>
                    </div>
                  </div>
                  <div className="health-ring" style={{ background: `conic-gradient(var(--signal) ${twinScore}%, var(--surface-3) 0)` }}>
                    <strong>{twinScore}</strong>
                    <span>{tr('of 100')}</span>
                  </div>
                  <div className="health-caption">
                    {twinScore >= 80 ? tr('Ready for asset review') : twinScore >= 50 ? tr('Partially configured') : tr('Needs model inputs')}
                  </div>
                  <div className="health-metrics">
                    <div className="health-metric"><strong>{components.length}</strong><span>{tr("Components")}</span></div>
                    <div className="health-metric"><strong>{materialCount}</strong><span>{tr('Materials')}</span></div>
                    <div className="health-metric"><strong>{phases.length}</strong><span>{tr('Phases')}</span></div>
                    <div className="health-metric"><strong>{terrain ? tr('Yes') : '—'}</strong><span>{tr('Terrain')}</span></div>
                  </div>
                </section>

                <section className="panel">
                  <div className="panel-head">
                    <div className="panel-head-copy"><h3>{tr("Asset context")}</h3><p>{tr('Identity and source records.')}</p></div>
                  </div>
                  <div className="panel-body">
                    <div className="twin-list">
                      <div className="twin-row">
                        <span className="twin-row-icon done"><Icon name="file" size={12} /></span>
                        <span className="twin-row-copy"><strong>{modelData?.bimModel?.file_name || tr('No model file')}</strong><span>{modelData?.bimModel ? tr('BIM source linked') : tr('Import a take-off to begin')}</span></span>
                      </div>
                      <div className="twin-row">
                        <span className={`twin-row-icon ${terrain ? 'done' : ''}`}><Icon name="layers" size={12} /></span>
                        <span className="twin-row-copy"><strong>{terrain ? fillTemplate(tr('{size} terrain grid'), { size: `${terrain.width} × ${terrain.height}` }) : tr('Terrain not attached')}</strong><span>{terrain ? fillTemplate(tr('{crs} · preview surface'), { crs: terrain.crs }) : tr('Open terrain inputs above')}</span></span>
                      </div>
                      <div className="twin-row">
                        <span className={`twin-row-icon ${modelData?.earthworks ? 'done' : ''}`}><Icon name="chart" size={12} /></span>
                        <span className="twin-row-copy"><strong>{modelData?.earthworks ? tr('Earthworks calculated') : tr('Earthworks not calculated')}</strong><span>{modelData?.earthworks ? fillTemplate(tr('{cut} m³ cut · {fill} m³ fill'), { cut: fmt(modelData.earthworks.cut_volume), fill: fmt(modelData.earthworks.fill_volume) }) : tr('No vertical balance recorded')}</span></span>
                      </div>
                    </div>
                  </div>
                </section>

                <section className="panel">
                  <div className="panel-head">
                    <div className="panel-head-copy"><h3>{tr("Next action")}</h3><p>{tr('Recommended from twin completeness.')}</p></div>
                    <Icon name="sparkles" size={14} style={{ color: 'var(--copper)' }} />
                  </div>
                  <div className="panel-body">
                    <div className="twin-recommendation" style={{ marginTop: 0 }}>
                      <strong><Icon name="sparkles" size={11} /> {nextTwinAction[0]}</strong>
                      {nextTwinAction[1]}
                    </div>
                  </div>
                </section>

                <section className="panel">
                  <div className="panel-head">
                    <div className="panel-head-copy"><h3>{tr("Record links")}</h3><p>{tr("Evidence attached to the asset.")}</p></div>
                  </div>
                  <div className="panel-body">
                    <div className="twin-list">
                      {[
                        ['Inspections', 'clipboard'],
                        ['Photos', 'camera'],
                        ['Documents', 'file']
                      ].map(([label, icon]) => (
                        <div className="twin-row" key={label}>
                          <span className="twin-row-icon"><Icon name={icon} size={12} /></span>
                          <span className="twin-row-copy"><strong>{tr(label)}</strong><span>{tr('Not linked to this twin yet')}</span></span>
                          <span className="project-status neutral">0</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>
              </aside>
            </div>
          )}

          {selected && (
            <section className="panel asset-selection">
              <div>
                <div className="panel-eyebrow">{tr('Selected component')}</div>
                <h4>{selected.component_name}</h4>
                <p>{selected.material_type} · {selected.phase || tr('Unassigned')}</p>
              </div>
              <div className="selection-metrics">
                <div className="selection-metric"><span>{tr('Quantity')}</span><strong>{num(selected.quantity).toLocaleString()} {selected.unit}</strong></div>
                <div className="selection-metric"><span>{tr('Material')}</span><strong>{selected.material_type}</strong></div>
                <div className="selection-metric"><span>{tr('Phase')}</span><strong>{selected.phase || tr('Unassigned')}</strong></div>
              </div>
            </section>
          )}

          <div className="split-grid">
            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy"><h3>{tr("Colour legend")}</h3><p>{tr('Materials mapped to block colour.')}</p></div>
                <span className="panel-eyebrow">{fillTemplate(tr('{count} materials'), { count: legend.length })}</span>
              </div>
              <div className="panel-body">
                {legend.length === 0 ? (
                  <p className="helper" style={{ marginTop: 0 }}>{tr("Nothing to show yet.")}</p>
                ) : (
                  <div className="legend-list">
                    {legend.map((line, index) => (
                      <div className="legend-row" key={index}>
                        <span className="legend-swatch" style={{ background: `#${colourForMaterial(line.material).getHexString()}` }} />
                        <span>{line.material} — {num(line.quantity).toLocaleString()} {line.unit}</span>
                        <span className="num">{line.count} block{line.count === 1 ? '' : 's'}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy"><h3>{tr("Scene contents")}</h3><p>{tr('What the viewer is rendering.')}</p></div>
                <Icon name="cube" size={14} style={{ color: 'var(--ink-3)' }} />
              </div>
              <div className="panel-body">
                <div className="context-line">{tr('Phases:')} <strong>{phases.join(', ') || tr('None')}</strong></div>
                <div className="context-line" style={{ marginTop: 6 }}>{tr('Model files recorded:')} <strong>{modelData?.bimModel ? 1 : 0}</strong></div>
                {modelData?.earthworks ? (
                  <>
                    <div className="context-line" style={{ marginTop: 6 }}>{tr('Cut volume:')} <strong>{fmt(modelData.earthworks.cut_volume)} m³</strong></div>
                    <div className="context-line" style={{ marginTop: 6 }}>{tr('Fill volume:')} <strong>{fmt(modelData.earthworks.fill_volume)} m³</strong></div>
                  </>
                ) : (
                  <p className="helper">{tr("No earthworks calculation saved for this project yet.")}</p>
                )}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}

// ===================== 3D VIEWER (BIM model or take-off chart) =====================
function ThreeDViewerScreen({ token, projects, activeProject, setCurrentScreen }) {
  const [view, setView] = useState('bim');

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr("Asset operations / 3D model")}</div>
          <h1 className="page-title">{tr('3D Viewer')}</h1>
          <p className="page-sub">
            {tr('Open an exported IFC, GLB or glTF file to see the building itself — elements, storeys, properties, measurements, section cuts and quantities. The take-off chart remains available as a separate view of the imported components.')}
          </p>
        </div>
        <div className="page-actions">
          <div className="viewer-modes" role="tablist" aria-label={tr("3D viewer mode")}>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'bim'}
              className={`viewer-mode ${view === 'bim' ? 'active' : ''}`}
              onClick={() => setView('bim')}
            >
              <Icon name="cube" size={12} /> {tr("BIM model")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'chart'}
              className={`viewer-mode ${view === 'chart' ? 'active' : ''}`}
              onClick={() => setView('chart')}
            >
              <Icon name="chart" size={12} /> {tr('Take-off chart')}
            </button>
          </div>
        </div>
      </div>

      {view === 'bim' ? (
        <React.Suspense fallback={
          <div className="empty bg-contour-pattern">
            <div className="empty-icon"><Icon name="cube" /></div>
            <h4>{tr("Loading the BIM viewer")}</h4>
            <p>{tr('Preparing the IFC geometry engine. The first load downloads the WebAssembly module.')}</p>
          </div>
        }>
          <TwinProgressStage token={token} projectId={activeProject?.id} projectName={activeProject?.name} />
          <BimViewer token={token} projects={projects} activeProject={activeProject} />
        </React.Suspense>
      ) : (
        <ChartViewerScreen token={token} projects={projects} activeProject={activeProject} setCurrentScreen={setCurrentScreen} embedded />
      )}
    </div>
  );
}

// ===================== QUANTITY SURVEY SCREEN (NEW) =====================
function QuantitySurveyScreen({ token, projects, activeProject, setCurrentScreen }) {
  const projectId = activeProject?.id || '';
  const [survey, setSurvey] = useState(null);
  const [bom, setBom] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [draftRates, setDraftRates] = useState({});
  const [savingRates, setSavingRates] = useState(false);

  const authHeaders = { Authorization: `Bearer ${token}` };

  const loadSurvey = async (id) => {
    if (!id) { setSurvey(null); setBom(null); return; }

    try {
      // The BOM endpoint returns 404 until one has been generated, so it is
      // optional rather than a failure of the screen.
      const [surveyResponse, bomResponse] = await Promise.all([
        axios.get(`${API_URL}/api/quantity-survey/${id}`, { headers: authHeaders }),
        axios.get(`${API_URL}/api/bom/${id}`, { headers: authHeaders }).catch(() => null)
      ]);

      setSurvey(surveyResponse.data);
      setBom(bomResponse?.data || null);
      setDraftRates(
        (surveyResponse.data.summary || []).reduce((acc, line) => {
          acc[`${line.materialType}|${line.unit}`] = line.rate === null || line.rate === undefined ? '' : String(line.rate);
          return acc;
        }, {})
      );
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    }
  };

  useEffect(() => {
    setError('');
    setNotice('');
    loadSurvey(projectId);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads only when this key changes; the loader is rebuilt every render.
  }, [projectId]);

  const handleGenerate = async () => {
    if (!projectId) { setError(tr('Choose a project in the top bar first.')); return; }

    if (!survey || survey.summary.length === 0) {
      setError(tr('Nothing to put in a BOM yet — import a take-off on the BIM Import screen first.'));
      return;
    }

    setBusy(true); setError(''); setNotice('');

    try {
      // The backend prices the BOM itself from the take-off and the saved rates.
      await axios.post(`${API_URL}/api/bom/generate`, { projectId }, { headers: authHeaders });
      setNotice(tr('BOM generated and saved.'));
      await loadSurvey(projectId);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  };

  // bom.components is stored as JSON text, so a malformed or old row must not
  // break the page.
  const bomLines = (() => {
    if (!bom?.components) return [];
    try {
      const parsed = JSON.parse(bom.components);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();

  // eslint-disable-next-line react-hooks/exhaustive-deps -- survey is the source; a stable empty list keeps the pending-rate memo from re-running each render.
  const summary = useMemo(() => survey?.summary || [], [survey]);
  const projectName = projects.find(p => String(p.id) === String(projectId))?.name;
  const stamp = todayStamp();
  const totalAmount = num(survey?.totalAmount);
  const pricedLines = survey?.pricedLines ?? 0;
  const unpricedLines = survey?.unpricedLines ?? 0;
  const bomTotal = num(bom?.totalAmount);
  const bomStoredTotal = num(bom?.storedTotal ?? bom?.total_cost);

  const handleRateChange = (line, value) => {
    setDraftRates({ ...draftRates, [`${line.materialType}|${line.unit}`]: value });
  };

  const handleSaveRates = async () => {
    if (!projectId) { setError(tr('Choose a project in the top bar first.')); return false; }
    setSavingRates(true); setError(''); setNotice('');

    try {
      const rates = summary.map(line => {
        const draft = draftRates[`${line.materialType}|${line.unit}`];
        return {
          materialType: line.materialType,
          unit: line.unit,
          rate: draft === '' || draft === undefined || draft === null ? null : draft
        };
      });

      const response = await axios.put(`${API_URL}/api/rates/${projectId}`, { rates }, { headers: authHeaders });
      setNotice(tr('Rates saved — {priced} of {lines} lines now priced.').replace('{priced}', response.data.pricedLines).replace('{lines}', response.data.lines.length));
      await loadSurvey(projectId);
      return true;
    } catch (err) {
      setError(err.response?.data?.error || err.message);
      return false;
    } finally {
      setSavingRates(false);
    }
  };

  // Draft rates that differ from the saved ones show the global Save button in the top bar.
  const ratesDirty = useMemo(() => {
    if (!summary.length) return false;
    return summary.some(line => {
      const original = line.rate === null || line.rate === undefined ? '' : String(line.rate);
      const draft = draftRates[`${line.materialType}|${line.unit}`];
      return String(draft ?? '') !== original;
    });
  }, [summary, draftRates]);
  const saveRatesRef = useRef(null);
  saveRatesRef.current = handleSaveRates;
  useEffect(() => {
    const key = `boq-rates:${projectId}`;
    if (!ratesDirty || !projectId) {
      clearPendingEdit(key);
      return undefined;
    }
    registerPendingEdit(key, {
      label: 'BOQ rates',
      save: async () => {
        const ok = await saveRatesRef.current();
        if (!ok) throw new Error('Could not save BOQ rates.');
      }
    });
    return () => clearPendingEdit(key);
  }, [ratesDirty, projectId]);

  const exportSurvey = () => {
    const csv = buildCsv(
      ['Material', 'Unit', 'Total Quantity', 'Components', 'Rate (ETB/unit)', 'Amount (ETB)'],
      [
        ...summary.map(line => [
          line.materialType,
          line.unit,
          num(line.quantity).toFixed(2),
          line.componentCount,
          line.priced ? num(line.rate).toFixed(2) : '',
          line.priced ? num(line.amount).toFixed(2) : ''
        ]),
        ['Total', '', '', '', '', totalAmount.toFixed(2)]
      ]
    );
    downloadCsv(`quantity-survey-${safeFilePart(projectName)}-${stamp}.csv`, csv);
  };

  const exportBom = () => {
    const csv = buildCsv(
      ['Material', 'Unit', 'Quantity', 'Components', 'Rate (ETB/unit)', 'Amount (ETB)'],
      [
        ...bomLines.map(line => [
          line.materialType ?? line.material_type ?? '',
          line.unit ?? '',
          num(line.quantity).toFixed(2),
          line.componentCount ?? line.component_count ?? '',
          line.priced ? num(line.rate).toFixed(2) : '',
          line.priced ? num(line.amount).toFixed(2) : ''
        ]),
        ['Total', '', '', '', '', bomTotal.toFixed(2)]
      ]
    );
    downloadCsv(`bill-of-materials-${safeFilePart(projectName)}-${stamp}.csv`, csv);
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr("Commercial / measurement")}</div>
          <h1 className="page-title">{tr("Quantity Survey")}</h1>
          <p className="page-sub">
            {tr('Totals are built from the imported take-off, grouped by material and unit. Set a rate once, then generate the bill of materials used for procurement and payment.')}
          </p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="calculator" size={13} />
            <label>{tr('Project')}</label>
            <strong>{activeProject?.name || tr('None — set it in the top bar')}</strong>
          </div>
          {summary.length > 0 && (
            <button className="btn" onClick={exportSurvey}>
              <Icon name="download" size={13} /> {tr('Export totals')}
            </button>
          )}
          <FullScreenButton className="btn btn-sm" />
        </div>
      </div>

      {error && <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}
      {notice && <div className="section-note"><Icon name="checkCircle" size={13} /> {notice}</div>}

      {!projectId ? (
        <NoProjectState
          icon="calculator"
          title={tr("No project to measure")}
          detail={tr("Material totals, rate build-up and the saved BOM all belong to one project.")}
          setCurrentScreen={setCurrentScreen}
        />
      ) : (
        <>
          <div className="kpi-grid">
            <div className="kpi">
              <div className="kpi-label"><Icon name="layers" size={12} /> {tr('Material lines')}</div>
              <div className="kpi-value">{summary.length}</div>
              <div className="kpi-meta">{tr("Distinct material / unit")}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="box" size={12} /> {tr("Components")}</div>
              <div className="kpi-value">{survey?.totalComponents ?? 0}</div>
              <div className="kpi-meta">{tr('Imported take-off rows')}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="database" size={12} /> {tr('Rated total')}</div>
              <div className="kpi-value">{compactValue(totalAmount)} <small>ETB</small></div>
              <div className="kpi-meta">{tr('{priced} of {lines} lines priced').replace('{priced}', pricedLines).replace('{lines}', summary.length)}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="alert" size={12} /> {tr('Unpriced')}</div>
              <div className="kpi-value" style={{ color: unpricedLines ? 'var(--amber)' : 'var(--ink)' }}>{unpricedLines}</div>
              <div className={`kpi-meta ${unpricedLines ? 'warn' : ''}`}>{unpricedLines ? tr('Excluded from total') : tr('Every line priced')}</div>
            </div>
          </div>

          {unpricedLines > 0 && summary.length > 0 && (
            <div className="section-note" style={{ color: '#7b4a0d', background: 'var(--amber-soft)', borderColor: '#e8d4ae' }}>
              <Icon name="alert" size={13} />
              <span>{tr('{n} of {m} material lines have no rate yet, so they add 0 ETB. The total stays incomplete until every line is rated.').replace('{n}', unpricedLines).replace('{m}', summary.length)}</span>
            </div>
          )}

          <div className="screen-grid">
            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr("Material totals & rate build-up")}</h3>
                  <p>{tr("Amount = quantity × rate. Rates are saved per project.")}</p>
                </div>
                <span className="panel-eyebrow">{tr('{n} lines').replace('{n}', summary.length)}</span>
              </div>
              <div className="panel-body flush">
                {summary.length === 0 ? (
                  <div className="empty bg-contour-pattern" style={{ margin: 14 }}>
                    <div className="empty-icon"><Icon name="upload" /></div>
                    <h4>{tr("No components yet")}</h4>
                    <p>{tr('Import a take-off on the BIM Import screen and the survey will fill in automatically.')}</p>
                  </div>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr><th>{tr('Material')}</th><th>{tr('Unit')}</th><th className="num">{tr('Quantity')}</th><th className="num">{tr("Components")}</th><th className="num">{tr('Rate (ETB)')}</th><th className="num">{tr("Amount (ETB)")}</th></tr>
                      </thead>
                      <tbody>
                        {summary.map((line, index) => (
                          <tr key={index}>
                            <td className="strong">{line.materialType}</td>
                            <td>{line.unit}</td>
                            <td className="num">{num(line.quantity).toLocaleString()}</td>
                            <td className="num">{line.componentCount}</td>
                            <td>
                              <input
                                type="number" min="0" step="0.01" className="input"
                                value={draftRates[`${line.materialType}|${line.unit}`] ?? ''}
                                onChange={(e) => handleRateChange(line, e.target.value)}
                                placeholder={tr('no rate')}
                                aria-label={tr('Rate for {material} per {unit}').replace('{material}', line.materialType).replace('{unit}', line.unit)}
                              />
                            </td>
                            <td className="num strong">{line.priced ? money(line.amount) : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr><td colSpan={5}>{tr('Total')}</td><td className="num">{money(totalAmount)}</td></tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
              {summary.length > 0 && (
                <div className="panel-body" style={{ borderTop: '1px solid var(--line)' }}>
                  <div className="toolbar-row">
                    <button onClick={handleGenerate} className="btn btn-primary" disabled={busy || summary.length === 0}>
                      <Icon name="receipt" size={13} /> {busy ? tr('Generating…') : tr('Generate bill of materials')}
                    </button>
                    <button onClick={handleSaveRates} className="btn" disabled={savingRates || summary.length === 0}>
                      <Icon name="check" size={13} /> {savingRates ? tr('Saving…') : tr('Save rates')}
                    </button>
                    <button onClick={exportSurvey} className="btn" disabled={summary.length === 0}>
                      <Icon name="download" size={13} /> {tr("CSV")}
                    </button>
                  </div>
                  <p className="helper">{tr("Blank a rate to clear it. Save rates before generating the BOM.")}</p>
                </div>
              )}
            </section>

            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr("Saved BOM")}</h3>
                  <p>{bom ? `${tr('Generated')} ${bom.created_at ? new Date(bom.created_at).toLocaleString() : tr('previously')}` : tr('Not generated yet.')}</p>
                </div>
                <Icon name="receipt" size={14} style={{ color: 'var(--copper)' }} />
              </div>
              <div className="panel-body">
                {!bom ? (
                  <div className="empty bg-contour-pattern" style={{ minHeight: 180 }}>
                    <div className="empty-icon"><Icon name="receipt" /></div>
                    <h4>{tr("No bill of materials")}</h4>
                    <p>{tr('Rate the material lines, then generate a BOM to price procurement.')}</p>
                  </div>
                ) : (
                  <>
                    <div className="bom-total">{money(bomTotal)} <small>ETB</small></div>
                    <div className="toolbar-row" style={{ marginTop: 8 }}>
                      <span className="context-line"><strong>{bomLines.length}</strong> {tr('{n} lines').replace('{n}', '').trim()}</span>
                      <span className="context-line"><strong>{bom.pricedLines ?? 0}</strong> {tr('{n} priced').replace('{n}', '').trim()}</span>
                    </div>
                    {Number.isFinite(bomStoredTotal) && Math.abs(bomStoredTotal - bomTotal) > 0.009 && (
                      <div className="section-note" style={{ marginTop: 12 }}>
                        <Icon name="alert" size={12} />
                        <span>{tr('Re-priced with current rates. The saved total was {amount} ETB — regenerate to store the new figure.').replace('{amount}', money(bomStoredTotal))}</span>
                      </div>
                    )}
                    <div className="form-actions">
                      <button onClick={exportBom} className="btn btn-copper btn-sm" disabled={bomLines.length === 0}>
                        <Icon name="download" size={12} /> {tr('Export BOM')}
                      </button>
                    </div>
                    <p className="helper">{tr("Lines without a rate show “—” and contribute 0 ETB, so an incomplete rate sheet is visible in the total.")}</p>
                  </>
                )}
              </div>
            </section>
          </div>

          {bom && bomLines.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy"><h3>{tr("Bill of materials lines")}</h3><p>{tr("Current rates applied to the saved BOM.")}</p></div>
                <span className="panel-eyebrow">{tr('{n} lines').replace('{n}', bomLines.length)}</span>
              </div>
              <div className="panel-body flush">
                <div className="table-wrap">
                  <table className="data-table">
                    <thead><tr><th>{tr('Material')}</th><th>{tr('Unit')}</th><th className="num">{tr('Quantity')}</th><th className="num">{tr("Components")}</th><th className="num">{tr('Rate (ETB)')}</th><th className="num">{tr("Amount (ETB)")}</th></tr></thead>
                    <tbody>
                      {bomLines.map((line, index) => (
                        <tr key={index}>
                          <td className="strong">{line.materialType ?? line.material_type ?? '-'}</td>
                          <td>{line.unit ?? '-'}</td>
                          <td className="num">{num(line.quantity).toLocaleString()}</td>
                          <td className="num">{line.componentCount ?? line.component_count ?? '-'}</td>
                          <td className="num">{line.priced ? money(line.rate) : '—'}</td>
                          <td className="num strong">{line.priced ? money(line.amount) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr><td colSpan={5}>{tr('Total (ETB)')}</td><td className="num">{money(bomTotal)}</td></tr></tfoot>
                  </table>
                </div>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

// ===================== MATERIALS DATABASE SCREEN (NEW) =====================
// The seven Ethiopian standard categories are the material library. "Machinery & Fleet" is a
// tab on the same screen because a quantity surveyor prices plant and materials from one place,
// but its records come from their own catalog and its own table.
const MATERIAL_CATEGORIES = ['Foundation', 'Structural', 'Masonry', 'MEP', 'Finishes', 'Roofing', 'Safety'];
const MACHINERY_TAB = 'Machinery & Fleet';
const MACHINERY_CATEGORIES = ['Earthmoving', 'Hauling', 'Concreting', 'Lifting & Power'];
const BILINGUAL_LANGUAGES = [
  // The first option is the literal trilingual label the field team asked for:
  // "English — አማርኛ / Afaan Oromoo" on one line.
  { id: 'all', label: tr('English — አማ / ORO'), short: 'ALL' },
  { id: 'en', label: 'English', short: 'EN' },
  { id: 'am', label: 'አማርኛ', short: 'አማ' },
  { id: 'om', label: 'Afaan Oromoo', short: 'OM' }
];

// A material record carries `material_type` (English); a machinery record carries a
// `name: { en, am, om }`. One helper reads both, and falls back to English rather than showing
// a blank cell when a translation is missing.
// The library opens in the names of the interface language: an English reader sees English
// material names, not Amharic ones. The trilingual "English — አማ / ORO" view stays one click
// away for the storekeeper who shares a row with an engineer. Tigrinya and Somali have no
// catalogue of their own, so they fall back to the English names.
const NAME_LANGUAGES = ['en', 'am', 'om'];
function nameLanguageFor(code) {
  const base = typeof code === 'string' ? code.split('-')[0] : 'en';
  return NAME_LANGUAGES.includes(base) ? base : 'en';
}

function recordNames(record) {
  const english = record?.name ? record.name.en : record?.material_type;
  const amharic = record?.name ? record.name.am : record?.name_am;
  const oromo = record?.name ? record.name.om : record?.name_om;
  return { english, amharic, oromo };
}

function localisedName(record, language) {
  if (!record) return '';
  const { english, amharic, oromo } = recordNames(record);
  // The trilingual view is the default: English, then Amharic and Afaan Oromo on the same line,
  // so a storekeeper and an engineer reading the same row both recognise the material.
  if (language === 'all') {
    const ethiopic = [amharic, oromo].filter(Boolean).join(' / ');
    return [english, ethiopic].filter(Boolean).join(' — ') || '';
  }
  if (language === 'am') return amharic || english || '';
  if (language === 'om') return oromo || english || '';
  return english || amharic || oromo || '';
}

function otherNames(record, language) {
  if (!record || language === 'all') return [];
  const { english, amharic, oromo } = recordNames(record);
  return [
    language === 'en' ? null : english,
    language === 'am' ? null : amharic,
    language === 'om' ? null : oromo
  ].filter(Boolean).slice(0, 2);
}

// Live Regional Market Feed: what suppliers quoted in the field (KoboToolbox) and what the
// Conmart index lists, each next to the 14-day median for the same zone. Every price shown is net
// of VAT so an inclusive and an exclusive quote read the same way.
function LiveRegionalMarketFeed({ token }) {
  const [prices, setPrices] = useState([]);
  const [stats, setStats] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      axios.get(`${API_URL}/api/market/prices`, { headers: { Authorization: `Bearer ${token}` }, params: { limit: 8 } }),
      axios.get(`${API_URL}/api/market/stats`, { headers: { Authorization: `Bearer ${token}` }, params: { limit: 200 } })
    ])
      .then(([priceResponse, statsResponse]) => {
        if (cancelled) return;
        setPrices(Array.isArray(priceResponse.data) ? priceResponse.data : []);
        setStats(Array.isArray(statsResponse.data) ? statsResponse.data : []);
        setError('');
      })
      .catch(err => { if (!cancelled) setError(tierLockNote(err, '')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [token]);

  const medianFor = (materialCode, regionZone) => {
    const row = stats.find(entry => entry.material_code === materialCode && entry.region_zone === regionZone);
    return row ? num(row.median_price) : null;
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <div className="panel-head-copy">
          <h3>{tr("Live regional market feed")}</h3>
          <p>{tr('Supplier quotes from the field and the daily Conmart index, priced net of VAT.')}</p>
        </div>
        <Icon name="activity" size={14} style={{ color: 'var(--copper)' }} />
      </div>
      <div className="panel-body flush">
        {error ? (
          <p className="helper" style={{ padding: 16, margin: 0 }}>{tr('Market feed unavailable:')} {error}</p>
        ) : loading ? (
          <p className="helper" style={{ padding: 16, margin: 0 }}>{tr("Reading the latest prices…")}</p>
        ) : prices.length === 0 ? (
          <p className="helper" style={{ padding: 16, margin: 0 }}>
            {tr('No market prices yet. Send supplier quotes from the KoboToolbox form, or run the Conmart sync once, and the benchmark fills in from there.')}
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>{tr('Material')}</th><th>{tr('Market zone')}</th><th>{tr('Source')}</th><th className="num">{tr('Price excl. VAT')}</th><th className="num">{tr('14-day median')}</th></tr></thead>
              <tbody>
                {prices.map(row => {
                  const verified = row.source_type === 'KOBO';
                  const median = medianFor(row.material_code, row.region_zone);
                  const price = num(row.normalized_price_excl_vat);
                  const delta = median ? ((price - median) / median) * 100 : null;
                  return (
                    <tr key={row.id}>
                      <td className="strong">{row.materialLabel || row.material_code}</td>
                      <td>{row.regionLabel || row.region_zone}</td>
                      <td>
                        <span className={`project-status ${verified ? '' : 'neutral'}`}>
                          {verified ? tr('Verified Supplier') : tr('Conmart Index')}
                        </span>
                      </td>
                      <td className="num">{money(price)}</td>
                      <td className="num">
                        {median ? money(median) : '—'}
                        {delta != null && <div className="muted" style={{ fontSize: 11 }}>{delta > 0 ? '+' : ''}{fmt(delta, 1)}%</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function MaterialsDatabaseScreen({ token, projects, activeProject, setCurrentScreen }) {
  const { t, i18n } = useTranslation();
  const projectId = activeProject?.id || '';
  const [category, setCategory] = useState('Foundation');
  const [materials, setMaterials] = useState([]);
  const [customMaterials, setCustomMaterials] = useState([]);
  const [catalog, setCatalog] = useState([]);
  const [language, setLanguage] = useState(() => nameLanguageFor(i18n?.language));
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [newMaterial, setNewMaterial] = useState({ materialType: '', unit: '', quantity: '', cost: '' });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Follow the interface language when it changes, so switching to English does not leave the
  // list reading in Amharic.
  const uiNameLanguage = nameLanguageFor(i18n?.language);
  useEffect(() => { setLanguage(uiNameLanguage); }, [uiNameLanguage]);

  const isMachinery = category === MACHINERY_TAB;

  // The machinery catalog is small and static; load it once so the tab opens instantly.
  useEffect(() => {
    let cancelled = false;
    axios.get(`${API_URL}/api/machinery/catalog`)
      .then(response => { if (!cancelled) setCatalog(Array.isArray(response.data) ? response.data : []); })
      .catch(err => { if (!cancelled) setError(err.response?.data?.error || err.message); });
    return () => { cancelled = true; };
  }, []);

  // Search runs on the server so a term typed in Amharic or Afaan Oromo matches the stored
  // column, not just what is on screen. Debounced because it fires on every keystroke.
  useEffect(() => {
    if (isMachinery) return undefined;
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      const term = search.trim();
      axios.get(`${API_URL}/api/materials/category/${encodeURIComponent(category)}${term ? `?q=${encodeURIComponent(term)}` : ''}`)
        .then(response => { if (!cancelled) { setMaterials(response.data); setError(''); } })
        .catch(err => { if (!cancelled) setError(err.response?.data?.error || err.message); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, search.trim() ? 250 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [category, search, isMachinery]);

  const machineryRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return catalog;
    return catalog.filter(machine => [machine.code, machine.category, machine.spec, machine.name?.en, machine.name?.am, machine.name?.om]
      .filter(Boolean)
      .some(value => String(value).toLowerCase().includes(term)));
  }, [catalog, search]);

  const machineryGroups = useMemo(() => MACHINERY_CATEGORIES.map(name => ({
    name,
    rows: machineryRows.filter(machine => machine.category === name)
  })).filter(group => group.rows.length), [machineryRows]);

  const handleAddCustom = async (e) => {
    e.preventDefault();
    if (!projectId) {
      setError(tr('Choose a project in the top bar before adding a custom material.'));
      return;
    }

    setError(''); setNotice('');

    try {
      const response = await axios.post(`${API_URL}/api/materials/custom`, {
        projectId,
        ...newMaterial,
        category
      }, {
        headers: { Authorization: `Bearer ${token}` }
      });
      
      setCustomMaterials([...customMaterials, response.data]);
      setNewMaterial({ materialType: '', unit: '', quantity: '', cost: '' });
      setNotice(tr('Custom material added to this project.'));
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr("Reference / Ethiopian standards")}</div>
          <h1 className="page-title">{t('materials.title')}</h1>
          <p className="page-sub">
            {tr('Standard material costs and quantities for Ethiopian construction, with project-specific additions for local suppliers and non-standard specifications.')}
          </p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="layers" size={13} />
            <label>{tr("Custom materials for")}</label>
            <strong>{activeProject?.name || tr('No project — standard library only')}</strong>
          </div>
        </div>
      </div>

      {error && <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}
      {notice && <div className="section-note"><Icon name="checkCircle" size={13} /> {notice}</div>}

      <div className="kpi-grid">
        <div className="kpi">
          <div className="kpi-label"><Icon name="layers" size={12} /> {tr("Category")}</div>
          <div className="kpi-value" style={{ fontSize: isMachinery ? 18 : 24 }}>{tr(category)}</div>
          <div className="kpi-meta">{isMachinery ? tr('Four plant categories') : tr('Ethiopian standard library')}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><Icon name={isMachinery ? 'route' : 'box'} size={12} /> {isMachinery ? tr('Machines') : tr('Materials')}</div>
          <div className="kpi-value">{isMachinery ? machineryRows.length : materials.length}</div>
          <div className="kpi-meta">{isMachinery ? tr('With rates and fuel burn') : tr('In this category')}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><Icon name="plus" size={12} /> {tr('Custom')}</div>
          <div className="kpi-value">{customMaterials.length}</div>
          <div className="kpi-meta">{projectId ? tr('Added to this project') : tr('Select a project to add')}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><Icon name="database" size={12} /> {tr('Library')}</div>
          <div className="kpi-value">80<small>+</small></div>
          <div className="kpi-meta">{tr("Across seven categories, in three languages")}</div>
        </div>
      </div>

      <section className="panel">
        <div className="panel-body">
          <div className="toolbar-row" style={{ justifyContent: 'space-between' }}>
            <div className="category-tabs">
              {[...MATERIAL_CATEGORIES, MACHINERY_TAB].map(cat => (
                <button
                  key={cat}
                  type="button"
                  className={`category-tab ${category === cat ? 'active' : ''}`}
                  onClick={() => { setCategory(cat); setError(''); setNotice(''); }}
                >
                  {tr(cat)}
                </button>
              ))}
            </div>
            <span className="panel-eyebrow">{isMachinery ? `${machineryRows.length} ${tr('machines')}` : `${materials.length} ${tr('records')}`}</span>
          </div>

          <div className="toolbar-row" style={{ justifyContent: 'space-between', gap: 12, marginTop: 12 }}>
            <label className="search-field" style={{ flex: 1, minWidth: 220 }}>
              <Icon name="search" size={14} />
              <input
                type="search"
                value={search}
                onChange={event => setSearch(event.target.value)}
                placeholder={isMachinery ? tr('Search machines in English, አማርኛ or Afaan Oromoo') : tr('Search materials in English, አማርኛ or Afaan Oromoo')}
                aria-label={tr('Search the library')}
              />
            </label>
            <div className="category-tabs" role="group" aria-label={tr('Display language')}>
              {BILINGUAL_LANGUAGES.map(option => (
                <button
                  key={option.id}
                  type="button"
                  className={`category-tab ${language === option.id ? 'active' : ''}`}
                  onClick={() => setLanguage(option.id)}
                  title={option.id === 'all' ? t('materials.trilingualHint') : `${tr('Show names in')} ${option.label}`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      <div className={isMachinery ? 'stack' : 'screen-grid'}>
        <section className="panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{isMachinery ? tr('Ethiopian machinery & fleet') : `${tr(category)} ${tr('materials')}`}</h3>
              <p>{isMachinery
                ? tr('Benchmark hourly and daily rental rates with standard fuel burn, by category. Rates are reference figures for pricing and for checking a hire invoice.')
                : tr('Standard quantity and cost assumptions, editable through the project record.')}</p>
            </div>
            <span className="panel-eyebrow">ETB</span>
          </div>
          <div className="panel-body flush">
            {isMachinery ? (
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>{tr('Machine')}</th><th>{tr("Category")}</th><th>{tr('Specification')}</th><th className="num">{tr("ETB / hour")}</th><th className="num">{tr("ETB / day")}</th><th className="num">{tr('Fuel (L/h)')}</th></tr></thead>
                  <tbody>
                    {machineryGroups.length === 0 ? (
                      <tr><td colSpan="6" className="muted" style={{ padding: 18, textAlign: 'center' }}>
                        {catalog.length === 0 ? tr('The machinery catalog is loading, or has not been seeded on this server yet.') : tr('No machines match that search. Try another term.')}
                      </td></tr>
                    ) : machineryGroups.map(group => (
                      <React.Fragment key={group.name}>
                        <tr key={`${group.name}-head`}>
                          <td colSpan="6" className="panel-eyebrow" style={{ paddingTop: 14 }}>{tr(group.name)}</td>
                        </tr>
                        {group.rows.map(machine => (
                          <tr key={machine.code}>
                            <td className="strong">
                              {localisedName(machine, language)}
                              {otherNames(machine, language).length > 0 && (
                                <div className="muted" style={{ fontSize: 11, fontWeight: 400 }}>{otherNames(machine, language).join(' · ')}</div>
                              )}
                            </td>
                            <td>{tr(machine.category)}</td>
                            <td className="muted">
                              {machine.spec || '—'}
                              {machine.notes && <div style={{ fontSize: 11 }}>{machine.notes}</div>}
                            </td>
                            <td className="num">{money(machine.hourlyRateEtb)}</td>
                            <td className="num">{money(machine.dailyRateEtb)}</td>
                            <td className="num">{machine.fuelLitresPerHour === 0 ? tr('Mains') : num(machine.fuelLitresPerHour)}</td>
                          </tr>
                        ))}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>{tr('Material')}</th><th>{tr('Unit')}</th><th className="num">{tr('Standard qty')}</th><th className="num">{tr("Cost (ETB)")}</th><th>{tr('Notes')}</th></tr></thead>
                <tbody>
                  {materials.length === 0 ? (
                    <tr><td colSpan="5" className="muted" style={{ padding: 18, textAlign: 'center' }}>
                      {loading ? tr('Searching…') : tr('No materials match this category and search. Clear the search or try another category.')}
                    </td></tr>
                  ) : (
                    materials.map((mat, idx) => (
                      <tr key={idx}>
                        <td className="strong">
                          {localisedName(mat, language)}
                          {otherNames(mat, language).length > 0 && (
                            <div className="muted" style={{ fontSize: 11, fontWeight: 400 }}>{otherNames(mat, language).join(' · ')}</div>
                          )}
                        </td>
                        <td>{mat.unit}</td>
                        <td className="num">{mat.standard_quantity == null ? '—' : num(mat.standard_quantity)}</td>
                        <td className="num">{mat.cost == null ? 'N/A' : num(mat.cost).toLocaleString()}</td>
                        <td className="muted">{mat.notes || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            )}
          </div>
        </section>

                {isMachinery ? (
          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Log machinery against a project")}</h3>
                <p>{tr('Hours, trips and fuel are checked before the cost reaches the Equipment (5%) budget line.')}</p>
              </div>
              <Icon name="clock" size={14} style={{ color: 'var(--copper)' }} />
            </div>
            <div className="panel-body">
              <p className="helper" style={{ marginTop: 0 }}>
                {tr("A shift over 12 hours without double-shift sign-off, a dump truck over 14 trips in a day, or fuel beyond the machine's burn rate by more than a quarter is flagged automatically. Only verified days count against the budget.")}
              </p>
              <div className="form-actions">
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setCurrentScreen('machinery')}>
                  <Icon name="route" size={12} /> {tr('Open Machinery & Fleet')}
                </button>
              </div>
            </div>
          </section>
        ) : (
        <div className="stack">

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Add custom material")}</h3>
                <p>{projectId ? tr('Saved against the selected project.') : tr('Choose a project in the top bar to enable this form.')}</p>
              </div>
              <Icon name="plus" size={14} style={{ color: 'var(--copper)' }} />
            </div>
            {!projectId ? (
              <div className="panel-body">
                <NoProjectState
                  title={tr("No project for custom materials")}
                  detail={tr("Custom materials need a project so their cost stays in the right record. The standard library above still works without one.")}
                  setCurrentScreen={setCurrentScreen}
                />
              </div>
            ) : (
              <form onSubmit={handleAddCustom} className="panel-body">
                <div className="form-grid">
                  <div className="field full">
                    <label htmlFor="custom-type">{tr('Material type')}</label>
                    <input
                      id="custom-type" className="input" placeholder={tr('e.g. Hollow concrete block')}
                      value={newMaterial.materialType}
                      onChange={(e) => setNewMaterial({...newMaterial, materialType: e.target.value})}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="custom-unit">{tr('Unit')}</label>
                    <input
                      id="custom-unit" className="input" placeholder={tr('m², kg, pcs')}
                      value={newMaterial.unit}
                      onChange={(e) => setNewMaterial({...newMaterial, unit: e.target.value})}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="custom-qty">{tr('Quantity')}</label>
                    <input
                      id="custom-qty" className="input" type="number" placeholder="0"
                      value={newMaterial.quantity}
                      onChange={(e) => setNewMaterial({...newMaterial, quantity: e.target.value})}
                    />
                  </div>
                  <div className="field full">
                    <label htmlFor="custom-cost">{tr("Cost (ETB)")}</label>
                    <input
                      id="custom-cost" className="input" type="number" placeholder="0.00"
                      value={newMaterial.cost}
                      onChange={(e) => setNewMaterial({...newMaterial, cost: e.target.value})}
                    />
                  </div>
                </div>
                <div className="form-actions">
                  <button type="submit" className="btn btn-primary btn-sm">
                    <Icon name="plus" size={12} /> {fillTemplate(tr('Add to {category}'), { category })}
                  </button>
                </div>
              </form>
            )}
            {customMaterials.length > 0 && (
              <div className="panel-body" style={{ borderTop: '1px solid var(--line)' }}>
                <div className="panel-eyebrow" style={{ marginBottom: 8 }}>{tr('Project additions')}</div>
                <div className="table-wrap">
                  <table className="data-table">
                    <tbody>
                      {customMaterials.map((mat, idx) => (
                        <tr key={idx}>
                          <td className="strong">{mat.material_type}</td>
                          <td className="num">{mat.quantity} {mat.unit}</td>
                          <td className="num">{mat.cost} ETB</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy"><h3>{tr("Standards coverage")}</h3><p>{tr('Pre-loaded assumptions for common site work.')}</p></div>
              <Icon name="database" size={14} style={{ color: 'var(--ink-3)' }} />
            </div>
            <div className="panel-body">
              <div className="context-line" style={{ marginBottom: 8 }}>{tr("Foundation · Structural · Masonry · MEP · Finishes · Roofing · Safety")}</div>
              <p className="helper" style={{ marginTop: 0 }}>{tr("Quantities can be derived from building size, and project additions sit alongside the standard library without changing it.")}</p>
            </div>
          </section>
        </div>
        )}
      </div>

      <div style={{ marginTop: 18 }}>
        <LiveRegionalMarketFeed token={token} />
      </div>
    </div>
  );
}

// ===================== MACHINERY & FLEET SCREEN =====================
// A machine-day log and the money it commits. Neither the cost nor the fraud flags are decided
// here: the server recomputes both from the catalog rate, the diesel price and the machine's own
// physics (hours per shift, trips per day, fuel per engine hour), so a tampered request body
// cannot reach the Equipment budget line.
const MACHINERY_FLAG_LABELS = {
  engine_hour_inflation: 'Hours',
  impossible_trips: 'Trips',
  diesel_siphoning: 'Fuel'
};

function MachineryFleetScreen({ token, activeProject, setCurrentScreen }) {
  const projectId = activeProject?.id || '';
  const authHeaders = { Authorization: `Bearer ${token}` };

  const blankRow = () => ({
    machineCode: '',
    plateOrSerial: '',
    operatorName: '',
    workDate: new Date().toISOString().slice(0, 10),
    hoursWorked: '',
    tripsCompleted: '',
    fuelLitresIssued: '',
    rentalRateEtb: '',
    doubleShiftSignedOff: false,
    meterPhotoUrl: '',
    gpsLat: '',
    gpsLon: ''
  });

  const [catalog, setCatalog] = useState([]);
  const [logs, setLogs] = useState([]);
  const [summary, setSummary] = useState(null);
  const [equipment, setEquipment] = useState(null);
  const [form, setForm] = useState(blankRow);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [lastEvaluation, setLastEvaluation] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    axios.get(`${API_URL}/api/machinery/catalog`)
      .then(response => { if (!cancelled) setCatalog(Array.isArray(response.data) ? response.data : []); })
      .catch(() => { /* the form falls back to the server-side catalog check */ });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!projectId) {
      setLogs([]); setSummary(null); setEquipment(null);
      return undefined;
    }
    let cancelled = false;
    const headers = { Authorization: `Bearer ${token}` };
    Promise.all([
      axios.get(`${API_URL}/api/machinery/logs/${projectId}`, { headers }),
      axios.get(`${API_URL}/api/budget/forecast/${projectId}`, { headers }).catch(() => null)
    ])
      .then(([logsResponse, forecastResponse]) => {
        if (cancelled) return;
        setLogs(Array.isArray(logsResponse.data.logs) ? logsResponse.data.logs : []);
        setSummary(logsResponse.data.summary || null);
        setEquipment(forecastResponse?.data || null);
        setError('');
      })
      .catch(err => { if (!cancelled) setError(err.response?.data?.error || err.message); });
    return () => { cancelled = true; };
  }, [projectId, token, refreshKey]);

  const machineFor = (code) => catalog.find(machine => machine.code === code) || null;
  const machineName = (code) => {
    const machine = machineFor(code);
    return machine ? machine.name.en : code;
  };

  const selected = machineFor(form.machineCode);
  const grouped = MACHINERY_CATEGORIES
    .map(category => ({ category, rows: catalog.filter(machine => machine.category === category) }))
    .filter(group => group.rows.length);

  const submitLog = async (event) => {
    event.preventDefault();
    setBusy(true); setError(''); setNotice(''); setLastEvaluation(null);
    try {
      const response = await axios.post(`${API_URL}/api/machinery/logs/${projectId}`, {
        machineCode: form.machineCode,
        plateOrSerial: form.plateOrSerial,
        operatorName: form.operatorName,
        workDate: form.workDate,
        hoursWorked: form.hoursWorked,
        tripsCompleted: form.tripsCompleted,
        fuelLitresIssued: form.fuelLitresIssued,
        rentalRateEtb: form.rentalRateEtb,
        doubleShiftSignedOff: form.doubleShiftSignedOff,
        meterPhotoUrl: form.meterPhotoUrl,
        gpsLat: form.gpsLat,
        gpsLon: form.gpsLon
      }, { headers: authHeaders });
      const saved = response.data;
      setLastEvaluation(saved.evaluation || null);
      setSummary(saved.summary || null);
      setNotice(tr('Saved: {cost} ETB for {machine} on {date}.')
        .replace('{cost}', money(saved.log.total_cost_etb))
        .replace('{machine}', machineName(saved.log.machine_code))
        .replace('{date}', String(saved.log.work_date).slice(0, 10)));
      setForm(previous => ({
        ...previous,
        plateOrSerial: '',
        hoursWorked: '',
        tripsCompleted: '',
        fuelLitresIssued: '',
        meterPhotoUrl: '',
        gpsLat: '',
        gpsLon: ''
      }));
      setRefreshKey(key => key + 1);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  };

  const setVerified = async (log, verified) => {
    setBusy(true); setError(''); setNotice('');
    try {
      await axios.patch(`${API_URL}/api/machinery/logs/${projectId}/${log.id}/verify`, { verified }, { headers: authHeaders });
      setNotice(verified ? tr('Verified. The cost now counts against the Equipment line.') : tr('Verification removed.'));
      setRefreshKey(key => key + 1);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  };

  const deleteLog = async (log) => {
    if (!window.confirm(tr('Delete the {machine} day on {date}? This is an admin action and is recorded in the audit trail.')
      .replace('{machine}', machineName(log.machine_code))
      .replace('{date}', String(log.work_date).slice(0, 10)))) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await axios.delete(`${API_URL}/api/machinery/logs/${projectId}/${log.id}`, { headers: authHeaders });
      setNotice(tr('Machinery day deleted.'));
      setRefreshKey(key => key + 1);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  };

  const committed = summary ? num(summary.committedCostEtb) : 0;
  const verifiedCost = summary ? num(summary.verifiedCostEtb) : 0;
  const equipmentAllocated = equipment ? num(equipment.equipment) : 0;
  const equipmentRemaining = equipmentAllocated - committed;
  const usedPct = equipmentAllocated > 0 ? (committed / equipmentAllocated) * 100 : 0;

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Delivery / plant & fuel')}</div>
          <h1 className="page-title">{tr("Machinery & Fleet")}</h1>
          <p className="page-sub">
            {tr("One row per machine per working day. Hours, trips and diesel are checked against the machine's own limits before the cost reaches the Equipment (5%) budget line.")}
          </p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="route" size={13} />
            <label>{tr('Project')}</label>
            <strong>{activeProject?.name || tr('None — set it in the top bar')}</strong>
          </div>
        </div>
      </div>

      {error && <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}
      {notice && <div className="section-note"><Icon name="check" size={13} /> {notice}</div>}

      {!projectId ? (
        <NoProjectState
          title={tr("No project for machinery")}
          detail={tr("A machinery day belongs to a project, so its cost lands on that project's Equipment budget line. Choose a project in the top bar to log one.")}
          setCurrentScreen={setCurrentScreen}
        />
      ) : (
        <>
          <div className="kpi-grid">
            <div className="kpi">
              <div className="kpi-label"><Icon name="receipt" size={12} /> {tr("Committed")}</div>
              <div className="kpi-value">{compactValue(committed)} <small>ETB</small></div>
              <div className="kpi-meta">{tr("Every logged machine-day")}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="check" size={12} /> {tr('Verified')}</div>
              <div className="kpi-value">{compactValue(verifiedCost)} <small>ETB</small></div>
              <div className="kpi-meta">{tr('{n} of {m} days signed off').replace('{n}', summary ? summary.verifiedLogs : 0).replace('{m}', summary ? summary.logs : 0)}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="route" size={12} /> {tr('Engine hours')}</div>
              <div className="kpi-value">{summary ? num(summary.hoursWorked) : 0}<small> h</small></div>
              <div className="kpi-meta">{tr('{n} L diesel issued').replace('{n}', summary ? num(summary.fuelLitres) : 0)}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="alert" size={12} /> {tr('Flagged days')}</div>
              <div className="kpi-value">{summary ? summary.flaggedLogs : 0}</div>
              <div className="kpi-meta">{summary && summary.flaggedLogs > 0 ? tr('Need an administrator to clear') : tr('Nothing to clear')}</div>
            </div>
          </div>

          <div className="screen-grid">
            <form className="panel" onSubmit={submitLog}>
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr("Log a machinery day")}</h3>
                  <p>{tr('Rate, cost and flags are worked out on the server.')}</p>
                </div>
                <span className="panel-eyebrow">{tr("Entry")}</span>
              </div>
              <div className="panel-body">
                <div className="form-grid">
                  <div className="field full">
                    <label htmlFor="fleet-machine">{tr('Machine')}</label>
                    <select
                      id="fleet-machine" className="input" required
                      value={form.machineCode}
                      onChange={(e) => setForm({ ...form, machineCode: e.target.value })}
                    >
                      <option value="">{tr("Choose a machine…")}</option>
                      {grouped.map(group => (
                        <optgroup key={group.category} label={group.category}>
                          {group.rows.map(machine => (
                            <option key={machine.code} value={machine.code}>
                              {machine.name.en} — {money(machine.hourlyRateEtb)} ETB/h
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    {selected && (
                      <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                        {selected.spec} · {tr('standard')} {num(selected.fuelLitresPerHour)} L/h{selected.maxTripsPerDay ? ` · ${tr('max')} ${selected.maxTripsPerDay} ${tr('trips/day')}` : ''}
                      </div>
                    )}
                  </div>
                  <div className="field">
                    <label htmlFor="fleet-plate">{tr('Plate or serial')}</label>
                    <input id="fleet-plate" className="input" placeholder="e.g. 3-A12345" value={form.plateOrSerial} onChange={(e) => setForm({ ...form, plateOrSerial: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="fleet-operator">{tr('Operator')}</label>
                    <input id="fleet-operator" className="input" placeholder={tr('Driver / operator name')} value={form.operatorName} onChange={(e) => setForm({ ...form, operatorName: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="fleet-date">{tr('Work date')}</label>
                    <input id="fleet-date" className="input" type="date" required value={form.workDate} onChange={(e) => setForm({ ...form, workDate: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="fleet-hours">{tr('Hours worked')}</label>
                    <input id="fleet-hours" className="input" type="number" step="0.25" min="0" max="24" required value={form.hoursWorked} onChange={(e) => setForm({ ...form, hoursWorked: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="fleet-trips">{tr('Trips completed')}</label>
                    <input id="fleet-trips" className="input" type="number" step="1" min="0" value={form.tripsCompleted} onChange={(e) => setForm({ ...form, tripsCompleted: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="fleet-fuel">{tr("Diesel issued (L)")}</label>
                    <input id="fleet-fuel" className="input" type="number" step="0.1" min="0" value={form.fuelLitresIssued} onChange={(e) => setForm({ ...form, fuelLitresIssued: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="fleet-rate">{tr('Rental rate (ETB/hour)')}</label>
                    <input
                      id="fleet-rate" className="input" type="number" step="0.01" min="0"
                      placeholder={selected ? `${tr('Catalog')} ${money(selected.hourlyRateEtb)}` : tr('Catalog rate')}
                      value={form.rentalRateEtb}
                      onChange={(e) => setForm({ ...form, rentalRateEtb: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="fleet-photo">{tr('Meter photo URL')}</label>
                    <input id="fleet-photo" className="input" placeholder={tr('Link to the hour-meter photo')} value={form.meterPhotoUrl} onChange={(e) => setForm({ ...form, meterPhotoUrl: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="fleet-lat">{tr('GPS latitude')}</label>
                    <input id="fleet-lat" className="input" placeholder="9.0320" value={form.gpsLat} onChange={(e) => setForm({ ...form, gpsLat: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="fleet-lon">{tr('GPS longitude')}</label>
                    <input id="fleet-lon" className="input" placeholder="38.7469" value={form.gpsLon} onChange={(e) => setForm({ ...form, gpsLon: e.target.value })} />
                  </div>
                  <div className="field full">
                    <label htmlFor="fleet-double" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input
                        id="fleet-double" type="checkbox"
                        checked={form.doubleShiftSignedOff}
                        onChange={(e) => setForm({ ...form, doubleShiftSignedOff: e.target.checked })}
                      />
                      {tr('Double shift signed off (needed for more than 12 hours in one day)')}
                    </label>
                  </div>
                </div>
                <div className="form-actions">
                  <button type="submit" className="btn btn-primary" disabled={busy || !form.machineCode}>
                    <Icon name="plus" size={13} /> {busy ? tr('Saving…') : tr('Log machinery day')}
                  </button>
                  <span className="toolbar-note">{tr("Flags are calculated here and cannot be edited.")}</span>
                </div>
              </div>
            </form>

            <div className="stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-head-copy">
                    <h3>{tr("Equipment (5%) budget line")}</h3>
                    <p>{tr('Only verified machine-days settle against it.')}</p>
                  </div>
                  <Icon name="chart" size={14} style={{ color: 'var(--copper)' }} />
                </div>
                <div className="panel-body">
                  {!equipment ? (
                    <p className="helper" style={{ marginTop: 0 }}>{tr("No budget forecast for this project yet, so there is no equipment line to compare against.")}</p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <tbody>
                          <tr><td>{tr("Allocated to equipment")}</td><td className="num">{money(equipmentAllocated)}</td></tr>
                          <tr><td>{tr('Committed (machinery & fuel)')}</td><td className="num">{money(committed)}</td></tr>
                          <tr><td className="strong">{tr('Verified')}</td><td className="num strong">{money(verifiedCost)}</td></tr>
                          <tr><td>{tr('Remaining against the line')}</td><td className="num" style={{ color: equipmentRemaining < 0 ? 'var(--danger)' : undefined }}>{money(equipmentRemaining)}</td></tr>
                        </tbody>
                      </table>
                    </div>
                  )}
                  {equipment && (
                    <div className="kpi-meta" style={{ marginTop: 10 }}>
                      <span className={usedPct > 100 ? 'warn' : ''}>{tr('{n}% of the equipment line committed').replace('{n}', fmt(usedPct, 1))}</span>
                    </div>
                  )}
                  <div className="form-actions">
                    <button type="button" className="btn btn-sm" onClick={() => setCurrentScreen('project-dashboard')}>
                      <Icon name="chart" size={12} /> {tr('Open Progress & budget')}
                    </button>
                  </div>
                </div>
              </section>

              {lastEvaluation && lastEvaluation.flags && lastEvaluation.flags.length > 0 && (
                <section className="panel">
                  <div className="panel-head">
                    <div className="panel-head-copy">
                      <h3>{tr("Flags on the day just saved")}</h3>
                      <p>{tr("An administrator has to clear these before the cost is paid.")}</p>
                    </div>
                    <Icon name="alert" size={14} style={{ color: 'var(--amber)' }} />
                  </div>
                  <div className="panel-body">
                    <div className="stack" style={{ gap: 8 }}>
                      {lastEvaluation.flags.map(flag => (
                        <div className="section-note" key={flag.code} style={{ margin: 0 }}>
                          <Icon name="alert" size={12} /> <span>{flag.message}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>
              )}
            </div>
          </div>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Machinery days")}</h3>
                <p>{tr('Newest first. Flagged days are held until an administrator clears them.')}</p>
              </div>
              <span className="panel-eyebrow">{logs.length} {tr('days')}</span>
            </div>
            <div className="panel-body flush">
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{tr("Date")}</th><th>{tr('Machine')}</th><th>{tr('Plate / operator')}</th>
                      <th>{tr('Hours · trips · fuel')}</th>
                      <th className="num">{tr("Cost (ETB)")}</th><th>{tr("Flags")}</th><th>{tr('Status')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logs.length === 0 ? (
                      <tr><td colSpan="7" className="muted" style={{ padding: 18, textAlign: 'center' }}>
                        {tr('No machinery days logged yet. A bulldozer, crane or truck day entered above appears here with its calculated cost.')}
                      </td></tr>
                    ) : logs.map(log => {
                      const flags = Array.isArray(log.fraud_flags) ? log.fraud_flags : [];
                      return (
                        <tr key={log.id}>
                          <td style={{ whiteSpace: 'nowrap' }}>{String(log.work_date).slice(0, 10)}</td>
                          <td className="strong" style={{ minWidth: 160 }}>{machineName(log.machine_code)}</td>
                          <td>
                            {log.plate_or_serial || '—'}
                            <div className="muted" style={{ fontSize: 11 }}>{log.operator_name || tr('No operator recorded')}</div>
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {num(log.hours_worked)} h · {log.trips_completed} trips · {num(log.fuel_litres_issued)} L
                          </td>
                          <td className="num strong" style={{ whiteSpace: 'nowrap' }}>{money(log.total_cost_etb)}</td>
                          <td>
                            {flags.length === 0 ? <span className="muted">—</span> : flags.map(flag => (
                              <span className="project-status attention" key={flag.code} title={flag.message} style={{ marginRight: 4 }}>
                                {tr(MACHINERY_FLAG_LABELS[flag.code] || flag.code)}
                              </span>
                            ))}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <span className={`project-status ${log.verified ? '' : 'neutral'}`}>{log.verified ? tr('Verified') : tr('Unverified')}</span>
                            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                              <button
                                type="button" className="btn btn-sm" disabled={busy}
                                onClick={() => setVerified(log, !log.verified)}
                                title={log.verified ? tr('Remove verification') : tr('Verify this machine-day')}
                              >
                                <Icon name={log.verified ? 'x' : 'check'} size={11} /> {log.verified ? tr('Un-verify') : tr('Verify')}
                              </button>
                              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => deleteLog(log)} title={tr("Delete (administrator only)")}>
                                <Icon name="x" size={11} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

// ===================== FRAUD DETECTION SCREEN =====================
// Fills {placeholders} in a translated template. tr() takes no parameters, so a phrase
// with a value in the middle is translated as a template and filled here.
function fillTemplate(template, values) {
  return Object.keys(values).reduce(
    (text, key) => text.split('{' + key + '}').join(String(values[key])),
    template
  );
}

function FraudDetectionScreen({ token, projects, activeProject, setCurrentScreen }) {
  const { t } = useTranslation();
  const projectId = activeProject?.id || '';
  const [actualQty, setActualQty] = useState('60');
  const [expectedQty, setExpectedQty] = useState('50');
  const [actualPrice, setActualPrice] = useState('10.20');
  const [marketPrice, setMarketPrice] = useState('8.50');
  const [deliveryDate, setDeliveryDate] = useState('2024-01-15');
  const [expectedDate, setExpectedDate] = useState('2024-01-08');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  // Live market rate and payment terms. Supplier quotes arrive from KoboToolbox, the baseline
  // index from the daily Conmart sync; both are read here so the market price is evidence rather
  // than a number someone remembered. Credit (ዱቤ) is normal in Ethiopia and costs more than cash,
  // so the terms widen the ceiling the server scores against instead of the markup being flagged.
  const [paymentTerms, setPaymentTerms] = useState('CASH');
  const [marketCatalog, setMarketCatalog] = useState({ regions: [], materials: [] });
  const [rateMaterial, setRateMaterial] = useState('CEM_OPC_425');
  const [rateZone, setRateZone] = useState('AA_AKAKI');
  const [rateNote, setRateNote] = useState('');
  const [rateBusy, setRateBusy] = useState(false);

  // Read the plan once, so a module the company does not pay for says so before the form is
  // filled, instead of refusing after the button is pressed.
  const plan = usePlanInfo(token);
  const fraudLocked = !planIncludes(plan, 'fraud_engine');
  const marketLocked = !planIncludes(plan, 'market_price_benchmarks');

  useEffect(() => {
    let cancelled = false;
    axios.get(`${API_URL}/api/market/catalog`, { headers: { Authorization: `Bearer ${token}` } })
      .then(response => { if (!cancelled) setMarketCatalog(response.data || { regions: [], materials: [] }); })
      .catch(() => { /* the form still works with a hand-typed market price */ });
    return () => { cancelled = true; };
  }, [token]);

  const autoFillMarketRate = async () => {
    if (marketLocked) {
      setRateNote(planNeedsNote(plan, 'market_price_benchmarks'));
      return;
    }
    setRateBusy(true);
    setRateNote('');
    try {
      const response = await axios.get(`${API_URL}/api/market/benchmark`, {
        params: { materialCode: rateMaterial, regionZone: rateZone, paymentTerms },
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = response.data;
      setMarketPrice(String(data.allowedPriceEtb));
      const evidence = data.koboSamples > 0
        ? fillTemplate(tr(data.koboSamples === 1 ? '{n} verified supplier quote' : '{n} verified supplier quotes'), { n: data.koboSamples })
        : fillTemplate(tr(data.webSamples === 1 ? '{n} Conmart listing' : '{n} Conmart listings'), { n: data.webSamples });
      setRateNote(fillTemplate(
        tr(data.tolerancePct > 0
          ? 'Filled from {region}: 14-day median {price} from {evidence}, plus the {pct}% credit tolerance.'
          : 'Filled from {region}: 14-day median {price} from {evidence}.'),
        { region: data.regionLabel, price: money(data.medianPriceEtb), evidence, pct: data.tolerancePct }
      ));
    } catch (err) {
      setRateNote(tierLockNote(err, t('fraud.noQuotes')));
    } finally {
      setRateBusy(false);
    }
  };

  const handleAnalyze = async (e) => {
    e.preventDefault();
    setError('');
    try {
      const response = await axios.post(`${API_URL}/api/fraud-detection/smart`, {
        projectId,
        actualQty: parseFloat(actualQty),
        expectedQty: parseFloat(expectedQty),
        actualPrice: parseFloat(actualPrice),
        marketPrice: parseFloat(marketPrice),
        paymentTerms,
        deliveryDate,
        expectedDate
      }, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setResult(response.data);
    } catch (err) {
      setError(tierLockNote(err, err.message));
    }
  };

  // The server sends the factor label and the reason it scored; both are English, so
  // they are swapped for the current language here, keeping the measured numbers.
  const factorNote = (factor) => {
    const template = factor.explanation && factor.explanation.startsWith('Invoiced below market')
      ? tr('Invoiced below market price - no overcharge to flag.')
      : tr(factor.withinTolerance
        ? 'Inside the {tolerance}{unit} tolerance - no points.'
        : 'Scores from {tolerance}{unit}; reaches the full {cap} points at {saturation}{unit}.');
    return fillTemplate(template, {
      tolerance: factor.tolerance,
      unit: factor.unit,
      cap: factor.maxPoints,
      saturation: factor.saturation
    });
  };

  const highRisk = result?.riskLevel === 'high';
  const scoringFactors = (result?.factors || []).filter(factor => factor.points > 0);

  // The three payment banners: blocked at the threshold, reviewed within ten points of it, and
  // approved below that. The wording matches the recommendation the server already returns.
  const blockThreshold = Number(result?.threshold) || 70;
  const bannerState = !result
    ? 'approved'
    : highRisk
      ? 'blocked'
      : Number(result.fraudScore) >= Math.max(0, blockThreshold - 10) ? 'review' : 'approved';
  const bannerLabel = t(bannerState === 'blocked' ? 'fraud.bannerBlocked' : bannerState === 'review' ? 'fraud.bannerReview' : 'fraud.bannerApproved');
  const bannerTone = {
    blocked: { background: 'var(--danger-soft)', color: 'var(--danger)' },
    review: { background: 'var(--copper-soft)', color: 'var(--copper-strong)' },
    approved: { background: 'var(--signal-soft)', color: 'var(--signal-strong)' }
  }[bannerState];

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{t('fraud.eyebrow')}</div>
          <h1 className="page-title">{t('fraud.title')}</h1>
<p className="page-sub">{t('fraud.subtitle')}</p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="shield" size={13} />
            <label>{t('common.project')}</label>
            <strong>{activeProject?.name || t('common.noProject')}</strong>
          </div>
        </div>
      </div>

      {fraudLocked && (
        <div className="section-note">
          <Icon name="alert" size={13} /> {planNeedsNote(plan, 'fraud_engine')}
        </div>
      )}

      {error && <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}

      {!projectId && (
        <div className="section-note">
          <Icon name="alert" size={13} /> {t('fraud.noProject')}
          {setCurrentScreen && (
            <button className="btn btn-sm" style={{ marginLeft: 10 }} onClick={() => setCurrentScreen('new-project')}>
              <Icon name="plus" size={12} /> {t('common.createProject')}
            </button>
          )}
        </div>
      )}

      <div className="screen-grid">
        <form onSubmit={handleAnalyze} className="panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{t('fraud.deliveryDetails')}</h3>
              <p>{t('fraud.deliveryDetailsSub')}</p>
            </div>
            <span className="panel-eyebrow">{tr("Check")}</span>
          </div>
          <div className="panel-body">
            <div className="form-grid">
              <div className="field">
                <label htmlFor="risk-actual-qty">{t('fraud.actualQty')}</label>
                <input id="risk-actual-qty" className="input" type="number" step="0.01" value={actualQty} onChange={(e) => setActualQty(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="risk-expected-qty">{t('fraud.expectedQty')}</label>
                <input id="risk-expected-qty" className="input" type="number" step="0.01" value={expectedQty} onChange={(e) => setExpectedQty(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="risk-actual-price">{t('fraud.actualPrice')}</label>
                <input id="risk-actual-price" className="input" type="number" step="0.01" value={actualPrice} onChange={(e) => setActualPrice(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="risk-market-price">{t('fraud.marketPrice')}</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input id="risk-market-price" className="input" type="number" step="0.01" value={marketPrice} onChange={(e) => setMarketPrice(e.target.value)} style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={autoFillMarketRate}
                    disabled={rateBusy || marketLocked}
                    title={marketLocked ? planNeedsNote(plan, 'market_price_benchmarks') : t('fraud.autoFillTitle')}
                  >
                    <Icon name="refresh" size={12} /> {rateBusy ? t('fraud.reading') : t('fraud.autoFill')}
                  </button>
                </div>
              </div>
              <div className="field">
                <label htmlFor="risk-payment-terms">{t('fraud.paymentTerms')}</label>
                <select id="risk-payment-terms" className="input" value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)}>
                  <option value="CASH">{t('fraud.termCash')}</option>
                  <option value="CREDIT_30">{t('fraud.termCredit')}</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="risk-rate-material">{t('fraud.materialForRate')}</label>
                <select id="risk-rate-material" className="input" value={rateMaterial} onChange={(e) => setRateMaterial(e.target.value)}>
                  {(marketCatalog.materials.length > 0 ? marketCatalog.materials : [{ code: 'CEM_OPC_425', label: 'OPC 42.5R cement' }]).map(material => (
                    <option key={material.code} value={material.code}>{material.label}{material.labelAm ? ` — ${material.labelAm} / ${material.labelOm}` : ''}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="risk-rate-zone">{t('fraud.marketZone')}</label>
                <select id="risk-rate-zone" className="input" value={rateZone} onChange={(e) => setRateZone(e.target.value)}>
                  {(marketCatalog.regions.length > 0 ? marketCatalog.regions : [{ code: 'AA_AKAKI', label: tr('Addis Ababa — Akaki / Kality') }]).map(region => (
                    <option key={region.code} value={region.code}>{region.label}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="risk-delivery-date">{t('fraud.deliveryDate')}</label>
                <input id="risk-delivery-date" className="input" type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="risk-expected-date">{t('fraud.expectedDate')}</label>
                <input id="risk-expected-date" className="input" type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} />
              </div>
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={!projectId || fraudLocked}>
                <Icon name="search" size={13} /> {t('fraud.analyze')}
              </button>
              <span className="toolbar-note">{t('fraud.blocksNote')}</span>
            </div>
            {rateNote && (
              <div className="section-note" style={{ marginTop: 10 }}>
                <Icon name="database" size={12} /> <span>{rateNote}</span>
              </div>
            )}
          </div>
        </form>

        <section className="panel">
          <div className="panel-head">
            <div className="panel-head-copy"><h3>{t('fraud.howScore')}</h3><p>{t('fraud.howScoreSub')}</p></div>
            <Icon name="shield" size={14} style={{ color: 'var(--copper)' }} />
          </div>
          <div className="panel-body">
            <div className="factor-legend">
              {[
                ['01', t('fraud.priceVariance'), t('fraud.priceVarianceDetail')],
                ['02', t('fraud.qtyVariance'), t('fraud.qtyVarianceDetail')],
                ['03', t('fraud.delay'), t('fraud.delayDetail')]
              ].map(([index, label, detail]) => (
                <div className="factor-item" key={index}>
                  <span className="factor-index">{index}</span>
                  <div>
                    <strong>{label}</strong>
                    <span>{detail}</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="section-note" style={{ marginTop: 16 }}>
              <Icon name="alert" size={12} />
              <span>{t('fraud.toleranceNote')}</span>
            </div>
          </div>
        </section>
      </div>

      {result && (
        <>
          <div className={`score-banner ${highRisk ? 'high' : ''}`}>
            <div className="score-banner-copy">
              <div className="score-kicker">{t('fraud.scoreKicker')}</div>
              <div className={`score-number ${highRisk ? 'high' : ''}`}>{fmt(result.fraudScore, 1)}%</div>
              <div className="score-text">
                {highRisk ? t('fraud.highRisk') : t('fraud.lowRisk')} · {t('fraud.blockedAt', { threshold: result.threshold })}
              </div>
            </div>
            <div className="score-recommendation">
              <span
                className="fraud-banner"
                style={{ ...bannerTone, alignSelf: 'flex-start', padding: '3px 10px', borderRadius: 999, fontSize: 10, fontWeight: 700, letterSpacing: '0.08em' }}
              >
                {bannerLabel}
              </span>
              <div className="score-kicker">{t('fraud.recommendation')}</div>
              <strong className={result.recommendation === 'BLOCK_PAYMENT' ? 'high' : ''}>
                {result.recommendation === 'BLOCK_PAYMENT' ? t('fraud.blockPayment') : t('fraud.approvePayment')}
              </strong>
            </div>
          </div>

          {result.paymentTerms && result.paymentTerms.tolerancePct > 0 && (
            <div className="section-note">
              <Icon name="shield" size={12} />
              <span>
                {t('fraud.creditNote', {
                  label: result.paymentTerms.label,
                  ceiling: money(result.paymentTerms.marketCeiling),
                  entered: money(result.paymentTerms.marketPriceEntered),
                  pct: result.paymentTerms.tolerancePct
                })}
              </span>
            </div>
          )}

          <div className="kpi-grid three">
            <div className="kpi">
              <div className="kpi-label"><Icon name="database" size={12} /> {t('fraud.excessClaimed')}</div>
              <div className="kpi-value">{compactValue(result.excessClaimed)} <small>ETB</small></div>
              <div className="kpi-meta">{t('fraud.excessMeta')}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="alert" size={12} /> {t('fraud.factorsScoring')}</div>
              <div className="kpi-value">{scoringFactors.length}<small> {fillTemplate(tr('of {total}'), { total: (result.factors || []).length })}</small></div>
              <div className="kpi-meta">{t('fraud.outsideTolerance')}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="shield" size={12} /> {t('fraud.blockThreshold')}</div>
              <div className="kpi-value">{result.threshold}<small>%</small></div>
              <div className="kpi-meta">{result.capped ? t('fraud.capped') : t('fraud.uncapped')}</div>
            </div>
          </div>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy"><h3>{t('fraud.factorsTitle')}</h3><p>{tr('Measured value, tolerance and contribution.')}</p></div>
              <span className="panel-eyebrow">{fillTemplate(tr('{pct}% total'), { pct: fmt(result.fraudScore, 1) })}</span>
            </div>
            <div className="panel-body flush">
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>{t('fraud.factor')}</th><th className="num">{t('fraud.measured')}</th><th className="num">{t('fraud.normalUpTo')}</th><th className="num">{t('fraud.points')}</th><th>{t('fraud.contribution')}</th></tr></thead>
                  <tbody>
                    {(result.factors || []).map((factor) => (
                      <tr key={factor.key}>
                        <td>
                          <div className="strong">{tr(factor.label)}</div>
                          <div className="muted" style={{ marginTop: 2, maxWidth: 340 }}>{factorNote(factor)}</div>
                        </td>
                        <td className="num">{fmt(factor.measured, 1)}{factor.unit}</td>
                        <td className="num">{factor.tolerance}{factor.unit}</td>
                        <td className="num strong" style={{ color: factor.points >= result.threshold ? 'var(--danger)' : factor.points > 0 ? 'var(--copper)' : 'var(--signal)' }}>
                          {fillTemplate(tr('{points} of {max}'), { points: fmt(factor.points, 1), max: factor.maxPoints })}
                        </td>
                        <td>
                          <div className="factor-track" aria-hidden="true">
                            <div
                              className={`factor-fill ${factor.points >= result.threshold ? 'high' : ''}`}
                              style={{ width: `${Math.min(100, (factor.points / factor.maxPoints) * 100)}%` }}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr><td colSpan={3}>{t('fraud.totalScore')}</td><td className="num">{fmt(result.fraudScore, 1)}%</td><td>{result.capped ? t('fraud.capped') : '—'}</td></tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy"><h3>{t('fraud.meaningTitle')}</h3><p>{t('fraud.meaningSub')}</p></div>
              <span className="panel-eyebrow">ETB</span>
            </div>
            <div className="panel-body">
              <div className="context-line" style={{ fontSize: 12 }}>
                {t('fraud.invoicedAbove')} <strong style={{ fontSize: 15 }}>{money(result.excessClaimed)} ETB</strong>
              </div>
              {scoringFactors.length > 0 && (
                <p className="helper">{t('fraud.scoredBy')} {scoringFactors.map(factor => tr(factor.label).toLowerCase()).join(', ')}.</p>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

// ===================== PROJECTS SCREEN =====================
function ProjectsScreen({ token, projects, projectsError, fetchProjects, setSelectedProject, setCurrentScreen }) {
  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr("Portfolio / project records")}</div>
          <h1 className="page-title">{tr("Projects")}</h1>
          <p className="page-sub">{tr("Every site, its commercial envelope and the records that support it.")}</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-primary" onClick={() => setCurrentScreen('new-project')}>
            <Icon name="plus" size={14} /> {tr("New project")}
          </button>
        </div>
      </div>

      {projectsError && (
        <div className="section-note" role="alert" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}>
          <Icon name="alert" size={13} /> {projectsError}
          <button className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={() => fetchProjects && fetchProjects()}>
            <Icon name="refresh" size={12} /> {tr("Try again")}
          </button>
        </div>
      )}

      {projects.length === 0 ? (
        <div className="empty bg-contour-pattern">
          <div className="empty-icon"><Icon name="projects" /></div>
          <h4>{tr("No projects in the portfolio")}</h4>
          <p>{tr("Create the first project to connect field evidence, spatial context and commercial control.")}</p>
          <button className="btn btn-primary btn-sm" onClick={() => setCurrentScreen('new-project')}>
            <Icon name="plus" size={13} /> Create project
          </button>
        </div>
      ) : (
        <div className="portfolio-grid">
          {projects.map((project, index) => (
            <button
              key={project.id}
              className="portfolio-card"
              onClick={() => { setSelectedProject(project); setCurrentScreen('project-details'); }}
            >
              <div className="portfolio-card-top">
                <div className="project-avatar"><Icon name={index % 3 === 0 ? 'building' : index % 3 === 1 ? 'mapPin' : 'route'} size={17} /></div>
                <span className="project-status"><span className="status-dot" style={{ width: 4, height: 4, boxShadow: 'none' }} /> {tr("Active")}</span>
              </div>
              <h3>{project.name}</h3>
              <div className="portfolio-location"><Icon name="mapPin" size={11} /> {project.location || tr('Location not set')}</div>
              <div className="portfolio-metrics">
                <div className="portfolio-metric">
                  <span>{tr("Budget")}</span>
                  <strong>{project.budget == null ? '—' : `ETB ${compactValue(project.budget)}`}</strong>
                </div>
                <div className="portfolio-metric">
                  <span>{tr("Timeline")}</span>
                  <strong>{project.timeline ? `${project.timeline} ${tr('months')}` : tr('Not set')}</strong>
                </div>
              </div>
              <div className="portfolio-open">{tr("Open project record")} <Icon name="arrowRight" size={12} /></div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ===================== PROJECT DETAILS SCREEN =====================
function ProjectDetailsScreen({ token, project, setCurrentScreen, onProjectUpdated, onProjectDeleted }) {
  const { t } = useTranslation();
  const [survey, setSurvey] = useState(null);
  const [bom, setBom] = useState(null);
  const [progress, setProgress] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [earthworks, setEarthworks] = useState(null);
  const [savedCalcs, setSavedCalcs] = useState([]);
  const [earthworkVariance, setEarthworkVariance] = useState(null);
  const [openCalcId, setOpenCalcId] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState('');
  const [form, setForm] = useState({ name: '', description: '', budget: '', location: '', timeline: '' });

  const authHeaders = { Authorization: `Bearer ${token}` };
  const projectId = project?.id;

  const startEdit = () => {
    setActionError('');
    setForm({
      name: project?.name || '',
      description: project?.description || '',
      budget: project?.budget == null ? '' : String(project.budget),
      location: project?.location || '',
      timeline: project?.timeline == null ? '' : String(project.timeline)
    });
    setEditing(true);
  };

  const handleSave = async (event) => {
    event.preventDefault();
    setActionError('');

    if (!form.name.trim()) {
      setActionError('A project name is required.');
      return;
    }
    const budget = form.budget === '' ? null : Number(form.budget);
    if (budget !== null && (!Number.isFinite(budget) || budget < 0)) {
      setActionError('Budget must be a number of 0 or more.');
      return;
    }
    const timeline = form.timeline === '' ? null : Number(form.timeline);
    if (timeline !== null && (!Number.isFinite(timeline) || timeline < 0)) {
      setActionError('Timeline must be a number of months, 0 or more.');
      return;
    }

    setSaving(true);
    try {
      const response = await axios.patch(`${API_URL}/api/projects/${projectId}`, {
        name: form.name.trim(),
        description: form.description.trim(),
        location: form.location.trim(),
        budget,
        timeline
      }, { headers: authHeaders });
      setEditing(false);
      if (onProjectUpdated) onProjectUpdated(response.data);
    } catch (err) {
      setActionError(err.response?.data?.error || err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!project) return;
    const confirmed = window.confirm(`Delete “${project.name}” and every record attached to it? This cannot be undone.`);
    if (!confirmed) return;

    setActionError('');
    try {
      await axios.delete(`${API_URL}/api/projects/${projectId}`, { headers: authHeaders });
      if (onProjectDeleted) onProjectDeleted(projectId);
    } catch (err) {
      setActionError(err.response?.data?.error || err.message);
    }
  };

  useEffect(() => {
    if (!projectId) return undefined;

    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setError('');

      try {
        // Every one of these 404s until the project has that kind of data, so they
        // are optional rather than failures of the page.
        const optional = (url) => axios.get(url, { headers: authHeaders }).catch(() => null);

        const [surveyResponse, bomResponse, progressResponse, alertsResponse, earthworksResponse, savedCalcsResponse, varianceResponse] = await Promise.all([
          optional(`${API_URL}/api/quantity-survey/${projectId}`),
          optional(`${API_URL}/api/bom/${projectId}`),
          optional(`${API_URL}/api/progress/${projectId}`),
          optional(`${API_URL}/api/fraud-detection/${projectId}`),
          optional(`${API_URL}/api/earthworks/${projectId}`),
          optional(`${API_URL}/api/projects/${projectId}/earthwork-calculations?currentOnly=true&limit=10`),
          optional(`${API_URL}/api/projects/${projectId}/earthwork-calculations/variance-summary`)
        ]);

        if (cancelled) return;

        setSurvey(surveyResponse?.data || null);
        setBom(bomResponse?.data || null);
        setProgress(progressResponse?.data || null);
        setAlerts(alertsResponse?.data || []);
        setEarthworks(earthworksResponse?.data || null);
        setSavedCalcs(savedCalcsResponse?.data?.items || []);
        setEarthworkVariance(varianceResponse?.data || null);
      } catch (err) {
        if (!cancelled) setError(err.response?.data?.error || err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads only when this key changes; the loader is rebuilt every render.
  }, [projectId]);

  if (!project) {
    return (
      <div className="page">
        <div className="page-head">
          <div className="page-head-copy">
            <div className="eyebrow">{tr("Project record")}</div>
            <h1 className="page-title">{tr("Project Details")}</h1>
            <p className="page-sub">{tr('Select a project from the portfolio to open its connected records.')}</p>
          </div>
        </div>
        <div className="empty bg-contour-pattern">
          <div className="empty-icon"><Icon name="projects" /></div>
          <h4>{tr("No project selected")}</h4>
          <p>{tr("Open the portfolio and choose a site to see its take-off, BOM, progress, risk and earthworks.")}</p>
          <button className="btn btn-primary btn-sm" onClick={() => setCurrentScreen('projects')}>
            <Icon name="chevronLeft" size={12} /> {tr("Back to portfolio")}
          </button>
        </div>
      </div>
    );
  }

  const budget = num(project.budget);
  const spent = num(progress?.budget_spent);
  const progressPct = num(progress?.progress_percent);
  const spentPct = budget > 0 ? (spent / budget) * 100 : 0;
  const remaining = budget - spent;
  const lines = survey?.summary || [];
  const ratedTotal = num(survey?.totalAmount);
  const blockedAlerts = alerts.filter(a => String(a.recommendation).toUpperCase() === 'BLOCK_PAYMENT').length;

  const bomLines = (() => {
    if (!bom?.components) return [];
    try {
      const parsed = JSON.parse(bom.components);
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      return [];
    }
  })();

  // Biggest material lines first: by cost when priced, otherwise by quantity.
  const topLines = [...lines]
    .sort((a, b) => (b.priced ? num(b.amount) : num(b.quantity)) - (a.priced ? num(a.amount) : num(a.quantity)))
    .slice(0, 5);

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <button className="btn btn-ghost btn-sm" onClick={() => setCurrentScreen('projects')} style={{ alignSelf: 'flex-start', marginBottom: 6, paddingLeft: 0 }}>
            <Icon name="chevronLeft" size={12} /> {tr("Portfolio")}
          </button>
          <div className="eyebrow">{tr("Project record")} / {project.location || tr('No location')}</div>
          <h1 className="page-title">{project.name}</h1>
          <p className="page-sub">
            {project.description || tr("The single record for field evidence, quantities, spend and payment risk on this site.")}
          </p>
          <div className="context-line" style={{ marginTop: 8 }}>
            <span><Icon name="mapPin" size={11} style={{ verticalAlign: -1 }} /> {project.location || tr('No location')}</span>
            <span>·</span>
            <span>{project.timeline ? `${project.timeline} ${tr('months')}` : tr('No timeline')}</span>
            <span>·</span>
            <span>{tr('Created')} {project.created_at ? new Date(project.created_at).toLocaleDateString() : tr('unknown')}</span>
          </div>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={startEdit}>
            <Icon name="settings" size={13} /> {tr("Edit project")}
          </button>
          <button className="btn" onClick={() => setCurrentScreen('gis')}>
            <Icon name="map" size={13} /> {tr("Open map")}
          </button>
          <button className="btn btn-primary" onClick={() => setCurrentScreen('3d-viewer')}>
            <Icon name="cube" size={13} /> {tr("Digital twin")}
          </button>
          <button className="btn" onClick={handleDelete} style={{ color: 'var(--danger)' }}>{tr("Delete")}</button>
        </div>
      </div>

      {editing && (
        <section className="panel" style={{ marginBottom: 14 }}>
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr("Edit project")}</h3>
              <p>{tr("Correct the name, site or commercial envelope. Take-off, survey and map records stay attached.")}</p>
            </div>
            <span className="panel-eyebrow">{tr("Editing")}</span>
          </div>
          <form className="panel-body" onSubmit={handleSave}>
            <div className="form-grid">
              <div className="field full">
                <label htmlFor="edit-project-name">{tr("Project name")}</label>
                <input id="edit-project-name" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
              </div>
              <div className="field full">
                <label htmlFor="edit-project-description">{tr("Description")}</label>
                <textarea
                  id="edit-project-description"
                  className="input"
                  style={{ height: 86, paddingTop: 9, resize: 'vertical' }}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="edit-project-budget">{tr("Budget (ETB)")}</label>
                <input id="edit-project-budget" className="input" type="number" min="0" step="0.01" value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="edit-project-timeline">{tr("Timeline (months)")}</label>
                <input id="edit-project-timeline" className="input" type="number" min="0" step="1" value={form.timeline} onChange={(e) => setForm({ ...form, timeline: e.target.value })} />
              </div>
              <div className="field full">
                <label htmlFor="edit-project-location">{tr("Location")}</label>
                <input id="edit-project-location" className="input" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
              </div>
            </div>
            <div className="toolbar-row" style={{ marginTop: 12 }}>
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? tr('Saving…') : tr('Save changes')}</button>
              <button type="button" className="btn" onClick={() => setEditing(false)} disabled={saving}>{tr("Cancel")}</button>
            </div>
          </form>
        </section>
      )}

      {actionError && <div className="section-note" role="alert" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {actionError}</div>}
      {error && <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}
      {loading && <div className="section-note"><Icon name="refresh" size={12} /> {tr("Loading connected project records…")}</div>}

      <div className="kpi-grid">
        <div className="kpi">
          <div className="kpi-label"><Icon name="database" size={12} /> {tr("Budget")}</div>
          <div className="kpi-value">{compactValue(budget)} <small>ETB</small></div>
          <div className="kpi-meta">{tr("Approved envelope")}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><Icon name="activity" size={12} /> {tr("Spent")}</div>
          <div className="kpi-value">{compactValue(spent)} <small>ETB</small></div>
          <div className="kpi-meta">{fmt(spentPct, 1)}% {tr('of budget')}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><Icon name="database" size={12} /> {tr("Remaining")}</div>
          <div className="kpi-value" style={{ color: remaining < 0 ? 'var(--danger)' : 'var(--ink)' }}>{compactValue(remaining)} <small>ETB</small></div>
          <div className={`kpi-meta ${remaining < 0 ? 'warn' : ''}`}>{tr(remaining < 0 ? 'Over budget' : 'Left to spend')}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><Icon name="checkCircle" size={12} /> {tr("Progress")}</div>
          <div className="kpi-value">{progress ? `${fmt(progressPct, 1)}%` : '—'}</div>
          <div className="kpi-meta">{progress ? `${tr('Recorded')} ${new Date(progress.created_at).toLocaleDateString()}` : tr('Not recorded yet')}</div>
        </div>
      </div>

      <div className="screen-grid">
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr("Take-off")}</h3>
                <p>{tr("Largest material lines by cost, then quantity.")}</p>
              </div>
              <span className="panel-eyebrow">{survey?.totalComponents ?? 0} {tr('components')}</span>
            </div>
            <div className="panel-body flush">
              {lines.length === 0 ? (
                <div className="empty bg-contour-pattern" style={{ margin: 14 }}>
                  <div className="empty-icon"><Icon name="upload" /></div>
                  <h4>{tr("No take-off imported")}</h4>
                  <p>{tr("Import components on BIM Import and the survey, BOM and twin will use them.")}</p>
                </div>
              ) : (
                <>
                  <div className="panel-body">
                    <div className="context-line">
                      <strong>{lines.length}</strong> {tr('material lines')} · <strong>{ratedTotal > 0 ? `${money(ratedTotal)} ETB` : tr('no rates set')}</strong>
                    </div>
                  </div>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead><tr><th>{tr("Material")}</th><th className="num">{tr("Quantity")}</th><th className="num">{tr("Amount (ETB)")}</th></tr></thead>
                      <tbody>
                        {topLines.map((line, index) => (
                          <tr key={index}>
                            <td className="strong">{line.materialType}</td>
                            <td className="num">{num(line.quantity).toLocaleString()} {line.unit}</td>
                            <td className="num">{line.priced ? money(line.amount) : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {ratesMissing(lines) && (
                    <div className="panel-body" style={{ borderTop: '1px solid var(--line)' }}>
                      <div className="section-note" style={{ background: 'var(--amber-soft)', borderColor: '#e8d4ae', color: '#7b4a0d' }}>
                        <Icon name="alert" size={12} /> {tr("Some material lines have no rate yet, so the rated total is incomplete.")}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy"><h3>{tr("Latest bill of materials")}</h3><p>{tr("The priced procurement position.")}</p></div>
              <Icon name="receipt" size={14} style={{ color: 'var(--ink-3)' }} />
            </div>
            <div className="panel-body">
              {!bom ? (
                <div className="empty bg-contour-pattern" style={{ minHeight: 130 }}>
                  <div className="empty-icon"><Icon name="receipt" /></div>
                  <h4>{tr("No BOM generated")}</h4>
                  <p>{tr("Build one on Quantity Survey once the material rates are set.")}</p>
                </div>
              ) : (
                <>
                  <div className="bom-total">{money(num(bom.totalAmount))} <small>ETB</small></div>
                  <div className="context-line" style={{ marginTop: 7 }}>
                    <strong>{bomLines.length}</strong> {tr('lines')} · {tr('generated')} {bom.created_at ? new Date(bom.created_at).toLocaleString() : tr('previously')}
                  </div>
                  {Number.isFinite(num(bom.storedTotal)) && Math.abs(num(bom.storedTotal) - num(bom.totalAmount)) > 0.009 && (
                    <p className="helper">{tr("Re-priced with current rates; the saved total was")} {money(num(bom.storedTotal))} ETB.</p>
                  )}
                </>
              )}
            </div>
          </section>
        </div>

        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy"><h3>{tr("Latest progress")}</h3><p>{tr("Physical completion and spend.")}</p></div>
              <span className={`project-status ${!progress ? 'neutral' : ''}`}>{progress ? tr('Recorded') : tr('No entry')}</span>
            </div>
            <div className="panel-body">
              {!progress ? (
                <p className="helper" style={{ marginTop: 0 }}>{tr("No progress recorded. Record it on Progress & budget.")}</p>
              ) : (
                <>
                  <div className="meter-block" style={{ paddingTop: 0, borderTop: 0 }}>
                    <div className="meter-head"><span>{tr("Work complete")}</span><strong>{fmt(progressPct, 1)}%</strong></div>
                    <div className="meter-track"><div className="meter-fill" style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }} /></div>
                  </div>
                  <p className="helper" style={{ color: 'var(--ink-2)', fontSize: 10.5 }}>{money(spent)} {tr('ETB spent')}</p>
                  <p className="helper">{progress.notes ? progress.notes : tr('No notes on this entry.')}</p>
                  <p className="helper">{tr("Saved")} {new Date(progress.created_at).toLocaleString()}</p>
                </>
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy"><h3>{tr("Payment risk")}</h3><p>{tr("Fraud checks recorded against this project.")}</p></div>
              <Icon name="shield" size={14} style={{ color: blockedAlerts ? 'var(--danger)' : 'var(--signal)' }} />
            </div>
            <div className="panel-body">
              {alerts.length === 0 ? (
                <p className="helper" style={{ marginTop: 0 }}>{tr("No fraud checks recorded yet. Run one on Risk & fraud.")}</p>
              ) : (
                <>
                  <div className="toolbar-row" style={{ marginBottom: 8 }}>
                    <span className="context-line"><strong>{alerts.length}</strong> {tr(alerts.length === 1 ? 'check' : 'checks')}</span>
                    <span className={`project-status ${blockedAlerts ? 'attention' : ''}`}>{blockedAlerts} {tr('blocked payment')}</span>
                  </div>
                  <p className="helper" style={{ marginTop: 0 }}>
                    {tr('Most recent:')} {fmt(alerts[0].fraud_score, 1)}% · {tr(String(alerts[0].recommendation).toUpperCase() === 'BLOCK_PAYMENT' ? 'Block payment' : 'Approve')} · {new Date(alerts[0].created_at).toLocaleDateString()}
                  </p>
                </>
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy"><h3>{t('cutfill.earthworks')}</h3><p>{t('cutfill.earthworksSub')}</p></div>
              <Icon name="layers" size={14} style={{ color: 'var(--ink-3)' }} />
            </div>
            <div className="panel-body">
              {!earthworks && savedCalcs.length === 0 ? (
                <p className="helper" style={{ marginTop: 0 }}>{tr("No earthworks calculation recorded. Run one from Survey control points.")}</p>
              ) : !earthworks ? null : (
                <>
                  <div className="kpi-grid three" style={{ marginBottom: 0 }}>
                    <div className="kpi" style={{ padding: 10 }}>
                      <div className="kpi-label">{t('cutfill.cut')}</div>
                      <div className="kpi-value" style={{ fontSize: 18 }}>{fmt(num(earthworks.cut_volume))} <small>m³</small></div>
                    </div>
                    <div className="kpi" style={{ padding: 10 }}>
                      <div className="kpi-label">{t('cutfill.fill')}</div>
                      <div className="kpi-value" style={{ fontSize: 18 }}>{fmt(num(earthworks.fill_volume))} <small>m³</small></div>
                    </div>
                    <div className="kpi" style={{ padding: 10 }}>
                      <div className="kpi-label">{t('cutfill.net')}</div>
                      <div className="kpi-value" style={{ fontSize: 18 }}>{fmt(num(earthworks.net_volume))} <small>m³</small></div>
                    </div>
                  </div>
                  <p className="helper">{tr(num(earthworks.net_volume) > 0 ? 'Import required' : 'Surplus to export')}.</p>
                </>
              )}
              <div style={{ marginTop: 12 }}>
                <div className="helper" style={{ marginBottom: 6 }}>
                  <strong>{savedCalcs.length}</strong> {tr(savedCalcs.length === 1 ? 'saved calculation' : 'saved calculations')}
                  {earthworkVariance && (
                    <>
                      {' '}· {tr('BOQ links')} <strong>{earthworkVariance.totals?.linkCount || 0}</strong>
                      {' '}· {tr('over threshold')} <strong style={{ color: (earthworkVariance.totals?.exceededCount || 0) > 0 ? 'var(--danger)' : undefined }}>{earthworkVariance.totals?.exceededCount || 0}</strong>
                    </>
                  )}
                </div>
                {savedCalcs.length === 0 ? (
                  <p className="helper" style={{ marginTop: 0 }}>{tr('Save a cut & fill calculation from Map intelligence to keep it as engineering evidence.')}</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {savedCalcs.map(calc => (
                      <button
                        key={calc.id}
                        type="button"
                        className="link-btn"
                        style={{ textAlign: 'left' }}
                        onClick={() => setOpenCalcId(calc.id)}
                      >
                        #{calc.id} · v{calc.versionNo} · {tr('Cut')} {fmt(num(calc.cutVolumeM3))} m³ · {tr('Fill')} {fmt(num(calc.fillVolumeM3))} m³ · {calc.status === 'linked' ? tr('Linked to BOQ') : tr('Not linked to BOQ')}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      </div>
      {openCalcId && (
        <EarthworkCalculationDrawer
          token={token}
          projectId={projectId}
          calculationId={openCalcId}
          onClose={() => setOpenCalcId(null)}
        />
      )}
    </div>
  );
}

// ===================== NEW PROJECT SCREEN =====================
function NewProjectScreen({ token, fetchProjects, setCurrentScreen }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [budget, setBudget] = useState('');
  const [location, setLocation] = useState('');
  const [timeline, setTimeline] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleCreate = async (e) => {
    e.preventDefault();
    setError(''); setBusy(true);
    try {
      await axios.post(`${API_URL}/api/projects`, {
        name, description, budget, location, timeline
      }, {
        headers: { Authorization: `Bearer ${token}` }
      });
      fetchProjects();
      setCurrentScreen('projects');
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Portfolio / new record')}</div>
          <h1 className="page-title">{tr("Create Project")}</h1>
          <p className="page-sub">
            Set the commercial envelope and site identity first. Field evidence, quantities, progress
            and risk records attach to this project.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn" onClick={() => setCurrentScreen('projects')}>
            <Icon name="chevronLeft" size={13} /> Portfolio
          </button>
        </div>
      </div>

      {error && <div className="section-note" role="alert" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}

      <div className="screen-grid">
        <form onSubmit={handleCreate} className="panel">
          <div className="panel-head">
            <div className="panel-head-copy"><h3>{tr("Project details")}</h3><p>{tr('Name and location are required.')}</p></div>
            <span className="panel-eyebrow">{tr('New')}</span>
          </div>
          <div className="panel-body">
            <div className="form-grid">
              <div className="field full">
                <label htmlFor="project-name">{tr('Project name')}</label>
                <input id="project-name" className="input" placeholder={tr('e.g. Bole mixed-use development')} value={name} onChange={(e) => setName(e.target.value)} required />
              </div>
              <div className="field full">
                <label htmlFor="project-description">{tr("Description")}</label>
                <textarea
                  id="project-description"
                  className="input"
                  style={{ height: 86, paddingTop: 9, resize: 'vertical' }}
                  placeholder={tr('Scope, client and the decisions this record supports.')}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="project-budget">{tr("Budget (ETB)")}</label>
                <input id="project-budget" className="input" type="number" min="0" step="0.01" placeholder="0.00" value={budget} onChange={(e) => setBudget(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="project-timeline">Timeline (months)</label>
                <input id="project-timeline" className="input" type="number" min="0" step="1" placeholder="e.g. 18" value={timeline} onChange={(e) => setTimeline(e.target.value)} />
              </div>
              <div className="field full">
                <label htmlFor="project-location">{tr('Location')}</label>
                <input id="project-location" className="input" placeholder={tr("City, sub-city or site name")} value={location} onChange={(e) => setLocation(e.target.value)} required />
              </div>
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                <Icon name="plus" size={13} /> {busy ? 'Creating…' : tr('Create project')}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setCurrentScreen('projects')} disabled={busy}>
                {tr("Cancel")}
              </button>
            </div>
          </div>
        </form>

        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy"><h3>{tr("What happens next")}</h3><p>{tr('The record is ready for evidence.')}</p></div>
              <Icon name="sparkles" size={14} style={{ color: 'var(--copper)' }} />
            </div>
            <div className="panel-body">
              <div className="step-list">
                <div className="step-item">
                  <span className="step-number">01</span>
                  <div><strong>{tr('Import the take-off')}</strong><span>{tr("Components become the quantity survey and twin.")}</span></div>
                </div>
                <div className="step-item">
                  <span className="step-number">02</span>
                  <div><strong>{tr("Attach the site")}</strong><span>{tr('Survey control points and GIS layers locate the work.')}</span></div>
                </div>
                <div className="step-item">
                  <span className="step-number">03</span>
                  <div><strong>{tr("Record progress")}</strong><span>{tr('Spend and completion drive the commercial view.')}</span></div>
                </div>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy"><h3>{tr("Budget note")}</h3><p>{tr('Used for every cost comparison.')}</p></div>
              <Icon name="calculator" size={14} style={{ color: 'var(--ink-3)' }} />
            </div>
            <div className="panel-body">
              <p className="helper" style={{ marginTop: 0 }}>
                Enter the approved budget in ETB. The overview, progress screen and project record all
                compare spend against this figure; a project without one cannot show cost performance.
              </p>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
