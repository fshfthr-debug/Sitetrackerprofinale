import { useState } from 'react';
import { useEngineVersion } from '../engineInstance';
import { useUserRole } from '../auth';
import { engine } from '../engineInstance';
import { downloadText, safeFileName } from '../actions';
import { boqItemError, formatBoqQuantity, reconcileBoq } from '../engine/core/boq';
import { buildBoqPrintHtml, serializeBoqCsv, serializeBoqJson } from '../engine/core/boqExport';

export function BoqPanel() {
  useEngineVersion();
  const [pdfBlocked, setPdfBlocked] = useState(false);
  const isManager = useUserRole() === 'manager';
  if (!engine.hasActiveSession) return <div className="empty-note">No drawing open.</div>;
  const doc = engine.doc;
  const items = doc.state.boq;
  const stale = items.length > 0 && doc.isBoqStale();
  const reconciliation = items.length > 0 ? reconcileBoq(doc, items) : null;
  const warnings = reconciliation?.warnings ?? [];
  const invalidCount = items.filter((item) => boqItemError(item)).length;
  const exportsDisabled = items.length === 0 || invalidCount > 0;

  const exportCsv = () => {
    downloadText(`${safeFileName(doc.state.name)}-boq.csv`, serializeBoqCsv(items, warnings), 'text/csv');
  };

  const exportJson = () => {
    downloadText(`${safeFileName(doc.state.name)}-boq.json`, serializeBoqJson(items, doc.state.name, undefined, warnings), 'application/json');
  };

  const exportPdf = () => {
    const win = window.open('', '_blank');
    if (!win) {
      setPdfBlocked(true);
      return;
    }
    setPdfBlocked(false);
    win.document.write(buildBoqPrintHtml(items, doc.state.name, warnings));
    win.document.close();
    win.print();
  };

  return (
    <div className="layers-panel">
      <div className="layer-actions boq-actions">
        {isManager && (
        <button className="tb-btn primary" onClick={() => engine.generateBoq()}>
          Generate BOQ
        </button>
        )}
        <button className="tb-btn" disabled={exportsDisabled} onClick={exportCsv}>
          Export CSV
        </button>
        <button className="tb-btn" disabled={exportsDisabled} onClick={exportJson}>
          Export JSON
        </button>
        <button className="tb-btn" disabled={exportsDisabled} onClick={exportPdf}>
          Export PDF
        </button>
      </div>
      {stale && <div className="empty-note">BOQ may be out of date. Regenerate from current design.</div>}
      {warnings.length > 0 && (
        <div className="empty-note">
          {warnings.length} reconciliation warning(s): {warnings[0]}
          {warnings.length > 1 ? ` (+${warnings.length - 1} more; see exported report)` : ''}
        </div>
      )}
      {pdfBlocked && (
        <div className="empty-note">PDF preview was blocked. Allow pop-ups for this site, then click Export PDF again.</div>
      )}
      {invalidCount > 0 && (
        <div className="empty-note">
          BOQ has {invalidCount} invalid item(s). Regenerate the BOQ before export.
        </div>
      )}
      <div className="tree-scroll">
        {items.length === 0 ? (
          <div className="empty-note">No BOQ items. Generate from the current drawing.</div>
        ) : (
          <table className="boq-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Unit</th>
                <th>Quantity</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const error = boqItemError(item);
                return (
                  <tr
                    key={item.id}
                    title={item.description + (item.method ? ` · ${item.method}` : '') + (error ? ` · Invalid: ${error}` : '')}
                  >
                    <td>{item.code}</td>
                    <td>{item.unit}</td>
                    <td>{formatBoqQuantity(item)}</td>
                    <td>{item.source}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <div className="muted small">{items.length} item(s)</div>
    </div>
  );
}
