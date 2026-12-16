import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { tr } from '../i18n/ui';
import Icon from '../ui/Icon';
import './dockable-toolbar.css';

// One record per toolbar: where it is docked, where it floats, and whether it is rolled up.
// The whole map workspace reads and writes this single key, so a reset is one removal.
const STORAGE_KEY = 'sitetracker_gis_layout';
const SNAP_PX = 28;
const DOCK_ZONES = ['left', 'right', 'top', 'bottom', 'floating'];

const DEFAULTS = {
  tools: { dock: 'left', x: null, y: null, collapsed: false },
  nav: { dock: 'right', x: null, y: null, collapsed: false },
  actions: { dock: 'bottom', x: null, y: null, collapsed: false }
};

const defaultFor = (id, fallbackDock) => ({
  ...(DEFAULTS[id] || { dock: fallbackDock, x: null, y: null, collapsed: false })
});

function readLayout() {
  const next = {};
  Object.keys(DEFAULTS).forEach(id => { next[id] = defaultFor(id); });
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
    Object.keys(next).forEach(id => {
      const saved = raw[id];
      if (!saved || typeof saved !== 'object') return;
      next[id] = {
        dock: DOCK_ZONES.includes(saved.dock) ? saved.dock : next[id].dock,
        x: Number.isFinite(saved.x) ? saved.x : null,
        y: Number.isFinite(saved.y) ? saved.y : null,
        collapsed: Boolean(saved.collapsed)
      };
    });
  } catch (err) {
    // A damaged record falls back to the defaults rather than breaking the workspace.
  }
  return next;
}

// One shared store: two toolbars must never dock on the same edge, so they have to see each
// other's position. Every mounted toolbar subscribes and re-renders on a change.
let layoutCache = null;
const listeners = new Set();

const getLayout = () => {
  if (!layoutCache) layoutCache = readLayout();
  return layoutCache;
};

const publish = (next) => {
  layoutCache = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch (err) {
    // Private mode: the layout simply is not remembered.
  }
  listeners.forEach(listener => listener(next));
};

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const setToolbarState = (id, patch) => {
  const current = getLayout();
  publish({ ...current, [id]: { ...current[id], ...patch } });
};

// Called from the View menu. Every mounted toolbar returns to its default dock.
export function resetGisToolbarLayout() {
  const fresh = {};
  Object.keys(DEFAULTS).forEach(id => { fresh[id] = defaultFor(id); });
  publish(fresh);
  window.dispatchEvent(new CustomEvent('sitetracker:gis-layout-reset'));
}

function SnapPreview({ edge, boundsRef }) {
  const node = boundsRef && boundsRef.current;
  if (!node) return null;
  const r = node.getBoundingClientRect();
  const style = { position: 'fixed', zIndex: 60 };
  if (edge === 'left') Object.assign(style, { left: r.left + 4, top: r.top + 8, width: 6, height: r.height - 16 });
  if (edge === 'right') Object.assign(style, { left: r.right - 10, top: r.top + 8, width: 6, height: r.height - 16 });
  if (edge === 'top') Object.assign(style, { left: r.left + 8, top: r.top + 4, height: 6, width: r.width - 16 });
  if (edge === 'bottom') Object.assign(style, { left: r.left + 8, top: r.bottom - 10, height: 6, width: r.width - 16 });
  // Portalled to the body: a transformed or blurred ancestor would otherwise become the
  // containing block and the strip would land in the wrong place.
  return createPortal(
    <div className="dt-snap-preview" data-edge={edge} style={style} aria-hidden="true" />,
    document.body
  );
}

/**
 * A floating tool group that behaves like an AutoCAD palette: drag it by the grip, drop it on
 * an edge to dock it, roll it up to a single icon, and it remembers all three next time.
 * The drag is clamped to the map canvas, so a toolbar can never be lost under the header,
 * the telemetry bar or the side of the window.
 */
