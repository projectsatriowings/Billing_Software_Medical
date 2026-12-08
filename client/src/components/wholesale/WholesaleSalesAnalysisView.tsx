import React, { useEffect, useState } from 'react';
import { TrendingUp } from 'lucide-react';
import { formatPaise, formatStockUnit } from '../../../../shared/wholesaleCalculations.ts';
import { fetchWholesaleAnalysis, type WholesaleAnalysisDTO } from './wholesaleApi.ts';
import './wholesale.css';

interface Props {
  selectedBranchScope?: string;
}

export const WholesaleSalesAnalysisView: React.FC<Props> = ({ selectedBranchScope }) => {
  const [period, setPeriod] = useState<'today' | 'week' | 'month' | 'all'>('month');
  const [data, setData] = useState<WholesaleAnalysisDTO | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchWholesaleAnalysis(period)
      .then((res) => {
        if (active) setData(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [period, selectedBranchScope]);

  const k = data?.kpis;

  return (
    <div className="wholesale-billing-container">
      <header className="wholesale-header-bar">
        <div className="wholesale-header-title-wrap">
          <div className="wholesale-header-icon">
            <TrendingUp size={22} />
          </div>
          <div>
            <h2 className="wholesale-header-title">Wholesale Sales Analysis</h2>
            <p className="wholesale-header-sub">
              B2B revenue, GST collected, COGS &amp; gross margin, receivables, top buyers, and top wholesale SKUs
            </p>
          </div>
        </div>
        <div className="ws-pill-group">
          {[
            { id: 'today', label: 'Today' },
            { id: 'week', label: 'This Week' },
            { id: 'month', label: 'This Month' },
            { id: 'all', label: 'All Time' },
          ].map((p) => (
            <button
              key={p.id}
              type="button"
              className={`ws-filter-pill ${period === p.id ? 'active' : ''}`}
              onClick={() => setPeriod(p.id as any)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </header>

      <div className="ws-kpi-grid">
        <div className="ws-kpi-card">
          <div className="ws-kpi-label">Gross Sales</div>
          <div className="ws-kpi-value">{formatPaise(k?.grossSalesMinor ?? 0)}</div>
          <div className="ws-kpi-sub">{k?.invoiceCount ?? 0} wholesale invoices</div>
        </div>
        <div className="ws-kpi-card">
          <div className="ws-kpi-label">Net Taxable</div>
          <div className="ws-kpi-value">{formatPaise(k?.netTaxableMinor ?? 0)}</div>
          <div className="ws-kpi-sub">After discounts &amp; credit notes</div>
        </div>
        <div className="ws-kpi-card">
          <div className="ws-kpi-label">Total GST Collected</div>
          <div className="ws-kpi-value">{formatPaise(k?.totalGstMinor ?? 0)}</div>
          <div className="ws-kpi-sub">
            CGST {formatPaise(k?.cgstMinor ?? 0)} • SGST {formatPaise(k?.sgstMinor ?? 0)} • IGST {formatPaise(k?.igstMinor ?? 0)}
          </div>
        </div>
        <div className="ws-kpi-card">
          <div className="ws-kpi-label">COGS &amp; Gross Profit</div>
          <div className="ws-kpi-value">{formatPaise(k?.grossProfitMinor ?? 0)}</div>
          <div className="ws-kpi-sub">COGS: {formatPaise(k?.cogsMinor ?? 0)}</div>
        </div>
        <div className="ws-kpi-card">
          <div className="ws-kpi-label">Outstanding Receivables</div>
          <div className="ws-kpi-value" style={{ color: '#d97706' }}>
            {formatPaise(k?.outstandingReceivablesMinor ?? 0)}
          </div>
          <div className="ws-kpi-sub">Unpaid Khata credit balances</div>
        </div>
        <div className="ws-kpi-card">
          <div className="ws-kpi-label">Returns / Credit Notes</div>
          <div className="ws-kpi-value">{formatPaise(k?.returnsTotalMinor ?? 0)}</div>
          <div className="ws-kpi-sub">{k?.creditNoteCount ?? 0} credit notes issued</div>
        </div>
      </div>

      <div className="wholesale-billing-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))' }}>
        <section className="wholesale-step-card">
          <h3 style={{ margin: '0 0 0.85rem', fontSize: '0.98rem', fontWeight: 800 }}>Top Wholesale Buyers</h3>
          <div className="wholesale-cart-table-wrap">
            <table className="wholesale-cart-table">
              <thead>
                <tr>
                  <th>Buyer</th>
                  <th>Invoices</th>
                  <th style={{ textAlign: 'right' }}>Revenue</th>
                  <th style={{ textAlign: 'right' }}>Unpaid</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={4} className="wholesale-cart-empty">Loading...</td>
                  </tr>
                ) : !data?.topBuyers?.length ? (
                  <tr>
                    <td colSpan={4} className="wholesale-cart-empty">No wholesale buyer activity in this period.</td>
                  </tr>
                ) : (
                  data.topBuyers.map((b, i) => (
                    <tr key={b.customerId || i}>
                      <td>
                        <div className="wholesale-line-name">{b.name}</div>
                        <div className="wholesale-line-meta">{b.gstin || 'Unregistered'}</div>
                      </td>
                      <td>{b.invoiceCount}</td>
                      <td style={{ textAlign: 'right' }}><strong>{formatPaise(b.revenueMinor)}</strong></td>
                      <td style={{ textAlign: 'right', color: b.unpaidMinor > 0 ? '#d97706' : '#059669', fontWeight: 700 }}>
                        {formatPaise(b.unpaidMinor)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="wholesale-step-card">
          <h3 style={{ margin: '0 0 0.85rem', fontSize: '0.98rem', fontWeight: 800 }}>Top Wholesale SKUs</h3>
          <div className="wholesale-cart-table-wrap">
            <table className="wholesale-cart-table">
              <thead>
                <tr>
                  <th>SKU / Item</th>
                  <th>Qty Sold</th>
                  <th style={{ textAlign: 'right' }}>Revenue</th>
                  <th style={{ textAlign: 'right' }}>Profit</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={4} className="wholesale-cart-empty">Loading...</td>
                  </tr>
                ) : !data?.topSkus?.length ? (
                  <tr>
                    <td colSpan={4} className="wholesale-cart-empty">No wholesale SKU sales in this period.</td>
                  </tr>
                ) : (
                  data.topSkus.map((s) => (
                    <tr key={s.itemId}>
                      <td>
                        <div className="wholesale-line-name">{s.name}</div>
                        <div className="wholesale-line-meta">HSN: {s.hsn || '—'}</div>
                      </td>
                      <td>{formatStockUnit(s.qtyMilli, s.unit)}</td>
                      <td style={{ textAlign: 'right' }}><strong>{formatPaise(s.revenueMinor)}</strong></td>
                      <td style={{ textAlign: 'right', color: '#059669', fontWeight: 700 }}>
                        {formatPaise(s.profitMinor)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
};
