import React, { useMemo } from 'react';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';
import LogoMark from '../icons/logo-mark';
import './BillPrintView.css';

const VAT_RATE = 0.15;

const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const money = value => Number(value || 0).toLocaleString('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

const qtyText = value => Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });

const today = () => new Date().toLocaleDateString('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric'
});

/**
 * The bill as the office prints it.
 *
 * The contract sum in the app already includes VAT, so the prices shown here have the 15 per cent
 * taken out: price = rate / 1.15, amount = quantity x price. The sub-totals add up to the work
 * before VAT, a rounding line closes any cent that the division leaves, and the tax inside the sum
 * is shown on its own line. The last line is the contract sum as it stands in the app, so the
 * printed bill and the project never disagree.
 */
export default function BillPrintView({ open, onClose, project, boq, items }) {
  const bill = useMemo(() => {
    if (!items || items.length === 0) return null;

    const groups = [];
    const bySection = new Map();
    items.forEach(item => {
      const name = (item.section || '').trim() || tr('Unsectioned');
      if (!bySection.has(name)) {
        const group = { name, lines: [] };
        bySection.set(name, group);
        groups.push(group);
      }
      bySection.get(name).lines.push(item);
    });

    let itemTotal = 0;
    const rendered = groups.map(group => {
      let subtotal = 0;
      const lines = group.lines.map(item => {
        const quantity = Number(item.contractQty) || 0;
        const price = round2((Number(item.rate) || 0) / (1 + VAT_RATE));
        const amount = round2(quantity * price);
        subtotal = round2(subtotal + amount);
        itemTotal = round2(itemTotal + amount);
        return { ...item, quantity, price, amount };
      });
      return { ...group, lines, subtotal };
    });

    const contractSum = round2(boq?.contractSum ?? itemTotal);
    const base = round2(contractSum / (1 + VAT_RATE));
    const vatInside = round2(contractSum - base);
    // A bill that carries no tax inside it falls back to VAT added on top, so the page is never
    // wrong for a project whose contract sum is stated without VAT.
    const vatOnTop = Math.abs(vatInside) < 0.01;
    const vat = vatOnTop ? round2(base * VAT_RATE) : vatInside;
    const grand = vatOnTop ? round2(base + vat) : contractSum;
    const rounding = round2(base - itemTotal);

    return { groups: rendered, base, vat, vatOnTop, grand, rounding, contractSum };
  }, [items, boq]);

  if (!open) return null;

  return (
    <div className="billp-overlay" role="dialog" aria-modal="true" aria-label={tr('Bill of Quantities')}>
      <style>{'@page { size: A4 landscape; margin: 10mm; }'}</style>
      <div className="billp-toolbar">
        <div className="billp-toolbar-copy">
          <strong>{tr('Bill of Quantities')}</strong>
          <span className="helper">
            {tr('The contract sum includes VAT, so the prices here have the tax taken out.')}
          </span>
        </div>
        <div className="billp-toolbar-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => window.print()}>
            <Icon name="print" size={12} /> {tr('Print or save as PDF')}
          </button>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            <Icon name="x" size={12} /> {tr('Close')}
          </button>
        </div>
      </div>

      <div className="billp-scroll">
        <div className="billp-sheet">
          {!bill ? (
            <p className="billp-empty">
              {tr('This project has no priced BOQ lines yet, so there is nothing to print.')}
            </p>
          ) : (
            <>
              <div className="billp-letterhead">
                <div className="billp-mark"><LogoMark /></div>
                <div className="billp-office">
                  <div className="billp-office-name">SiteTrackerPro Construction PLC</div>
                  <div>Bole Road · Addis Ababa, Ethiopia</div>
                  <div>Tel: +251 914 564 405 · Email: info@timonageospatialsurvey.com</div>
                  <div className="billp-fill">
                    <span>Project:</span> {project?.name || '—'}
                  </div>
                  <div className="billp-fill"><span>Client:</span></div>
                </div>
                <div className="billp-date">
                  <div><span>Date:</span> {today()}</div>
                </div>
              </div>

              <div className="billp-title">BILL OF QUANTITIES</div>

              <table className="billp-table">
                <thead>
                  <tr>
                    <th className="billp-col-item">Item</th>
                    <th>Description</th>
                    <th className="billp-col-unit">Unit</th>
                    <th className="billp-col-num">Quantity</th>
                    <th className="billp-col-num">Price</th>
                    <th className="billp-col-num">Amount</th>
                    <th className="billp-col-inc">Include</th>
                  </tr>
                </thead>
                <tbody>
                  {bill.groups.map((group, groupIndex) => (
                    <React.Fragment key={`${group.name}-${groupIndex}`}>
                      <tr className="billp-banner">
                        <td colSpan={7}>{`${groupIndex + 1}.   ${group.name}`}</td>
                      </tr>
                      {group.lines.map(line => (
                        <tr key={line.id}>
                          <td>{line.itemNo}</td>
                          <td>{line.description}</td>
                          <td className="billp-center">{line.unit}</td>
                          <td className="billp-num">{qtyText(line.quantity)}</td>
                          <td className="billp-num">{money(line.price)}</td>
                          <td className="billp-num">{money(line.amount)}</td>
                          <td className="billp-center">1</td>
                        </tr>
                      ))}
                      <tr className="billp-subtotal">
                        <td colSpan={5}>{tr('SUB TOTAL CARRIED TO SUMMARY')}</td>
                        <td className="billp-num">{money(group.subtotal)}</td>
                        <td />
                      </tr>
                    </React.Fragment>
                  ))}
                  {Math.abs(bill.rounding) >= 0.01 && (
                    <tr className="billp-subtotal">
                      <td colSpan={5}>{tr('ROUNDING ADJUSTMENT')}</td>
                      <td className="billp-num">{money(bill.rounding)}</td>
                      <td />
                    </tr>
                  )}
                </tbody>
              </table>

              <table className="billp-summary">
                <tbody>
                  <tr className="billp-banner">
                    <td colSpan={3}>SUMMARY</td>
                  </tr>
                  {bill.groups.map((group, groupIndex) => (
                    <tr key={`sum-${group.name}-${groupIndex}`}>
                      <td className="billp-sum-no">{groupIndex + 1}.</td>
                      <td>{group.name}</td>
                      <td className="billp-num">{money(group.subtotal)}</td>
                    </tr>
                  ))}
                  <tr className="billp-total">
                    <td />
                    <td>{tr('TOTAL BEFORE VAT')}</td>
                    <td className="billp-num">{money(bill.base)}</td>
                  </tr>
                  <tr className="billp-total">
                    <td />
                    <td>
                      {bill.vatOnTop
                        ? tr('VAT 15%')
                        : tr('VAT 15% (INCLUDED IN THE CONTRACT SUM)')}
                    </td>
                    <td className="billp-num">{money(bill.vat)}</td>
                  </tr>
                  <tr className="billp-grand">
                    <td />
                    <td>{tr('GRAND TOTAL INCLUDING VAT')}</td>
                    <td className="billp-num">{money(bill.grand)}</td>
                  </tr>
                </tbody>
              </table>

              <p className="billp-note">
                {bill.vatOnTop
                  ? tr('VAT is added on top of the prices on this page.')
                  : `${tr('The contract sum includes VAT of')} ${money(bill.vat)} ETB. ` +
                    `${tr('Every line is the quantity multiplied by the price, and each sub-total carries to the summary.')}`}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
