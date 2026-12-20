import React, { useEffect, useState } from 'react';
import { Rnd } from 'react-rnd';

// Shared layout store for the GIS HUD: dockable toolbars and the Cut & fill card.
// Every movable group stores (x, y, width, height) under one key so Reset is one removal.
export const GIS_LAYOUT_KEY = 'sitetracker_gis_layout';
export const GIS_HUD_MARGIN = 8;
const LAYOUT_IDS = ['tools', 'nav', 'actions', 'cutfill'];

let cache = null;
const listeners = new Set();

function readLayout() {
  if (typeof window === 'undefined') return {};
  try {
    const raw = JSON.parse(window.localStorage.getItem(GIS_LAYOUT_KEY) || '{}');
    if (!raw || typeof raw !== 'object') return {};
    const next = {};
    LAYOUT_IDS.forEach(id => {
      const saved = raw[id];
      if (!saved || typeof saved !== 'object') return;
      const entry = {};
      if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
        entry.x = saved.x;
        entry.y = saved.y;
      }
      if (Number.isFinite(saved.width) && saved.width > 0) entry.width = saved.width;
      if (Number.isFinite(saved.height) && saved.height > 0) entry.height = saved.height;
      if (typeof saved.collapsed === 'boolean') entry.collapsed = saved.collapsed;
      if (Object.keys(entry).length > 0) next[id] = entry;
    });
    return next;
  } catch (err) {
    // A damaged record falls back to defaults instead of breaking the workspace.
    return {};
  }
}

export function getGisLayout() {
  if (!cache) cache = readLayout();
  return cache;
}

export function subscribeGisLayout(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(next) {
  cache = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(GIS_LAYOUT_KEY, JSON.stringify(next));
    } catch (err) {
      // Private mode: the layout simply is not remembered.
    }
  }
  listeners.forEach(listener => {
    try { listener(next); } catch (err) { /* one bad subscriber must not break the rest */ }
  });
}

export function updateGisLayoutEntry(id, patch) {
  const current = getGisLayout();
  publish({ ...current, [id]: { ...(current[id] || {}), ...patch } });
}

// Called from View -> Reset toolbar layout and the Settings modal.
export function resetGisToolbarLayout() {
  cache = {};
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(GIS_LAYOUT_KEY);
    } catch (err) {
      // ignore storage failures
    }
    window.dispatchEvent(new CustomEvent('sitetracker:gis-layout-reset'));
  }
  listeners.forEach(listener => {
    try { listener({}); } catch (err) { /* ignore */ }
  });
}

const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

/**
 * Full-bleed HUD item powered by react-rnd. It sits inside the .gis-hud overlay,
 * cannot leave its bounds, drags only by the grip (.dockable-grip), resizes from
 * the right, bottom and bottom-right, and saves its rectangle in localStorage.
 */
