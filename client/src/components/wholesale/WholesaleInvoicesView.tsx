// Wholesale bills and buyer khata (credit ledger).
// Bills: every wholesale bill and credit note with its payment state, due date and actions (receive payment, return,
// void, print). Khata: each buyer's outstanding, ageing and a running statement, and payment received against the
// buyer's oldest bills. Reads the wholesale tables only.
import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  BookOpen,
  Download,
  FileText,
  IndianRupee,
  MessageCircle,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Users,
  X,
} from 'lucide-react';
import { formatPaise, formatStockUnit } from '../../../../shared/wholesaleCalculations.ts';
import {
  buildWholesaleWhatsAppUrl,
  createWholesaleReturn,
  downloadWholesaleBillPdf,
  fetchWholesaleCustomers,
  fetchWholesaleInvoiceDetail,
  fetchWholesaleInvoices,
  fetchWholesaleLedger,
  printWholesaleBill,
  receiveWholesalePayment,
  recordWholesalePayment,
  voidWholesaleInvoice,
  type WholesaleCustomerDTO,
  type WholesaleInvoiceDTO,
  type WholesaleInvoiceLineDTO,
  type WholesaleLedgerEntryDTO,
  type WholesalePaymentDTO,
} from './wholesaleApi.ts';
import './wholesale.css';
import './wholesaleBilling.css';

interface Props {
  selectedBranchScope?: string;
  onNewBill?: () => void;
}

type PayMethod = 'cash' | 'upi' | 'cheque' | 'bank' | 'card';
type Detail = { invoice: WholesaleInvoiceDTO; lines: WholesaleInvoiceLineDTO[]; payments: WholesalePaymentDTO[] };

const todayYmd = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const dateText = (ymd?: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd ?? ''));
  if (!m) return ymd || '-';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const isOverdue = (inv: WholesaleInvoiceDTO) =>
  inv.kind === 'sale' && inv.status === 'posted' && inv.balanceMinor > 0 && Boolean(inv.dueDate) && String(inv.dueDate) < todayYmd();
const isLive = (inv: WholesaleInvoiceDTO) => inv.status === 'posted';
const num = (s: string) => {
  const v = Number(String(s).replace(/,/g, ''));
  return Number.isFinite(v) && v > 0 ? v : 0;
};
const expShort = (e?: string | null) =>
  String(e ?? '')
    .split(/,\s*/)
    .map((x) => {
      const m = /^(\d{4})-(\d{1,2})/.exec(x);
      return m ? `${m[2].padStart(2, '0')}/${m[1].slice(2)}` : x;
    })
    .join(', ') || '-';

function StatusPill({ inv }: { inv: WholesaleInvoiceDTO }) {
  if (inv.status === 'voided' || inv.status === 'cancelled') return <span className="wsb-pill grey">Voided</span>;
  if (inv.kind === 'credit_note') return <span className="wsb-pill blue">Credit Note</span>;
  if (inv.balanceMinor <= 0) return <span className="wsb-pill green">Paid</span>;
  if (isOverdue(inv)) return <span className="wsb-pill red">Overdue</span>;
  if (inv.paidMinor > 0) return <span className="wsb-pill amber">Part paid</span>;
  return <span className="wsb-pill amber">On credit</span>;
}

const DATE_PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'week', label: 'This Week' },
  { id: 'month', label: 'This Month' },
  { id: 'all', label: 'All' },
  { id: 'custom', label: 'Custom' },
];
const STATUS = [
  { id: 'all', label: 'All bills' },
  { id: 'unpaid', label: 'Unpaid' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'paid', label: 'Paid' },
  { id: 'credit_notes', label: 'Credit notes' },
  { id: 'voided', label: 'Voided' },
];

