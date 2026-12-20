import React, { useEffect, useRef, useState } from 'react';
import { tr } from '../i18n/ui';
import Icon from '../ui/Icon';
import GisHudRnd, {
  GIS_HUD_MARGIN,
  getGisLayout,
  resetGisToolbarLayout,
  subscribeGisLayout,
  updateGisLayoutEntry
} from './GisHudRnd';
import './dockable-toolbar.css';

export { resetGisToolbarLayout };

// Default rectangles sit on an 8px rail margin: left tools top-left, navigation
// top-right, bottom actions bottom-centre of the safe canvas. Cut & fill lives
// in CutFillPanel so the bottom view bar stays uncovered.
const TOOLBAR_SIZES = {
  tools: { width: 44, height: 292, minWidth: 38, minHeight: 110 },
  nav: { width: 40, height: 132, minWidth: 36, minHeight: 96 },
  actions: { width: 320, height: 38, minWidth: 220, minHeight: 36 }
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

  const toolbarRef = useRef(null);
  const [actionsWidth, setActionsWidth] = useState(null);

  const state = layout[id] || {};
  const collapsed = Boolean(state.collapsed);
  const meta = TOOLBAR_SIZES[id] || TOOLBAR_SIZES.tools;
  const margin = GIS_HUD_MARGIN;

  // The bottom map action bar is sized to its content (w-auto / max-content) so "Ethiopia"
  // and future actions are never clipped inside a fixed pixel width. React-Rnd needs a number,
  // so measure the visible buttons plus the grip, chevron, gaps and border once after render.
  useEffect(() => {
    if (id !== 'actions') return undefined;
    const node = toolbarRef.current;
    if (!node) return undefined;
    const measure = () => {
      if (collapsed) { setActionsWidth(null); return; }
      const style = window.getComputedStyle(node);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const gap = parseFloat(style.columnGap || style.gap) || 0;
      const body = node.querySelector('.dt-body');
      const hud = node.querySelector('.map-hud');
      const fixedChildren = Array.from(node.children).filter(child => child !== body);
      const fixedWidth = fixedChildren.reduce((sum, child) => sum + child.offsetWidth, 0);
      const gapCount = Math.max(0, node.children.length - 1);
      const buttons = hud ? Array.from(hud.children).filter(child => child.offsetWidth > 0) : [];
      const hudStyle = hud ? window.getComputedStyle(hud) : null;
      const hudGap = hudStyle ? (parseFloat(hudStyle.columnGap || hudStyle.gap) || 0) : 0;
      const contentWidth = hud
        ? buttons.reduce((sum, child) => sum + child.offsetWidth, 0) + hudGap * Math.max(0, buttons.length - 1)
        : (body ? body.scrollWidth : 0);
      const next = Math.ceil(padX + gap * gapCount + fixedWidth + contentWidth + 2);
      setActionsWidth(current => (current === next ? current : next));
    };
    measure();
    const timer = window.setTimeout(measure, 140);
    window.addEventListener('resize', measure);
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(node);
      node.querySelectorAll('button').forEach(button => observer.observe(button));
    }
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', measure);
      if (observer) observer.disconnect();
    };
  }, [id, collapsed]);

  const contentWidth = id === 'actions' && actionsWidth ? actionsWidth : meta.width;
  const defaults = ({ width: parentWidth, height: parentHeight }) => {
    if (defaultDock === 'right') {
      return {
        width: contentWidth,
        height: meta.height,
        x: Math.max(margin, parentWidth - rightInset - contentWidth - margin),
        y: margin
      };
    }
    if (defaultDock === 'bottom') {
      const free = Math.max(contentWidth, parentWidth - leftInset - rightInset);
      return {
        width: contentWidth,
        height: meta.height,
        x: Math.max(margin, Math.round(leftInset + (free - contentWidth) / 2)),
        y: Math.max(margin, parentHeight - meta.height - margin)
      };
    }
    return {
      width: contentWidth,
      height: meta.height,
      x: Math.max(margin, margin + leftInset),
      y: margin
    };
  };

  const toggleCollapsed = () => updateGisLayoutEntry(id, { collapsed: !collapsed });
  const fixedSize = collapsed
    ? { width: 42, height: 36 }
    : (id === 'actions' && actionsWidth ? { width: actionsWidth, height: meta.height } : null);

  return (
    <GisHudRnd
      id={id}
      boundsRef={boundsRef}
      defaults={defaults}
      minWidth={meta.minWidth}
      minHeight={meta.minHeight}
      sizeOverride={fixedSize}
      zIndex={29}
      className={`dockable-rnd${collapsed ? ' is-collapsed' : ''}${id === 'actions' ? ' dockable-rnd--actions' : ''}${className ? ` ${className}` : ''}`}
    >
      <div
        ref={toolbarRef}
        className={`dockable-toolbar${collapsed ? ' is-collapsed' : ''}`}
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
