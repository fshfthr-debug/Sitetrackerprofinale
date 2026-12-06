'use strict';

/**
 * Ministry of Revenue (MoR) tax audit working papers.
 *
 * Why it exists: the Risk & fraud screen already decides whether a payment may be released,
 * and each saved check carries the invoice it judged (supplier, material, quantity, invoiced
 * price, market benchmark, excess claimed). Those are exactly the facts a tax auditor asks for,
 * so this module reads them back as an audit pack instead of asking anyone to retype them.
 *
 * It reads the existing tables only. There is no invoice register, no VAT/WHT columns and no
 * filing table in this product, so nothing here claims to be a filed return: every figure is
 * derived on read from fraud_detections and stated as a working paper.
 */

const VAT_RATE = 0.15;
const WHT_RATE = 0.02;

const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

function parseDetails(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    return {};
  }
}

function buildFindings(rows) {
  return rows.map((row, index) => {
    const details = parseDetails(row.details);
    const invoice = details.invoice && typeof details.invoice === 'object' ? details.invoice : null;
    const quantity = invoice ? Number(invoice.quantity) : NaN;
    const unitPrice = invoice ? Number(invoice.unitPrice) : NaN;
    const benchmarkPrice = invoice ? Number(invoice.benchmarkPrice) : NaN;

    const hasInvoice = invoice && Number.isFinite(quantity) && Number.isFinite(unitPrice);
    const invoicedValue = hasInvoice ? round2(quantity * unitPrice) : null;
    const benchmarkValue = invoice && Number.isFinite(quantity) && Number.isFinite(benchmarkPrice)
      ? round2(quantity * benchmarkPrice)
      : null;

    // The saved check already assessed the excess when it ran, including the payment-term
    // tolerance. That figure is authoritative; the invoice arithmetic is only the fallback for
    // checks saved before the field existed.
    const statedExposure = Number(details.excessClaimed);
    const exposure = Number.isFinite(statedExposure)
      ? round2(Math.max(0, statedExposure))
      : (invoicedValue !== null && benchmarkValue !== null ? round2(Math.max(0, invoicedValue - benchmarkValue)) : 0);

    const variancePct = Number.isFinite(Number(details.priceVariance))
      ? round2(Number(details.priceVariance) * 100)
      : (invoicedValue !== null && benchmarkValue ? round2(((invoicedValue - benchmarkValue) / benchmarkValue) * 100) : null);

    const held = String(row.recommendation || '').toUpperCase() === 'BLOCK_PAYMENT';

    return {
      id: row.id,
      reference: `MOR-${String(row.id).padStart(4, '0')}-${String(index + 1).padStart(2, '0')}`,
      checkedAt: row.created_at,
      supplier: invoice ? String(invoice.supplier || 'Unknown supplier') : null,
      material: invoice ? String(invoice.material || 'Unspecified material') : null,
      quantity: hasInvoice ? quantity : null,
      unit: invoice ? String(invoice.unit || '') : '',
      unitPrice: hasInvoice ? round2(unitPrice) : null,
      benchmarkPrice: Number.isFinite(benchmarkPrice) ? round2(benchmarkPrice) : null,
      invoicedValue,
      benchmarkValue,
      variancePct,
      exposure,
      vat: invoicedValue === null ? null : round2(invoicedValue * VAT_RATE),
      wht: invoicedValue === null ? null : round2(invoicedValue * WHT_RATE),
      riskScore: Number(row.fraud_score) || 0,
      decision: held ? 'HELD' : 'RELEASED',
      hasInvoice: Boolean(hasInvoice),
      note: hasInvoice
        ? (held
          ? 'Payment held. The invoice is outside the working papers until the supplier evidences the price.'
          : 'Released at the market benchmark. VAT and withholding shown are due on this value.')
        : 'This check has no invoice detail recorded, so no tax line can be derived from it.'
    };
  });
}

