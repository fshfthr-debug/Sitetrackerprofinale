// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { engine } from '../src/engineInstance';
import { Ribbon } from '../src/components/Ribbon';
import { FileMenu } from '../src/components/FileMenu';
import { AttributesPanel } from '../src/components/AttributesPanel';
import { SurveyTerrainPanel } from '../src/components/SurveyTerrainPanel';
import type { ProjectAdapter, ProjectInfo } from '../src/engine/projects';

const auth = vi.hoisted(() => ({ role: 'crew' as 'crew' | 'manager' }));
vi.mock('../src/auth', () => ({
  useIsManager: () => auth.role === 'manager',
  useUserRole: () => auth.role,
  getUserRole: async () => auth.role,
}));

const project: ProjectInfo = { id: 'p1', name: 'Test project' };
const adapter: ProjectAdapter = {
  name: 'Test adapter',
  listProjects: async () => [project],
  listDrawings: async () => [],
  loadDrawing: async () => {
    throw new Error('not used');
  },
  saveDrawing: async () => ({ id: 'd1', name: 'Test', updatedAt: '' }),
};

function resetEngine() {
  engine.sessions = [];
  engine.activeSessionId = null;
  engine.selectedSurfaceId = null;
  engine.newDrawing('Test drawing', project.id);
}

function renderRibbon() {
  return render(
    createElement(Ribbon, {
      adapter,
      project,
      onOpenLayers: () => {},
      onOpenCrs: () => {},
      onOpenGeoref: () => {},
      onOpenTerrain: () => {},
      onOpenCivil: () => {},
    }),
  );
}

function renderFileMenu() {
  return render(createElement(FileMenu, { adapter, project, onOpenCrs: () => {}, onOpenGeoref: () => {} }));
}

beforeEach(() => {
  resetEngine();
  auth.role = 'crew';
});

afterEach(() => {
  cleanup();
});

describe('Role-based UI visibility', () => {
  it('hides manager-only Ribbon groups for crew but keeps shared groups on Survey and Tools tabs', () => {
    renderRibbon();

    fireEvent.click(screen.getByRole('button', { name: 'Survey' }));
    expect(screen.queryByText('Civil Design')).toBeNull();
    expect(screen.getByText('Survey & Terrain')).toBeTruthy();
    expect(screen.getByText('Survey Calculations')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    expect(screen.queryByText('Georeferencing')).toBeNull();
    expect(screen.getByText('Coordinate System')).toBeTruthy();
  });

  it('shows manager-only Ribbon groups for managers', () => {
    auth.role = 'manager';
    renderRibbon();

    fireEvent.click(screen.getByRole('button', { name: 'Survey' }));
    expect(screen.getByText('Civil Design')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    expect(screen.getByText('Georeferencing')).toBeTruthy();
  });

  it('hides manager-only FileMenu actions for crew but keeps shared actions', () => {
    renderFileMenu();
    fireEvent.click(screen.getByRole('button', { name: 'File' }));

    expect(screen.queryByRole('button', { name: /Import DXF/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Import GeoJSON/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Import GeoTIFF DEM/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Import LandXML/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Import KML/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Import Shapefile/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Import GeoPackage/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Export DXF/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Export SVG/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Export LandXML/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Georeferencing workspace/ })).toBeNull();

    expect(screen.getByRole('button', { name: /Import survey CSV/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Import field captures/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Export survey CSV/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Export attributes CSV/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sync field captures/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Save to project/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Download \.stpdraw\.json/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Drawing CRS/ })).toBeTruthy();
  });

  it('shows manager-only FileMenu actions for managers', () => {
    auth.role = 'manager';
    renderFileMenu();
    fireEvent.click(screen.getByRole('button', { name: 'File' }));

    expect(screen.getByRole('button', { name: /Import DXF/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Import KML/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Import Shapefile/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Import GeoPackage/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Export DXF/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Georeferencing workspace/ })).toBeTruthy();
  });

  it('hides Remove in AttributesPanel for crew but keeps record capture and export', () => {
    engine.addAttributeRecord('takeoff', { Item: 'Curb', Quantity: '5' });
    render(createElement(AttributesPanel));

    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save record' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeTruthy();
  });

  it('shows Remove in AttributesPanel for managers', () => {
    auth.role = 'manager';
    engine.addAttributeRecord('takeoff', { Item: 'Curb', Quantity: '5' });
    render(createElement(AttributesPanel));

    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  });

  it('hides the surface delete action for crew but keeps shared terrain actions', () => {
    const csv = 'Point,Easting,Northing,Elevation,Code\n1,0,0,10,G\n2,10,0,11,G\n3,0,10,12,G';
    expect(engine.importSurveyCsv(csv, 'survey.csv').ok).toBe(true);
    const created = engine.createSurfaceFromSurveyPoints('Surface 1');
    expect(created.ok).toBe(true);

    const { container } = render(createElement(SurveyTerrainPanel));
    expect(container.querySelector('button[title="Delete surface (undoable)"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Create TIN surface' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Rebuild TIN' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'TRAVERSE' })).toBeTruthy();
  });

  it('shows the surface delete action for managers', () => {
    auth.role = 'manager';
    const csv = 'Point,Easting,Northing,Elevation,Code\n1,0,0,10,G\n2,10,0,11,G\n3,0,10,12,G';
    expect(engine.importSurveyCsv(csv, 'survey.csv').ok).toBe(true);
    const created = engine.createSurfaceFromSurveyPoints('Surface 1');
    expect(created.ok).toBe(true);

    const { container } = render(createElement(SurveyTerrainPanel));
    expect(container.querySelector('button[title="Delete surface (undoable)"]')).toBeTruthy();
  });
});
