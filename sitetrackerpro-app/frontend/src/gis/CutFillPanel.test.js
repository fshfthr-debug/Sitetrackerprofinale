import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import axios from 'axios';
import CutFillPanel from './CutFillPanel';

jest.mock('motion/react', () => {
  const ReactModule = require('react');
  const element = tag => ReactModule.forwardRef(({ children, initial, animate, exit, transition, ...props }, ref) =>
    ReactModule.createElement(tag, { ...props, ref }, children)
  );
  return { motion: { section: element('section'), div: element('div') } };
});

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: key => key })
}));

jest.mock('axios', () => ({ post: jest.fn(() => Promise.resolve({ data: null })) }));

jest.mock('../ui/Icon', () => () => null);

jest.mock('../i18n/ui', () => ({ tr: value => value }));

jest.mock('./GisHudRnd', () => ({ children }) => <div>{children}</div>);

const polygon = {
  type: 'Polygon',
  coordinates: [[
    [38.757, 8.98],
    [38.759, 8.98],
    [38.759, 8.982],
    [38.757, 8.982],
    [38.757, 8.98]
  ]]
};

const props = {
  token: 'test-token',
  projectId: '51',
  polygon,
  onClose: () => {},
  onDrawPolygon: () => {},
  onClearPolygon: () => {},
  boundsRef: { current: null }
};

const surveys = [
  { id: 44, status: 'processing', originalName: 'Still processing', crs: 'EPSG:4326' },
  { id: 45, status: 'ready', originalName: 'Addis Ababa baseline · 600 m', crs: 'EPSG:4326' },
  { id: 46, status: 'ready', originalName: 'Second ready DEM', crs: 'EPSG:4326' }
];

describe('CutFillPanel terrain auto-select', () => {
  let container;
  let root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {}
    });
    axios.post.mockReset();
    axios.post.mockResolvedValue({ data: null });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  test('selects the first ready terrain when the list arrives after the panel opens', async () => {
    act(() => {
      root.render(<CutFillPanel {...props} surveys={[]} />);
    });

    const select = () => container.querySelector('.cutfill-panel select');
    expect(select().disabled).toBe(true);
    expect(select().textContent).toContain('cutfill.noSurvey');

    act(() => {
      root.render(<CutFillPanel {...props} surveys={surveys} />);
    });

    expect(select().disabled).toBe(false);
    expect(select().textContent).toContain('Addis Ababa baseline');

    const elevation = container.querySelector('.cutfill-panel input[type="number"]');
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    act(() => {
      setValue.call(elevation, '2290');
      elevation.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      container.querySelector('.cutfill-panel button.float-run').click();
      await Promise.resolve();
    });

    expect(axios.post).toHaveBeenCalledTimes(1);
    const [url, body] = axios.post.mock.calls[0];
    expect(url).toBe('/api/projects/51/terrain/cut-fill');
    expect(body.surveyId).toBe(45);
    expect(body.targetElevation).toBe(2290);
    expect(container.querySelector('.cutfill-panel .float-error')).toBeNull();
  });
});
