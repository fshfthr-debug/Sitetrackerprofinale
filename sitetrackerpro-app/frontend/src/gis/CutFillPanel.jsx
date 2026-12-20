import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { tr } from '../i18n/ui';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import Icon from '../ui/Icon';
import GisHudRnd from './GisHudRnd';

const API_URL = process.env.REACT_APP_API_URL || '';

const formatVolume = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  if (Math.abs(number) >= 1e6) return `${(number / 1e6).toFixed(2)} M m³`;
  if (Math.abs(number) >= 1e3) return `${(number / 1e3).toFixed(1)} k m³`;
  return `${number.toFixed(0)} m³`;
};

const formatArea = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return number >= 10000 ? `${(number / 10000).toFixed(2)} ha` : `${number.toFixed(0)} m²`;
};

function downloadCsv(result) {
  const rows = [
    ['metric', 'value', 'unit'],
    ['cut_volume', result.cutVolumeM3, 'm3'],
    ['fill_volume', result.fillVolumeM3, 'm3'],
    ['net_balance', result.netVolumeM3, 'm3'],
    ['surface_area', result.surfaceAreaM2, 'm2'],
    ['min_elevation', result.minElevation, 'm'],
    ['max_elevation', result.maxElevation, 'm'],
    ['mean_elevation', result.meanElevation, 'm'],
    ['design_mode', result.designMode, ''],
    ['target_elevation', result.targetElevation ?? '', 'm'],
    ['baseline_survey_id', result.baselineSurveyId ?? '', ''],
    ['crs', result.crs, ''],
    ['cell_count', result.cellCount, 'cells'],
    ['cell_size_x', result.cellSizeMetres?.x, 'm'],
    ['cell_size_y', result.cellSizeMetres?.y, 'm']
  ];
  const csv = rows.map(row => row.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `cut-fill-survey-${result.surveyId}.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export default function CutFillPanel({ token, projectId, surveys = [], polygon, onClose, onDrawPolygon, onClearPolygon, boundsRef }) {
  const { t } = useTranslation();
  const ready = useMemo(() => surveys.filter(survey => survey.status === 'ready'), [surveys]);
  const [surveyId, setSurveyId] = useState(() => (ready[0] ? String(ready[0].id) : ''));
  const [designMode, setDesignMode] = useState('elevation');
  const [targetElevation, setTargetElevation] = useState('');
  const [baselineId, setBaselineId] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  // On a phone the panel is a bottom sheet, so it slides up from the bottom edge.
  const [isPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);

  // The panel can open before the terrain list finishes loading; pick the first ready
  // survey as soon as one arrives, and recover if the selected survey disappears.
  useEffect(() => {
    if (ready.length === 0) return;
    if (ready.some(item => String(item.id) === String(surveyId))) return;
    setSurveyId(String(ready[0].id));
  }, [ready, surveyId]);

  const survey = ready.find(item => String(item.id) === String(surveyId)) || null;
  const cut = Number(result?.cutVolumeM3) || 0;
  const fill = Number(result?.fillVolumeM3) || 0;
  const total = cut + fill;
  const cutPct = total > 0 ? Math.max(2, (cut / total) * 100) : 50;
  const net = Number(result?.netVolumeM3) || 0;

  const compute = async () => {
    setError('');
    if (!projectId) { setError(t('cutfill.chooseProject')); return; }
    if (!polygon) { setError(t('cutfill.drawFirst')); return; }
    if (!surveyId) { setError(t('cutfill.chooseTerrain')); return; }
    if (designMode === 'elevation' && targetElevation === '') {
      setError(t('cutfill.enterElevation'));
      return;
    }
    if (designMode === 'baseline' && !baselineId) {
      setError(t('cutfill.chooseComparison'));
      return;
    }

    setBusy(true);
    try {
      const response = await axios.post(`${API_URL}/api/projects/${projectId}/terrain/cut-fill`, {
        surveyId: Number(surveyId),
        polygon,
        crs: 'EPSG:4326',
        ...(designMode === 'elevation'
          ? { targetElevation: Number(targetElevation) }
          : { baselineSurveyId: Number(baselineId) })
      }, { headers: { Authorization: `Bearer ${token}` } });
      setResult(response.data);
    } catch (err) {
      setError(err.response?.data?.error || t('cutfill.failed'));
      setResult(null);
    } finally {
      setBusy(false);
    }
  };

  // Default rectangle on Terrain & Survey: x 64, y 56 keeps the bottom-left
  // Layers handle and the bottom view bar (Fit, Save view, Print, Ethiopia) clear.
  const defaultRect = ({ width: parentWidth, height: parentHeight }) => {
    // Leave the bottom-left Layers handle and the bottom view bar uncovered at every width.
    const bottomReserve = parentWidth >= 1024 ? 160 : 88;
    return {
      x: 64,
      y: 56,
      width: 344,
      height: Math.min(560, Math.max(180, parentHeight - 56 - bottomReserve))
    };
  };

  return (
    <GisHudRnd
      id="cutfill"
      boundsRef={boundsRef}
      defaults={defaultRect}
      minWidth={280}
      minHeight={180}
      heightOverride={collapsed ? 54 : null}
      zIndex={31}
      className="cutfill-rnd"
    >
    <motion.section
      className={`gis-float cutfill-panel${collapsed ? ' is-collapsed' : ''}`}
      aria-label={t('cutfill.title')}
      initial={{ y: isPhone ? '100%' : 16, opacity: isPhone ? 0.6 : 0 }}
      animate={{ y: 0, opacity: 1 }}
      exit={{ y: isPhone ? '100%' : 16, opacity: isPhone ? 0.6 : 0 }}
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
    >
      <header className="float-head dockable-grip" title={tr('Drag to move')}>
        <div>
          <strong>{t('cutfill.title')}</strong>
          <small>{t('cutfill.subtitle')}</small>
        </div>
        <div className="float-head-actions">
          <button
            type="button"
            className="icon-btn float-collapse"
            onClick={() => setCollapsed(value => !value)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? tr('Expand') : tr('Collapse')}
            title={collapsed ? tr('Expand') : tr('Collapse')}
          >
            <Icon name="chevronDown" size={14} />
          </button>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('cutfill.title')}><Icon name="x" size={14} /></button>
        </div>
      </header>

      <motion.div
        className="float-body-wrap"
        initial={false}
        animate={{ height: collapsed ? 0 : 'auto', opacity: collapsed ? 0 : 1 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        style={{ overflow: 'hidden' }}
      >
      <div className="float-body">
        <div className={`poly-state${polygon ? ' ready' : ''}`}>
          <Icon name={polygon ? 'checkCircle' : 'pen'} size={14} />
          <span>{polygon ? t('cutfill.polygonReady', { vertices: polygon.coordinates?.[0]?.length ? polygon.coordinates[0].length - 1 : 0 }) : t('cutfill.noPolygon')}</span>
          <button type="button" className="link-btn" onClick={onDrawPolygon}>
            {polygon ? t('cutfill.redraw') : t('cutfill.draw')}
          </button>
          {polygon && <button type="button" className="link-btn" onClick={() => { onClearPolygon(); setResult(null); }}>{t('cutfill.clear')}</button>}
        </div>

        <label className="float-field">
          <span>{t('cutfill.surveyDem')}</span>
          <select value={surveyId} onChange={event => setSurveyId(event.target.value)} disabled={ready.length === 0}>
            {ready.length === 0 && <option value="">{t('cutfill.noSurvey')}</option>}
            {ready.map(item => (
              <option key={item.id} value={item.id}>
                {item.originalName} · {item.crs}
              </option>
            ))}
          </select>
        </label>

        <div className="float-seg" role="group" aria-label={t('cutfill.design')}>
          <button type="button" className={designMode === 'elevation' ? 'active' : ''} onClick={() => setDesignMode('elevation')}>{t('cutfill.targetElevation')}</button>
          <button type="button" className={designMode === 'baseline' ? 'active' : ''} onClick={() => setDesignMode('baseline')}>{t('cutfill.baselineDem')}</button>
        </div>

        {designMode === 'elevation' ? (
          <label className="float-field">
            <span>{t('cutfill.designElevation')}</span>
            <input
              type="number"
              step="0.01"
              value={targetElevation}
              onChange={event => setTargetElevation(event.target.value)}
              placeholder={survey?.statistics?.mean ? survey.statistics.mean.toFixed(2) : 'e.g. 2350.5'}
            />
          </label>
        ) : (
          <label className="float-field">
            <span>{t('cutfill.comparisonSurvey')}</span>
            <select value={baselineId} onChange={event => setBaselineId(event.target.value)}>
              <option value="">{t('cutfill.chooseSurvey')}</option>
              {ready.filter(item => String(item.id) !== String(surveyId)).map(item => (
                <option key={item.id} value={item.id}>{item.originalName}</option>
              ))}
            </select>
          </label>
        )}

        {error && <div className="float-error" role="alert">{error}</div>}

        <button type="button" className="btn btn-primary btn-sm float-run" onClick={compute} disabled={busy}>
          {busy ? t('cutfill.computing') : t('cutfill.compute')}
        </button>

        {result && (
          <div className="cutfill-result">
            <div className="balance-bar" title={tr("Cut = red, fill = blue")}>
              <span className="balance-cut" style={{ width: `${cutPct}%` }} />
              <span className="balance-fill" style={{ width: `${100 - cutPct}%` }} />
            </div>
            <div className="balance-legend">
              <span className="cut"><i />{t('cutfill.cut')} {formatVolume(cut)}</span>
              <span className="fill"><i />{t('cutfill.fill')} {formatVolume(fill)}</span>
            </div>

            <div className={`net-row ${net >= 0 ? 'spoil' : 'borrow'}`}>
              <span>{t('cutfill.netBalance')}</span>
              <strong>{formatVolume(Math.abs(net))} {net >= 0 ? t('cutfill.surplus') : t('cutfill.deficit')}</strong>
            </div>

            <dl className="cutfill-stats">
              <div><dt>{t('cutfill.surface')}</dt><dd>{formatArea(result.surfaceAreaM2)}</dd></div>
              <div><dt>{t('cutfill.cells')}</dt><dd>{result.cellCount.toLocaleString()}</dd></div>
              <div><dt>{t('cutfill.minElev')}</dt><dd>{result.minElevation} m</dd></div>
              <div><dt>{t('cutfill.maxElev')}</dt><dd>{result.maxElevation} m</dd></div>
              <div><dt>{t('cutfill.meanElev')}</dt><dd>{result.meanElevation} m</dd></div>
              <div><dt>{t('cutfill.design')}</dt><dd>{result.designMode === 'baseline' ? `baseline #${result.baselineSurveyId}` : `${result.targetElevation} m`}</dd></div>
            </dl>

            <p className="float-note">{result.resolution}. {result.note}</p>

            <button type="button" className="btn btn-sm" onClick={() => downloadCsv(result)}>
              <Icon name="download" size={13} /> {t('cutfill.export')}
            </button>
          </div>
        )}
      </div>
      </motion.div>
    </motion.section>
    </GisHudRnd>
  );
}
