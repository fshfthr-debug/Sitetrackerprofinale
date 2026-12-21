import fs from 'fs';
import path from 'path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import MapPrintLayout from './gis/MapPrintLayout';

jest.mock('./i18n/ui', () => ({ tr: value => value }));

const SRC = __dirname;
const read = relativePath => fs.readFileSync(path.join(SRC, relativePath), 'utf8');

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function cssFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(full);
    return entry.name.endsWith('.css') ? [full] : [];
  });
}

function blocks(css, marker) {
  const result = [];
  let from = 0;
  while (from < css.length) {
    const start = css.indexOf(marker, from);
    if (start === -1) break;
    const open = css.indexOf('{', start + marker.length);
    if (open === -1) break;
    let depth = 0;
    let end = open;
    for (; end < css.length; end += 1) {
      if (css[end] === '{') depth += 1;
      else if (css[end] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    result.push(css.slice(open + 1, end));
    from = end + 1;
  }
  return result;
}

function rules(css) {
  return Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g)).map(match => ({
    selectors: match[1].split(',').map(selector => selector.trim()).filter(Boolean),
    declarations: match[2].trim()
  }));
}

describe('print styles', () => {
  test('keeps ordinary pages visible in print instead of hiding every element', () => {
    // Older print sheets used "body * { visibility: hidden }" in always-loaded CSS.
    // That hid ordinary screens too, so printing any normal page produced blank paper.
    cssFiles(SRC).forEach(file => {
      const css = stripComments(fs.readFileSync(file, 'utf8'));
      blocks(css, '@media print').forEach(printBlock => {
        rules(printBlock).forEach(rule => {
          const hidesAll = rule.selectors.some(selector => /^(body\s*\*|html\s*\*|\*)$/.test(selector));
          const hidden = /(visibility\s*:\s*hidden|display\s*:\s*none)/i.test(rule.declarations);
          if (hidesAll && hidden) {
            throw new Error(`${path.relative(SRC, file)} hides every element in print: ${rule.selectors.join(', ')}`);
          }
        });
      });
    });

    const printCss = stripComments(read('print.css'));
    const printBlocks = blocks(printCss, '@media print');
    expect(printBlocks.length).toBeGreaterThan(0);
    const printRules = rules(printBlocks.join('\n'));
    const hideRule = printRules.find(rule => rule.selectors.includes('.app-shell > *:not(.app-main)'));
    expect(hideRule).toBeTruthy();
    expect(hideRule.declarations).toMatch(/display\s*:\s*none/i);

    // The main content itself must not be hidden, and the shell must be laid out on paper.
    expect(printRules.some(rule => rule.selectors.includes('.app-main') && /display\s*:\s*none/i.test(rule.declarations))).toBe(false);
    expect(printRules.some(rule => rule.selectors.includes('.page') && /visibility\s*:\s*hidden/i.test(rule.declarations))).toBe(false);
    expect(printRules.some(rule => rule.selectors.includes('.app-main') && /display\s*:\s*block/i.test(rule.declarations))).toBe(true);

    expect(read('index.js')).toMatch(/import\s+['"]\.\/print\.css['"]/);
  });

  test('sizes the map print sheet just under the page height so it stays on one page', () => {
    const snapshot = {
      image: 'data:image/png;base64,AAAA',
      width: 1200,
      height: 800,
      bearing: 0,
      workspaceName: 'Test workspace',
      crs: 'EPSG:4326',
      scale: { label: '100 m', percent: 20 },
      legend: []
    };
    const baseSettings = {
      paper: 'A4',
      orientation: 'landscape',
      title: 'Map title',
      subtitle: 'Project · EPSG:4326',
      legend: false,
      scaleBar: true,
      northArrow: true,
      attribution: true
    };
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <MapPrintLayout
            snapshot={snapshot}
            settings={baseSettings}
            setSettings={() => {}}
            onClose={() => {}}
            project={{ name: 'Test project' }}
          />
        );
      });

      const landscapeCss = container.querySelector('style').textContent;
      const landscapeAspect = 297 / 210;
      expect(landscapeCss).toMatch(/@page\s*\{\s*size:\s*A4 landscape;\s*margin:\s*0;/);
      expect(landscapeCss).toContain(`width: calc(99.5vh * ${landscapeAspect}) !important;`);
      expect(landscapeCss).toMatch(/aspect-ratio:\s*1\.414285714285714[0-9]* !important;/);
      expect(landscapeCss).toMatch(/max-width:\s*100% !important;/);
      expect(landscapeCss).toMatch(/height:\s*auto !important;/);
      expect(landscapeCss).not.toMatch(/body\s*\*\s*\{[^}]*visibility\s*:\s*hidden/i);

      act(() => {
        root.render(
          <MapPrintLayout
            snapshot={snapshot}
            settings={{ ...baseSettings, orientation: 'portrait' }}
            setSettings={() => {}}
            onClose={() => {}}
            project={{ name: 'Test project' }}
          />
        );
      });

      const portraitCss = container.querySelector('style').textContent;
      const portraitAspect = 210 / 297;
      expect(portraitCss).toMatch(/@page\s*\{\s*size:\s*A4 portrait;\s*margin:\s*0;/);
      expect(portraitCss).toContain(`width: calc(99.5vh * ${portraitAspect}) !important;`);
      expect(portraitCss).toMatch(/aspect-ratio:\s*0\.707070707070707[0-9]* !important;/);

      // The shared sheet rule must clip to the paper box and avoid a break inside the sheet.
      const printRules = rules(blocks(stripComments(read('print.css')), '@media print').join('\n'));
      const sheetRule = printRules.find(rule => rule.selectors.includes('#gis-print-sheet'));
      expect(sheetRule).toBeTruthy();
      expect(sheetRule.declarations).toMatch(/overflow\s*:\s*hidden/i);
      expect(sheetRule.declarations).toMatch(/break-inside\s*:\s*avoid/i);
      expect(sheetRule.declarations).toMatch(/page-break-inside\s*:\s*avoid/i);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