export default function GisHudRnd({
  id,
  boundsRef,
  defaults,
  minWidth = 120,
  minHeight = 32,
  sizeOverride = null,
  heightOverride = null,
  className = '',
  zIndex,
  children
}) {
  const [layout, setLayout] = useState(getGisLayout);
  const [parentSize, setParentSize] = useState({ width: 0, height: 0 });
  const [snapEdge, setSnapEdge] = useState(null);

  useEffect(() => subscribeGisLayout(setLayout), []);

  useEffect(() => {
    const node = boundsRef && boundsRef.current;
    if (!node) return undefined;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      setParentSize(previous => (previous.width === width && previous.height === height ? previous : { width, height }));
    };
    measure();
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(node);
    }
    window.addEventListener('resize', measure);
    return () => {
      if (observer) observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [boundsRef]);

  const fallbackWindowWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const fallbackWindowHeight = typeof window !== 'undefined' ? window.innerHeight - 120 : 720;
  const parentWidth = parentSize.width || fallbackWindowWidth;
  const parentHeight = parentSize.height || fallbackWindowHeight;
  const fallback = defaults({ width: parentWidth, height: parentHeight });

  const saved = layout[id] || {};
  const fullWidth = clamp(saved.width ?? fallback.width, minWidth, Math.max(minWidth, parentWidth - GIS_HUD_MARGIN * 2));
  const fullHeight = clamp(saved.height ?? fallback.height, minHeight, Math.max(minHeight, parentHeight - GIS_HUD_MARGIN * 2));
  const displayWidth = sizeOverride ? sizeOverride.width : fullWidth;
  const displayHeight = sizeOverride
    ? sizeOverride.height
    : (heightOverride != null ? Math.min(fullHeight, heightOverride) : fullHeight);

  const maxX = Math.max(GIS_HUD_MARGIN, parentWidth - displayWidth - GIS_HUD_MARGIN);
  const maxY = Math.max(GIS_HUD_MARGIN, parentHeight - displayHeight - GIS_HUD_MARGIN);
  const x = clamp(saved.x ?? fallback.x, GIS_HUD_MARGIN, maxX);
  const y = clamp(saved.y ?? fallback.y, GIS_HUD_MARGIN, maxY);

  // When the window shrinks, pull saved toolbars back inside the visible HUD.
  useEffect(() => {
    if (!parentSize.width || !parentSize.height) return;
    const entry = getGisLayout()[id];
    if (!entry) return;
    if (entry.x === x && entry.y === y && (sizeOverride || heightOverride != null || (entry.width === fullWidth && entry.height === fullHeight))) return;
    const next = { x, y };
    if (!sizeOverride && heightOverride == null) {
      next.width = fullWidth;
      next.height = fullHeight;
    }
    updateGisLayoutEntry(id, next);
  }, [id, parentSize.width, parentSize.height, x, y, fullWidth, fullHeight, sizeOverride, heightOverride]);

  const maxRight = Math.max(GIS_HUD_MARGIN, parentWidth - displayWidth - GIS_HUD_MARGIN);
  const maxBottom = Math.max(GIS_HUD_MARGIN, parentHeight - displayHeight - GIS_HUD_MARGIN);
  const SNAP_DISTANCE = 26;

  // Magnetic dock rails: top, left, right and bottom keep an 8px margin from the stage edge.
  // The closest rail inside the snap distance wins; the drag guide shows which edge will catch.
  const snapToRail = (rawX, rawY) => {
    const margin = GIS_HUD_MARGIN;
    const candidates = [
      { edge: 'left', distance: Math.abs(rawX - margin), x: margin, y: clamp(rawY, margin, maxBottom) },
      { edge: 'right', distance: Math.abs(rawX - maxRight), x: maxRight, y: clamp(rawY, margin, maxBottom) },
      { edge: 'top', distance: Math.abs(rawY - margin), x: clamp(rawX, margin, maxRight), y: margin },
      { edge: 'bottom', distance: Math.abs(rawY - maxBottom), x: clamp(rawX, margin, maxRight), y: maxBottom }
    ];
    candidates.sort((a, b) => a.distance - b.distance);
    return candidates[0].distance <= SNAP_DISTANCE ? candidates[0] : null;
  };

  const persistMove = (event, data) => {
    if (event && event.stopPropagation) event.stopPropagation();
    const snapped = snapToRail(data.x, data.y);
    const rawX = snapped ? snapped.x : data.x;
    const rawY = snapped ? snapped.y : data.y;
    const nextX = clamp(Math.round(rawX), GIS_HUD_MARGIN, maxRight);
    const nextY = clamp(Math.round(rawY), GIS_HUD_MARGIN, maxBottom);
    const entry = { x: nextX, y: nextY };
    if (!sizeOverride && heightOverride == null) {
      entry.width = Math.round(fullWidth);
      entry.height = Math.round(fullHeight);
    }
    setSnapEdge(null);
    updateGisLayoutEntry(id, entry);
  };

  const persistResize = (event, direction, elementRef, delta, position) => {
    if (event && event.stopPropagation) event.stopPropagation();
    const measuredWidth = Math.round(elementRef.offsetWidth || displayWidth + delta.width);
    const measuredHeight = Math.round(elementRef.offsetHeight || displayHeight + delta.height);
    if (sizeOverride || heightOverride != null) {
      const nextX = clamp(Math.round(position.x), GIS_HUD_MARGIN, Math.max(GIS_HUD_MARGIN, parentWidth - displayWidth - GIS_HUD_MARGIN));
      const nextY = clamp(Math.round(position.y), GIS_HUD_MARGIN, Math.max(GIS_HUD_MARGIN, parentHeight - displayHeight - GIS_HUD_MARGIN));
      updateGisLayoutEntry(id, { x: nextX, y: nextY });
      return;
    }
    const nextWidth = clamp(measuredWidth, minWidth, Math.max(minWidth, parentWidth - GIS_HUD_MARGIN * 2));
    const nextHeight = clamp(measuredHeight, minHeight, Math.max(minHeight, parentHeight - GIS_HUD_MARGIN * 2));
    const nextX = clamp(Math.round(position.x), GIS_HUD_MARGIN, Math.max(GIS_HUD_MARGIN, parentWidth - nextWidth - GIS_HUD_MARGIN));
    const nextY = clamp(Math.round(position.y), GIS_HUD_MARGIN, Math.max(GIS_HUD_MARGIN, parentHeight - nextHeight - GIS_HUD_MARGIN));
    updateGisLayoutEntry(id, { x: nextX, y: nextY, width: nextWidth, height: nextHeight });
  };

  const stop = (event) => {
    if (event && event.stopPropagation) event.stopPropagation();
  };

  return (
    <>
      <Rnd
        bounds="parent"
        dragHandleClassName="dockable-grip"
        cancel=".dt-chevron, .dt-body button, .dt-pill, .float-head-actions button, input, select, textarea, a, .dockable-nodrag"
        enableResizing={{ right: true, bottom: true, bottomRight: true }}
        size={{ width: Math.round(displayWidth), height: Math.round(displayHeight) }}
        position={{ x: Math.round(x), y: Math.round(y) }}
        minWidth={sizeOverride ? sizeOverride.width : minWidth}
        minHeight={sizeOverride ? sizeOverride.height : Math.min(minHeight, displayHeight)}
        onDragStart={() => setSnapEdge(null)}
        onDrag={(event, data) => {
          if (event && event.stopPropagation) event.stopPropagation();
          const snapped = snapToRail(data.x, data.y);
          setSnapEdge(previous => (previous === (snapped ? snapped.edge : null) ? previous : (snapped ? snapped.edge : null)));
        }}
        onDragStop={persistMove}
        onResizeStop={persistResize}
        className={`gis-rnd ${className}`.trim()}
        style={{ pointerEvents: 'auto', zIndex }}
        resizeHandleClasses={{
          right: 'gis-rnd-handle gis-rnd-handle--right',
          bottom: 'gis-rnd-handle gis-rnd-handle--bottom',
          bottomRight: 'gis-rnd-handle gis-rnd-handle--bottom-right'
        }}
      >
        <div
          className="gis-rnd-inner"
          onPointerDown={stop}
        >
          {children}
        </div>
      </Rnd>
      {snapEdge && (
        <div className={`gis-snap-guide gis-snap-guide--${snapEdge}`} aria-hidden="true" />
      )}
    </>
  );
}
