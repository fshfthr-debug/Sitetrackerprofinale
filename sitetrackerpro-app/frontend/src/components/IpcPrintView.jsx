import React, { useMemo } from 'react';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';
import LogoMark from '../icons/logo-mark';
import './IpcPrintView.css';

const round2 = value => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

const money = value => Number(value || 0).toLocaleString('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

const qtyText = value => Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });

const percentText = value => `${Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 3 })}%`;

const formatDate = value => {
  if (!value) return '—';
  const dateOnly = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(dateOnly ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', ...(dateOnly ? { timeZone: 'UTC' } : {})
  });
};

const KIND_TITLE = {
  interim: 'INTERIM PAYMENT CERTIFICATE',
  final: 'FINAL PAYMENT CERTIFICATE',
  retention_release: 'RETENTION RELEASE CERTIFICATE'
};

// A deterministic identifier derived from the frozen certificate values, so the same
// certificate always prints the same verification ID and a changed value changes the ID.
const fnv1a = (text, seed) => {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0').toUpperCase();
};

const djb2 = text => {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0').toUpperCase();
};

export function certificateVerificationId(certificate) {
  if (!certificate) return '—';
  const canonical = [
    certificate.id,
    certificate.certificateNo,
    certificate.kind,
    certificate.periodStart,
    certificate.periodEnd,
    certificate.status,
    round2(certificate.grossAmount),
    round2(certificate.retentionAmount),
    round2(certificate.advanceRecovered),
    round2(certificate.vatAmount),
    round2(certificate.withholdingAmount),
    round2(certificate.netPayable),
    round2(certificate.cumulativeGross)
  ].join('|');
  return `IPC-${String(certificate.certificateNo).padStart(3, '0')}-${fnv1a(canonical, 0x811c9dc5)}-${djb2(canonical)}`;
}

const SIGNATURE_ROLES = [
  {
    key: 'contractor_engineer',
    title: 'Contractor Site Engineer',
    party: 'Contractor',
    direct: /contractor|site engineer|site eng/i,
    roles: ['worker', 'supervisor']
  },
  {
    key: 'consultant_qs',
    title: 'Consultant Quantity Surveyor',
    party: 'Consultant',
    direct: /quantity surveyor|\bqs\b|consultant/i,
    roles: ['consultant']
  },
  {
    key: 'resident_engineer',
    title: 'Resident Engineer',
    party: 'Client / Consultant',
    direct: /resident|\bre\b|supervis/i,
    roles: ['supervisor', 'consultant']
  },
  {
    key: 'client_rep',
    title: 'Client Representative',
    party: 'Client',
    direct: /client|employer|representative|owner/i,
    roles: ['owner']
  }
];

const signoffText = signoff => `${signoff.subjectName || ''} ${signoff.subjectRole || ''} ${signoff.note || ''}`;

// Only a certificate that has left draft can be signed, and only a Fayda row that is
// verified or recorded counts as a signature. A draft shows empty blocks on purpose.
function matchSignoffs(signoffs, certificate) {
  if (!certificate || certificate.status === 'draft') {
    return SIGNATURE_ROLES.map(role => ({ ...role, signoff: null }));
  }
  const pool = (signoffs || []).filter(row => row && (row.status === 'verified' || row.status === 'recorded'));
  const used = new Set();
  return SIGNATURE_ROLES.map(role => {
    let hit = pool.find(row => !used.has(row.id) && role.direct.test(signoffText(row)));
    if (!hit) {
      hit = pool.find(row => !used.has(row.id) &&
        role.roles.includes(String(row.subjectRole || '').toLowerCase()));
    }
    if (hit) used.add(hit.id);
    return { ...role, signoff: hit || null };
  });
}

const FAYDA_STATUS = {
  verified: 'Fayda ID Verified',
  recorded: 'Fayda Recorded (not machine-checked)',
  failed: 'Fayda Check Failed'
};

/**
 * The official Interim Payment Certificate packet.
 *
 * Mirrors BillPrintView: a paper sheet on a dark backdrop on screen, and only the sheet on
 * paper. Every colour is fixed (black on white), so the printed packet is the same in the
 * dark and the light app theme.
 */
