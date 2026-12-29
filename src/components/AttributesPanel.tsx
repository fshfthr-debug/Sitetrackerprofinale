import { useCallback, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { useIsManager } from '../auth';
import { downloadText, safeFileName } from '../actions';
import type { AttributeRecordKind } from '../engine/core/document';

const KINDS: { kind: AttributeRecordKind; label: string; fields: string[] }[] = [
  { kind: 'takeoff', label: 'Takeoff', fields: ['Item', 'Quantity', 'Unit', 'Location', 'Notes'] },
  { kind: 'socioeconomic', label: 'Socio-economic', fields: ['Household ID', 'Income', 'Occupation', 'Family size', 'Notes'] },
  { kind: 'incident', label: 'Road incident', fields: ['Date', 'Type', 'Severity', 'Description', 'Location'] },
];

export function AttributesPanel() {
  useEngineVersion();
  const isManager = useIsManager();
  const [kind, setKind] = useState<AttributeRecordKind>('takeoff');
  const [values, setValues] = useState<Record<string, string>>({});
  const records = engine.attributeRecords(kind);

  const submit = useCallback(() => {
    const data: Record<string, string> = {};
    for (const k of Object.keys(values)) data[k] = values[k] ?? '';
    engine.addAttributeRecord(kind, data);
    setValues({});
  }, [kind, values]);

  return (
    <div className="attributes-panel">
      <div className="attributes-tabs">
        {KINDS.map((k) => (
          <button key={k.kind} className={kind === k.kind ? 'active' : ''} onClick={() => setKind(k.kind)}>
            {k.label}
          </button>
        ))}
      </div>
      <div className="attributes-form">
        {KINDS.find((k) => k.kind === kind)!.fields.map((f) => (
          <label key={f}>
            {f}
            <input value={values[f] ?? ''} onChange={(e) => setValues({ ...values, [f]: e.target.value })} />
          </label>
        ))}
        <button onClick={submit}>Save record</button>
        <button onClick={() => {
          const res = engine.exportAttributeCsv(kind);
          if (!res.ok) return;
          downloadText(`${safeFileName(engine.doc.state.name)}-attributes.csv`, res.text, 'text/csv');
        }}>Export CSV</button>
      </div>
      <div className="attributes-list">
        <h4>Saved {kind} records ({records.length})</h4>
        {records.map((r) => (
          <div key={r.id} className="attr-row">
            <span>{Object.entries(r.data).map(([k, v]) => `${k}: ${v}`).join(' | ')}</span>
            {isManager && <button onClick={() => engine.removeAttributeRecord(r.id)}>Remove</button>}
          </div>
        ))}
      </div>
    </div>
  );
}
