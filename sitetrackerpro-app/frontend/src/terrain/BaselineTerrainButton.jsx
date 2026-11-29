import React, { useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';

// One click on the city-wide Copernicus GLO-30 baseline. The server clips a 600 m window around
// the project and registers it as a normal DEM, so cut & fill, slope hazards and the twin pick it
// up without any other step. When the baseline object is not in the bucket the server answers 503
// with the key to upload, which is shown here rather than swallowed.
export default function BaselineTerrainButton({ projectId, authHeaders, onLoaded, disabled = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const API_URL = process.env.REACT_APP_API_URL || '';

  const loadBaseline = async () => {
    if (!projectId || busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await axios.post(`${API_URL}/api/terrain/${projectId}/baseline`, {}, { headers: authHeaders });
      if (onLoaded) await onLoaded(response.data.survey, response.data);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: 10 }}>
      <button
        id="terrain-baseline"
        type="button"
        className="btn btn-secondary"
        onClick={loadBaseline}
        disabled={disabled || busy || !projectId}
        title={tr('Clip a 600 m window of the stored Copernicus GLO-30 Addis Ababa DEM around this project.')}
      >
        <Icon name={busy ? 'refresh' : 'layers'} size={13} />
        {busy ? tr('Clipping Addis Ababa baseline…') : tr('Load Addis Ababa Baseline Terrain (30m)')}
      </button>
      <p className="helper" style={{ marginTop: 6 }}>
        {tr("A 600 m × 600 m window of the city-wide 30 m Copernicus DEM, clipped on the server and saved as this project's DEM. Context and slope screening only — not a survey.")}
      </p>
      {error && (
        <div className="section-note" style={{ marginTop: 8, color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}>
          <Icon name="alert" size={12} /> {error}
        </div>
      )}
    </div>
  );
}