export default function IpcPrintView({ open, onClose, project, terms, certificate, lines, faydaSignoffs }) {
  const rows = lines || [];

  const waterfall = useMemo(() => {
    if (!certificate) return [];
    const vatPercent = Number(certificate.vatPercent) || 0;
    const taxable = vatPercent > 0
      ? round2(certificate.vatAmount / (vatPercent / 100))
      : round2(certificate.grossAmount - certificate.retentionAmount);
    return [
      { key: 'gross', label: 'Gross Work Certified', value: certificate.grossAmount, strong: true },
      {
        key: 'retention',
        label: `Less: Retention Deduction (${percentText(certificate.retentionPercent)})`,
        value: -certificate.retentionAmount
      },
      {
        key: 'advance',
        label: `Less: Advance Payment Recovery (${percentText(certificate.advanceRecoveryPercent)})`,
        value: -certificate.advanceRecovered
      },
      { key: 'taxable', label: 'Net Taxable Amount (VAT base)', value: taxable, strong: true },
      {
        key: 'vat',
        label: `Add: ${percentText(certificate.vatPercent)} VAT`,
        value: certificate.vatAmount
      },
      {
        key: 'withholding',
        label: `Less: ${percentText(certificate.withholdingPercent)} Withholding Tax`,
        value: -certificate.withholdingAmount
      },
      ...(Number(certificate.otherDeductions) > 0 ? [{
        key: 'other',
        label: 'Less: Other Deductions',
        value: -certificate.otherDeductions
      }] : []),
      { key: 'net', label: 'NET AMOUNT PAYABLE (ETB)', value: certificate.netPayable, grand: true }
    ];
  }, [certificate]);

  const signatureRows = useMemo(() => matchSignoffs(faydaSignoffs, certificate), [faydaSignoffs, certificate]);
  const verifyId = useMemo(() => certificateVerificationId(certificate), [certificate]);

  if (!open) return null;

  const title = certificate ? (KIND_TITLE[certificate.kind] || 'INTERIM PAYMENT CERTIFICATE') : 'INTERIM PAYMENT CERTIFICATE';
  const contractor = project?.contractorName || project?.contractor || '—';
  const consultant = project?.consultantName || project?.consultant || '—';
  const client = project?.clientName || project?.client || project?.employer || '—';

  return (
    <div className="ipcp-overlay" role="dialog" aria-modal="true" aria-label={tr('Official IPC Certificate')}>
      <style>{'@page { size: A4 landscape; margin: 9mm; }'}</style>
      <div className="ipcp-toolbar">
        <div className="ipcp-toolbar-copy">
          <strong>{tr('Official IPC Certificate Packet')}</strong>
          <span className="helper">
            {tr('Print or save as PDF. The printed packet always uses black-on-white paper styling.')}
          </span>
        </div>
        <div className="ipcp-toolbar-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => window.print()}>
            <Icon name="print" size={12} /> {tr('Print or save as PDF')}
          </button>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            <Icon name="x" size={12} /> {tr('Close')}
          </button>
        </div>
      </div>

      <div className="ipcp-scroll">
        <div className="ipcp-sheet">
          {!certificate ? (
            <p className="ipcp-empty">{tr('Nothing to print yet.')}</p>
          ) : (
            <>
              <div className="ipcp-letterhead">
                <div className="ipcp-mark"><LogoMark /></div>
                <div className="ipcp-office">
                  <div className="ipcp-office-name">SiteTrackerPro Construction PLC</div>
                  <div>Bole Road · Addis Ababa, Ethiopia</div>
                  <div>Tel: +251 914 564 405 · Email: info@timonageospatialsurvey.com</div>
                  <div className="ipcp-fill"><span>Project:</span> {project?.name || '—'}</div>
                </div>
                <div className="ipcp-date">
                  <div><span>Issue date:</span> {formatDate(certificate.createdAt || new Date())}</div>
                  <div><span>Certificate:</span> IPC-{String(certificate.certificateNo).padStart(3, '0')}</div>
                </div>
              </div>

              <div className="ipcp-title">{title}</div>

              <div className="ipcp-parties">
                <div className="ipcp-party">
                  <div className="ipcp-party-label">Client / Employer</div>
                  <div className="ipcp-party-name">{client}</div>
                </div>
                <div className="ipcp-party">
                  <div className="ipcp-party-label">Consultant</div>
                  <div className="ipcp-party-name">{consultant}</div>
                </div>
                <div className="ipcp-party">
                  <div className="ipcp-party-label">Contractor</div>
                  <div className="ipcp-party-name">{contractor}</div>
                </div>
              </div>

              <table className="ipcp-meta">
                <tbody>
                  <tr>
                    <th>Certificate No.</th>
                    <td>{certificate.certificateNo}</td>
                    <th>Valuation Period</th>
                    <td>{formatDate(certificate.periodStart)} → {formatDate(certificate.periodEnd)}</td>
                  </tr>
                  <tr>
                    <th>Status</th>
                    <td>{String(certificate.status || '').toUpperCase()}</td>
                    <th>Contract Sum</th>
                    <td>{terms ? `${money(terms.contractSum)} ${terms.currency || 'ETB'}` : '—'}</td>
                  </tr>
                  <tr>
                    <th>Project Location</th>
                    <td>{project?.location || '—'}</td>
                    <th>Verification ID</th>
                    <td className="ipcp-verify">{verifyId}</td>
                  </tr>
                </tbody>
              </table>

              <div className="ipcp-section-title">ITEMIZED BOQ WORK DONE SUMMARY</div>
              <table className="ipcp-table">
                <thead>
                  <tr>
                    <th className="ipcp-col-item">Item</th>
                    <th>Description</th>
                    <th className="ipcp-col-unit">Unit</th>
                    <th className="ipcp-col-num">Previous Qty</th>
                    <th className="ipcp-col-num">Current Qty</th>
                    <th className="ipcp-col-num">Cumulative Qty</th>
                    <th className="ipcp-col-num">Unit Rate (ETB)</th>
                    <th className="ipcp-col-num">Total Value (ETB)</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="ipcp-center ipcp-muted">No measured work in this certificate.</td>
                    </tr>
                  ) : rows.map(line => (
                    <tr key={line.id || line.boqItemId || line.itemNo}>
                      <td>{line.itemNo}</td>
                      <td>{line.description}</td>
                      <td className="ipcp-center">{line.unit}</td>
                      <td className="ipcp-num">{qtyText(line.previousQty)}</td>
                      <td className="ipcp-num">{qtyText(line.periodQty)}</td>
                      <td className="ipcp-num">{qtyText(line.cumulativeQty)}</td>
                      <td className="ipcp-num">{money(line.rate)}</td>
                      <td className="ipcp-num">{money(line.amountThisPeriod)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="ipcp-total">
                    <td colSpan={7}>GROSS VALUE OF WORK CERTIFIED (THIS CERTIFICATE)</td>
                    <td className="ipcp-num">{money(certificate.grossAmount)}</td>
                  </tr>
                  <tr className="ipcp-subtotal">
                    <td colSpan={7}>Cumulative gross certified to date</td>
                    <td className="ipcp-num">{money(certificate.cumulativeGross)}</td>
                  </tr>
                </tfoot>
              </table>

              <div className="ipcp-two-col">
                <div>
                  <div className="ipcp-section-title">STATUTORY DEDUCTION WATERFALL</div>
                  <table className="ipcp-summary">
                    <tbody>
                      {waterfall.map(row => (
                        <tr
                          key={row.key}
                          className={row.grand ? 'ipcp-grand' : row.strong ? 'ipcp-total' : undefined}
                        >
                          <td>{row.label}</td>
                          <td className="ipcp-num">{money(row.value)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="ipcp-note">
                    All amounts are in Ethiopian Birr (ETB). VAT and withholding are applied to the
                    certificate value under the contract terms frozen onto this certificate.
                  </p>
                </div>

                <div>
                  <div className="ipcp-section-title">CERTIFICATION STATEMENT</div>
                  <div className="ipcp-statement">
                    <p>
                      The works described above have been measured, valued and certified in
                      accordance with the contract. This certificate records the net amount payable
                      to the Contractor after the statutory deductions shown.
                    </p>
                    <table className="ipcp-meta ipcp-meta-compact">
                      <tbody>
                        <tr>
                          <th>Gross certified</th>
                          <td>{money(certificate.grossAmount)}</td>
                        </tr>
                        <tr>
                          <th>Retention held</th>
                          <td>{money(certificate.retentionAmount)}</td>
                        </tr>
                        <tr>
                          <th>Advance recovered</th>
                          <td>{money(certificate.advanceRecovered)}</td>
                        </tr>
                        <tr className="ipcp-meta-strong">
                          <th>Net payable</th>
                          <td>{money(certificate.netPayable)} ETB</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              <div className="ipcp-section-title">SIGNATURES AND STAMPS</div>
              <div className="ipcp-signatures">
                {signatureRows.map(role => (
                  <div className="ipcp-sign" key={role.key}>
                    <div className="ipcp-sign-role">{role.title}</div>
                    <div className="ipcp-sign-party">{role.party}</div>
                    <div className="ipcp-sign-line">
                      <span>Signature</span>
                    </div>
                    <div className="ipcp-sign-name">
                      {role.signoff
                        ? role.signoff.subjectName
                        : certificate.status === 'draft'
                          ? 'Draft — not signed'
                          : 'Not signed'}
                    </div>
                    {role.signoff ? (
                      <div className="ipcp-fayda">
                        <div className="ipcp-fayda-status">
                          {FAYDA_STATUS[role.signoff.status] || role.signoff.status}
                        </div>
                        <div className="ipcp-fayda-detail">
                          Ref: {role.signoff.reference || '—'}
                          {role.signoff.idType ? ` · ${role.signoff.idType}` : ''}
                          {role.signoff.idEnding ? ` …${role.signoff.idEnding}` : ''}
                        </div>
                        <div className="ipcp-fayda-detail">
                          {role.signoff.verifiedAt
                            ? `Verified ${formatDate(role.signoff.verifiedAt)}`
                            : `Recorded ${formatDate(role.signoff.createdAt)}`}
                        </div>
                      </div>
                    ) : (
                      <div className="ipcp-fayda ipcp-fayda-empty">
                        <div className="ipcp-fayda-detail">Fayda ID: not signed</div>
                      </div>
                    )}
                    <div className="ipcp-stamp">Stamp</div>
                  </div>
                ))}
              </div>

              <div className="ipcp-footer">
                <span>Verification ID: {verifyId}</span>
                <span>{project?.name || ''} · {title}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
