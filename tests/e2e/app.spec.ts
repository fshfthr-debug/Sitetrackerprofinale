import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import initSqlJs from 'sql.js';
import { gpkgBlob, littleWkbPoint } from '../helpers/gisFixtures';

/**
 * Focused browser tests for role-gated UI and key flows.
 * The sync /me endpoint is intercepted so the tests run without the worker backend.
 */

const CORS = {
  'access-control-allow-origin': 'http://127.0.0.1:5173',
  'access-control-allow-credentials': 'true',
  'content-type': 'application/json',
};

async function openApp(page: Page, role: 'crew' | 'manager'): Promise<void> {
  await page.route('**/me', (route) => {
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: { ...CORS, 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': '*' },
      });
    }
    return route.fulfill({ status: 200, headers: CORS, body: JSON.stringify({ role }) });
  });
  const roleResponse = page.waitForResponse((res) => res.url().endsWith('/me'));
  await page.goto('/');
  await roleResponse;
  await expect(page.locator('.ribbon')).toBeVisible();
}

async function uploadThroughFileMenu(
  page: Page,
  buttonName: RegExp,
  file: { name: string; mimeType: string; buffer: Buffer },
): Promise<void> {
  await page.getByRole('button', { name: 'File', exact: true }).click();
  const chooserPromise = page.waitForEvent('filechooser');
  await page.locator('.menu-panel').getByRole('button', { name: buttonName }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles(file);
}

async function runCommand(page: Page, text: string): Promise<void> {
  const input = page.locator('#cmd-input');
  await input.fill(text);
  await input.press('Enter');
}

test.describe('role-gated UI in the browser', () => {
  test('crew user does not see manager-only actions', async ({ page }) => {
    await openApp(page, 'crew');

    const groupTitle = (name: string) => page.locator('.rb-group-title', { hasText: name });
    await page.getByRole('button', { name: 'Survey', exact: true }).click();
    await expect(groupTitle('Survey & Terrain')).toBeVisible();
    await expect(groupTitle('Survey Calculations')).toBeVisible();
    await expect(groupTitle('Civil Design')).toHaveCount(0);

    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    await expect(groupTitle('Coordinate System')).toBeVisible();
    await expect(groupTitle('Georeferencing')).toHaveCount(0);

    // Manager-only toolspace tabs are hidden; shared tabs stay.
    const leftPanel = page.locator('.left-panel');
    await expect(leftPanel.getByRole('button', { name: 'Georeference' })).toHaveCount(0);
    await expect(leftPanel.getByRole('button', { name: 'Civil Design' })).toHaveCount(0);
    await expect(leftPanel.getByRole('button', { name: 'BOQ' })).toHaveCount(0);
    await expect(leftPanel.getByRole('button', { name: 'Survey & Terrain' })).toBeVisible();

    await page.getByRole('button', { name: 'File', exact: true }).click();
    const menu = page.locator('.menu-panel');
    for (const name of [/Import survey CSV/, /Import field captures/, /Sync field captures/, /Save to project/, /Drawing CRS/]) {
      await expect(menu.getByRole('button', { name })).toBeVisible();
    }
    for (const name of [/Import DXF/, /Import GeoJSON/, /Import KML/, /Import Shapefile/, /Import GeoPackage/, /Export DXF/, /Georeferencing workspace/]) {
      await expect(menu.getByRole('button', { name })).toHaveCount(0);
    }
    // Close the File menu by clicking outside it.
    await page.locator('.brand').click();

    // Shared Attributes panel keeps capture, hides Remove.
    await leftPanel.getByRole('button', { name: 'Attributes' }).click();
    await expect(page.getByRole('button', { name: 'Save record' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0);
  });

  test('manager sees manager-only actions', async ({ page }) => {
    await openApp(page, 'manager');

    const groupTitle = (name: string) => page.locator('.rb-group-title', { hasText: name });
    await page.getByRole('button', { name: 'Survey', exact: true }).click();
    await expect(groupTitle('Civil Design')).toBeVisible();

    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    await expect(groupTitle('Georeferencing')).toBeVisible();

    const leftPanel = page.locator('.left-panel');
    await expect(leftPanel.getByRole('button', { name: 'Georeference' })).toBeVisible();
    await expect(leftPanel.getByRole('button', { name: 'Civil Design' })).toBeVisible();

    await page.getByRole('button', { name: 'File', exact: true }).click();
    const menu = page.locator('.menu-panel');
    for (const name of [/Import DXF/, /Import KML/, /Import Shapefile/, /Import GeoPackage/, /Georeferencing workspace/]) {
      await expect(menu.getByRole('button', { name })).toBeVisible();
    }
    await page.locator('.brand').click();

    await leftPanel.getByRole('button', { name: 'Attributes' }).click();
    await expect(page.getByRole('button', { name: 'Save record' })).toBeVisible();
  });
});

test.describe('key drawing flows in the browser', () => {
  test('draws a line from the command line and undoes it', async ({ page }) => {
    await openApp(page, 'crew');
    await expect(page.locator('.vp-badge')).toContainText('0 objects');

    await runCommand(page, 'LINE');
    await runCommand(page, '0,0');
    await runCommand(page, '10,10');
    await runCommand(page, '');
    await expect(page.locator('.vp-badge')).toContainText('1 objects');

    await page.getByRole('button', { name: /Undo/ }).click();
    await expect(page.locator('.vp-badge')).toContainText('0 objects');
  });

  test('imports survey CSV through the File menu', async ({ page }) => {
    await openApp(page, 'crew');
    await uploadThroughFileMenu(page, /Import survey CSV/, {
      name: 'survey.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Point,Easting,Northing,Elevation,Code\n1,0,0,10,G\n2,10,0,11,G\n3,0,10,12,G\n'),
    });
    await expect(page.locator('.vp-badge')).toContainText('3 objects');
  });

  test('manager imports DXF through the worker path', async ({ page }) => {
    await openApp(page, 'manager');
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '5', '21', '5',
      '0', 'LINE', '8', '0', '10', '5', '20', '0', '11', '10', '21', '5',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');
    await uploadThroughFileMenu(page, /Import DXF/, { name: 'lines.dxf', mimeType: 'text/plain', buffer: Buffer.from(dxf) });
    await expect(page.locator('.vp-badge')).toContainText('2 objects');
  });

  test('manager imports KML into a GIS layer', async ({ page }) => {
    await openApp(page, 'manager');
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Site points</name>
    <Placemark>
      <name>Point A</name>
      <Point><coordinates>38.75,9.02,0</coordinates></Point>
    </Placemark>
  </Document>
</kml>`;
    await uploadThroughFileMenu(page, /Import KML/, {
      name: 'site.kml',
      mimeType: 'application/vnd.google-earth.kml+xml',
      buffer: Buffer.from(kml),
    });
    await page.locator('.left-panel').getByRole('button', { name: 'GIS Layers' }).click();
    await expect(page.locator('.left-panel')).toContainText('Site points');
  });

  test('manager imports GeoPackage through sql.js in the browser', async ({ page }) => {
    // Build a small GeoPackage (SQLite) file with one point feature.
    const SQL = await initSqlJs({
      locateFile: (file: string) => path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', file),
    });
    const db = new SQL.Database();
    db.run('CREATE TABLE gpkg_contents (table_name TEXT, data_type TEXT, srs_id INTEGER)');
    db.run('CREATE TABLE gpkg_geometry_columns (table_name TEXT, column_name TEXT, srs_id INTEGER)');
    db.run('CREATE TABLE manholes (fid INTEGER PRIMARY KEY, label TEXT, geom BLOB)');
    db.run("INSERT INTO gpkg_contents VALUES ('manholes', 'features', 4326)");
    db.run("INSERT INTO gpkg_geometry_columns VALUES ('manholes', 'geom', 4326)");
    db.run('INSERT INTO manholes VALUES (1, ?, ?)', ['MH-1', gpkgBlob(littleWkbPoint(38.75, 9.02))]);
    const gpkg = db.export();
    db.close();

    await openApp(page, 'manager');
    await uploadThroughFileMenu(page, /Import GeoPackage/, {
      name: 'site.gpkg',
      mimeType: 'application/geopackage+sqlite3',
      buffer: Buffer.from(gpkg),
    });
    await page.locator('.left-panel').getByRole('button', { name: 'GIS Layers' }).click();
    await expect(page.locator('.left-panel')).toContainText('manholes');
  });

  test('compares two saved drawing revisions', async ({ page }) => {
    const drawing = (name: string, entities: unknown[]) => ({
      format: 'SiteTrackerPro.Drawing',
      version: 12,
      id: 'd1',
      name,
      projectId: null,
      units: 'm',
      crs: null,
      layers: [{ id: 'l0', name: '0' }],
      layerOrder: ['l0'],
      currentLayerId: 'l0',
      entities,
    });
    const before = drawing('v1', [
      { id: 'keep', layerId: 'l0', geometry: { kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } },
      { id: 'move', layerId: 'l0', geometry: { kind: 'point', x: 0, y: 0 } },
    ]);
    const after = drawing('v2', [
      { id: 'keep', layerId: 'l0', geometry: { kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } },
      { id: 'move', layerId: 'l0', geometry: { kind: 'point', x: 10, y: 0 } },
      { id: 'new', layerId: 'l0', geometry: { kind: 'line', a: { x: 0, y: 5 }, b: { x: 10, y: 5 } } },
    ]);

    await openApp(page, 'crew');
    await page.getByRole('button', { name: 'File', exact: true }).click();
    await page.locator('.menu-panel').getByRole('button', { name: /Compare revisions/ }).click();
    await expect(page.getByRole('heading', { name: 'Compare drawing revisions' })).toBeVisible();

    const inputs = page.locator('.compare-modal input[type="file"]');
    await inputs.nth(0).setInputFiles({
      name: 'v1.stpdraw.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(before)),
    });
    const afterSide = page.locator('.compare-side').nth(1);
    await afterSide.getByLabel('Saved file (.stpdraw.json)').check();
    await inputs.nth(1).setInputFiles({
      name: 'v2.stpdraw.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(after)),
    });
    await page.locator('.compare-modal').getByRole('button', { name: 'Compare', exact: true }).click();

    const modal = page.locator('.compare-modal');
    await expect(modal.locator('.compare-summary')).toContainText('Added: 1');
    await expect(modal.locator('.compare-summary')).toContainText('Removed: 0');
    await expect(modal.locator('.compare-summary')).toContainText('Moved / modified: 1');
    await expect(modal.locator('.compare-summary')).toContainText('Unchanged: 1');
    await expect(modal).toContainText('distance 10.000');
  });

  test('places a markup pin with a photo, changes status and exports the report', async ({ page }) => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    await openApp(page, 'crew');
    await page.locator('.left-panel').getByRole('button', { name: 'Markup', exact: true }).click();
    await page.getByRole('button', { name: 'Place pin', exact: true }).click();
    await page.locator('canvas.viewport-canvas').click({ position: { x: 400, y: 300 } });

    const dialog = page.getByRole('dialog', { name: 'Markup pin editor' });
    await expect(dialog.getByRole('heading', { name: 'Place markup pin' })).toBeVisible();
    await dialog.getByLabel('Title').fill('Crack in slab');
    await dialog.getByLabel('Comment').fill('Check before pour');
    await dialog.getByLabel('Status').selectOption('in-progress');
    await dialog.getByLabel('Photo (optional)').setInputFiles({ name: 'crack.png', mimeType: 'image/png', buffer: png });
    await expect(dialog.getByAltText('Selected markup photo')).toBeVisible();
    await dialog.getByRole('button', { name: 'Add pin', exact: true }).click();

    const panel = page.locator('.left-panel');
    await expect(panel).toContainText('Crack in slab');
    await expect(panel).toContainText('Check before pour');
    await expect(panel.locator('.markup-summary')).toContainText('1 pin(s): 0 open, 1 in progress, 0 resolved');
    await panel.getByLabel('Status for pin 1').selectOption('resolved');
    await expect(panel.locator('.markup-summary')).toContainText('1 pin(s): 0 open, 0 in progress, 1 resolved');

    const downloadPromise = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Export report', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('markup-report.txt');
    const reportPath = await download.path();
    const report = await readFile(reportPath, 'utf8');
    expect(report).toContain('Pins: 1 (open: 0, in progress: 0, resolved: 1)');
    expect(report).toContain('[1] Resolved - Crack in slab');
    expect(report).toContain('Comment: Check before pour');
    expect(report).toContain('Photo: crack.png');
  });
});