export const WholesaleInvoicesView: React.FC<Props> = ({ selectedBranchScope, onNewBill }) => {
  const [tab, setTab] = useState<'bills' | 'khata'>('bills');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Bills
  const [datePreset, setDatePreset] = useState('month');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [invoices, setInvoices] = useState<WholesaleInvoiceDTO[]>([]);
  const [loading, setLoading] = useState(true);

  // Khata
  const [buyers, setBuyers] = useState<WholesaleCustomerDTO[]>([]);
  const [buyerSearch, setBuyerSearch] = useState('');
  const [buyerId, setBuyerId] = useState('');
  const [ledger, setLedger] = useState<Awaited<ReturnType<typeof fetchWholesaleLedger>> | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  // Drawer + modals
  const [detail, setDetail] = useState<Detail | null>(null);
  const [payInv, setPayInv] = useState<WholesaleInvoiceDTO | null>(null);
  const [payBuyer, setPayBuyer] = useState<{ id: string; name: string; dueMinor: number } | null>(null);
  const [payMethod, setPayMethod] = useState<PayMethod>('upi');
  const [payAmount, setPayAmount] = useState('');
  const [payRef, setPayRef] = useState('');
  const [returnOf, setReturnOf] = useState<Detail | null>(null);
  const [returnQty, setReturnQty] = useState<Record<string, string>>({});
  const [restock, setRestock] = useState(true);
  const [returnReason, setReturnReason] = useState('');
  const [voidInv, setVoidInv] = useState<WholesaleInvoiceDTO | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [busy, setBusy] = useState(false);

  const serverStatus = status === 'overdue' ? 'unpaid' : status === 'paid' ? 'posted' : status;

  const loadInvoices = async () => {
    setLoading(true);
    try {
      const res = await fetchWholesaleInvoices({
        datePreset,
        from: datePreset === 'custom' ? from : undefined,
        to: datePreset === 'custom' ? to : undefined,
        status: serverStatus,
        search: search.trim(),
      });
      setInvoices(res.invoices || []);
    } catch (err: any) {
      setError(err?.message || 'Could not load wholesale bills.');
    } finally {
      setLoading(false);
    }
  };

  const loadBuyers = async () => {
    try {
      const res = await fetchWholesaleCustomers();
      setBuyers(res.customers || []);
    } catch (err: any) {
      setError(err?.message || 'Could not load buyers.');
    }
  };

  const loadLedger = async (id: string) => {
    if (!id) return;
    setLedgerLoading(true);
    try {
      setLedger(await fetchWholesaleLedger(id));
    } catch (err: any) {
      setError(err?.message || 'Could not load the khata.');
    } finally {
      setLedgerLoading(false);
    }
  };

  useEffect(() => {
    if (datePreset === 'custom' && (!from || !to)) return;
    loadInvoices();
  }, [datePreset, from, to, serverStatus, selectedBranchScope]);

  useEffect(() => {
    const t = setTimeout(() => loadInvoices(), 350);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (tab === 'khata') loadBuyers();
  }, [tab]);

  useEffect(() => {
    if (buyerId) loadLedger(buyerId);
    else setLedger(null);
  }, [buyerId]);

  // Escape closes the top-most window first, then the bill drawer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busy) return;
      if (payInv || payBuyer) { setPayInv(null); setPayBuyer(null); }
      else if (returnOf) setReturnOf(null);
      else if (voidInv) setVoidInv(null);
      else if (detail) setDetail(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [payInv, payBuyer, returnOf, voidInv, detail, busy]);

  const shown = useMemo(() => {
    if (status === 'overdue') return invoices.filter(isOverdue);
    if (status === 'paid') return invoices.filter((i) => i.kind === 'sale' && i.balanceMinor <= 0);
    return invoices;
  }, [invoices, status]);

  const summary = useMemo(() => {
    const sales = shown.filter((i) => i.kind === 'sale' && isLive(i));
    const notes = shown.filter((i) => i.kind === 'credit_note' && isLive(i));
    return {
      bills: sales.length,
      billed: sales.reduce((s, i) => s + i.totalMinor, 0),
      received: sales.reduce((s, i) => s + i.paidMinor, 0),
      due: sales.reduce((s, i) => s + i.balanceMinor, 0),
      overdue: sales.filter(isOverdue).reduce((s, i) => s + i.balanceMinor, 0),
      returns: notes.reduce((s, i) => s + i.totalMinor, 0),
    };
  }, [shown]);

  const buyerList = useMemo(() => {
    const q = buyerSearch.trim().toLowerCase();
    return buyers
      .filter((c) => !q || [c.name, c.companyName, c.phone, c.gstin, c.drugLicenceNo].some((v) => v && String(v).toLowerCase().includes(q)))
      .sort((a, z) => z.unpaidInvoicesMinor - a.unpaidInvoicesMinor || (a.companyName || a.name).localeCompare(z.companyName || z.name));
  }, [buyers, buyerSearch]);
  const totalDue = buyers.reduce((s, c) => s + (c.unpaidInvoicesMinor || 0), 0);

  const refreshAll = async () => {
    await loadInvoices();
    if (tab === 'khata') {
      await loadBuyers();
      if (buyerId) await loadLedger(buyerId);
    }
    if (detail) setDetail(await fetchWholesaleInvoiceDetail(detail.invoice.id));
  };

  const openDetail = async (id: string) => {
    try {
      setDetail(await fetchWholesaleInvoiceDetail(id));
    } catch (err: any) {
      setError(err?.message || 'Could not open the bill.');
    }
  };

  const openReturn = async (id: string) => {
    const d = await fetchWholesaleInvoiceDetail(id);
    setReturnQty({});
    setRestock(true);
    setReturnReason('');
    setReturnOf(d);
  };

  const startPayBill = (inv: WholesaleInvoiceDTO) => {
    setPayBuyer(null);
    setPayInv(inv);
    setPayAmount((inv.balanceMinor / 100).toFixed(2));
    setPayRef('');
  };
  const startPayBuyer = (id: string, name: string, dueMinor: number) => {
    setPayInv(null);
    setPayBuyer({ id, name, dueMinor });
    setPayAmount((dueMinor / 100).toFixed(2));
    setPayRef('');
  };

  const submitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountMinor = Math.round(num(payAmount) * 100);
    if (amountMinor <= 0) return;
    setBusy(true);
    setError(null);
    try {
      if (payInv) {
        await recordWholesalePayment(payInv.id, { method: payMethod, amountMinor, reference: payRef.trim() || undefined });
        setNotice(`${formatPaise(amountMinor)} received against ${payInv.number}.`);
      } else if (payBuyer) {
        const res = await receiveWholesalePayment(payBuyer.id, { method: payMethod, amountMinor, reference: payRef.trim() || undefined });
        setNotice(`${formatPaise(amountMinor)} received from ${payBuyer.name}: ${res.allocations.map((a) => `${a.number} ${formatPaise(a.amountMinor)}`).join(', ')}.`);
      }
      setPayInv(null);
      setPayBuyer(null);
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'Could not save the payment.');
    } finally {
      setBusy(false);
    }
  };

  const submitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnOf) return;
    const lines = returnOf.lines
      .map((l) => ({ lineId: l.id, qtyMilli: Math.min(l.qtyMilli, Math.round(num(returnQty[l.id] || '') * 1000)) }))
      .filter((l) => l.qtyMilli > 0);
    if (lines.length === 0) {
      setError('Enter the quantity coming back for at least one medicine.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await createWholesaleReturn(returnOf.invoice.id, { restock, reason: returnReason.trim() || undefined, lines });
      setNotice(`Credit note ${res.number} made for ${formatPaise(res.creditNote.totalMinor)}.`);
      setReturnOf(null);
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'Could not make the credit note.');
    } finally {
      setBusy(false);
    }
  };

  const submitVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidInv || !voidReason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await voidWholesaleInvoice(voidInv.id, voidReason.trim());
      setNotice(`${voidInv.number} voided. Stock is back in its batches.`);
      setVoidInv(null);
      setVoidReason('');
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'Could not void the bill.');
    } finally {
      setBusy(false);
    }
  };

  const reminderUrl = (c: WholesaleCustomerDTO, dueMinor: number, overdueMinor: number) => {
    const phone = String(c.phone || '').replace(/\D/g, '').slice(-10);
    const text = `Dear ${c.contactPerson || c.companyName || c.name}, your outstanding with us is ${formatPaise(dueMinor)}${overdueMinor > 0 ? ` (${formatPaise(overdueMinor)} overdue)` : ''}. Kindly arrange the payment. Thank you.`;
    return `https://wa.me/${phone ? `91${phone}` : ''}?text=${encodeURIComponent(text)}`;
  };

  const selectedBuyer = ledger?.customer ?? buyers.find((c) => c.id === buyerId) ?? null;

  return (
    <div className="wsb">
      <header className="wsb-top">
        <div className="wsb-top-title">
          <span className="wsb-top-icon"><BookOpen size={20} /></span>
          <div>
            <h2>Wholesale Bills &amp; Khata</h2>
            <span>Bills, payments received, returns and each buyer's outstanding</span>
          </div>
        </div>
        <div className="wsb-top-actions">
          <div className="wsb-tabs">
            <button type="button" className={tab === 'bills' ? 'on' : ''} onClick={() => setTab('bills')}><FileText size={14} /> Bills</button>
            <button type="button" className={tab === 'khata' ? 'on' : ''} onClick={() => setTab('khata')}><Users size={14} /> Buyer Khata</button>
          </div>
          {onNewBill && <button type="button" className="wsb-btn primary" onClick={onNewBill}><Plus size={15} /> New Bill</button>}
        </div>
      </header>

      {error && (
        <div className="wsb-alert"><AlertTriangle size={16} /><span>{error}</span><button type="button" onClick={() => setError(null)}><X size={14} /></button></div>
      )}
      {notice && (
        <div className="wsb-alert ok"><span>{notice}</span><button type="button" onClick={() => setNotice(null)}><X size={14} /></button></div>
      )}

      {tab === 'bills' ? (
        <>
          <div className="wsb-tiles">
            <div className="wsb-tile"><span>Bills</span><b>{summary.bills}</b><small>in this view</small></div>
            <div className="wsb-tile"><span>Billed</span><b>{formatPaise(summary.billed)}</b><small>{summary.returns > 0 ? `Returns ${formatPaise(summary.returns)}` : 'No returns'}</small></div>
            <div className="wsb-tile"><span>Received</span><b className="green">{formatPaise(summary.received)}</b><small>{summary.billed > 0 ? `${Math.round((summary.received / summary.billed) * 100)}% collected` : '—'}</small></div>
            <div className="wsb-tile"><span>Outstanding</span><b className="amber">{formatPaise(summary.due)}</b><small>on credit</small></div>
            <div className="wsb-tile"><span>Overdue</span><b className="red">{formatPaise(summary.overdue)}</b><small>past due date</small></div>
          </div>

          <section className="wsb-card">
            <div className="wsb-filters">
              <div className="wsb-chips">
                {DATE_PRESETS.map((p) => (
                  <button key={p.id} type="button" className={datePreset === p.id ? 'on' : ''} onClick={() => setDatePreset(p.id)}>{p.label}</button>
                ))}
              </div>
              {datePreset === 'custom' && (
                <div className="wsb-dates">
                  <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
                  <span>to</span>
                  <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
                </div>
              )}
              <div className="wsb-pick sm">
                <Search size={15} />
                <input value={search} placeholder="Bill no., buyer or phone" onChange={(e) => setSearch(e.target.value)} />
                {search && <button type="button" className="wsb-icon xs" onClick={() => setSearch('')}><X size={13} /></button>}
              </div>
            </div>
            <div className="wsb-chips sub">
              {STATUS.map((s) => (
                <button key={s.id} type="button" className={status === s.id ? 'on' : ''} onClick={() => setStatus(s.id)}>{s.label}</button>
              ))}
            </div>

            <div className="wsb-grid-wrap">
              <table className="wsb-table">
                <thead>
                  <tr>
                    <th>Bill</th>
                    <th>Buyer</th>
                    <th className="r">Amount</th>
                    <th className="r">Received</th>
                    <th className="r">Balance</th>
                    <th>Due date</th>
                    <th>Status</th>
                    <th className="r">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr className="empty"><td colSpan={8}>Loading bills…</td></tr>
                  ) : shown.length === 0 ? (
                    <tr className="empty"><td colSpan={8}><FileText size={26} /><div>No wholesale bills for this filter.</div></td></tr>
                  ) : shown.map((inv) => {
                    const live = isLive(inv);
                    const od = isOverdue(inv);
                    return (
                      <tr key={inv.id} className={`click${live ? '' : ' dim'}`} onClick={() => openDetail(inv.id)}>
                        <td><b>{inv.number}</b><small>{dateText(inv.bdate)}</small></td>
                        <td><b>{inv.customerCompany || inv.customerName}</b><small>{[inv.customerGstin || 'Unregistered', inv.intra ? 'CGST+SGST' : 'IGST'].join(' · ')}</small></td>
                        <td className="r strong">{inv.kind === 'credit_note' ? '−' : ''}{formatPaise(inv.totalMinor)}</td>
                        <td className="r">{inv.kind === 'sale' ? formatPaise(inv.paidMinor) : '—'}</td>
                        <td className={`r strong${inv.balanceMinor > 0 && live ? ' amber' : ''}`}>{inv.kind === 'sale' && live ? formatPaise(inv.balanceMinor) : '—'}</td>
                        <td className={od ? 'red strong' : ''}>
                          {inv.kind === 'sale' && inv.dueDate && inv.balanceMinor > 0 && live
                            ? <>{dateText(inv.dueDate)}{od && <small>{daysBetween(inv.dueDate, todayYmd())} days late</small>}</>
                            : '—'}
                        </td>
                        <td><StatusPill inv={inv} /></td>
                        <td className="r nowrap" onClick={(e) => e.stopPropagation()}>
                          {inv.kind === 'sale' && live && inv.balanceMinor > 0 && (
                            <button type="button" className="wsb-act" title="Receive payment" onClick={() => startPayBill(inv)}><IndianRupee size={15} /></button>
                          )}
                          {inv.kind === 'sale' && live && (
                            <button type="button" className="wsb-act" title="Return goods (credit note)" onClick={() => openReturn(inv.id)}><RotateCcw size={15} /></button>
                          )}
                          <button type="button" className="wsb-act" title="Print bill" onClick={() => printWholesaleBill(inv.id)}><Printer size={15} /></button>
                          <button type="button" className="wsb-act" title="Download PDF" onClick={() => downloadWholesaleBillPdf(inv.id)}><Download size={15} /></button>
                          <a className="wsb-act" title="Send on WhatsApp" href={buildWholesaleWhatsAppUrl(inv)} target="_blank" rel="noreferrer"><MessageCircle size={15} /></a>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <div className="wsb-split">
          <section className="wsb-card wsb-buyers">
            <div className="wsb-card-h"><span>Buyers</span><small>Total due {formatPaise(totalDue)}</small></div>
            <div className="wsb-pick sm">
              <Search size={15} />
              <input value={buyerSearch} placeholder="Search buyer" onChange={(e) => setBuyerSearch(e.target.value)} />
            </div>
            <div className="wsb-buyer-list">
              {buyerList.length === 0 ? <div className="wsb-drop-empty">No buyers yet.</div> : buyerList.map((c) => {
                const limit = c.creditLimitMinor || 0;
                const used = limit > 0 ? Math.min(100, Math.round((c.unpaidInvoicesMinor / limit) * 100)) : 0;
                return (
                  <button key={c.id} type="button" className={`wsb-buyer-row${buyerId === c.id ? ' on' : ''}`} onClick={() => setBuyerId(c.id)}>
                    <div className="top">
                      <b>{c.companyName || c.name}</b>
                      <span className={c.unpaidInvoicesMinor > 0 ? 'amber' : 'green'}>{c.unpaidInvoicesMinor > 0 ? formatPaise(c.unpaidInvoicesMinor) : 'No dues'}</span>
                    </div>
                    <small>{[c.phone, c.gstin || 'Unregistered'].filter(Boolean).join(' · ')}</small>
                    {limit > 0 && (
                      <div className="wsb-bar" title={`${used}% of credit limit used`}><i style={{ width: `${used}%` }} className={used >= 90 ? 'red' : used >= 60 ? 'amber' : ''} /></div>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="wsb-card wsb-statement">
            {!buyerId || !selectedBuyer ? (
              <div className="wsb-placeholder"><Users size={30} /><div>Pick a buyer to see their khata.</div></div>
            ) : (
              <>
                <div className="wsb-stmt-h">
                  <div>
                    <h3>{selectedBuyer.companyName || selectedBuyer.name}</h3>
                    <small>
                      {[selectedBuyer.contactPerson, selectedBuyer.phone, selectedBuyer.gstin ? `GSTIN ${selectedBuyer.gstin}` : 'Unregistered', selectedBuyer.drugLicenceNo ? `DL ${selectedBuyer.drugLicenceNo}` : '']
                        .filter(Boolean).join(' · ')}
                    </small>
                  </div>
                  <div className="wsb-top-actions">
                    {ledger && ledger.outstandingMinor > 0 && selectedBuyer.phone && (
                      <a className="wsb-btn" href={reminderUrl(selectedBuyer, ledger.outstandingMinor, ledger.overdueMinor)} target="_blank" rel="noreferrer">
                        <MessageCircle size={15} /> Send reminder
                      </a>
                    )}
                    <button
                      type="button"
                      className="wsb-btn primary"
                      disabled={!ledger || ledger.outstandingMinor <= 0}
                      onClick={() => ledger && startPayBuyer(selectedBuyer.id, selectedBuyer.companyName || selectedBuyer.name, ledger.outstandingMinor)}
                    >
                      <IndianRupee size={15} /> Receive payment
                    </button>
                  </div>
                </div>
                <div className="wsb-tiles four">
                  <div className="wsb-tile"><span>Outstanding</span><b className="amber">{formatPaise(ledger?.outstandingMinor ?? 0)}</b></div>
                  <div className="wsb-tile"><span>Overdue</span><b className="red">{formatPaise(ledger?.overdueMinor ?? 0)}</b></div>
                  <div className="wsb-tile"><span>Credit limit</span><b>{selectedBuyer.creditLimitMinor ? formatPaise(selectedBuyer.creditLimitMinor) : 'No limit'}</b></div>
                  <div className="wsb-tile"><span>Credit days</span><b>{selectedBuyer.creditDays ? `${selectedBuyer.creditDays} days` : '—'}</b></div>
                </div>
                <div className="wsb-grid-wrap">
                  <table className="wsb-table">
                    <thead>
                      <tr><th>Date</th><th>Particulars</th><th className="r">Debit (Bill)</th><th className="r">Credit (Paid / Return)</th><th className="r">Balance</th></tr>
                    </thead>
                    <tbody>
                      {ledgerLoading && !ledger ? (
                        <tr className="empty"><td colSpan={5}>Loading khata…</td></tr>
                      ) : !ledger || ledger.entries.length === 0 ? (
                        <tr className="empty"><td colSpan={5}>No bills for this buyer yet.</td></tr>
                      ) : [...ledger.entries].reverse().map((e, i) => (
                        <tr key={i} className={e.invoiceId ? 'click' : ''} onClick={() => e.invoiceId && openDetail(e.invoiceId)}>
                          <td className="nowrap">{dateText(e.date)}</td>
                          <td>
                            <b>{e.type === 'bill' ? `Bill ${e.ref}` : e.type === 'credit_note' ? `Credit note ${e.ref}` : `Payment · ${e.ref}`}</b>
                            <small className={e.overdue ? 'red' : ''}>{e.overdue ? `Overdue · ${formatPaise(e.balanceDueMinor)} unpaid` : e.note}</small>
                          </td>
                          <td className="r">{e.debitMinor ? formatPaise(e.debitMinor) : ''}</td>
                          <td className="r green">{e.creditMinor ? formatPaise(e.creditMinor) : ''}</td>
                          <td className="r strong">{formatPaise(e.runningMinor)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* Bill drawer */}
      {detail && (
        <div className="wsb-drawer-back" onClick={() => setDetail(null)}>
          <aside className="wsb-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="wsb-drawer-h">
              <div>
                <h3>{detail.invoice.kind === 'credit_note' ? 'Credit note' : 'Bill'} {detail.invoice.number} <StatusPill inv={detail.invoice} /></h3>
                <small>{detail.invoice.customerCompany || detail.invoice.customerName} · {dateText(detail.invoice.bdate)}</small>
              </div>
              <button type="button" className="wsb-icon" onClick={() => setDetail(null)}><X size={18} /></button>
            </div>
            <div className="wsb-kv two">
              <span>GSTIN</span><b>{detail.invoice.customerGstin || 'Unregistered'}</b>
              <span>Tax</span><b>{detail.invoice.intra ? 'CGST + SGST' : 'IGST'}</b>
              {detail.invoice.orderRef && <><span>Order ref.</span><b>{detail.invoice.orderRef}</b></>}
              {detail.invoice.dueDate && <><span>Due date</span><b className={isOverdue(detail.invoice) ? 'red' : ''}>{dateText(detail.invoice.dueDate)}</b></>}
              {detail.invoice.voidReason && <><span>Void reason</span><b>{detail.invoice.voidReason}</b></>}
            </div>
            <div className="wsb-drawer-actions">
              <button type="button" className="wsb-btn primary" onClick={() => printWholesaleBill(detail.invoice.id)}><Printer size={15} /> Print</button>
              <button type="button" className="wsb-btn" onClick={() => downloadWholesaleBillPdf(detail.invoice.id)}><Download size={15} /> PDF</button>
              <a className="wsb-btn" href={buildWholesaleWhatsAppUrl(detail.invoice)} target="_blank" rel="noreferrer"><MessageCircle size={15} /> WhatsApp</a>
              {detail.invoice.kind === 'sale' && isLive(detail.invoice) && detail.invoice.balanceMinor > 0 && (
                <button type="button" className="wsb-btn" onClick={() => startPayBill(detail.invoice)}><IndianRupee size={15} /> Receive</button>
              )}
              {detail.invoice.kind === 'sale' && isLive(detail.invoice) && (
                <>
                  <button type="button" className="wsb-btn" onClick={() => openReturn(detail.invoice.id)}><RotateCcw size={15} /> Return</button>
                  <button type="button" className="wsb-btn danger" onClick={() => { setVoidReason(''); setVoidInv(detail.invoice); }}><Ban size={15} /> Void</button>
                </>
              )}
            </div>
            <div className="wsb-grid-wrap boxed">
              <table className="wsb-table compact">
                <thead><tr><th>Medicine</th><th>Batch</th><th>Exp</th><th className="r">Qty</th><th className="r">Free</th><th className="r">Rate</th><th className="r">Amount</th></tr></thead>
                <tbody>
                  {detail.lines.map((l) => (
                    <tr key={l.id}>
                      <td><b>{l.name}</b><small>{[l.company, l.pack, l.discountBp ? `Disc ${l.discountBp / 100}%` : '', `GST ${l.taxRateBp / 100}%`].filter(Boolean).join(' · ')}</small></td>
                      <td>{l.batchNo || '-'}</td>
                      <td className="nowrap">{expShort(l.expiry)}</td>
                      <td className="r">{formatStockUnit(l.qtyMilli, l.unit)}</td>
                      <td className="r">{l.freeQtyMilli ? formatStockUnit(l.freeQtyMilli, l.unit) : '-'}</td>
                      <td className="r">{formatPaise(l.priceMinor)}</td>
                      <td className="r strong">{formatPaise(l.totalMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="wsb-drawer-totals">
              <div><span>Taxable value</span><b>{formatPaise(detail.invoice.taxableMinor)}</b></div>
              <div><span>{detail.invoice.intra ? 'CGST + SGST' : 'IGST'}</span><b>{formatPaise(detail.invoice.cgstMinor + detail.invoice.sgstMinor + detail.invoice.igstMinor)}</b></div>
              {detail.invoice.discountMinor > 0 && <div><span>Discount given</span><b>{formatPaise(detail.invoice.discountMinor)}</b></div>}
              <div className="big"><span>Net amount</span><b>{formatPaise(detail.invoice.totalMinor)}</b></div>
              {detail.invoice.kind === 'sale' && (
                <>
                  <div><span>Received</span><b className="green">{formatPaise(detail.invoice.paidMinor)}</b></div>
                  <div><span>Balance</span><b className="amber">{formatPaise(detail.invoice.balanceMinor)}</b></div>
                </>
              )}
            </div>
            {detail.payments.length > 0 && (
              <div className="wsb-pays">
                <div className="wsb-card-h"><span>Payments</span></div>
                {detail.payments.map((p) => (
                  <div key={p.id} className={p.status !== 'posted' ? 'dim' : ''}>
                    <span>{dateText(p.bdate)} · {p.method.toUpperCase()}{p.reference ? ` · ${p.reference}` : ''}{p.status !== 'posted' ? ' · reversed' : ''}</span>
                    <b>{formatPaise(p.amountMinor)}</b>
                  </div>
                ))}
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Receive payment */}
      {(payInv || payBuyer) && (
        <div className="ws-modal-backdrop" onClick={() => { setPayInv(null); setPayBuyer(null); }}>
          <form className="ws-modal-card wsb-modal" onClick={(e) => e.stopPropagation()} onSubmit={submitPayment}>
            <div className="wsb-modal-h">
              <h3><IndianRupee size={18} /> Receive payment</h3>
              <button type="button" className="wsb-icon" onClick={() => { setPayInv(null); setPayBuyer(null); }}><X size={18} /></button>
            </div>
            <p className="wsb-sub">
              {payInv
                ? <>Bill <b>{payInv.number}</b> · {payInv.customerCompany || payInv.customerName} · due {formatPaise(payInv.balanceMinor)}</>
                : <><b>{payBuyer!.name}</b> · total due {formatPaise(payBuyer!.dueMinor)}. Goes to the oldest unpaid bills first.</>}
            </p>
            <div className="wsb-modes">
              {(['cash', 'upi', 'cheque', 'bank', 'card'] as PayMethod[]).map((m) => (
                <button key={m} type="button" className={payMethod === m ? 'on' : ''} onClick={() => setPayMethod(m)}>
                  {m === 'upi' ? 'UPI' : m === 'bank' ? 'Bank / NEFT' : m[0].toUpperCase() + m.slice(1)}
                </button>
              ))}
            </div>
            <div className="wsb-form two">
              <label>Amount (₹)<input autoFocus inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value.replace(/[^\d.]/g, ''))} /></label>
              <label>{payMethod === 'cheque' ? 'Cheque no.' : 'Reference / UTR'}<input value={payRef} maxLength={100} onChange={(e) => setPayRef(e.target.value)} /></label>
            </div>
            <div className="wsb-modal-f">
              <button type="button" className="wsb-btn" onClick={() => { setPayInv(null); setPayBuyer(null); }}>Cancel</button>
              <button type="submit" className="wsb-btn primary" disabled={busy || num(payAmount) <= 0}>{busy ? 'Saving…' : `Save ${num(payAmount) > 0 ? formatPaise(Math.round(num(payAmount) * 100)) : ''}`}</button>
            </div>
          </form>
        </div>
      )}

      {/* Return / credit note */}
      {returnOf && (
        <div className="ws-modal-backdrop" onClick={() => setReturnOf(null)}>
          <form className="ws-modal-card wide wsb-modal" onClick={(e) => e.stopPropagation()} onSubmit={submitReturn}>
            <div className="wsb-modal-h">
              <h3><RotateCcw size={18} /> Return goods · {returnOf.invoice.number}</h3>
              <button type="button" className="wsb-icon" onClick={() => setReturnOf(null)}><X size={18} /></button>
            </div>
            <p className="wsb-sub">Enter how much of each medicine is coming back. A credit note is made and the bill's balance goes down.</p>
            <div className="wsb-grid-wrap boxed">
              <table className="wsb-table compact">
                <thead><tr><th>Medicine</th><th>Batch</th><th className="r">Billed</th><th className="r">Rate</th><th className="r">Return qty</th></tr></thead>
                <tbody>
                  {returnOf.lines.map((l) => (
                    <tr key={l.id}>
                      <td><b>{l.name}</b>{l.freeQtyMilli ? <small>+ {formatStockUnit(l.freeQtyMilli, l.unit)} free</small> : null}</td>
                      <td>{l.batchNo || '-'}</td>
                      <td className="r">{formatStockUnit(l.qtyMilli, l.unit)}</td>
                      <td className="r">{formatPaise(l.priceMinor)}</td>
                      <td className="r">
                        <input
                          className="num"
                          inputMode="decimal"
                          placeholder="0"
                          value={returnQty[l.id] ?? ''}
                          onChange={(e) => setReturnQty({ ...returnQty, [l.id]: e.target.value.replace(/[^\d.]/g, '') })}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="wsb-row">
              <button type="button" className="wsb-link" onClick={() => setReturnQty(Object.fromEntries(returnOf.lines.map((l) => [l.id, String(l.qtyMilli / 1000)])))}>Return everything</button>
              <label className="wsb-check"><input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} /> Put the goods back into stock (same batches)</label>
            </div>
            <div className="wsb-form two">
              <label className="full">Reason<input value={returnReason} maxLength={300} placeholder="e.g. Near expiry, damaged, wrong item" onChange={(e) => setReturnReason(e.target.value)} /></label>
            </div>
            <div className="wsb-modal-f">
              <button type="button" className="wsb-btn" onClick={() => setReturnOf(null)}>Cancel</button>
              <button type="submit" className="wsb-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Make credit note'}</button>
            </div>
          </form>
        </div>
      )}

      {/* Void */}
      {voidInv && (
        <div className="ws-modal-backdrop" onClick={() => setVoidInv(null)}>
          <form className="ws-modal-card wsb-modal" onClick={(e) => e.stopPropagation()} onSubmit={submitVoid}>
            <div className="wsb-modal-h">
              <h3><Ban size={18} /> Void bill {voidInv.number}</h3>
              <button type="button" className="wsb-icon" onClick={() => setVoidInv(null)}><X size={18} /></button>
            </div>
            <div className="wsb-note bad">
              The bill is cancelled: payments on it are reversed, the buyer's balance is cleared and every medicine goes back into its batch. This cannot be undone.
            </div>
            <div className="wsb-form two">
              <label className="full">Reason *<input autoFocus value={voidReason} maxLength={250} onChange={(e) => setVoidReason(e.target.value)} /></label>
            </div>
            <div className="wsb-modal-f">
              <button type="button" className="wsb-btn" onClick={() => setVoidInv(null)}>Keep bill</button>
              <button type="submit" className="wsb-btn danger-solid" disabled={busy || !voidReason.trim()}>{busy ? 'Voiding…' : 'Void bill'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