function buildChecklist({ checks, held, released, exposure, vatReleased, whtReleased, heldValue }) {
  return [
    {
      id: 'benchmark',
      label: 'Every payment compared with a market benchmark',
      status: checks > 0 ? 'ok' : 'review',
      value: `${checks} check${checks === 1 ? '' : 's'} recorded`,
      note: checks > 0
        ? 'Each figure below comes from a saved Risk & fraud check, not from a separate spreadsheet.'
        : 'No payment has been checked yet. Run one on Risk & fraud.'
    },
    {
      id: 'exposure',
      label: 'Overcharge exposure excluded from the taxable base',
      status: exposure > 0 ? 'review' : 'ok',
      value: `${exposure.toLocaleString('en-US')} ETB`,
      note: exposure > 0
        ? `${held} held payment${held === 1 ? '' : 's'} priced above the benchmark; that excess is not accepted as a cost.`
        : 'No invoice has been accepted above its benchmark.'
    },
    {
      id: 'vat',
      label: 'Output VAT at 15% on released invoices',
      status: 'computed',
      value: `${vatReleased.toLocaleString('en-US')} ETB`,
      note: 'Derived from the released invoice values read from the saved checks. This is a working figure, not a filed VAT return.'
    },
    {
      id: 'wht',
      label: 'Withholding at 2% on released invoices',
      status: 'computed',
      value: `${whtReleased.toLocaleString('en-US')} ETB`,
      note: 'The amount a withholding agent would retain on the released goods supply. Confirm the supplier category before remitting.'
    },
    {
      id: 'held',
      label: 'Held payments kept out of the declared figures',
      status: held > 0 ? 'review' : 'ok',
      value: `${heldValue.toLocaleString('en-US')} ETB`,
      note: held > 0
        ? `${held} invoice${held === 1 ? ' is' : 's are'} held; their VAT and withholding are deliberately not in the released totals.`
        : 'Nothing is on hold, so the released totals cover every recorded payment.'
    }
  ];
}

/**
 * Reads one project's payment checks and returns the audit pack the screen renders.
 */
async function buildTaxAudit({ db, projectId }) {
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) return null;

  const projectResult = await db.query(
    'SELECT id, name, budget, location, timeline FROM projects WHERE id = $1',
    [id]
  );
  const project = projectResult.rows[0];
  if (!project) return null;

  let progress = null;
  try {
    const progressResult = await db.query(
      'SELECT progress_percent, budget_spent, created_at FROM project_progress WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1',
      [id]
    );
    progress = progressResult.rows[0] || null;
  } catch (err) {
    if (err.code !== '42P01') throw err;
  }

  const fraudResult = await db.query(
    `SELECT id, fraud_score, recommendation, details, created_at
       FROM fraud_detections
      WHERE project_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 50`,
    [id]
  );

  const findings = buildFindings(fraudResult.rows);
  const released = findings.filter(finding => finding.decision === 'RELEASED' && finding.hasInvoice);
  const heldFindings = findings.filter(finding => finding.decision === 'HELD' && finding.hasInvoice);

  const sum = (list, key) => round2(list.reduce((total, item) => total + (Number(item[key]) || 0), 0));

  const releasedValue = sum(released, 'invoicedValue');
  const heldValue = sum(heldFindings, 'invoicedValue');
  const exposure = sum(findings, 'exposure');
  const vatReleased = round2(releasedValue * VAT_RATE);
  const whtReleased = round2(releasedValue * WHT_RATE);
  const vatHeld = round2(heldValue * VAT_RATE);
  const whtHeld = round2(heldValue * WHT_RATE);

  return {
    project,
    progress,
    currency: 'ETB',
    rates: { vat: VAT_RATE, wht: WHT_RATE },
    generatedAt: new Date().toISOString(),
    summary: {
      checks: findings.length,
      released: released.length,
      held: heldFindings.length,
      releasedValue,
      heldValue,
      exposure,
      vatReleased,
      whtReleased,
      vatHeld,
      whtHeld,
      taxAtRisk: round2(vatHeld + whtHeld),
      totalExposure: round2(exposure + vatHeld + whtHeld)
    },
    checklist: buildChecklist({
      checks: findings.length,
      held: heldFindings.length,
      released: released.length,
      exposure,
      vatReleased,
      whtReleased,
      heldValue
    }),
    findings
  };
}

