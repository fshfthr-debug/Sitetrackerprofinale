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

jest.mock('axios', () => ({
  post: jest.fn(() => Promise.resolve({ data: null })),
  get: jest.fn(() => Promise.resolve({ data: { items: [] } }))
}));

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

const smallPolygon = {
  type: 'Polygon',
  coordinates: [[
    [38.7577, 8.9803],
    [38.7579, 8.9803],
    [38.7579, 8.9805],
    [38.7577, 8.9805],
    [38.7577, 8.9803]
  ]]
};

const validResult = {
  surveyId: 45,
  cutVolumeM3: 125304.17,
  fillVolumeM3: 41696.31,
  netVolumeM3: 83607.86,
  surfaceAreaM2: 52519.31,
  cellCount: 57,
  minElevation: 2270,
  maxElevation: 2310,
  meanElevation: 2290,
  designMode: 'elevation',
  targetElevation: 2290,
  resolution: '7 × 5 DEM cells at native resolution',
  note: 'Test result.'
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
    axios.get.mockReset();
    axios.get.mockResolvedValue({ data: { items: [] } });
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

  test('shows the small-polygon error and no volume values when the DEM rejects the polygon', async () => {
    axios.post.mockResolvedValueOnce({ data: validResult });
    act(() => {
      root.render(<CutFillPanel {...props} surveys={surveys} />);
    });

    const setElevation = value => {
      const elevation = container.querySelector('.cutfill-panel input[type="number"]');
      const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      act(() => {
        setValue.call(elevation, value);
        elevation.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    const compute = async () => {
      await act(async () => {
        container.querySelector('.cutfill-panel button.float-run').click();
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    setElevation('2290');
    await compute();
    expect(container.querySelector('.cutfill-panel .cutfill-result')).not.toBeNull();
    expect(container.querySelector('.cutfill-panel').textContent).toContain('125.3 k m³');

    const errorMessage = 'The polygon covers less than one DEM cell; it is too small to measure.';
    axios.post.mockRejectedValueOnce({ response: { data: { error: errorMessage } } });
    act(() => {
      root.render(<CutFillPanel {...props} polygon={smallPolygon} surveys={surveys} />);
    });
    await compute();

    expect(axios.post).toHaveBeenCalledTimes(2);
    expect(axios.post.mock.calls[1][1].polygon).toEqual(smallPolygon);
    expect(container.querySelector('.cutfill-panel .float-error').textContent).toBe(errorMessage);
    expect(container.querySelector('.cutfill-panel .cutfill-result')).toBeNull();
    expect(container.querySelector('.cutfill-panel').textContent).not.toContain('125.3 k m³');
    expect(container.querySelector('.cutfill-panel').textContent).not.toContain('41.7 k m³');
  });

  test('saves the computed calculation and shows the saved record badge', async () => {
    axios.post.mockResolvedValueOnce({ data: validResult });
    act(() => {
      root.render(<CutFillPanel {...props} surveys={surveys} />);
    });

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

    axios.post.mockResolvedValueOnce({ data: { id: 77, versionNo: 1, lineageId: 'lineage-1' } });
    const buttons = container.querySelectorAll('.cutfill-save-row button');
    expect(buttons.length).toBe(2);
    await act(async () => {
      buttons[0].click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(axios.post).toHaveBeenCalledTimes(2);
    const [url, body] = axios.post.mock.calls[1];
    expect(url).toBe('/api/projects/51/earthwork-calculations');
    expect(body.surveyId).toBe(45);
    expect(body.targetElevation).toBe(2290);
    expect(body.polygon).toEqual(polygon);
    expect(container.querySelector('.cutfill-saved').textContent).toContain('cutfill.savedBadge');
    expect(axios.get).toHaveBeenCalled();
  });

  test('shows the server error when saving a calculation fails', async () => {
    axios.post.mockResolvedValueOnce({ data: validResult });
    act(() => {
      root.render(<CutFillPanel {...props} surveys={surveys} />);
    });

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

    axios.post.mockRejectedValueOnce({ response: { data: { error: 'The polygon covers less than one DEM cell; it is too small to measure.' } } });
    await act(async () => {
      container.querySelectorAll('.cutfill-save-row button')[0].click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('.cutfill-panel .float-error').textContent)
      .toBe('The polygon covers less than one DEM cell; it is too small to measure.');
    expect(container.querySelector('.cutfill-saved')).toBeNull();
  });

  test('lists saved calculations when the toggle is opened', async () => {
    axios.get.mockResolvedValueOnce({
      data: {
        items: [
          { id: 77, versionNo: 1, isCurrent: true, surveyName: 'Addis Ababa baseline · 600 m', cutVolumeM3: 125304.17, fillVolumeM3: 41696.31, status: 'linked' }
        ]
      }
    });
    act(() => {
      root.render(<CutFillPanel {...props} surveys={surveys} />);
    });

    await act(async () => {
      container.querySelector('.cutfill-saved-list .link-btn').click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(axios.get).toHaveBeenCalledWith(
      '/api/projects/51/earthwork-calculations?limit=25',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-token' }) })
    );
    const list = container.querySelector('.cutfill-saved-items').textContent;
    expect(list).toContain('#77');
    expect(list).toContain('Addis Ababa baseline');
    expect(list).toContain('cutfill.linked');
  });
});
