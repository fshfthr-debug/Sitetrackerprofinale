import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import LanguageSwitcher from '../i18n/LanguageSwitcher';
import Icon from '../ui/Icon';
import LogoIcon from '../icons/logo-icon';
import { BASEMAP_CHOICES } from '../gis/basemaps';
import { resetGisToolbarLayout } from '../gis/DockableToolbar';
import { useWorkspaceFullscreen } from './workspaceFullscreen';
import { getWorkspaceSettings, sendGisCommand, subscribeWorkspaceSettings, updateWorkspaceSettings } from './workspaceSettings';
import { getSyncStatus, runGlobalSave, subscribeSyncStatus } from './syncStatus';
import { getOfflineStatus, subscribeOfflineStatus } from '../offline/fieldSync';
import { tr } from '../i18n/ui';

const API_URL = process.env.REACT_APP_API_URL || '';

// The six platform modules, in the order they are used: Overview, map, terrain, the model,
// commercial, then payment. The ribbon is the module navigation, so this array is the only
// place the order is defined; each tab keeps its existing route and command.
export const MODE_TABS = [
  { id: 'overview', label: 'Overview', screen: 'dashboard', icon: 'overview' },
  { id: 'map', label: 'Map & GIS', screen: 'gis', icon: 'tab-gis' },
  { id: 'terrain', label: 'Terrain & Survey', screen: 'gis', command: 'tool:cut-fill', icon: 'tab-terrain' },
  { id: 'bim', label: '3D BIM / IFC', screen: '3d-viewer', icon: 'tab-bim' },
  { id: 'cost', label: 'Cost & BOQ', screen: 'quantity-survey', icon: 'clipboard' },
  { id: 'payment', label: 'Payment Assurance', screen: 'project-dashboard', icon: 'shield' }
];

const ROLE_LABELS = { admin: 'Admin', analyst: 'Analyst', viewer: 'Viewer' };

// Below this window width, only the first core menus stay on the bar. The rest fold into More,
// even when they would fit.
const MENU_COMPACT_BREAKPOINT = 1380;
const COMPACT_CORE_MENU_COUNT = 4;