// ==================== PEACHTREE (SAGE 50) JOURNAL ====================
// What an accountant does with the audit pack: post it. Peachtree/Sage 50 imports a general
// journal as CSV, so the pack is written out as balanced double-entry lines against a small
// chart of accounts instead of making somebody retype the screen.
//
// VAT is carried as recoverable input VAT and withholding as a payable, which is how a
// contractor records a supplier invoice in Ethiopia. The lines balance per invoice:
//   Dr Construction cost        V
//   Dr Input VAT (15%)          0.15V
//   Cr Supplier payable         V + 0.15V - 0.02V
//   Cr Withholding payable      0.02V
const PEACHTREE_ACCOUNTS = {
  cost: { code: '5100', name: 'Construction cost — materials & subcontracts' },
  inputVat: { code: '1410', name: 'Input VAT recoverable (15%)' },
  payable: { code: '2100', name: 'Accounts payable — suppliers' },
  wht: { code: '2200', name: 'Withholding tax payable (2%)' }
};

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function journalDate(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return new Date().toISOString().slice(0, 10);
  return date.toISOString().slice(0, 10);
}

/**
 * Builds the CSV a bookkeeper imports. Held invoices are left out on purpose: their cost is not
 * an accepted cost yet, so posting them would put a disputed figure into the ledger.
 */
function buildPeachtreeJournal(pack) {
  const released = (pack.findings || []).filter(finding => finding.decision === 'RELEASED' && finding.hasInvoice && finding.invoicedValue !== null);

  const rows = [];
  released.forEach(finding => {
    const value = round2(finding.invoicedValue);
    const vat = round2(value * VAT_RATE);
    const wht = round2(value * WHT_RATE);
    const payable = round2(value + vat - wht);
    const date = journalDate(finding.checkedAt);
    const who = [finding.supplier, finding.material].filter(Boolean).join(' — ') || 'Supplier invoice';
    const quantity = finding.quantity !== null && finding.quantity !== undefined
      ? ` (${Number(finding.quantity).toLocaleString('en-US')} ${finding.unit || ''})`.replace(/\s+\)/, ')')
      : '';

    const post = (account, description, debit, credit) => rows.push({
      date,
      reference: finding.reference,
      description: description + quantity,
      accountCode: account.code,
      accountName: account.name,
      debit: round2(debit),
      credit: round2(credit)
    });

    post(PEACHTREE_ACCOUNTS.cost, 'Invoice ' + who, value, 0);
    post(PEACHTREE_ACCOUNTS.inputVat, 'Input VAT 15% — ' + who, vat, 0);
    post(PEACHTREE_ACCOUNTS.payable, 'Amount payable — ' + who, 0, payable);
    post(PEACHTREE_ACCOUNTS.wht, 'Withholding 2% — ' + who, 0, wht);
  });

  const header = ['Date', 'Reference', 'Description', 'Account Code', 'Account Name', 'Debit', 'Credit'];
  const csv = [header]
    .concat(rows.map(row => [
      row.date,
      row.reference,
      row.description,
      row.accountCode,
      row.accountName,
      row.debit.toFixed(2),
      row.credit.toFixed(2)
    ]))
    .map(cells => cells.map(csvCell).join(','))
    .join('\r\n') + '\r\n';

  const totalDebit = round2(rows.reduce((sum, row) => sum + row.debit, 0));
  const totalCredit = round2(rows.reduce((sum, row) => sum + row.credit, 0));

  return {
    csv,
    lines: rows.length,
    invoices: released.length,
    withheldInvoices: (pack.findings || []).filter(finding => finding.decision === 'HELD' && finding.hasInvoice).length,
    totalDebit,
    totalCredit,
    balanced: Math.abs(totalDebit - totalCredit) < 0.01,
    accounts: Object.values(PEACHTREE_ACCOUNTS)
  };
}

module.exports = {
  buildTaxAudit,
  buildFindings,
  buildPeachtreeJournal,
  PEACHTREE_ACCOUNTS,
  VAT_RATE,
  WHT_RATE
};