export default function DockableToolbar({
  id,
  label,
  icon = 'cursor',
  defaultDock = 'left',
  boundsRef,
  className = '',
  children
}) {
  const [layout, setLayout] = useState(getLayout);
  // Below 768px (a phone) the toolbars sit in fixed places; a tablet keeps the drag grip.
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768);
  const [dragPos, setDragPos] = useState(null);
  const rootRef = useRef(null);
  const dragRef = useRef(null);
  const dragPosRef = useRef(null);

  useEffect(() => subscribe(setLayout), []);

  useEffect(() => {
    const onResize = () => setCompact(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // The canvas changes size when the window resizes or a side panel takes room. A floating
  // toolbar is pulled back inside the visible canvas instead of being left outside it.
  useEffect(() => {
    const node = boundsRef && boundsRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;

    const pullInside = () => {
      const current = getLayout()[id];
      if (!current || current.dock !== 'floating' || current.x === null || current.y === null) return;
      const toolbar = rootRef.current;
      if (!toolbar) return;
      const area = node.getBoundingClientRect();
      const maxX = Math.max(0, area.width - toolbar.offsetWidth);
      const maxY = Math.max(0, area.height - toolbar.offsetHeight);
      const x = Math.min(maxX, Math.max(0, current.x));
      const y = Math.min(maxY, Math.max(0, current.y));
      if (x !== current.x || y !== current.y) setToolbarState(id, { x, y });
    };

    const observer = new ResizeObserver(pullInside);
    observer.observe(node);
    return () => observer.disconnect();
  }, [id, boundsRef]);

  const state = layout[id] || defaultFor(id, defaultDock);

  const canvasBounds = () => {
    const node = boundsRef && boundsRef.current;
    if (node) {
      const r = node.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  };

  const updateDrag = (next) => {
    dragPosRef.current = next;
    setDragPos(next);
  };

  const startDrag = (event) => {
    if (compact) return;
    if (event.button != null && event.button !== 0) return;
    const node = rootRef.current;
    if (!node) return;
    event.preventDefault();
    const rect = node.getBoundingClientRect();
    const area = canvasBounds();
    dragRef.current = {
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
      area
    };
    updateDrag({ x: Math.round(rect.left - area.left), y: Math.round(rect.top - area.top), snap: null });
    if (event.currentTarget.setPointerCapture) event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onDragMove = (event) => {
    const info = dragRef.current;
    if (!info) return;
    const { area } = info;
    const maxX = Math.max(0, area.width - info.width);
    const maxY = Math.max(0, area.height - info.height);
    const x = Math.min(maxX, Math.max(0, event.clientX - area.left - info.offsetX));
    const y = Math.min(maxY, Math.max(0, event.clientY - area.top - info.offsetY));
    let snap = null;
    if (x <= SNAP_PX) snap = 'left';
    else if (maxX - x <= SNAP_PX) snap = 'right';
    if (!snap && y <= SNAP_PX) snap = 'top';
    else if (!snap && maxY - y <= SNAP_PX) snap = 'bottom';
    updateDrag({ x: Math.round(x), y: Math.round(y), snap });
  };

  const endDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    const current = dragPosRef.current;
    updateDrag(null);
    if (!current) return;
    if (!current.snap) {
      setToolbarState(id, { dock: 'floating', x: current.x, y: current.y });
      return;
    }
    // One toolbar per edge: a toolbar already on that edge steps aside to float, so two
    // groups can never land on top of each other.
    const others = Object.keys(layout).filter(otherId => otherId !== id && layout[otherId].dock === current.snap);
    others.forEach(otherId => {
      setToolbarState(otherId, {
        dock: 'floating',
        x: layout[otherId].x === null ? 24 : layout[otherId].x,
        y: layout[otherId].y === null ? 96 : layout[otherId].y
      });
    });
    setToolbarState(id, { dock: current.snap, x: null, y: null });
  };

  const toggleCollapsed = () => setToolbarState(id, { collapsed: !state.collapsed });

  // A phone has no room to drag toolbars around; the default dock is used as-is.
  const dock = compact ? defaultDock : state.dock;
  const style = {};
  if (dragPos) {
    style.left = dragPos.x;
    style.top = dragPos.y;
    style.transform = 'none';
  } else if (dock === 'floating' && state.x !== null && state.y !== null) {
    style.left = state.x;
    style.top = state.y;
    style.transform = 'none';
  }

  return (
    <>
      <div
        ref={rootRef}
        className={`dockable-toolbar${state.collapsed ? ' is-collapsed' : ''}${dragPos ? ' is-dragging' : ''} ${className}`.trim()}
        data-dock={dock}
        data-toolbar={id}
        style={style}
        role="toolbar"
        aria-label={label}
      >
        <button
          type="button"
          className="dt-grip"
          title={tr('Drag to move, double-click to roll up')}
          aria-label={tr('Move toolbar')}
          onPointerDown={startDrag}
          onPointerMove={onDragMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={toggleCollapsed}
        >
          <span aria-hidden="true">⋮⋮</span>
        </button>
        <button
          type="button"
          className="dt-chevron"
          onClick={toggleCollapsed}
          aria-expanded={!state.collapsed}
          title={state.collapsed ? tr('Expand toolbar') : tr('Roll up toolbar')}
        >
          <Icon name="chevronDown" size={11} />
        </button>
        {state.collapsed ? (
          <button type="button" className="dt-pill" onClick={toggleCollapsed} title={label} aria-label={label}>
            <Icon name={icon} size={15} />
          </button>
        ) : (
          <div className="dt-body">{children}</div>
        )}
      </div>
      {dragPos && dragPos.snap && <SnapPreview edge={dragPos.snap} boundsRef={boundsRef} />}
    </>
  );
}
