// Wholesale sales analysis: sales, profit, GST (by rate, for GSTR-1), money received by mode, what buyers still owe
// (with ageing), and the top buyers and medicines. Wholesale tables only; retail sales never show here.
import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, BarChart3, Download, TrendingUp } from 'lucide-react';
import { formatPaise, formatStockUnit } from '../../../../shared/wholesaleCalculations.ts';
import { fetchWholesaleAnalysis, type WholesaleAnalysisDTO } from './wholesaleApi.ts';
import './wholesaleBilling.css';

interface Props {
  selectedBranchScope?: string;
}

const PERIODS = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'Last 7 days' },
  { id: 'month', label: 'This Month' },
  { id: 'lastmonth', label: 'Last Month' },
  { id: 'fy', label: 'This FY' },
  { id: 'all', label: 'All Time' },
  { id: 'custom', label: 'Custom' },
];

const MODE_LABEL: Record<string, string> = { cash: 'Cash', upi: 'UPI', cheque: 'Cheque', bank: 'Bank / NEFT', card: 'Card' };
const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—');
const short = (ymd: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return m ? `${Number(m[3])} ${months[Number(m[2]) - 1]}` : ymd;
};
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const rupeesShort = (minor: number) => {
  const r = minor / 100;
  if (Math.abs(r) >= 1e7) return `₹${(r / 1e7).toFixed(1)}Cr`;
  if (Math.abs(r) >= 1e5) return `₹${(r / 1e5).toFixed(1)}L`;
  if (Math.abs(r) >= 1e3) return `₹${(r / 1e3).toFixed(1)}k`;
  return `₹${Math.round(r)}`;
};

