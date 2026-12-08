import React, { useEffect, useState } from 'react';
import {
  Ban,
  BookOpen,
  DollarSign,
  Eye,
  FileText,
  MessageCircle,
  Printer,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { formatPaise, formatStockUnit } from '../../../../shared/wholesaleCalculations.ts';
import {
  buildWholesaleWhatsAppUrl,
  createWholesaleReturn,
  fetchWholesaleInvoiceDetail,
  fetchWholesaleInvoices,
  openWholesalePrintWindow,
  recordWholesalePayment,
  voidWholesaleInvoice,
  type WholesaleInvoiceDTO,
  type WholesaleInvoiceLineDTO,
  type WholesalePaymentDTO,
  type WholesaleShopProfileDTO,
} from './wholesaleApi.ts';
import './wholesale.css';

interface Props {
  selectedBranchScope?: string;
}

export const WholesaleInvoicesView: React.FC<Props> = ({ selectedBranchScope }) => {
  const [datePreset, setDatePreset] = useState('month');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [invoices, setInvoices] = useState<WholesaleInvoiceDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Detail drawer state
  const [detailData, setDetailData] = useState<{
    invoice: WholesaleInvoiceDTO;
    lines: WholesaleInvoiceLineDTO[];
    payments: WholesalePaymentDTO[];
    shopProfile?: WholesaleShopProfileDTO | null;
  } | null>(null);

  // Record payment modal
  const [payModalInv, setPayModalInv] = useState<WholesaleInvoiceDTO | null>(null);
  const [payMethod, setPayMethod] = useState<'cash' | 'upi' | 'cheque' | 'bank' | 'card'>('upi');
  const [payAmount, setPayAmount] = useState('');
  const [payRef, setPayRef] = useState('');
  const [paySubmitting, setPaySubmitting] = useState(false);

  // Return / Credit note modal
  const [returnDetail, setReturnDetail] = useState<{
    invoice: WholesaleInvoiceDTO;
    lines: WholesaleInvoiceLineDTO[];
  } | null>(null);
  const [returnQtyByLine, setReturnQtyByLine] = useState<Record<string, string>>({});
  const [restockOnReturn, setRestockOnReturn] = useState(true);
  const [returnReason, setReturnReason] = useState('');
  const [returnSubmitting, setReturnSubmitting] = useState(false);

  // Void modal
  const [voidInv, setVoidInv] = useState<WholesaleInvoiceDTO | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidSubmitting, setVoidSubmitting] = useState(false);

  const loadInvoices = async () => {
    setLoading(true);
    setErrMsg(null);
    try {
      const res = await fetchWholesaleInvoices({
        datePreset,
        from: datePreset === 'custom' ? from : undefined,
        to: datePreset === 'custom' ? to : undefined,
        status: statusFilter,
        search,
      });
      setInvoices(res.invoices || []);
    } catch (err: any) {
      setErrMsg(err?.message || 'Failed to load wholesale invoices');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadInvoices();
  }, [datePreset, from, to, statusFilter, selectedBranchScope]);

  const openDetail = async (id: string) => {
    const res = await fetchWholesaleInvoiceDetail(id);
    setDetailData(res);
  };

  const openReturnModal = async (inv: WholesaleInvoiceDTO) => {
    const res = await fetchWholesaleInvoiceDetail(inv.id);
    const map: Record<string, string> = {};
    for (const l of res.lines) {
      map[l.id] = String(l.qtyMilli / 1000);
    }
    setReturnQtyByLine(map);
    setRestockOnReturn(true);
    setReturnReason('');
    setReturnDetail({ invoice: res.invoice, lines: res.lines });
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payModalInv) return;
    const amountMinor = Math.round((Number(payAmount) || 0) * 100);
    if (amountMinor <= 0) return;
    setPaySubmitting(true);
    try {
      await recordWholesalePayment(payModalInv.id, {
        method: payMethod,
        amountMinor,
        reference: payRef.trim() || undefined,
      });
      setPayModalInv(null);
      setPayAmount('');
      setPayRef('');
      await loadInvoices();
    } catch (err: any) {
      setErrMsg(err?.message || 'Failed to record payment');
    } finally {
      setPaySubmitting(false);
    }
  };

  const handleReturnSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnDetail) return;
    const lines = returnDetail.lines
      .map((l) => ({
        lineId: l.id,
        qtyMilli: Math.round((Number(returnQtyByLine[l.id]) || 0) * 1000),
      }))
      .filter((l) => l.qtyMilli > 0);
    if (lines.length === 0) return;
    setReturnSubmitting(true);
    try {
      await createWholesaleReturn(returnDetail.invoice.id, {
        restock: restockOnReturn,
        reason: returnReason.trim() || undefined,
        lines,
      });
      setReturnDetail(null);
      await loadInvoices();
    } catch (err: any) {
      setErrMsg(err?.message || 'Failed to issue credit note');
    } finally {
      setReturnSubmitting(false);
    }
  };

  const handleVoidSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidInv) return;
    setVoidSubmitting(true);
    try {
      await voidWholesaleInvoice(voidInv.id, voidReason.trim() || 'Voided');
      setVoidInv(null);
      setVoidReason('');
      await loadInvoices();
    } catch (err: any) {
      setErrMsg(err?.message || 'Failed to void invoice');
    } finally {
      setVoidSubmitting(false);
    }
  };

  const getStatusPill = (inv: WholesaleInvoiceDTO) => {
    if (inv.status === 'voided' || inv.status === 'cancelled') {
      return <span className="ws-status-pill voided">Voided</span>;
    }
    if (inv.kind === 'credit_note') {
      return <span className="ws-status-pill credit_note">Credit Note</span>;
    }
    if (inv.balanceMinor <= 0) {
      return <span className="ws-status-pill paid">Paid</span>;
    }
    if (inv.paidMinor > 0) {
      return <span className="ws-status-pill partial">Partial</span>;
    }
    return <span className="ws-status-pill unpaid">Credit / Unpaid</span>;
  };

  return (
    <div className="wholesale-billing-container">
      <header className="wholesale-header-bar">
        <div className="wholesale-header-title-wrap">
          <div className="wholesale-header-icon">
            <BookOpen size={22} />
          </div>
          <div>
            <h2 className="wholesale-header-title">Wholesale Invoices</h2>
            <p className="wholesale-header-sub">
              Track B2B tax invoices, partial credit receipts, returns/credit notes &amp; customer dues
            </p>
          </div>
        </div>
      </header>

      <div className="wholesale-step-card">
        <div className="ws-filter-bar">
          <div className="ws-pill-group">
            {[
              { id: 'today', label: 'Today' },
              { id: 'yesterday', label: 'Yesterday' },
              { id: 'week', label: 'This Week' },
              { id: 'month', label: 'This Month' },
              { id: 'custom', label: 'Custom' },
              { id: 'all', label: 'All' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                className={`ws-filter-pill ${datePreset === p.id ? 'active' : ''}`}
                onClick={() => setDatePreset(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="ws-pill-group">
            {[
              { id: 'all', label: 'All' },
              { id: 'posted', label: 'Posted' },
              { id: 'unpaid', label: 'Unpaid / Partial' },
              { id: 'voided', label: 'Voided' },
              { id: 'credit_notes', label: 'Credit Notes' },
            ].map((s) => (
              <button
                key={s.id}
                type="button"
                className={`ws-filter-pill ${statusFilter === s.id ? 'active' : ''}`}
                onClick={() => setStatusFilter(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        {datePreset === 'custom' && (
          <div style={{ display: 'flex', gap: '0.6rem', marginBottom: '0.85rem', flexWrap: 'wrap' }}>
            <input type="date" className="wholesale-input" style={{ width: 'auto' }} value={from} onChange={(e) => setFrom(e.target.value)} />
            <input type="date" className="wholesale-input" style={{ width: 'auto' }} value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        )}

        <div className="wholesale-product-search-bar">
          <div className="wholesale-product-search-input-wrap">
            <Search size={14} className="wholesale-cust-search-icon" />
            <input
              className="wholesale-cust-search-input"
              placeholder="Search by invoice #, buyer company, or phone..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') loadInvoices();
              }}
            />
          </div>
          <button type="button" className="btn-wholesale-primary-sm" onClick={loadInvoices}>
            Search
          </button>
        </div>

        {errMsg && <div className="wholesale-credit-banner danger">{errMsg}</div>}

        <div className="wholesale-cart-table-wrap">
          <table className="wholesale-cart-table">
            <thead>
              <tr>
                <th>Invoice #</th>
                <th>Date</th>
                <th>Wholesale Buyer</th>
                <th>GST Split</th>
                <th style={{ textAlign: 'right' }}>Total</th>
                <th style={{ textAlign: 'right' }}>Paid</th>
                <th style={{ textAlign: 'right' }}>Balance</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={9} className="wholesale-cart-empty">Loading invoices...</td>
                </tr>
              ) : invoices.length === 0 ? (
                <tr>
                  <td colSpan={9} className="wholesale-cart-empty">No wholesale invoices match your filters.</td>
                </tr>
              ) : (
                invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td>
                      <strong>{inv.number}</strong>
                    </td>
                    <td>{inv.bdate}</td>
                    <td>
                      <div className="wholesale-line-name">{inv.customerCompany || inv.customerName}</div>
                      <div className="wholesale-line-meta">{inv.customerGstin || inv.customerPhone || '—'}</div>
                    </td>
                    <td>{inv.intra ? 'CGST + SGST' : 'IGST'}</td>
                    <td style={{ textAlign: 'right' }}><strong>{formatPaise(inv.totalMinor)}</strong></td>
                    <td style={{ textAlign: 'right' }}>{formatPaise(inv.paidMinor)}</td>
                    <td style={{ textAlign: 'right', color: inv.balanceMinor > 0 ? '#b45309' : '#059669', fontWeight: 700 }}>
                      {formatPaise(inv.balanceMinor)}
                    </td>
                    <td>{getStatusPill(inv)}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button type="button" className="wholesale-remove-btn" title="View Detail" onClick={() => openDetail(inv.id)}>
                        <Eye size={15} />
                      </button>
                      {inv.kind === 'sale' && inv.status === 'posted' && inv.balanceMinor > 0 && (
                        <button
                          type="button"
                          className="wholesale-remove-btn"
                          title="Record Payment"
                          onClick={() => {
                            setPayModalInv(inv);
                            setPayAmount((inv.balanceMinor / 100).toFixed(2));
                          }}
                        >
                          <DollarSign size={15} />
                        </button>
                      )}
                      {inv.kind === 'sale' && inv.status === 'posted' && (
                        <>
                          <button
                            type="button"
                            className="wholesale-remove-btn"
                            title="Return / Credit Note"
                            onClick={() => openReturnModal(inv)}
                          >
                            <RotateCcw size={15} />
                          </button>
                          <button
                            type="button"
                            className="wholesale-remove-btn"
                            title="Void Invoice"
                            onClick={() => setVoidInv(inv)}
                          >
                            <Ban size={15} />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="wholesale-remove-btn"
                        title="Print / A4 PDF"
                        onClick={async () => {
                          const d = await fetchWholesaleInvoiceDetail(inv.id);
                          openWholesalePrintWindow(d, 'a4');
                        }}
                      >
                        <Printer size={15} />
                      </button>
                      <a
                        className="wholesale-remove-btn"
                        title="WhatsApp"
                        href={buildWholesaleWhatsAppUrl(inv)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <MessageCircle size={15} />
                      </a>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* DETAIL MODAL */}
      {detailData && (
        <div className="ws-modal-backdrop" onClick={() => setDetailData(null)}>
          <div className="ws-modal-card wide" onClick={(e) => e.stopPropagation()}>
            <div className="ws-modal-header">
              <div>
                <h3 style={{ margin: 0, fontWeight: 800 }}>{detailData.invoice.number}</h3>
                <p style={{ margin: '2px 0 0', fontSize: '0.8rem', color: '#64748b' }}>
                  {detailData.invoice.customerCompany || detailData.invoice.customerName} • {detailData.invoice.bdate}
                </p>
              </div>
              <button type="button" className="wholesale-remove-btn" onClick={() => setDetailData(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="wholesale-cart-table-wrap">
              <table className="wholesale-cart-table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Qty</th>
                    <th>Rate</th>
                    <th>Tax</th>
                    <th style={{ textAlign: 'right' }}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {detailData.lines.map((l) => (
                    <tr key={l.id}>
                      <td>{l.name}</td>
                      <td>{formatStockUnit(l.qtyMilli, l.unit)}</td>
                      <td>{formatPaise(l.priceMinor)}</td>
                      <td>{formatPaise(l.cgstMinor + l.sgstMinor + l.igstMinor)}</td>
                      <td style={{ textAlign: 'right' }}>{formatPaise(l.totalMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {detailData.payments.length > 0 && (
              <div style={{ marginTop: '1rem' }}>
                <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.88rem' }}>Payment History</h4>
                {detailData.payments.map((p) => (
                  <div key={p.id} className="wholesale-summary-row">
                    <span>{p.bdate} • {p.method.toUpperCase()} {p.reference ? `(${p.reference})` : ''}</span>
                    <strong>{formatPaise(p.amountMinor)} ({p.status})</strong>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem' }}>
              <button type="button" className="btn-wholesale-new-cust" onClick={() => openWholesalePrintWindow(detailData, 'thermal')}>
                <Printer size={14} /> Thermal
              </button>
              <button type="button" className="btn-wholesale-primary-sm" onClick={() => openWholesalePrintWindow(detailData, 'a4')}>
                <FileText size={14} /> A4 PDF
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RECORD PAYMENT MODAL */}
      {payModalInv && (
        <div className="ws-modal-backdrop" onClick={() => setPayModalInv(null)}>
          <div className="ws-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="ws-modal-header">
              <h3 style={{ margin: 0, fontWeight: 800 }}>Record Payment — {payModalInv.number}</h3>
              <button type="button" className="wholesale-remove-btn" onClick={() => setPayModalInv(null)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleRecordPayment} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div>
                <label className="wholesale-field-label">Method</label>
                <select className="wholesale-input" value={payMethod} onChange={(e) => setPayMethod(e.target.value as any)}>
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="cheque">Cheque</option>
                  <option value="bank">Bank Transfer</option>
                  <option value="card">Card</option>
                </select>
              </div>
              <div>
                <label className="wholesale-field-label">
                  Amount (₹) — Max due: {formatPaise(payModalInv.balanceMinor)}
                </label>
                <input
                  type="number"
                  step="0.01"
                  min={0.01}
                  max={payModalInv.balanceMinor / 100}
                  className="wholesale-input"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="wholesale-field-label">Reference No. (optional)</label>
                <input className="wholesale-input" value={payRef} onChange={(e) => setPayRef(e.target.value)} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="button" className="btn-wholesale-new-cust" onClick={() => setPayModalInv(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn-wholesale-primary-sm" disabled={paySubmitting}>
                  {paySubmitting ? 'Saving...' : 'Record Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RETURN / CREDIT NOTE MODAL */}
      {returnDetail && (
        <div className="ws-modal-backdrop" onClick={() => setReturnDetail(null)}>
          <div className="ws-modal-card wide" onClick={(e) => e.stopPropagation()}>
            <div className="ws-modal-header">
              <h3 style={{ margin: 0, fontWeight: 800 }}>Return / Credit Note — {returnDetail.invoice.number}</h3>
              <button type="button" className="wholesale-remove-btn" onClick={() => setReturnDetail(null)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleReturnSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
              <table className="wholesale-cart-table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Billed Qty</th>
                    <th>Return Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {returnDetail.lines.map((l) => (
                    <tr key={l.id}>
                      <td>{l.name}</td>
                      <td>{formatStockUnit(l.qtyMilli, l.unit)}</td>
                      <td>
                        <input
                          type="number"
                          min={0}
                          max={l.qtyMilli / 1000}
                          step="any"
                          className="wholesale-cell-input"
                          value={returnQtyByLine[l.id] || '0'}
                          onChange={(e) => setReturnQtyByLine({ ...returnQtyByLine, [l.id]: e.target.value })}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.85rem', fontWeight: 600 }}>
                <input type="checkbox" checked={restockOnReturn} onChange={(e) => setRestockOnReturn(e.target.checked)} />
                Restore returned quantities back to branch inventory
              </label>
              <input
                className="wholesale-input"
                placeholder="Reason for credit note (optional)"
                value={returnReason}
                onChange={(e) => setReturnReason(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="button" className="btn-wholesale-new-cust" onClick={() => setReturnDetail(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn-wholesale-primary-sm" disabled={returnSubmitting}>
                  {returnSubmitting ? 'Processing...' : 'Create Credit Note'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* VOID MODAL */}
      {voidInv && (
        <div className="ws-modal-backdrop" onClick={() => setVoidInv(null)}>
          <div className="ws-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="ws-modal-header">
              <h3 style={{ margin: 0, fontWeight: 800 }}>Void Invoice {voidInv.number}</h3>
              <button type="button" className="wholesale-remove-btn" onClick={() => setVoidInv(null)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleVoidSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <p style={{ margin: 0, fontSize: '0.85rem', color: '#64748b' }}>
                Voiding reverses posted payments, clears remaining Khata balance, and restores branch stock.
              </p>
              <input
                className="wholesale-input"
                placeholder="Reason for voiding *"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                required
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="button" className="btn-wholesale-new-cust" onClick={() => setVoidInv(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn-wholesale-primary-sm" style={{ background: '#dc2626', borderColor: '#dc2626' }} disabled={voidSubmitting}>
                  {voidSubmitting ? 'Voiding...' : 'Confirm Void'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
