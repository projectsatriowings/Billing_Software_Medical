import React, { useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { hasGst, missingTargets, productRows, TARGETS, type ColumnTarget, type FixedValues, type Layout, type StockTable } from '../../../../shared/supplierFile.ts';

interface Props {
  table: StockTable;
  fileName: string;
  layout: Layout;
  fixed: FixedValues;
  error: string | null;
  onCancel: () => void;
  onContinue: (layout: Layout, fixed: FixedValues) => void;
}

/** Shown when a file has columns that are missing or not clear: which column of the file is which field. */
export const ColumnCheck: React.FC<Props> = ({ table, fileName, layout: initial, fixed: initialFixed, error, onCancel, onContinue }) => {
  const [layout, setLayout] = useState<Layout>(initial);
  const [fixed, setFixed] = useState<FixedValues>(initialFixed);
  const [checked, setChecked] = useState<Set<ColumnTarget>>(new Set());
  const [all, setAll] = useState(false);

  const { rows, skipped } = useMemo(() => productRows(table, layout), [table, layout]);
  const examples = useMemo(() => table.headers.map((_, i) => [...new Set(rows.map((r) => r[i] ?? '').filter(Boolean))].slice(0, 3).join(', ')), [table, rows]);
  const missing = missingTargets(layout, fixed);
  // Fields that were found or need an answer; the rest only on request. Fixed when the screen opens, so rows do not jump.
  const main = useMemo(() => new Set(TARGETS.filter((t) => t.needed || initial[t.target] !== undefined || initialFixed[t.target]).map((t) => t.target)), [initial, initialFixed]);
  const asked = useMemo(() => new Set<ColumnTarget>([...missingTargets(initial, initialFixed), ...(Object.keys(table.unsure) as ColumnTarget[]).filter((t) => initial[t] === table.layout[t])]), [table, initial, initialFixed]);
  const visible = TARGETS.filter((t) => all || main.has(t.target) || asked.has(t.target));
  const shown = [...visible.filter((t) => asked.has(t.target)), ...visible.filter((t) => !asked.has(t.target))];
  const used = new Set(Object.values(layout));
  const unused = table.headers.filter((_, i) => !used.has(i) && examples[i]);

  const choose = (target: ColumnTarget, value: string) => {
    setChecked((s) => new Set(s).add(target));
    setLayout((l) => {
      const next = { ...l };
      delete next[target];
      if (value !== '') {
        // One column is one field.
        for (const t of Object.keys(next) as ColumnTarget[]) if (next[t] === Number(value)) delete next[t];
        next[target] = Number(value);
      }
      return next;
    });
  };

  return (
    <>
      <div className="ps-head bs-head">
        <div>
          <h2 className="ps-title">Check the columns</h2>
          <p className="ps-subtitle">{fileName}: tell us once which column is which. The next file in this style is read automatically.</p>
        </div>
        <div className="ps-head-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={layout.productName === undefined || rows.length === 0} onClick={() => onContinue(layout, fixed)}>Continue <ChevronRight size={16} aria-hidden="true" /></button>
        </div>
      </div>
      {asked.size > 0 && <p className="bs-notice">{asked.size === 1 ? '1 field needs' : `${asked.size} fields need`} a look. {asked.size === 1 ? 'It is' : 'They are'} at the top.</p>}
      {error && <p className="ps-error" role="alert">{error}</p>}
      <div className="bs-scroll">
        <table className="data-table bs-table bs-columns">
          <thead><tr><th>FIELD</th><th>COLUMN IN YOUR FILE</th><th>VALUES IN THE FILE</th></tr></thead>
          <tbody>
            {shown.map((t) => {
              const column = layout[t.target];
              const unsure = column !== undefined && column === table.layout[t.target] && !checked.has(t.target) ? table.unsure[t.target] : undefined;
              const isMissing = missing.includes(t.target);
              return (
                <tr key={t.target} className={unsure || isMissing ? 'bs-open' : ''}>
                  <td><label htmlFor={`bs-col-${t.target}`}>{t.label}{t.needed && <b>*</b>}</label></td>
                  <td>
                    <select id={`bs-col-${t.target}`} className="form-input" value={column ?? ''} onChange={(e) => choose(t.target, e.target.value)}>
                      <option value="">Not in the file</option>
                      {table.headers.map((h, i) => (examples[i] || i === column ? <option key={i} value={i}>{h}</option> : null))}
                    </select>
                  </td>
                  <td>
                    {column !== undefined ? (
                      <>
                        {examples[column] || 'Empty'}
                        {unsure && <small className="bs-unsure">Please check. {unsure}{unsure.endsWith('?') ? '' : '.'} <button type="button" className="ps-link" onClick={() => setChecked((s) => new Set(s).add(t.target))}>It is correct</button></small>}
                        {!unsure && (t.target === 'purchaseDiscount' || t.target === 'freeQty') && <small>{t.hint}</small>}
                      </>
                    ) : t.target === 'gstRate' && hasGst(layout) ? <small>Worked out from CGST, SGST or IGST</small> : (
                      <span className="bs-same">
                        {t.fixed && <input className="form-input" aria-label={`${t.label}, same for all products`} placeholder="Same for all products" maxLength={50} value={fixed[t.target] ?? ''} onChange={(e) => setFixed((f) => ({ ...f, [t.target]: e.target.value }))} />}
                        <small>{t.hint ?? (t.needed ? 'You can fill it in Step 2' : '')}</small>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!all && shown.length < TARGETS.length && <button type="button" className="ps-link bs-more-columns" onClick={() => setAll(true)}>Show {TARGETS.length - shown.length} more fields</button>}
      </div>
      <div className="bs-foot">
        <span>
          {rows.length} products
          {skipped.length > 0 && <span title={skipped.join('\n')}> · {skipped.length} other {skipped.length === 1 ? 'line' : 'lines'} skipped ({skipped[0].slice(0, 30)}{skipped.length > 1 || skipped[0].length > 30 ? '…' : ''})</span>}
        </span>
        {unused.length > 0 && <span className="bs-unused" title={unused.join(', ')}>Not used: {unused.join(', ')}</span>}
      </div>
    </>
  );
};
