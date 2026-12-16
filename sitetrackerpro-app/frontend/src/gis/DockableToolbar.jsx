import React, { useEffect, useState } from 'react';
import { tr } from '../i18n/ui';
import Icon from '../ui/Icon';
import GisHudRnd, {
  getGisLayout,
  resetGisToolbarLayout,
  subscribeGisLayout,
  updateGisLayoutEntry
} from './GisHudRnd';
import './dockable-toolbar.css';

export { resetGisToolbarLayout };

// Default rectangles sit on a strict 12px grid: left tools top-left, navigation
// top-right, bottom actions bottom-centre of the safe canvas. Cut & fill lives
// in CutFillPanel at x: 64, y: 56 so the bottom-left Layers handle and the
// bottom view bar stay uncovered.
const TOOLBAR_SIZES = {
  tools: { width: 46, height: 304, minWidth: 38, minHeight: 110 },
  nav: { width: 42, height: 142, minWidth: 36, minHeight: 96 },
  actions: { width: 304, height: 36, minWidth: 180, minHeight: 34 }
};

/**
 * A floating tool group in the map HUD: drag it by the grip, resize from the
 * right, bottom or bottom-right corner, roll it up to a single icon, and it
 * remembers its rectangle in localStorage under sitetracker_gis_layout.
 */
export default function DockableToolbar({
  id,
  label,
  icon = 'cursor',
  defaultDock = 'left',
  boundsRef,
  leftInset = 0,
  rightInset = 0,
  className = '',
  children
}) {
  const [layout, setLayout] = useState(getGisLayout);
  useEffect(() => subscribeGisLayout(setLayout), []);

  const state = layout[id] || {};
  const collapsed = Boolean(state.collapsed);
  const meta = TOOLBAR_SIZES[id] || TOOLBAR_SIZES.tools;

  const defaults = ({ width: parentWidth, height: parentHeight }) => {
    if (defaultDock === 'right') {
      return {
        width: meta.width,
        height: meta.height,
        x: Math.max(12, parentWidth - rightInset - meta.width - 12),
        y: 12
      };
    }
    if (defaultDock === 'bottom') {
      const free = Math.max(meta.width, parentWidth - leftInset - rightInset);
      return {
        width: meta.width,
        height: meta.height,
        x: Math.max(12, Math.round(leftInset + (free - meta.width) / 2)),
        y: Math.max(12, parentHeight - meta.height - 12)
      };
    }
    return {
      width: meta.width,
      height: meta.height,
      x: Math.max(12, 12 + leftInset),
      y: 12
    };
  };

  const toggleCollapsed = () => updateGisLayoutEntry(id, { collapsed: !collapsed });

  return (
    <GisHudRnd
      id={id}
      boundsRef={boundsRef}
      defaults={defaults}
      minWidth={meta.minWidth}
      minHeight={meta.minHeight}
      sizeOverride={collapsed ? { width: 42, height: 36 } : null}
      zIndex={29}
      className={`dockable-rnd${collapsed ? ' is-collapsed' : ''}${className ? ` ${className}` : ''}`}
    >
      <div
        className={`dockable-toolbar${collapsed ? ' is-collapsed' : ''}`}
        data-dock={defaultDock}
        data-toolbar={id}
        role="toolbar"
        aria-label={label}
      >
        <button
          type="button"
          className="dt-grip dockable-grip"
          title={tr('Drag to move, double-click to roll up')}
          aria-label={tr('Move toolbar')}
          onDoubleClick={toggleCollapsed}
        >
          <span aria-hidden="true">⋮⋮</span>
        </button>
        <button
          type="button"
          className="dt-chevron"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          title={collapsed ? tr('Expand toolbar') : tr('Roll up toolbar')}
        >
          <Icon name="chevronDown" size={11} />
        </button>
        {collapsed ? (
          <button type="button" className="dt-pill" onClick={toggleCollapsed} title={label} aria-label={label}>
            <Icon name={icon} size={15} />
          </button>
        ) : (
          <div className="dt-body">{children}</div>
        )}
      </div>
    </GisHudRnd>
  );
}
