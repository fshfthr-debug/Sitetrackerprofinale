import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import axios from 'axios';
import BaselineTerrainButton from './BaselineTerrainButton';

jest.mock('axios', () => ({ post: jest.fn() }));

jest.mock('../ui/Icon', () => () => null);

jest.mock('../i18n/ui', () => ({ tr: value => value }));

describe('BaselineTerrainButton', () => {
  let container;
  let root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    axios.post.mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  test('shows the Addis Ababa extent error on screen for a project outside the baseline', async () => {
    const message = 'The project lies outside the Addis Ababa baseline extent (38.570°–38.970° E, 8.835°–9.113° N). Upload a GeoTIFF for this site instead.';
    axios.post.mockRejectedValueOnce({ response: { data: { error: message } } });
    const onLoaded = jest.fn();
    const authHeaders = { Authorization: 'Bearer test-token' };

    act(() => {
      root.render(
        <BaselineTerrainButton
          projectId="53"
          authHeaders={authHeaders}
          onLoaded={onLoaded}
        />
      );
    });

    const button = container.querySelector('#terrain-baseline');
    expect(button.textContent).toContain('Load Addis Ababa Baseline Terrain (30m)');

    await act(async () => {
      button.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(axios.post).toHaveBeenCalledWith('/api/terrain/53/baseline', {}, { headers: authHeaders });
    expect(onLoaded).not.toHaveBeenCalled();
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('Load Addis Ababa Baseline Terrain (30m)');

    const errorNote = container.querySelector('.section-note');
    expect(errorNote).not.toBeNull();
    expect(errorNote.textContent).toContain(message);
    expect(errorNote.getAttribute('hidden')).toBeNull();
    expect(errorNote.style.display).not.toBe('none');
  });
});
