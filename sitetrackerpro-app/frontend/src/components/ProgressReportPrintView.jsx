import React from 'react';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';
import LogoMark from '../icons/logo-mark';
import './ProgressReportPrintView.css';

const num = value => {
  const parsed = typeSafeNumber(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
function typeSafeNumber(value) {
  return typeof value === 'number' ? value : parseFloat(value);
}
const money = value => num(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const quantity = value => num(value).toLocaleString('en-US', { maximumFractionDigits: 3 });
const pctText = value => (value === null || value === undefined ? '—' : `${num(value).toFixed(1)}%`);

const pad = value => String(value).padStart(2, '0');
const toDateOnly = value => {
  if (!value) return '';
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
const formatDate = value => {
  const dateOnly = toDateOnly(value);
  if (!dateOnly) return '—';
  const [year, month, day] = dateOnly.split('-').map(Number);
  return new Date(year, month - 1, day, 12).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};
const formatDateTime = value => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const STATUS_LABEL = {
  not_started: 'Not started',
  in_progress: 'In progress',
  completed: 'Completed',
  verified: 'Verified'
};
const statusLabel = value => STATUS_LABEL[String(value || 'not_started')] || String(value || 'not started').replace(/_/g, ' ');

function SectionTitle({ children }) {
  return <div className="prp-section-title">{children}</div>;
}

function Empty({ children }) {
  return <p className="prp-empty-line">{children}</p>;
}

/**
 * Formal black-on-white progress report submittal view.
 *
 * Follows the BillPrintView / IpcPrintView paper-sheet pattern: on screen it is a white sheet
 * over a dark backdrop, and on paper only the sheet is printed. Every colour is fixed, so the
 * report looks the same in the dark and light app theme.
 */
export default function ProgressReportPrintView({ open, onClose, report }) {
  if (!open) return null;
  const meta = report?.meta;
  const shortRange = meta ? (meta.from === meta.to ? formatDate(meta.from) : `${formatDate(meta.from)} – ${formatDate(meta.to)}`) : '';
  const periodDetail = meta && meta.periodText && meta.periodText !== shortRange ? ` (${shortRange})` : '';
  const executive = report?.executive;
  const quantities = report?.quantities;
  const resources = report?.resources;
  const field = report?.field;

  return (
    <div className="prp-overlay" role="dialog" aria-modal="true" aria-label={tr('Project Progress Report')}>
      <style>{'@page { size: A4 portrait; margin: 10mm; }'}</style>
      <div className="prp-toolbar">
        <div className="prp-toolbar-copy">
          <strong>{tr('Project Progress Report Submittal')}</strong>
          <span className="helper">
            {tr('Print or save as PDF. The printed report always uses black-on-white paper styling.')}
          </span>
        </div>
        <div className="prp-toolbar-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => window.print()} disabled={!report}>
            <Icon name="print" size={12} /> {tr('Print / Export Progress Report PDF')}
          </button>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            <Icon name="x" size={12} /> {tr('Close')}
          </button>
        </div>
      </div>

      <div className="prp-scroll">
        <div className="prp-sheet">
          {!report || !meta || !executive ? (
            <p className="prp-empty">{tr('Nothing to print yet. Choose a project and a valid reporting period.')}</p>
          ) : (
            <>
              <div className="prp-letterhead">
                <div className="prp-mark"><LogoMark /></div>
                <div className="prp-office">
                  <div className="prp-office-name">SiteTrackerPro Construction PLC</div>
                  <div>Bole Road · Addis Ababa, Ethiopia</div>
                  <div>Tel: +251 914 564 405 · Email: info@timonageospatialsurvey.com</div>
                  <div className="prp-fill"><span>Project:</span> {meta.projectName}</div>
                </div>
                <div className="prp-date">
                  <div><span>Report ref:</span> {meta.reportRef}</div>
                  <div><span>Generated:</span> {formatDateTime(meta.generatedAt)}</div>
                  <div><span>Currency:</span> {meta.currency}</div>
                </div>
              </div>

              <div className="prp-title">{meta.title.toUpperCase()}</div>

              <table className="prp-meta">
                <tbody>
                  <tr>
                    <th>{tr('Project')}</th>
                    <td>{meta.projectName}</td>
                    <th>{tr('Location')}</th>
                    <td>{meta.location}</td>
                  </tr>
                  <tr>
                    <th>{tr('Reporting period')}</th>
                    <td><strong>{meta.periodText}</strong>{periodDetail}</td>
                    <th>{tr('Report type')}</th>
                    <td>{meta.periodLabel}</td>
                  </tr>
                  <tr>
                    <th>{tr('Client / Employer')}</th>
                    <td>{meta.client}</td>
                    <th>{tr('Consultant')}</th>
                    <td>{meta.consultant}</td>
                  </tr>
                  <tr>
                    <th>{tr('Contractor')}</th>
                    <td>{meta.contractor}</td>
                    <th>{tr('Currency')}</th>
                    <td>Ethiopian Birr (ETB)</td>
                  </tr>
                </tbody>
              </table>

              <SectionTitle>{tr('1. Executive Progress Summary')}</SectionTitle>
              <table className="prp-summary">
                <tbody>
                  <tr>
                    <td>{tr('Physical progress')}</td>
                    <td className="prp-num prp-strong">{pctText(executive.physicalPct)}</td>
                    <td>{tr('Planned schedule progress to report date')}</td>
                    <td className="prp-num prp-strong">{pctText(executive.schedule.plannedPct)}</td>
                  </tr>
                  <tr>
                    <td>{tr('Schedule status')}</td>
                    <td className="prp-strong">{executive.schedule.status}</td>
                    <td>{tr('Actual schedule progress recorded')}</td>
                    <td className="prp-num prp-strong">{pctText(executive.schedule.actualPct)}</td>
                  </tr>
                  <tr>
                    <td>{tr('Programme activities complete')}</td>
                    <td>{executive.schedule.imported ? `${executive.schedule.completed} / ${executive.schedule.tasks}` : '—'}</td>
                    <td>{tr('Overdue activities')}</td>
                    <td className="prp-num">{executive.schedule.imported ? executive.schedule.overdue : '—'}</td>
                  </tr>
                  <tr>
                    <td>{tr('Budget')}</td>
                    <td className="prp-num prp-strong">{money(executive.budget)} ETB</td>
                    <td>{tr('Contract sum')}</td>
                    <td className="prp-num">{money(executive.contractSum)} ETB</td>
                  </tr>
                  <tr>
                    <td>{tr('Cumulative certified spend (approved/paid)')}</td>
                    <td className="prp-num prp-strong">{money(executive.certifiedToDate)} ETB</td>
                    <td>{tr('Certified spend against budget')}</td>
                    <td className="prp-num prp-strong">{pctText(executive.certifiedPct)}</td>
                  </tr>
                  <tr>
                    <td>{tr('Certified in selected period')}</td>
                    <td className="prp-num">{money(executive.certifiedInPeriod)} ETB</td>
                    <td>{tr('Remaining budget')}</td>
                    <td className="prp-num">{money(executive.remainingBudget)} ETB</td>
                  </tr>
                </tbody>
              </table>
              <p className="prp-note">
                {executive.progressEntry?.created_at
                  ? `Physical progress recorded ${formatDateTime(executive.progressEntry.created_at)}.`
                  : 'No physical progress record exists on or before the report end date.'}
                {' '}{executive.schedule.note}
              </p>

              <SectionTitle>{tr('2. Work Accomplished & Quantities')}</SectionTitle>
              <div className="prp-subtitle">{tr('2.1 BOQ Measurements Recorded in Period')}</div>
              {quantities.measurements.length === 0 ? (
                <Empty>{tr('No BOQ measurements were recorded in this period.')}</Empty>
              ) : (
                <table className="prp-table">
                  <thead>
                    <tr>
                      <th className="prp-col-item">{tr('Item')}</th>
                      <th>{tr('Description')}</th>
                      <th className="prp-col-unit">{tr('Unit')}</th>
                      <th className="prp-col-num">{tr('Quantity')}</th>
                      <th className="prp-col-num">{tr('Value ETB')}</th>
                      <th className="prp-col-period">{tr('Period')}</th>
                      <th>{tr('Note / IPC')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quantities.measurements.map(item => (
                      <tr key={item.id}>
                        <td>{item.itemNo}</td>
                        <td>{item.description}</td>
                        <td className="prp-center">{item.unit}</td>
                        <td className="prp-num">{quantity(item.qty)}</td>
                        <td className="prp-num">{money(item.amount)}</td>
                        <td>{formatDate(item.periodStart)} – {formatDate(item.periodEnd)}</td>
                        <td>{item.note || (item.certificateNo ? `IPC-${item.certificateNo}` : '—')}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={4}>{tr('Total measured value in period')}</td>
                      <td className="prp-num">{money(quantities.measuredValue)}</td>
                      <td colSpan={2}>{tr('ETB')}</td>
                    </tr>
                  </tfoot>
                </table>
              )}

              <div className="prp-subtitle">{tr('2.2 4D Digital Twin Progress')}</div>
              {quantities.twin.storeys.length === 0 ? (
                <Empty>{tr('No storeys are provisioned for the digital twin.')}</Empty>
              ) : (
                <>
                  <p className="prp-note prp-note-tight">
                    {quantities.twin.totals.completed} of {quantities.twin.totals.storeys} levels complete · average completion {pctText(quantities.twin.percent)} ·
                    measured value {money(quantities.twin.totals.measuredEtb)} ETB · {quantities.twin.totals.evidencePhotos} linked evidence items.
                  </p>
                  <table className="prp-table">
                    <thead>
                      <tr>
                        <th>{tr('Level')}</th>
                        <th>{tr('Status')}</th>
                        <th className="prp-col-num">{tr('Completion')}</th>
                        <th className="prp-col-num">{tr('Amount ETB')}</th>
                        <th className="prp-col-num">{tr('Cumulative ETB')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {quantities.twin.storeys.map(level => (
                        <tr key={level.storeyIndex}>
                          <td>{level.name}</td>
                          <td>{statusLabel(level.status)}</td>
                          <td className="prp-num">{pctText(level.completionPct)}</td>
                          <td className="prp-num">{money(level.amountEtb)}</td>
                          <td className="prp-num">{money(level.cumulativeEtb)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}

              <SectionTitle>{tr('3. Manpower, Machinery & Deliveries')}</SectionTitle>
              <div className="prp-subtitle">{tr('3.1 Manpower')}</div>
              {resources.workersByRole.length === 0 ? (
                <Empty>{tr('No workers are recorded for this project.')}</Empty>
              ) : (
                <table className="prp-table">
                  <thead>
                    <tr>
                      <th>{tr('Role')}</th>
                      <th className="prp-col-num">{tr('Active workers')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resources.workersByRole.map(row => (
                      <tr key={row.role}>
                        <td>{row.role}</td>
                        <td className="prp-num">{row.count}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>{tr('Total active workers (hired on or before report date)')}</td>
                      <td className="prp-num">{resources.activeWorkersCount}</td>
                    </tr>
                  </tfoot>
                </table>
              )}
              <p className="prp-note prp-note-tight">
                {resources.workersHiredCount} worker{resources.workersHiredCount === 1 ? '' : 's'} hired in this period · {resources.totalWorkersCount} worker records on the project.
              </p>

              <div className="prp-subtitle">{tr('3.2 Machinery Operating Hours & Fuel Logs')}</div>
              {resources.machineryLogs.length === 0 ? (
                <Empty>{tr('No machinery logs were recorded in this period.')}</Empty>
              ) : (
                <>
                  <p className="prp-note prp-note-tight">
                    {resources.machineryTotals.logs} logs · {quantity(resources.machineryTotals.hours)} operating hours ·
                    {` ${quantity(resources.machineryTotals.fuelLitres)} L fuel issued · fuel cost ${money(resources.machineryTotals.fuelCost)} ETB ·`}
                    {` plant cost ${money(resources.machineryTotals.totalCost)} ETB · ${resources.machineryTotals.trips} trips · ${resources.machineryTotals.verified} verified.`}
                  </p>
                  <table className="prp-table">
                    <thead>
                      <tr>
                        <th>{tr('Date')}</th>
                        <th>{tr('Machine')}</th>
                        <th>{tr('Operator')}</th>
                        <th className="prp-col-num">{tr('Hours')}</th>
                        <th className="prp-col-num">{tr('Fuel L')}</th>
                        <th className="prp-col-num">{tr('Fuel ETB')}</th>
                        <th className="prp-col-num">{tr('Total ETB')}</th>
                        <th className="prp-col-unit">{tr('Verified')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {resources.machineryLogs.map(log => (
                        <tr key={log.id}>
                          <td>{formatDate(log.work_date)}</td>
                          <td>{log.machine_code}{log.plate_or_serial ? ` · ${log.plate_or_serial}` : ''}</td>
                          <td>{log.operator_name || '—'}</td>
                          <td className="prp-num">{quantity(log.hours_worked)}</td>
                          <td className="prp-num">{quantity(log.fuel_litres_issued)}</td>
                          <td className="prp-num">{money(log.fuel_cost_etb)}</td>
                          <td className="prp-num">{money(log.total_cost_etb)}</td>
                          <td className="prp-center">{log.verified ? 'Yes' : 'No'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}

              <div className="prp-subtitle">{tr('3.3 Material Deliveries Received')}</div>
              {resources.deliveries.length === 0 ? (
                <Empty>{tr('No material deliveries were recorded in this period.')}</Empty>
              ) : (
                <>
                  <p className="prp-note prp-note-tight">
                    {resources.deliveries.length} deliveries recorded · {resources.receivedCount} marked received or delivered.
                  </p>
                  <table className="prp-table">
                    <thead>
                      <tr>
                        <th>{tr('Delivery date')}</th>
                        <th>{tr('Material')}</th>
                        <th className="prp-col-num">{tr('Quantity')}</th>
                        <th>{tr('Status')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {resources.deliveries.map(item => (
                        <tr key={item.id}>
                          <td>{formatDate(item.delivery_date || item.created_at)}</td>
                          <td>{item.material || '—'}</td>
                          <td className="prp-num">{quantity(item.quantity)}</td>
                          <td>{item.status || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}

              <SectionTitle>{tr('4. Field Evidence, Site Diary & Safety Log')}</SectionTitle>
              <div className="prp-subtitle">{tr('4.1 Geotagged Site Photos & Field Evidence')}</div>
              {field.evidence.length === 0 ? (
                <Empty>{tr('No field evidence was captured in this period.')}</Empty>
              ) : (
                <>
                  <p className="prp-note prp-note-tight">
                    {field.evidence.length} records · {field.geotaggedCount} geotagged · {field.shaVerifiedCount} with a 64-character SHA-256 verification ID.
                  </p>
                  <table className="prp-table">
                    <thead>
                      <tr>
                        <th>{tr('File / caption')}</th>
                        <th>{tr('Captured')}</th>
                        <th>{tr('GPS coordinates')}</th>
                        <th className="prp-col-hash">{tr('SHA-256 verification ID')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {field.evidence.map(item => (
                        <tr key={item.id}>
                          <td>
                            <strong>{item.caption || item.originalFilename || `Evidence #${item.id}`}</strong>
                            <div className="prp-small">
                              {item.entityType || 'evidence'}{item.mimeType ? ` · ${item.mimeType}` : ''}{item.uploadedByName ? ` · ${item.uploadedByName}` : ''}
                            </div>
                          </td>
                          <td>{formatDateTime(item.capturedAt || item.createdAt)}</td>
                          <td>
                            {item.gps && item.gps.lat !== null && item.gps.lat !== undefined
                              ? `${num(item.gps.lat).toFixed(6)}, ${num(item.gps.lng).toFixed(6)}`
                              : tr('Not geotagged')}
                          </td>
                          <td>
                            <span className="prp-hash">{item.sha256 || '—'}</span>
                            {String(item.sha256 || '').length === 64 ? <div className="prp-small">SHA-256 verified</div> : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}

              <div className="prp-subtitle">{tr('4.2 Site Diary Notes & Weather Observations')}</div>
              {field.diaryNotes.length === 0 ? (
                <Empty>{tr('No diary notes were recorded in this period.')}</Empty>
              ) : (
                <table className="prp-table">
                  <thead>
                    <tr>
                      <th className="prp-col-date">{tr('Date')}</th>
                      <th className="prp-col-item">{tr('Source')}</th>
                      <th>{tr('Diary note / weather observation')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {field.diaryNotes.map(note => (
                      <tr key={note.id}>
                        <td>{formatDateTime(note.date)}</td>
                        <td>{note.source}{note.weather ? ' · Weather' : ''}</td>
                        <td>{note.caption}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="prp-note prp-note-tight">
                Weather observations identified in this period: {field.weatherNotes.length}. There is no separate weather station record in the project data; weather notes come from site diary entries.
              </p>

              <div className="prp-subtitle">{tr('4.3 Safety Log')}</div>
              {field.safetyIncidents.length === 0 ? (
                <Empty>{tr('No safety incidents were recorded in this period.')}</Empty>
              ) : (
                <table className="prp-table">
                  <thead>
                    <tr>
                      <th className="prp-col-date">{tr('Date')}</th>
                      <th className="prp-col-unit">{tr('Severity')}</th>
                      <th>{tr('Description')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {field.safetyIncidents.map(incident => (
                      <tr key={incident.id}>
                        <td>{formatDate(incident.incident_date || incident.created_at)}</td>
                        <td>{incident.severity || '—'}</td>
                        <td>{incident.description || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {meta.issues && meta.issues.length > 0 && (
                <p className="prp-note">
                  Records that could not be read from the project database: {meta.issues.join(', ')}.
                </p>
              )}

              <div className="prp-signatures">
                <div className="prp-sign">
                  <div className="prp-sign-role">Prepared by — Contractor Site Engineer</div>
                  <div className="prp-sign-party">Contractor</div>
                  <div className="prp-sign-line"><span>Name and signature</span></div>
                  <div className="prp-sign-line"><span>Date</span></div>
                </div>
                <div className="prp-sign">
                  <div className="prp-sign-role">Checked by — Resident Engineer / Consultant</div>
                  <div className="prp-sign-party">Consultant</div>
                  <div className="prp-sign-line"><span>Name and signature</span></div>
                  <div className="prp-sign-line"><span>Date</span></div>
                </div>
                <div className="prp-sign">
                  <div className="prp-sign-role">Approved by — Client Representative</div>
                  <div className="prp-sign-party">Client / Employer</div>
                  <div className="prp-sign-line"><span>Name and signature</span></div>
                  <div className="prp-sign-line"><span>Date</span></div>
                </div>
              </div>

              <div className="prp-footer">
                <span>SiteTrackerPro · Project Progress Report · {meta.reportRef}</span>
                <span>{tr('Generated from stored project records')} · {formatDateTime(meta.generatedAt)}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