function csvDownload(name: string, rows: (string | number)[][]) {
  const text = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const WholesaleSalesAnalysisView: React.FC<Props> = ({ selectedBranchScope }) => {
  const [period, setPeriod] = useState('month');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [data, setData] = useState<WholesaleAnalysisDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (period === 'custom' && (!from || !to)) return;
    let active = true;
    setLoading(true);
    setError(null);
    fetchWholesaleAnalysis(period, period === 'custom' ? from : undefined, period === 'custom' ? to : undefined)
      .then((res) => active && setData(res))
      .catch((err: any) => active && setError(err?.message || 'Could not load the analysis.'))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [period, from, to, selectedBranchScope]);

  const k = data?.kpis;
  const netSales = (k?.grossSalesMinor ?? 0) - (k?.returnsTotalMinor ?? 0);
  const received = (data?.payModes ?? []).reduce((s, p) => s + p.amountMinor, 0);
  const daily = data?.daily ?? [];
  const maxDay = Math.max(1, ...daily.map((d) => d.salesMinor));
  const rec = data?.receivables;
  const maxAge = Math.max(1, ...(rec?.ageing ?? []).map((a) => a.amountMinor));
  const gstRows = data?.gstByRate ?? [];
  const gstTotals = useMemo(
    () => gstRows.reduce((t, g) => ({ taxable: t.taxable + g.taxableMinor, cs: t.cs + g.cgstSgstMinor, ig: t.ig + g.igstMinor }), { taxable: 0, cs: 0, ig: 0 }),
    [gstRows],
  );
  const periodLabel = PERIODS.find((p) => p.id === period)?.label ?? '';
  const rangeText = data?.range?.from ? `${short(data.range.from)} – ${short(data.range.to || data.range.from)}` : 'All dates';

  const exportGst = () =>
    csvDownload(`wholesale-gst-${data?.range?.from || 'all'}.csv`, [
      ['GST rate', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Total tax'],
      ...gstRows.map((g) => [
        `${g.rateBp / 100}%`,
        (g.taxableMinor / 100).toFixed(2),
        (g.cgstSgstMinor / 200).toFixed(2),
        (g.cgstSgstMinor / 200).toFixed(2),
        (g.igstMinor / 100).toFixed(2),
        ((g.cgstSgstMinor + g.igstMinor) / 100).toFixed(2),
      ]),
    ]);

  return (
    <div className="wsb">
      <header className="wsb-top">
        <div className="wsb-top-title">
          <span className="wsb-top-icon"><TrendingUp size={20} /></span>
          <div>
            <h2>Wholesale Sales Analysis</h2>
            <span>{periodLabel} · {rangeText} · wholesale bills only</span>
          </div>
        </div>
        <div className="wsb-top-actions">
          <div className="wsb-chips">
            {PERIODS.map((p) => (
              <button key={p.id} type="button" className={period === p.id ? 'on' : ''} onClick={() => setPeriod(p.id)}>{p.label}</button>
            ))}
          </div>
          {period === 'custom' && (
            <div className="wsb-dates">
              <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
              <span>to</span>
              <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
            </div>
          )}
        </div>
      </header>

      {error && <div className="wsb-alert"><AlertTriangle size={16} /><span>{error}</span></div>}

      <div className={`wsb-tiles six${loading ? ' loading' : ''}`}>
        <div className="wsb-tile accent">
          <span>Net sales</span>
          <b>{formatPaise(netSales)}</b>
          <small>{plural(k?.invoiceCount ?? 0, 'bill')}{(k?.invoiceCount ?? 0) > 0 ? ` · avg ${formatPaise(Math.round((k?.grossSalesMinor ?? 0) / (k?.invoiceCount || 1)))}` : ''}</small>
        </div>
        <div className="wsb-tile">
          <span>Gross profit</span>
          <b className={(k?.grossProfitMinor ?? 0) < 0 ? 'red' : 'green'}>{formatPaise(k?.grossProfitMinor ?? 0)}</b>
          <small>Margin {pct(k?.grossProfitMinor ?? 0, k?.netTaxableMinor ?? 0)} · cost {formatPaise(k?.cogsMinor ?? 0)}</small>
        </div>
        <div className="wsb-tile">
          <span>GST collected</span>
          <b>{formatPaise(k?.totalGstMinor ?? 0)}</b>
          <small>On taxable {formatPaise(k?.netTaxableMinor ?? 0)}</small>
        </div>
        <div className="wsb-tile">
          <span>Money received</span>
          <b className="green">{formatPaise(received)}</b>
          <small>Payments received in this period</small>
        </div>
        <div className="wsb-tile">
          <span>Buyers owe (today)</span>
          <b className="amber">{formatPaise(rec?.totalDueMinor ?? k?.outstandingReceivablesMinor ?? 0)}</b>
          <small className={(rec?.overdueMinor ?? 0) > 0 ? 'red' : ''}>{formatPaise(rec?.overdueMinor ?? 0)} overdue</small>
        </div>
        <div className="wsb-tile">
          <span>Returns</span>
          <b>{formatPaise(k?.returnsTotalMinor ?? 0)}</b>
          <small>{plural(k?.creditNoteCount ?? 0, 'credit note')} · {pct(k?.returnsTotalMinor ?? 0, k?.grossSalesMinor ?? 0)} of sales</small>
        </div>
      </div>

      <section className="wsb-card">
        <div className="wsb-card-h"><span>Sales by day</span><small>{plural(daily.length, 'day')} with bills</small></div>
        {daily.length === 0 ? (
          <div className="wsb-placeholder sm"><BarChart3 size={26} /><div>No wholesale bills in this period.</div></div>
        ) : (
          <div className="wsb-bars" role="img" aria-label="Wholesale sales by day">
            {daily.map((d) => (
              <div key={d.day} className="wsb-bar-col" title={`${short(d.day)}: ${formatPaise(d.salesMinor)} · ${d.bills} bills${d.returnsMinor ? ` · returns ${formatPaise(d.returnsMinor)}` : ''}`}>
                <em>{rupeesShort(d.salesMinor)}</em>
                <i style={{ height: `${Math.max(3, (d.salesMinor / maxDay) * 100)}%` }} />
                <span>{short(d.day)}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="wsb-three">
        <section className="wsb-card">
          <div className="wsb-card-h">
            <span>GST by rate</span>
            <button type="button" className="wsb-link" disabled={gstRows.length === 0} onClick={exportGst}><Download size={13} /> CSV</button>
          </div>
          <table className="wsb-mini">
            <thead><tr><th>Rate</th><th className="r">Taxable</th><th className="r">CGST+SGST</th><th className="r">IGST</th></tr></thead>
            <tbody>
              {gstRows.length === 0 ? (
                <tr><td colSpan={4} className="muted">No tax in this period.</td></tr>
              ) : gstRows.map((g) => (
                <tr key={g.rateBp}>
                  <td><b>{g.rateBp / 100}%</b></td>
                  <td className="r">{formatPaise(g.taxableMinor)}</td>
                  <td className="r">{formatPaise(g.cgstSgstMinor)}</td>
                  <td className="r">{formatPaise(g.igstMinor)}</td>
                </tr>
              ))}
            </tbody>
            {gstRows.length > 0 && (
              <tfoot><tr><td>Total</td><td className="r">{formatPaise(gstTotals.taxable)}</td><td className="r">{formatPaise(gstTotals.cs)}</td><td className="r">{formatPaise(gstTotals.ig)}</td></tr></tfoot>
            )}
          </table>
          <div className="wsb-split-note">CGST {formatPaise(k?.cgstMinor ?? 0)} · SGST {formatPaise(k?.sgstMinor ?? 0)} · IGST {formatPaise(k?.igstMinor ?? 0)}</div>
        </section>

        <section className="wsb-card">
          <div className="wsb-card-h"><span>Money received by mode</span><small>{formatPaise(received)}</small></div>
          {(data?.payModes ?? []).length === 0 ? (
            <div className="muted sm-pad">No payments received in this period.</div>
          ) : (
            <div className="wsb-hbars">
              {(data?.payModes ?? []).map((p) => (
                <div key={p.method}>
                  <div className="lbl"><span>{MODE_LABEL[p.method] ?? p.method}</span><b>{formatPaise(p.amountMinor)}</b></div>
                  <div className="wsb-bar"><i style={{ width: `${received > 0 ? (p.amountMinor / received) * 100 : 0}%` }} /></div>
                  <small>{plural(p.count, 'receipt')} · {pct(p.amountMinor, received)}</small>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="wsb-card">
          <div className="wsb-card-h"><span>Dues by age</span><small>All unpaid bills today</small></div>
          <div className="wsb-hbars">
            {(rec?.ageing ?? []).map((a, i) => (
              <div key={a.label}>
                <div className="lbl"><span>{a.label}</span><b className={i >= 2 && a.amountMinor > 0 ? 'red' : ''}>{formatPaise(a.amountMinor)}</b></div>
                <div className="wsb-bar"><i className={i >= 2 ? 'red' : i === 1 ? 'amber' : ''} style={{ width: `${(a.amountMinor / maxAge) * 100}%` }} /></div>
                <small>{plural(a.bills, 'bill')}</small>
              </div>
            ))}
          </div>
        </section>
      </div>

      <div className="wsb-two">
        <section className="wsb-card flush">
          <div className="wsb-card-h pad"><span>Top buyers</span><small>by sales</small></div>
          <div className="wsb-grid-wrap">
            <table className="wsb-table">
              <thead><tr><th>#</th><th>Buyer</th><th className="r">Bills</th><th className="r">Sales</th><th className="r">Due</th></tr></thead>
              <tbody>
                {!data?.topBuyers?.length ? (
                  <tr className="empty"><td colSpan={5}>{loading ? 'Loading…' : 'No buyer sales in this period.'}</td></tr>
                ) : data.topBuyers.map((b, i) => (
                  <tr key={b.customerId || i}>
                    <td className="muted">{i + 1}</td>
                    <td><b>{b.name}</b><small>{b.gstin || 'Unregistered'}</small></td>
                    <td className="r">{b.invoiceCount}</td>
                    <td className="r strong">{formatPaise(b.revenueMinor)}<small>{pct(b.revenueMinor, netSales)} of sales</small></td>
                    <td className={`r strong ${b.unpaidMinor > 0 ? 'amber' : 'green'}`}>{b.unpaidMinor > 0 ? formatPaise(b.unpaidMinor) : 'Nil'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="wsb-card flush">
          <div className="wsb-card-h pad"><span>Top medicines</span><small>by sales</small></div>
          <div className="wsb-grid-wrap">
            <table className="wsb-table">
              <thead><tr><th>#</th><th>Medicine</th><th className="r">Qty sold</th><th className="r">Sales</th><th className="r">Profit</th></tr></thead>
              <tbody>
                {!data?.topSkus?.length ? (
                  <tr className="empty"><td colSpan={5}>{loading ? 'Loading…' : 'No medicines sold in this period.'}</td></tr>
                ) : data.topSkus.map((s, i) => (
                  <tr key={s.itemId}>
                    <td className="muted">{i + 1}</td>
                    <td><b>{s.name}</b><small>HSN {s.hsn || '—'}</small></td>
                    <td className="r">{formatStockUnit(s.qtyMilli, s.unit)}</td>
                    <td className="r strong">{formatPaise(s.revenueMinor)}</td>
                    <td className={`r strong ${s.profitMinor < 0 ? 'red' : 'green'}`}>{formatPaise(s.profitMinor)}<small>{pct(s.profitMinor, s.revenueMinor)}</small></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
};