function initials(name) {
  return String(name || '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0])
    .join('')
    .toUpperCase() || 'ST';
}

function MenuItem({ item, onDone }) {
  const [open, setOpen] = useState(false);
  const [flip, setFlip] = useState(false);
  const timer = useRef(null);
  const submenuRef = useRef(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  // Smart boundary detection: a nested submenu that would leave the viewport opens inward.
  useEffect(() => {
    if (!open || !submenuRef.current) return;
    const rect = submenuRef.current.getBoundingClientRect();
    setFlip(rect.right > window.innerWidth - 8);
  }, [open]);

  if (item.section) return <div className="cmd-menu-section">{item.section}</div>;
  if (item.divider) return <div className="cmd-menu-divider" role="separator" />;

  if (Array.isArray(item.submenu)) {
    return (
      <div
        className="cmd-menu-row has-sub"
        onMouseEnter={() => { clearTimeout(timer.current); setOpen(true); }}
        onMouseLeave={() => { timer.current = setTimeout(() => setOpen(false), 120); }}
      >
        <button type="button" className="cmd-menu-item" aria-haspopup="menu" aria-expanded={open}
          onClick={() => setOpen(value => !value)}>
          <Icon name={item.icon || 'chevronRight'} size={14} />
          <span>{item.label}</span>
          <Icon name="chevronRight" size={13} className="cmd-menu-caret" />
        </button>
        {open && (
          <div className={`cmd-submenu${flip ? ' flip' : ''}`} role="menu" ref={submenuRef}>
            {item.submenu.map(sub => (
              <button
                key={sub.label}
                type="button"
                className="cmd-menu-item"
                role="menuitem"
                onClick={() => { onDone(); if (sub.run) sub.run(); }}
              >
                {sub.icon ? <Icon name={sub.icon} size={14} /> : <span className="cmd-menu-dot" />}
                <span>{sub.label}</span>
                {sub.hint && <kbd>{sub.hint}</kbd>}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <button
      type="button"
      className="cmd-menu-item"
      role="menuitem"
      disabled={item.disabled}
      onClick={() => { onDone(); if (item.run) item.run(); }}
    >
      <Icon name={item.icon || 'chevronRight'} size={14} />
      <span>{item.label}</span>
      {item.hint && <kbd>{item.hint}</kbd>}
    </button>
  );
}

export default function CommandBar({
  token,
  currentScreen,
  navigate,
  navSections = [],
  projects = [],
  activeProject,
  onSelectProject,
  onLogout,
  onOpenCommand,
  onOpenAI,
  onOpenSettings,
  onOpenEvidence,
  onOpenOfflineQueue,
  onOpenGuide,
  onOpenTour,
  tourPercent = null,
  theme,
  onToggleTheme,
  activeTab
}) {
  const { t } = useTranslation();
  const { fullscreen, toggle: toggleFullscreen } = useWorkspaceFullscreen();
  const [role, setRole] = useState('');
  const [menu, setMenu] = useState(null);
  // Which sides of the mode-tab strip are hiding tabs. A narrow window scrolls the strip, and a
  // strip that is silently cut looks like the last mode does not exist, so the edge that has more
  // tabs gets a fade and an arrow that scrolls them into view.
  const tabsRef = useRef(null);
  const [tabEdges, setTabEdges] = useState({ left: false, right: false });

  const measureTabs = useCallback(() => {
    const strip = tabsRef.current;
    if (!strip) return;
    const maxScroll = strip.scrollWidth - strip.clientWidth;
    const left = strip.scrollLeft > 4;
    const right = maxScroll - strip.scrollLeft > 4;
    setTabEdges(previous => (previous.left === left && previous.right === right ? previous : { left, right }));
  }, []);

  useEffect(() => {
    const strip = tabsRef.current;
    measureTabs();
    window.addEventListener('resize', measureTabs);
    let observer = null;
    if (strip && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measureTabs);
      observer.observe(strip);
    }
    return () => {
      window.removeEventListener('resize', measureTabs);
      if (observer) observer.disconnect();
    };
  }, [measureTabs]);

  // The selected mode must be on screen even when the strip had to scroll: a mode chosen from the
  // menu button or a keyboard shortcut would otherwise switch the workspace behind a tab nobody
  // can see.
  useEffect(() => {
    const strip = tabsRef.current;
    const active = strip && strip.querySelector('.cmd-tab.active');
    if (!strip || !active) return;
    const left = active.offsetLeft;
    const right = left + active.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollTo({ left: Math.max(0, left - 8), behavior: 'smooth' });
    else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollTo({ left: right - strip.clientWidth + 8, behavior: 'smooth' });
  }, [activeTab]);
  // How the open menu got there: a hover may be undone by a click (which should
  // open it, not toggle it shut), a click may be toggled shut by the next click.
  const menuSource = useRef(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [basemapOpen, setBasemapOpen] = useState(false);
  const [modulesOpen, setModulesOpen] = useState(false);
  const [basemap, setBasemap] = useState(() => getWorkspaceSettings().basemap);
  const [preferences, setPreferences] = useState(() => getWorkspaceSettings());
  const [sync, setSync] = useState(() => getSyncStatus());
  const [offline, setOffline] = useState(() => getOfflineStatus());
  const [visibleMenuCount, setVisibleMenuCount] = useState(null);
  const rootRef = useRef(null);
  const menuCenterRef = useRef(null);
  const menuMeasureRef = useRef(null);

  useEffect(() => subscribeSyncStatus(setSync), []);
  useEffect(() => subscribeOfflineStatus(setOffline), []);
  useEffect(() => subscribeWorkspaceSettings(setPreferences), []);

  const handleSave = async () => {
    if (sync.saving) return;
    await runGlobalSave();
  };
  const hoverOpen = useRef(null);

  // Hover intent for the menu bar: a short pause opens a menu, and sliding from
  // one trigger to the next switches immediately once a menu is open. The open
  // menu then stays until a click elsewhere or Escape, like a desktop menu bar.
  const HOVER_OPEN_MS = 260;

  const cancelHover = () => clearTimeout(hoverOpen.current);

  const hoverTrigger = (label) => {
    if (menu === label) { clearTimeout(hoverOpen.current); return; }
    if (menu) {
      clearTimeout(hoverOpen.current);
      setMenu(label);
      menuSource.current = 'hover';
      setProfileOpen(false); setBasemapOpen(false); setModulesOpen(false);
      return;
    }
    clearTimeout(hoverOpen.current);
    hoverOpen.current = window.setTimeout(() => {
      setMenu(label);
      menuSource.current = 'hover';
      setProfileOpen(false); setBasemapOpen(false); setModulesOpen(false);
    }, HOVER_OPEN_MS);
  };

  useEffect(() => cancelHover, []);

  useEffect(() => {
    let cancelled = false;
    if (!token) { setRole(''); return undefined; }
    axios.get(`${API_URL}/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
      .then(response => { if (!cancelled) setRole(response.data?.role || ''); })
      .catch(() => { if (!cancelled) setRole(''); });
    return () => { cancelled = true; };
  }, [token]);

  // Click-outside and Escape dismissal for every popover in the bar.
  useEffect(() => {
    const onDown = event => {
      if (rootRef.current && !rootRef.current.contains(event.target)) {
        setMenu(null); setProfileOpen(false); setBasemapOpen(false); setModulesOpen(false);
      }
    };
    const onKey = event => {
      if (event.key === 'Escape') {
        setMenu(null); setProfileOpen(false); setBasemapOpen(false); setModulesOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const goGis = (command) => {
    if (currentScreen !== 'gis') navigate('gis');
    // The workspace may still be mounting; the command waits for it.
    window.setTimeout(() => sendGisCommand(command), 0);
  };

  const chooseBasemap = (id) => {
    setBasemap(id);
    updateWorkspaceSettings({ basemap: id });
    sendGisCommand(`basemap:${id}`);
    setBasemapOpen(false);
    if (currentScreen !== 'gis') navigate('gis');
  };

  const menus = useMemo(() => ([
    {
      label: tr('File'),
      items: [
        { label: tr('New project'), icon: 'plus', hint: 'N', run: () => navigate('new-project') },
        {
          label: tr('Import / Export'),
          icon: 'upload',
          submenu: [
            { label: tr('Import GeoJSON / CSV / DXF'), icon: 'upload', run: () => goGis('panel:import') },
            { label: tr('Export active layer (GeoJSON)'), icon: 'download', run: () => goGis('export:geojson') },
            { label: tr('Export attribute table (CSV)'), icon: 'download', run: () => goGis('export:csv') },
            { label: tr('BIM / IFC import'), icon: 'cube', run: () => navigate('bim-import') }
          ]
        },
        { label: tr('Print layout'), icon: 'print', hint: 'P', run: () => goGis('map:print') },
        { divider: true },
        { label: tr('Account & security'), icon: 'key', run: () => navigate('account') },
        { label: tr('Team & access'), icon: 'shield', run: () => navigate('team') }
      ]
    },
    {
      label: tr('Layers'),
      items: [
        { label: tr('Toggle layer & asset tree'), icon: 'layers', hint: 'L', run: () => goGis('panel:layers') },
        { label: tr('Attribute table'), icon: 'table', run: () => goGis('panel:table') },
        { label: tr('Ethiopia coverage'), icon: 'globe', run: () => goGis('panel:ethiopia') },
        { label: tr('Survey control points'), icon: 'compass', run: () => navigate('surveying') },
        { label: tr('Georeferencing'), icon: 'georef', run: () => goGis('panel:georef') }
      ]
    },
    {
      label: tr('Analysis'),
      items: [
        { label: tr('Measure distance'), icon: 'ruler', hint: 'M', run: () => goGis('tool:measure-distance') },
        { label: tr('Measure area'), icon: 'ruler', run: () => goGis('tool:measure-area') },
        { label: tr('Buffer / clip / intersect'), icon: 'buffer', run: () => goGis('panel:analysis') },
        { divider: true },
        { label: tr('Cut & fill volumes'), icon: 'cutfill', hint: 'C', run: () => goGis('tool:cut-fill') },
        { label: tr('Clash & encroachment'), icon: 'clash', hint: 'K', run: () => goGis('tool:clash') },
        { label: tr('Slope hazards'), icon: 'slope', run: () => goGis('tool:clash-slope') },
        { divider: true },
        { label: tr('Live market price benchmarks'), icon: 'activity', run: () => navigate('materials') }
      ]
    },
    {
      label: tr('View'),
      items: [
        { label: tr(theme === 'dark' ? 'Light GIS theme' : 'Dark GIS theme'), icon: theme === 'dark' ? 'sun' : 'moon', run: onToggleTheme },
        {
          label: tr('Basemap'),
          icon: 'map',
          submenu: BASEMAP_CHOICES.filter(choice => !choice.local).map(choice => ({
            label: tr(choice.label),
            icon: 'map',
            run: () => chooseBasemap(choice.id)
          }))
        },
        { divider: true },
        { label: tr('Toggle left panel'), icon: 'panel', run: () => goGis('panel:layers') },
        { label: tr('Toggle inspector'), icon: 'panel', run: () => goGis('panel:inspector') },
        { label: tr('Fit project extent'), icon: 'maximize', hint: 'F', run: () => goGis('map:fit') },
        {
          label: tr('Reset toolbar layout'),
          icon: 'refresh',
          run: () => {
            resetGisToolbarLayout();
            if (currentScreen !== 'gis') navigate('gis');
          }
        }
      ]
    },
    {
      label: tr('CAD / BIM'),
      items: [
        { label: tr('Document & Correspondence Register'), icon: 'file', run: () => navigate('document-register') },
        { divider: true },
        { label: tr('Import BIM / IFC model'), icon: 'cube', run: () => navigate('bim-import') },
        { label: tr('Open digital twin'), icon: 'cube', run: () => navigate('3d-viewer') },
        { divider: true },
        { label: tr('Export layer to DXF'), icon: 'download', hint: '⌘D', run: () => goGis('export:dxf') },
        { label: tr('Export layer to KML'), icon: 'globe', run: () => goGis('export:kml') },
        { label: tr('Export layer to Shapefile'), icon: 'layers', run: () => goGis('export:shp') },
        { label: tr('Import DXF / KML / Shapefile'), icon: 'upload', run: () => goGis('panel:import') }
      ]
    },
    {
      label: tr('Reports'),
      items: [
        { label: tr('Progress Reports (Daily / Weekly / Monthly)'), icon: 'file', run: () => navigate('progress-reports') },
        { label: tr('Document & Correspondence Register'), icon: 'file', run: () => navigate('document-register') },
        { label: tr('Progress & budget'), icon: 'chart', run: () => navigate('project-dashboard') },
        { label: tr('Quantity survey'), icon: 'clipboard', run: () => navigate('quantity-survey') },
        { label: tr('Measurements'), icon: 'ruler', run: () => navigate('measurements') },
        { label: tr('Certificates'), icon: 'receipt', run: () => navigate('certificates') },
        { label: tr('Contract terms'), icon: 'settings', run: () => navigate('contract-terms') },
        { divider: true },
        { label: tr('Schedule & WBS (MS Project XML)'), icon: 'clock', run: () => navigate('schedule') },
        { label: tr('Machinery & fleet logs'), icon: 'route', run: () => navigate('machinery') },
        { label: tr('Materials'), icon: 'box', run: () => navigate('materials') },
        { label: tr('Live market price benchmarks'), icon: 'activity', run: () => navigate('materials') },
        { divider: true },
        { label: tr('Risk & fraud'), icon: 'shield', run: () => navigate('fraud') },
        { label: tr('MoR tax audit & Peachtree export'), icon: 'receipt', run: () => navigate('tax-audit') },
        { label: tr('Fayda sign-off'), icon: 'shield', run: () => navigate('fayda') },
        { label: tr('Audit trail'), icon: 'receipt', run: () => navigate('audit') },
        { divider: true },
        { label: tr('Print layout'), icon: 'file', hint: 'P', run: () => goGis('map:print') }
      ]
    },
    {
      label: tr('Team'),
      items: [
        { label: tr('Team & access'), icon: 'shield', run: () => navigate('team') },
        { label: tr('Account & security'), icon: 'key', run: () => navigate('account') },
        { label: tr('API webhooks'), icon: 'route', run: () => navigate('api-webhooks') },
        { label: tr('Fayda sign-off'), icon: 'shield', run: () => navigate('fayda') },
        { label: tr('Audit trail'), icon: 'receipt', run: () => navigate('audit') },
        { label: tr('Settings'), icon: 'settings', run: () => onOpenSettings?.() },
        { divider: true },
        { label: tr('Feature guide'), icon: 'help', hint: '?', run: () => onOpenGuide?.() },
        { label: 'Site AI', icon: 'sparkles', hint: '⌘J', run: () => onOpenAI?.() }
      ]
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ]), [theme, currentScreen, t]);

  // Fit as many desktop menus as the centre section can hold. Extra menus fold into one
  // "More" dropdown, so menu names never slide under the right-hand utilities.
  const fitMenus = useCallback(() => {
    const center = menuCenterRef.current;
    const measure = menuMeasureRef.current;
    if (!center || !measure) return;
    const available = center.clientWidth;
    if (available <= 0) {
      setVisibleMenuCount(0);
      return;
    }
    const widths = Array.from(measure.children).map((item) => item.getBoundingClientRect().width);
    if (widths.length !== menus.length + 1) return;
    const gap = parseFloat(window.getComputedStyle(measure).columnGap) || 0;
    const moreWidth = widths[menus.length];
    const maxCore = window.innerWidth < MENU_COMPACT_BREAKPOINT
      ? Math.min(COMPACT_CORE_MENU_COUNT, menus.length)
      : menus.length;
    const allWidths = widths.slice(0, menus.length).reduce((sum, width) => sum + width, 0) + gap * (menus.length - 1);
    if (maxCore >= menus.length && allWidths <= available - 1) {
      setVisibleMenuCount((previous) => (previous === menus.length ? previous : menus.length));
      return;
    }
    let used = 0;
    let count = 0;
    for (let index = 0; index < maxCore; index += 1) {
      const next = used + (index > 0 ? gap : 0) + widths[index];
      if (next + gap + moreWidth > available - 1) break;
      used = next;
      count = index + 1;
    }
    setVisibleMenuCount((previous) => (previous === count ? previous : count));
  }, [menus]);

  useLayoutEffect(() => {
    const center = menuCenterRef.current;
    if (!center) return undefined;
    let active = true;
    fitMenus();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fitMenus) : null;
    if (observer) observer.observe(center);
    window.addEventListener('resize', fitMenus);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (active) fitMenus(); }).catch(() => {});
    return () => {
      active = false;
      if (observer) observer.disconnect();
      window.removeEventListener('resize', fitMenus);
    };
  }, [fitMenus]);

  const visibleMenus = useMemo(() => {
    const count = visibleMenuCount === null ? menus.length : visibleMenuCount;
    if (count >= menus.length) return menus;
    const core = menus.slice(0, count);
    const overflow = menus.slice(count);
    const items = [];
    overflow.forEach((group, index) => {
      if (index > 0) items.push({ divider: true });
      items.push({ section: group.label, label: `section-${group.label}` });
      items.push(...group.items);
    });
    return [...core, { label: tr('More'), more: true, items }];
  }, [menus, visibleMenuCount]);

  const roleLabel = tr(ROLE_LABELS[role] || 'Member');

  // Tier 2 is the contextual ribbon: the same 40px strip swaps its actions with the active mode,
  // the way ArcGIS Pro's ribbon tabs and AutoCAD Web's contextual panels do.
  const ribbonActions = {
    overview: [
      { label: tr('Projects'), icon: 'projects', run: () => navigate('projects') },
      { label: tr('Progress'), icon: 'chart', run: () => navigate('project-dashboard') }
    ],
    map: [
      { label: tr('Fit'), icon: 'maximize', run: () => goGis('map:fit') },
      { label: tr('Layers'), icon: 'layers', run: () => goGis('panel:layers') },
      { label: tr('Inspector'), icon: 'panel', run: () => goGis('panel:inspector') },
      { label: tr('Import'), icon: 'upload', run: () => goGis('panel:import') },
      { label: tr('Export DXF'), icon: 'download', run: () => goGis('export:dxf') }
    ],
    bim: [
      { label: tr('Import model'), icon: 'upload', run: () => navigate('bim-import') },
      { label: tr('Open twin'), icon: 'cube', run: () => navigate('3d-viewer') },
      { label: tr('Place on map'), icon: 'target', run: () => goGis('panel:georef') }
    ],
    terrain: [
      { label: tr('Cut & fill'), icon: 'mountain', run: () => goGis('tool:cut-fill') },
      { label: tr('Clash check'), icon: 'alert', run: () => goGis('tool:clash') },
      { label: tr('Slope hazards'), icon: 'activity', run: () => goGis('tool:clash-slope') },
      { label: tr('Export DXF'), icon: 'download', run: () => goGis('export:dxf') }
    ],
    cost: [
      { label: tr('Quantity survey'), icon: 'clipboard', run: () => navigate('quantity-survey') },
      { label: tr('Materials'), icon: 'box', run: () => navigate('materials') },
      { label: tr('Export DXF'), icon: 'download', run: () => goGis('export:dxf') }
    ],
    payment: [
      { label: tr('Progress report'), icon: 'chart', run: () => navigate('project-dashboard') },
      { label: tr('Document register'), icon: 'file', run: () => navigate('document-register') },
      { label: tr('Schedule & WBS'), icon: 'clock', run: () => navigate('schedule') },
      { label: tr('Risk register'), icon: 'shield', run: () => navigate('fraud') },
      { label: tr('Audit trail'), icon: 'receipt', run: () => navigate('audit') }
    ]
  }[activeTab] || [];

  return (
    <header className="cmdbar" ref={rootRef} data-screen={currentScreen}>
      <div className="cmdbar-tier cmdbar-tier--title">
      <div className="cmdbar-left">
        <button type="button" className="cmdbar-brand" onClick={() => navigate('dashboard')} aria-label="SiteTrackerPro overview">
          <span className="cmdbar-mark cmdbar-mark--vector cmdbar-mark--icon"><LogoIcon /></span>
          <span className="cmdbar-word">SiteTracker<span>Pro</span></span>
        </button>

        <div className="cmd-modules">
          <button
            type="button"
            className={`cmd-modules-btn${modulesOpen ? ' open' : ''}`}
            onClick={() => { setModulesOpen(value => !value); setMenu(null); setProfileOpen(false); setBasemapOpen(false); }}
            aria-haspopup="menu"
            aria-expanded={modulesOpen}
            title={tr("All modules")}
          >
            <Icon name="menu" size={15} />
          </button>
          {modulesOpen && (
            <div className="cmd-menu cmd-modules-menu" role="menu">
              {navSections.map(section => (
                <React.Fragment key={section.label}>
                  <div className="cmd-menu-section">{section.label}</div>
                  {section.items.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      className="cmd-menu-item"
                      data-active={currentScreen === item.id ? 'true' : undefined}
                      role="menuitem"
                      onClick={() => { setModulesOpen(false); navigate(item.id); }}
                    >
                      <Icon name={item.icon} size={14} />
                      <span>{item.label}</span>
                      {currentScreen === item.id && <span className="cmd-menu-current">{tr("Current")}</span>}
                    </button>
                  ))}
                </React.Fragment>
              ))}
              {/* Site AI and Field evidence live here on every window size. They used to float
                  over the bottom-right corner, where they sat on page text. */}
              <div className="cmd-menu-section">{tr('Tools')}</div>
              <button
                type="button"
                className="cmd-menu-item"
                role="menuitem"
                onClick={() => { setModulesOpen(false); onOpenAI?.(); }}
              >
                <Icon name="sparkles" size={14} />
                <span>{tr('Site AI')}</span>
              </button>
              {onOpenEvidence && (
                <button
                  type="button"
                  className="cmd-menu-item"
                  role="menuitem"
                  onClick={() => { setModulesOpen(false); onOpenEvidence(); }}
                >
                  <Icon name="camera" size={14} />
                  <span>{tr('Field evidence')}</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="cmd-project">
          <label className="cmd-project-label" htmlFor={projects.length ? 'cmd-project-select' : undefined}>
            <Icon name="building" size={12} /> {tr('Project')}
          </label>
          {projects.length === 0 ? (
            <button
              type="button"
              className="cmd-project-empty"
              onClick={() => navigate('new-project')}
              title={tr("There are no projects yet. Create one to open the workspaces.")}
            >
              <Icon name="plus" size={11} />
              <span className="cmd-project-empty-label">{tr('New project')}</span>
            </button>
          ) : (
            <select
              id="cmd-project-select"
              value={activeProject?.id || ''}
              onChange={event => {
                const project = projects.find(item => String(item.id) === event.target.value);
                if (project) { onSelectProject(project); navigate('project-details'); }
              }}
            >
              <option value="">{tr('Portfolio · all projects')}</option>
              {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          )}
        </div>

        <div className={`cmd-sync${sync.unsaved ? ' is-dirty' : ''}`} aria-live="polite">
          {sync.unsaved ? (
            <button
              type="button"
              className="cmd-save-btn"
              onClick={handleSave}
              disabled={sync.saving}
              title={sync.lastMessage && sync.lastMessage.indexOf('Could not') === 0
                ? sync.lastMessage
                : tr('Save pending changes (Ctrl+S / ⌘S)')}
            >
              <Icon name="save" size={13} />
              <span>{sync.saving ? tr('Saving…') : tr('Save')}</span>
            </button>
          ) : (() => {
            const offlineMode = !offline.online || offline.total > 0 || offline.syncing;
            const offlineTitle = offline.syncing
              ? tr('Syncing field captures…')
              : !offline.online
                ? (offline.total > 0
                  ? `${tr('Offline')} · ${offline.total} ${tr(offline.total === 1 ? 'field item waiting to sync' : 'field items waiting to sync')}`
                  : tr('Offline — field captures save on this device'))
                : offline.total > 0
                  ? `${offline.total} ${tr(offline.total === 1 ? 'field item waiting to sync' : 'field items waiting to sync')}`
                  : tr('All changes saved · Ctrl+S');
            return (
              <button
                type="button"
                className={`cmd-sync-badge${!offline.online ? ' is-offline' : offline.total > 0 || offline.syncing ? ' is-pending' : ''}`}
                onClick={() => { if (offlineMode && onOpenOfflineQueue) onOpenOfflineQueue(); else handleSave(); }}
                disabled={sync.saving}
                title={offlineTitle}
                aria-label={offlineTitle}
              >
                <Icon name={offline.syncing ? 'sync' : !offline.online ? 'wifi' : offline.total > 0 ? 'sync' : 'checkCircle'} size={16} />
                {offline.total > 0 && (
                  <span className="cmd-sync-count">{offline.total > 9 ? '9+' : offline.total}</span>
                )}
              </button>
            );
          })()}
        </div>
      </div>

      <div className={`cmdbar-center${menu ? ' has-open-menu' : ''}`} ref={menuCenterRef}>
        <nav className="cmd-menubar" aria-label={tr("Application menus")}>
          {visibleMenus.map(group => (
            <div className={`cmd-menu-root${group.more ? ' cmd-menu-root--more' : ''}`} key={group.label}>
              <button
                type="button"
                className={`cmd-menu-trigger${group.more ? ' cmd-menu-trigger--more' : ''}${menu === group.label ? ' open' : ''}`}
                aria-haspopup="menu"
                aria-expanded={menu === group.label}
                onClick={() => {
                  const clickedOpen = menu === group.label && menuSource.current === 'click';
                  setMenu(clickedOpen ? null : group.label);
                  menuSource.current = clickedOpen ? null : 'click';
                  setProfileOpen(false); setBasemapOpen(false); setModulesOpen(false);
                }}
                onMouseEnter={() => hoverTrigger(group.label)}
                onMouseLeave={() => clearTimeout(hoverOpen.current)}
              >
                {group.label}
                {group.more && <span className="cmd-menu-caret-inline" aria-hidden="true">▾</span>}
              </button>
              {menu === group.label && (
                <div className="cmd-menu cmd-menubar-menu" role="menu">
                  {group.items.map((item, index) => (
                    <MenuItem key={item.label || item.section || `divider-${index}`} item={item} onDone={() => setMenu(null)} />
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>
        <div className="cmd-menubar cmd-menubar-measure" ref={menuMeasureRef} aria-hidden="true">
          {menus.map(group => (
            <button key={group.label} type="button" className="cmd-menu-trigger" tabIndex={-1}>{group.label}</button>
          ))}
          <button type="button" className="cmd-menu-trigger cmd-menu-trigger--more" tabIndex={-1}>
            {tr('More')}<span className="cmd-menu-caret-inline" aria-hidden="true">▾</span>
          </button>
        </div>
      </div>

              <div className="cmdbar-right">
        <LanguageSwitcher />

        <button type="button" className="cmd-icon" onClick={onOpenCommand} title={tr("Command palette (Ctrl+K)")} aria-label={tr("Command palette")}>
          <Icon name="search" size={15} />
          <kbd>⌘K</kbd>
        </button>

        <div className="cmd-popover-wrap">
          <button
            type="button"
            className={`cmd-icon${basemapOpen ? ' open' : ''}`}
            onClick={() => { setBasemapOpen(value => !value); setMenu(null); setProfileOpen(false); setModulesOpen(false); }}
            title={tr("Basemap")}
            aria-haspopup="menu"
            aria-expanded={basemapOpen}
          >
            <Icon name="satellite" size={15} />
          </button>
          {basemapOpen && (
            <div className="cmd-menu cmd-basemap-menu" role="menu">
              <div className="cmd-menu-section">{tr("Basemap")}</div>
              {BASEMAP_CHOICES.map(choice => (
                <button
                  key={choice.id}
                  type="button"
                  role="menuitem"
                  className="cmd-menu-item"
                  data-active={basemap === choice.id ? 'true' : undefined}
                  onClick={() => chooseBasemap(choice.id)}
                >
                  <Icon name="map" size={14} />
                  <span>{tr(choice.label)}</span>
                  {basemap === choice.id && <Icon name="check" size={13} />}
                </button>
              ))}
              <div className="cmd-menu-divider" role="separator" />
              <button type="button" role="menuitem" className="cmd-menu-item" onClick={() => { onToggleTheme(); setBasemapOpen(false); }}>
                <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={14} />
                <span>{tr(theme === 'dark' ? 'Light GIS theme' : 'Dark GIS theme')}</span>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className="cmd-icon cmd-fullscreen-toggle"
          onClick={toggleFullscreen}
          title={tr(fullscreen ? 'Exit Full Screen (Esc)' : 'Full Screen')}
          aria-label={tr(fullscreen ? 'Exit Full Screen' : 'Full Screen')}
          aria-pressed={fullscreen}
        >
          <Icon name={fullscreen ? 'minimize' : 'maximize'} size={15} />
        </button>

                  <button type="button" className="cmd-icon" onClick={onToggleTheme} title={tr(theme === 'dark' ? 'Light GIS theme' : 'Dark GIS theme')} aria-label={tr('Toggle GIS theme')}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={15} />
        </button>

        <button type="button" className="cmd-icon" onClick={onOpenSettings} title={tr('Settings')} aria-label={tr('Settings')}>
          <Icon name="settings" size={15} />
        </button>

        <span className={`cmd-role role-${role || 'member'}`} title={tr("Your access level")}>
          {roleLabel}
        </span>

        <div className="cmd-popover-wrap">
          <button
            type="button"
            className="cmd-avatar"
            onClick={() => { setProfileOpen(value => !value); setMenu(null); setBasemapOpen(false); setModulesOpen(false); }}
            aria-haspopup="menu"
            aria-expanded={profileOpen}
            title={tr("Profile menu")}
          >
            {initials(preferences.displayName || activeProject?.name || 'Operator')}
          </button>
          {profileOpen && (
            <div className="cmd-menu cmd-profile-menu" role="menu">
              <div className="cmd-profile-head">
                <strong>{preferences.displayName || tr('Workspace operator')}</strong>
                <small>{[preferences.professionalTitle, roleLabel].filter(Boolean).join(' · ')} · {activeProject?.name || tr('Portfolio')}</small>
              </div>
              <button type="button" role="menuitem" className="cmd-menu-item" onClick={() => { setProfileOpen(false); navigate('account'); }}>
                <Icon name="key" size={14} /><span>{tr("Account & security")}</span>
              </button>
              <button type="button" role="menuitem" className="cmd-menu-item" onClick={() => { setProfileOpen(false); navigate('team'); }}>
                <Icon name="shield" size={14} /><span>{tr("Team & access")}</span>
              </button>
              <button type="button" role="menuitem" className="cmd-menu-item" onClick={() => { setProfileOpen(false); onOpenSettings?.(); }}>
                <Icon name="settings" size={14} /><span>{tr("Settings")}</span>
              </button>
              <button type="button" role="menuitem" className="cmd-menu-item" onClick={() => { setProfileOpen(false); onOpenGuide?.(); }}>
                <Icon name="help" size={14} /><span>{tr("Feature guide")}</span><kbd>?</kbd>
              </button>
              <button type="button" role="menuitem" className="cmd-menu-item" onClick={() => { setProfileOpen(false); onOpenAI?.(); }}>
                <Icon name="sparkles" size={14} /><span>Site AI</span><kbd>⌘J</kbd>
              </button>
              <div className="cmd-menu-divider" role="separator" />
              <button type="button" role="menuitem" className="cmd-menu-item danger" onClick={onLogout}>
                <Icon name="logout" size={14} /><span>{tr('Log out')}</span>
              </button>
            </div>
          )}
        </div>
      </div>
      </div>

      <div className="cmdbar-tier cmdbar-tier--ribbon">
        <div className="cmd-tabs-group">
        <div
          className="cmd-tabs"
          role="tablist"
          aria-label="Workspace mode"
          ref={tabsRef}
          onScroll={measureTabs}
          data-fade={tabEdges.left && tabEdges.right ? 'both' : tabEdges.right ? 'right' : tabEdges.left ? 'left' : 'none'}
        >
          {MODE_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              className={`cmd-tab${activeTab === tab.id ? ' active' : ''}`}
              aria-selected={activeTab === tab.id}
              onClick={() => {
                navigate(tab.screen, tab.id);
                if (tab.command) window.setTimeout(() => sendGisCommand(tab.command), 0);
              }}
            >
              <Icon name={tab.icon} size={13} />
              {t(`modes.${tab.id}`)}
            </button>
          ))}
        </div>
        {(tabEdges.left || tabEdges.right) && (
          <button
            type="button"
            className="cmd-tabs-more"
            onClick={() => {
              const strip = tabsRef.current;
              if (!strip) return;
              const forward = tabEdges.right;
              strip.scrollBy({ left: (forward ? 1 : -1) * Math.max(140, Math.round(strip.clientWidth * 0.6)), behavior: 'smooth' });
            }}
            title={tr(tabEdges.right ? 'More modes' : 'Earlier modes')}
            aria-label={tr(tabEdges.right ? 'Show more modes' : 'Show earlier modes')}
          >
            <Icon name={tabEdges.right ? 'chevronRight' : 'chevronLeft'} size={14} />
          </button>
        )}
        </div>
        <div className="cmd-ribbon-actions" role="toolbar" aria-label={tr('Contextual actions')}>
          <button
            type="button"
            className="cmd-ribbon-btn cmd-ribbon-btn--tour"
            onClick={() => onOpenTour?.()}
            title={tourPercent === null
              ? tr('Step-by-Step Project Guide (0 → 100%)')
              : tr('Step-by-Step Project Guide — {percent}% complete').replace('{percent}', tourPercent)}
            aria-label={tourPercent === null
              ? tr('Project Guide')
              : tr('Project Guide, {percent}% complete').replace('{percent}', tourPercent)}
          >
            <Icon name="route" size={14} />
            <span>{tr('Project Guide')}</span>
            {tourPercent !== null && (
              <span className="cmd-tour-pct" aria-hidden="true">{tourPercent}%</span>
            )}
          </button>
          {ribbonActions.map(action => (
            <button
              key={action.label}
              type="button"
              className="cmd-ribbon-btn"
              onClick={action.run}
              title={action.label}
            >
              <Icon name={action.icon} size={14} />
              <span>{action.label}</span>
            </button>
          ))}
          {/* The two workspace-wide tools sit in the ribbon instead of floating over the page.
              A survey screen shows the evidence button; every screen shows Site AI. */}
          {onOpenEvidence && (
            <button
              type="button"
              className="cmd-ribbon-btn cmd-ribbon-btn--evidence"
              onClick={() => onOpenEvidence()}
              title={tr('Field evidence')}
            >
              <Icon name="camera" size={14} />
              <span>{tr('Field evidence')}</span>
            </button>
          )}
          <button
            type="button"
            className="cmd-ribbon-btn cmd-ribbon-btn--fullscreen"
            onClick={toggleFullscreen}
            title={tr(fullscreen ? 'Exit Full Screen (Esc)' : 'Full Screen')}
            aria-label={tr(fullscreen ? 'Exit Full Screen' : 'Full Screen')}
          >
            <Icon name={fullscreen ? 'minimize' : 'maximize'} size={14} />
            <span>{tr(fullscreen ? 'Exit Full Screen' : 'Full Screen')}</span>
          </button>
          <button
            type="button"
            className="cmd-ribbon-btn cmd-ribbon-btn--ai"
            onClick={() => onOpenAI?.()}
            title={tr('Site AI')}
            aria-label={tr('Site AI')}
          >
            <Icon name="sparkles" size={14} />
            <span>{tr('Site AI')}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
