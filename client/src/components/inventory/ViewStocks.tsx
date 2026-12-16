import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Plus, Search, Settings } from 'lucide-react';
import { addStockBatch, fetchStockDetail, fetchStocks, updateBatchLoosePrice, updateProductImage, type Item, type Party, type StockDetail, type StockProduct, type StockSummary, type SupplierOrderLine } from '../../api.ts';
import { computeDefaultLoosePriceText, formatExpiry, splitQty, validateStockRow, type StockField, type StockRow } from '../../../../shared/stockImport.ts';
import { ProductImage } from './ProductImage.tsx';
import { ErrorBox, Field, ModalShell, SearchSelect } from './ProductSettingsModals.tsx';
import { SupplierOrderModal } from './SupplierOrderModal.tsx';
import './ProductSettings.css';
import './BulkUploadStock.css';

interface Props {
  /** The app's product list: when it reloads, the stock list reloads too. */
  items: Item[];
  suppliers: Party[];
  showToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
  onAddItem: () => void;
  onEditItem?: (item: Item) => void;
  onReloadItems: () => void;
}

const TABS = ['BATCHES', 'PURCHASES', 'SALES', 'TIMELINE', 'SUBSTITUTE', 'BRANCH STK', 'DISTRIBUTOR'] as const;
type Tab = (typeof TABS)[number];
const ROWS_PER_STEP = 60;

const FILTERS = { all: 'All Products', in: 'In Stock', out: 'Out of Stock', expired: 'Has Expired Batches', soon: 'Expiring in 90 Days' } as const;
const SORTS = { name: 'Name (A to Z)', stock: 'Stock (High to Low)', stockLow: 'Stock (Low to High)', expiry: 'Expiry (Soonest)', value: 'Stock Value (High to Low)', mrp: 'MRP (High to Low)' } as const;

const rupees = (minor: number) => `₹${(minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const formatSimpleStock = (milli: number, pack: number, compact = false) => {
  const safePack = pack >= 1 ? pack : 1;
  const q = splitQty(milli, safePack);
  const totalUnits = Math.round((Math.abs(milli) * safePack) / 1000) * (milli < 0 ? -1 : 1);
  if (safePack <= 1) {
    return `${totalUnits} ${Math.abs(totalUnits) === 1 ? 'unit' : 'units'}`;
  }
  if (totalUnits === 0) return compact ? '0 units' : '0 units (0 packs)';
  if (q.packs === 0) return `${q.units} loose ${Math.abs(q.units) === 1 ? 'unit' : 'units'}`;
  if (q.units === 0) {
    return compact
      ? `${q.packs}p (${totalUnits}u)`
      : `${q.packs} ${Math.abs(q.packs) === 1 ? 'pack' : 'packs'} (${totalUnits} units)`;
  }
  return compact
    ? `${q.packs}p + ${q.units}u (${totalUnits})`
    : `${q.packs} ${Math.abs(q.packs) === 1 ? 'pack' : 'packs'} + ${q.units} loose (${totalUnits} units)`;
};
const day = (iso: string | null) => (iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString('en-GB') : '-');
const KINDS: Record<string, string> = { opening: 'Stock added', purchase: 'Purchase', sale: 'Sale', return: 'Return', adjust: 'Adjustment', transfer: 'Transfer' };

export const ViewStocks: React.FC<Props> = ({ items, suppliers, showToast, onAddItem, onEditItem, onReloadItems }) => {
  const [products, setProducts] = useState<StockProduct[]>([]);
  const [summary, setSummary] = useState<StockSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<keyof typeof FILTERS>('all');
  const [sort, setSort] = useState<keyof typeof SORTS>('name');
  const [rowLimit, setRowLimit] = useState(ROWS_PER_STEP);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<StockDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [showShortbookOrderModal, setShowShortbookOrderModal] = useState(false);
  const [tab, setTab] = useState<Tab>('BATCHES');
  const [showZero, setShowZero] = useState(false);
  const [addingBatch, setAddingBatch] = useState(false);
  const [shortbookIds, setShortbookIds] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('pharmacy_shortbook_ids') || '[]'); } catch { return []; }
  });
  const listRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetchStocks();
      setProducts(res.products);
      setSummary(res.summary);
      setLoadError(null);
    } catch (err: any) {
      setLoadError(err?.message || 'The stock could not be loaded.');
    }
  }, []);
  useEffect(() => { load(); }, [load, items]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const soon = new Date(Date.now() + 90 * 86400_000).toISOString().slice(0, 10);
    const now = new Date().toISOString().slice(0, 10);
    const keep = products.filter((p) =>
      (!q || [p.name, p.company, p.composition, p.location].some((v) => v?.toLowerCase().includes(q))) &&
      (filter === 'all' || (filter === 'in' && p.stockMilli > 0) || (filter === 'out' && p.stockMilli <= 0) || (filter === 'expired' && p.expiredBatches > 0) ||
        (filter === 'soon' && p.stockMilli > 0 && p.expiry !== null && p.expiry >= now && p.expiry <= soon)));
    const by: Record<keyof typeof SORTS, (a: StockProduct, b: StockProduct) => number> = {
      name: () => 0, // the server already sorts by name
      stock: (a, b) => b.stockMilli - a.stockMilli, stockLow: (a, b) => a.stockMilli - b.stockMilli,
      expiry: (a, b) => (a.expiry ?? '9999').localeCompare(b.expiry ?? '9999'), value: (a, b) => b.valueMinor - a.valueMinor, mrp: (a, b) => b.mrpMinor - a.mrpMinor,
    };
    return keep.sort(by[sort]);
  }, [products, search, filter, sort]);

  // Keep a product open: the selected one while it is listed, else the first.
  useEffect(() => {
    if (rows.length > 0 && !rows.some((p) => p.id === selectedId)) setSelectedId(rows[0].id);
    if (rows.length === 0) setSelectedId(null);
  }, [rows, selectedId]);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    let current = true;
    setDetailError(null);
    fetchStockDetail(selectedId)
      .then((d) => { if (current) setDetail(d); })
      .catch((err) => { if (current) { setDetail(null); setDetailError(err?.message || 'The product could not be loaded.'); } });
    return () => { current = false; };
  }, [selectedId, products]);

  const resetList = () => { setRowLimit(ROWS_PER_STEP); listRef.current?.scrollTo({ top: 0 }); };
  const select = (id: string) => { setSelectedId(id); setTab('BATCHES'); };
  const shown = detail && detail.product.id === selectedId ? detail : null;
  const selectedItem = useMemo(() => (shown ? items.find((i) => i.id === shown.product.id) ?? null : null), [items, shown]);

  const toggleShortbook = (id: string, name: string) => {
    setShortbookIds((prev) => {
      const exists = prev.includes(id);
      const next = exists ? prev.filter((x) => x !== id) : [...prev, id];
      try { localStorage.setItem('pharmacy_shortbook_ids', JSON.stringify(next)); } catch {}
      showToast(exists ? `Removed ${name} from Shortbook` : `Added ${name} to Shortbook`, exists ? 'info' : 'success');
      return next;
    });
  };

  useEffect(() => {
    if (!selectedItem || !onEditItem) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F4') {
        e.preventDefault();
        onEditItem(selectedItem);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedItem, onEditItem]);

  return (
    <div className="vs-page">
      <section className="card vs-list" aria-label="Products in stock">
        <div className="vs-summary">
          <div><strong>Stock on hand</strong><small>SKU: {summary?.skuCount ?? '-'}</small></div>
          <div className="vs-right" title="Quantity × purchase rate of every batch"><strong>{summary ? rupees(summary.stockValueMinor) : '-'}</strong><small>Stock Value</small></div>
        </div>
        <div className="vs-controls">
          <select className="form-input" aria-label="Filter" value={filter} onChange={(e) => { setFilter(e.target.value as keyof typeof FILTERS); resetList(); }}>
            {Object.entries(FILTERS).map(([k, v]) => <option key={k} value={k}>{k === 'all' ? 'Filter: All' : v}</option>)}
          </select>
          <select className="form-input" aria-label="Sort" value={sort} onChange={(e) => { setSort(e.target.value as keyof typeof SORTS); resetList(); }}>
            {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{k === 'name' ? 'Sort: Name' : v}</option>)}
          </select>
          <div className="ps-search">
            <input className="form-input" aria-label="Search" placeholder="Search products" autoComplete="off" value={search} onChange={(e) => { setSearch(e.target.value); resetList(); }} />
            <Search size={16} aria-hidden="true" />
          </div>
        </div>
        <div
          className="vs-rows"
          ref={listRef}
          onScroll={(e) => {
            const t = e.currentTarget;
            if (rowLimit < rows.length && t.scrollTop + t.clientHeight > t.scrollHeight - 500) setRowLimit((n) => n + ROWS_PER_STEP);
          }}
        >
          {rows.slice(0, rowLimit).map((p) => (
            <button key={p.id} type="button" className={`vs-row ${p.id === selectedId ? 'on' : ''}`} aria-pressed={p.id === selectedId} onClick={() => select(p.id)}>
              <ProductImage name={p.name} imageUrl={p.imageUrl} />
              <span className="vs-row-main">
                <strong>{p.name}</strong>
                <small>{p.company || '-'}</small>
                <span className="vs-row-line">
                  <span className={`vs-pill ${p.stockMilli > 0 ? 'in' : 'out'}`}>{p.stockMilli > 0 ? 'In Stock' : 'Out of Stock'}</span>
                  <small>Pack of {p.unitsPerPack}</small>
                </span>
                {p.expiredBatches > 0 && <span className="vs-expired">{p.expiredBatches} expired {p.expiredBatches === 1 ? 'batch' : 'batches'} : {formatSimpleStock(p.expiredMilli, p.unitsPerPack, true)}</span>}
              </span>
              <span className="vs-row-side"><strong>{rupees(p.mrpMinor)}</strong><small>Exp : {formatExpiry(p.expiry)}</small><span>{formatSimpleStock(p.stockMilli, p.unitsPerPack, true)}</span></span>
            </button>
          ))}
          {rows.length === 0 && <div className="ps-empty">{loadError ? <>{loadError} <button type="button" className="ps-link" onClick={load}>Try again</button></> : !summary ? 'Loading stock…' : products.length === 0 ? 'No products yet. Use Bulk Upload Stock or add an item.' : 'No products match.'}</div>}
        </div>
        <div className="vs-add" style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-primary" onClick={onAddItem} style={{ flex: 1 }}>
            <Plus size={16} aria-hidden="true" /> Add New Item
          </button>
          {shortbookIds.length > 0 && (
            <button
              type="button"
              className="btn"
              onClick={() => setShowShortbookOrderModal(true)}
              title="Generate a Supplier Order slip for Shortbook items"
              style={{
                background: '#EAE5EA',
                color: '#49364A',
                border: '1px solid #DDD6DE',
                fontWeight: 700,
                padding: '0.5rem 0.85rem',
                borderRadius: '8px',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              Order Shortbook ({shortbookIds.length})
            </button>
          )}
        </div>
      </section>

      <section className="card vs-detail" aria-label="Product details">
        {!shown ? <div className="ps-empty">{detailError ?? (selectedId ? 'Loading product…' : 'Select a product to see its stock.')}</div> : (
          <>
            {(() => {
              const rawSched = String((selectedItem?.custom as any)?.f_schedule || '').trim();
              const sched = rawSched && rawSched.toLowerCase() !== 'none' ? rawSched.toUpperCase() : null;
              const isRx = Boolean(sched || shown.product.composition);
              const isShortlisted = shortbookIds.includes(shown.product.id);
              return (
                <div className="vs-header-top">
                  <div className="vs-title">
                    <ProductImage
                      key={shown.product.id}
                      name={shown.product.name}
                      imageUrl={shown.product.imageUrl}
                      onChange={async (imageUrl) => {
                        const { id, name } = shown.product;
                        await updateProductImage(id, imageUrl);
                        setDetail((d) => (d && d.product.id === id ? { ...d, product: { ...d.product, imageUrl } } : d));
                        setProducts((list) => list.map((x) => (x.id === id ? { ...x, imageUrl } : x)));
                        showToast(imageUrl ? `Image saved for ${name}` : `Image removed from ${name}`, 'success');
                        onReloadItems();
                      }}
                      onError={(message) => showToast(message, 'error')}
                    />
                    <div className="vs-title-info">
                      <div className="vs-title-top-row">
                        <div className="vs-title-meta">
                          <div className="vs-name-row">
                            <h2>{shown.product.name}</h2>
                            {shown.product.stockMilli > 0 && (
                              <span className="vs-verified-badge" title="In Stock & Verified">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                                  <path
                                    d="M12 2.25l2.24 1.62 2.75-.34 1.11 2.53 2.53 1.11-.34 2.75L21.75 12l-1.62 2.24.34 2.75-2.53 1.11-1.11 2.53-2.75-.34L12 21.75l-2.24-1.62-2.75.34-1.11-2.53-2.53-1.11.34-2.75L2.25 12l1.62-2.24-.34-2.75 2.53-1.11 1.11-2.53 2.75.34L12 2.25z"
                                    fill="#16865F"
                                  />
                                  <path
                                    d="M8.75 12.25l2.2 2.2 4.5-4.7"
                                    stroke="#FFFFFF"
                                    strokeWidth="2.2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  />
                                </svg>
                              </span>
                            )}
                          </div>
                          <p className="vs-company">{shown.product.company || '-'}</p>
                          {(isRx || shown.product.composition) && (
                            <div className="vs-comp-row">
                              {isRx && <span className="vs-rx-badge" title="Prescription Medicine">Rx</span>}
                              {sched && <span className="vs-sched-badge" title={`Schedule ${sched}`}>{sched}</span>}
                              {shown.product.composition && <span className="vs-comp-text">{shown.product.composition}</span>}
                            </div>
                          )}
                        </div>
                        <div className="vs-header-actions">
                          <button
                            type="button"
                            className={`vs-shortbook-btn ${isShortlisted ? 'active' : ''}`}
                            onClick={() => toggleShortbook(shown.product.id, shown.product.name)}
                            title={isShortlisted ? 'Remove from Shortbook' : 'Add to Shortbook'}
                          >
                            <Check size={15} strokeWidth={2.75} aria-hidden="true" />
                            <span>Shortbook</span>
                          </button>
                          {onEditItem && selectedItem && (
                            <button
                              type="button"
                              className="btn btn-primary vs-settings-btn"
                              onClick={() => onEditItem(selectedItem)}
                              title="Open Product Settings (F4)"
                            >
                              <Settings size={15} aria-hidden="true" />
                              <span>Settings (F4)</span>
                            </button>
                          )}
                        </div>
                      </div>
                      <dl className="vs-stats">
                        {([
                          ['PACK', `${shown.product.unitsPerPack}'s`], ['EXPIRY', formatExpiry(shown.product.expiry)], ['LOCATION', shown.product.location || '-'], ['MRP', rupees(shown.product.mrpMinor)],
                          ['PURC RATE', rupees(shown.product.costMinor)], ['NET RATE', rupees(shown.product.netRateMinor)], ['SALE RATE', rupees(shown.product.priceMinor)],
                          ['STOCK', formatSimpleStock(shown.product.stockMilli, shown.product.unitsPerPack)],
                        ] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
                      </dl>
                    </div>
                  </div>
                </div>
              );
            })()}
            <div className="vs-tabs" role="tablist">
              {TABS.map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>)}
              {tab === 'BATCHES' && <label className="vs-zero"><input type="checkbox" checked={showZero} onChange={(e) => setShowZero(e.target.checked)} /> Show Zero Qty Batches</label>}
            </div>
            <div className="vs-tab-body" role="tabpanel" aria-label={tab}>
              <DetailTab
                tab={tab}
                detail={shown}
                showZero={showZero}
                onSelect={select}
                onSaveLoosePrice={async (batchId, loosePriceMinor) => {
                  try {
                    await updateBatchLoosePrice(shown.product.id, batchId, loosePriceMinor);
                    showToast('Loose price updated for batch.', 'success');
                    await Promise.all([select(shown.product.id), load()]);
                    onReloadItems();
                  } catch (err: any) {
                    showToast(err?.message || 'Could not update loose price.', 'error');
                  }
                }}
              />
            </div>
            <div className="vs-add">
              <button type="button" className="btn btn-primary" disabled={!shown.product.canAddBatch} title={shown.product.canAddBatch ? undefined : 'This product has several sizes or colours. Add its stock from Purchases.'} onClick={() => setAddingBatch(true)}><Plus size={16} aria-hidden="true" /> Add New Batch</button>
            </div>
          </>
        )}
      </section>

      {addingBatch && shown && (
        <AddBatchModal
          detail={shown}
          suppliers={suppliers}
          onClose={() => setAddingBatch(false)}
          onSaved={() => { setAddingBatch(false); showToast(`New batch added to ${shown.product.name}`, 'success'); load(); onReloadItems(); }}
        />
      )}

      <SupplierOrderModal
        isOpen={showShortbookOrderModal}
        onClose={() => setShowShortbookOrderModal(false)}
        items={items}
        suppliers={suppliers}
        initialLines={shortbookIds
          .map((id): SupplierOrderLine | null => {
            const p = products.find((pr) => pr.id === id);
            const it = items.find((i) => i.id === id);
            if (!p && !it) return null;
            return {
              itemId: id,
              itemName: p?.name || it?.name || 'Product',
              company: p?.company || it?.company || null,
              sku: it?.sku || null,
              hsn: p?.hsn || it?.hsn || null,
              unitsPerPack: p?.unitsPerPack || it?.unitsPerPack || 1,
              orderPacks: 5,
              unitCostMinor: p?.costMinor || it?.costMinor || 0,
            };
          })
          .filter((x): x is SupplierOrderLine => x !== null)}
        initialSupplierId={
          shortbookIds.length > 0
            ? (items.find((i) => i.id === shortbookIds[0])?.preferredSupplierId || null)
            : null
        }
        initialNotes="Shortbook stock refill order"
        showToast={showToast}
      />
    </div>
  );
};

const Table: React.FC<{ heads: string[]; empty: string; children: React.ReactNode[] }> = ({ heads, empty, children }) =>
  children.length === 0 ? <div className="ps-empty">{empty}</div> : (
    <table className="data-table bs-table vs-table"><thead><tr>{heads.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{children}</tbody></table>
  );

const DetailTab: React.FC<{ tab: Tab; detail: StockDetail; showZero: boolean; onSelect: (id: string) => void; onSaveLoosePrice: (batchId: string, loosePriceMinor: number) => Promise<void> }> = ({ tab, detail, showZero, onSelect, onSaveLoosePrice }) => {
  const pack = detail.product.unitsPerPack;
  const [looseDrafts, setLooseDrafts] = useState<Record<string, string>>({});
  const [savingBatchId, setSavingBatchId] = useState<string | null>(null);
  switch (tab) {
    case 'BATCHES': {
      const list = detail.batches.filter((b) => showZero || b.remainingMilli !== 0);
      return (
        <Table heads={['BATCH NO', 'PACK', 'EXPIRY', 'STATUS', 'MRP', 'PURC RATE', 'NET RATE', 'SALE RATE', 'LOOSE PRICE (₹)', 'STOCK QTY']} empty={detail.batches.length ? 'Every batch is sold out. Tick "Show Zero Qty Batches" to see them.' : 'No batches yet.'}>
          {list.map((b) => {
            const bPack = Math.max(1, b.unitsPerPack ?? pack);
            const savedLooseMinor = b.loosePriceMinor != null ? b.loosePriceMinor : Math.round(b.priceMinor / bPack);
            const defaultLooseText = (savedLooseMinor / 100).toFixed(2);
            const draftVal = looseDrafts[b.id] ?? defaultLooseText;
            const parsedRupees = Number(draftVal);
            const isEditable = !b.id.startsWith('ledger:');
            const isDirty = isEditable && looseDrafts[b.id] !== undefined && Number.isFinite(parsedRupees) && parsedRupees >= 0 && Math.round(parsedRupees * 100) !== savedLooseMinor;
            const commitLoose = async () => {
              if (!isDirty || savingBatchId === b.id) return;
              setSavingBatchId(b.id);
              try {
                await onSaveLoosePrice(b.id, Math.round(parsedRupees * 100));
                setLooseDrafts((prev) => {
                  const next = { ...prev };
                  delete next[b.id];
                  return next;
                });
              } finally {
                setSavingBatchId(null);
              }
            };
            return (
              <tr key={b.id} className={b.expired ? 'vs-dead' : ''}>
                <td><strong>{b.batchNo || 'No batch'}</strong><small>{b.location || '-'}</small></td>
                <td>{b.unitsPerPack ?? pack}'s</td>
                <td>{formatExpiry(b.expiry)}</td>
                <td><span className={`vs-pill ${b.expired ? 'out' : 'in'}`}>{b.expired ? 'Expired' : b.expiry ? 'Active' : 'No expiry'}</span></td>
                <td><strong>{rupees(b.mrpMinor)}</strong></td>
                <td>{rupees(b.costMinor)}</td>
                <td><strong>{rupees(b.netRateMinor)}</strong><small>{b.gstBp > 0 && b.costGstBp === 0 ? 'No GST on bill' : `${b.gstBp / 100}% GST`}</small></td>
                <td>{rupees(b.priceMinor)}<small>Mar: {b.marginPct === null ? '-' : `${b.marginPct.toFixed(2)}%`}</small></td>
                <td>
                  {isEditable ? (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <span className="bs-cell" style={{ width: '82px', height: '30px', padding: '0 6px' }}>
                        <i aria-hidden="true">₹</i>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          aria-label={`Loose Price for batch ${b.batchNo || b.id}`}
                          value={draftVal}
                          onChange={(e) => setLooseDrafts((prev) => ({ ...prev, [b.id]: e.target.value }))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void commitLoose(); } }}
                        />
                      </span>
                      {isDirty && (
                        <button
                          type="button"
                          className="ps-icon-btn"
                          title="Save loose price"
                          aria-label={`Save loose price for batch ${b.batchNo || b.id}`}
                          disabled={savingBatchId === b.id}
                          onClick={() => { void commitLoose(); }}
                        >
                          <Check size={14} />
                        </button>
                      )}
                    </div>
                  ) : (
                    rupees(savedLooseMinor)
                  )}
                </td>
                <td><strong>{formatSimpleStock(b.remainingMilli, b.unitsPerPack ?? pack)}</strong></td>
              </tr>
            );
          })}
        </Table>
      );
    }
    case 'PURCHASES':
      return (
        <Table heads={['DATE', 'INVOICE NO', 'DISTRIBUTOR', 'BATCH NO', 'QTY', 'PURC RATE', 'SOURCE']} empty="No purchases of this product yet.">
          {detail.purchases.map((p) => <tr key={p.id}><td>{day(p.day)}</td><td>{p.invoiceNo || '-'}</td><td>{p.supplierName || '-'}</td><td>{p.batchNo || '-'}</td><td>{formatSimpleStock(p.qtyMilli, pack)}</td><td>{rupees(p.costMinor)}</td><td>{p.source}</td></tr>)}
        </Table>
      );
    case 'SALES':
      return (
        <Table heads={['DATE', 'BILL NO', 'CUSTOMER', 'QTY', 'SALE RATE', 'AMOUNT']} empty="No sales of this product yet.">
          {detail.sales.map((s) => <tr key={s.id}><td>{day(s.day)}</td><td>{s.number}{s.isReturn && <small>Return</small>}</td><td>{s.customer || 'Walk-in'}</td><td>{formatSimpleStock(s.qtyMilli, pack)}</td><td>{rupees(s.priceMinor)}</td><td>{s.isReturn ? '-' : ''}{rupees(Math.abs(s.totalMinor))}</td></tr>)}
        </Table>
      );
    case 'TIMELINE':
      return (
        <Table heads={['DATE', 'WHAT HAPPENED', 'BATCH NO', 'QTY', 'BY']} empty="No stock movements yet.">
          {detail.timeline.map((t) => <tr key={t.id}><td>{new Date(t.at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</td><td>{KINDS[t.kind] ?? t.kind}{t.note && <small>{t.note}</small>}</td><td>{t.batchNo || '-'}</td><td className={t.qtyMilli < 0 ? 'vs-minus' : 'vs-plus'}>{t.qtyMilli < 0 ? '-' : '+'}{formatSimpleStock(Math.abs(t.qtyMilli), pack)}</td><td>{t.userName || '-'}</td></tr>)}
        </Table>
      );
    case 'SUBSTITUTE':
      return (
        <Table heads={['PRODUCT', 'PACK', 'MRP', 'SALE RATE', 'STOCK']} empty={detail.product.composition ? 'No other product has the same composition.' : 'Set the Composition in Product Settings to see substitutes here.'}>
          {detail.substitutes.map((s) => <tr key={s.id}><td><button type="button" className="ps-link" onClick={() => onSelect(s.id)}>{s.name}</button><small>{s.company || '-'}</small></td><td>{s.unitsPerPack}'s</td><td>{rupees(s.mrpMinor)}</td><td>{rupees(s.priceMinor)}</td><td>{formatSimpleStock(s.stockMilli, s.unitsPerPack)}</td></tr>)}
        </Table>
      );
    case 'BRANCH STK':
      return (
        <Table heads={['BRANCH', 'STOCK']} empty={detail.branchStock ? 'No branches.' : 'Only the owner can see the stock of other branches.'}>
          {(detail.branchStock ?? []).map((b) => <tr key={b.id}><td><strong>{b.name}</strong></td><td>{formatSimpleStock(b.stockMilli, pack)}</td></tr>)}
        </Table>
      );
    case 'DISTRIBUTOR':
      return (
        <Table heads={['DISTRIBUTOR', 'TIMES BOUGHT', 'TOTAL QTY', 'LAST BOUGHT', 'LAST RATE', 'LOWEST RATE']} empty="No distributor has supplied this product yet.">
          {detail.distributors.map((d) => <tr key={d.name}><td><strong>{d.name}</strong></td><td>{d.times}</td><td>{formatSimpleStock(d.qtyMilli, pack)}</td><td>{day(d.lastDay)}</td><td>{rupees(d.lastCostMinor)}</td><td>{rupees(d.bestCostMinor)}</td></tr>)}
        </Table>
      );
  }
};

const BATCH_FIELDS: { field: StockField; label: string; placeholder?: string }[] = [
  { field: 'batchNo', label: 'Batch No' }, { field: 'expiry', label: 'Expiry *', placeholder: 'MM/YY' }, { field: 'pack', label: 'Units per Pack' }, { field: 'hsn', label: 'HSN *' },
  { field: 'packsQty', label: 'Qty (Packs)' }, { field: 'unitsQty', label: 'Qty (Units)' }, { field: 'mrp', label: 'MRP *' }, { field: 'purchaseRate', label: 'Purchase Rate' },
  { field: 'saleRate', label: 'Sale Rate *' }, { field: 'loosePrice', label: 'Loose Price (₹)', placeholder: '0.00' }, { field: 'gstRate', label: 'GST % *' }, { field: 'stockLocation', label: 'Stock Location' }, { field: 'invoiceNo', label: 'Purchase Invoice No' },
  { field: 'invoiceDate', label: 'Invoice Date', placeholder: 'DD/MM/YYYY' },
];

const AddBatchModal: React.FC<{ detail: StockDetail; suppliers: Party[]; onClose: () => void; onSaved: () => void }> = ({ detail, suppliers, onClose, onSaved }) => {
  const p = detail.product;
  const money = (m: number) => (m > 0 ? String(m / 100) : '');
  const initPack = String(p.unitsPerPack);
  const initSaleRate = money(p.priceMinor);
  const initLoosePrice = p.loosePriceMinor != null && p.loosePriceMinor > 0
    ? (p.loosePriceMinor / 100).toFixed(2)
    : computeDefaultLoosePriceText(initSaleRate, initPack);
  const [row, setRow] = useState<StockRow>({
    productName: p.name, company: '', hsn: p.hsn ?? '', batchNo: '', expiry: '', pack: initPack, packsQty: '', unitsQty: '', mrp: money(p.mrpMinor), purchaseRate: money(p.costMinor),
    saleRate: initSaleRate, loosePrice: initLoosePrice, gstRate: String(p.gstBp / 100), stockLocation: p.location ?? '', discount: '', category: '', supplierName: '', invoiceNo: '', invoiceDate: '', pmbiCode: '',
  });
  const [looseManual, setLooseManual] = useState(false);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const errors = validateStockRow(row);
  const set = (field: StockField) => (value: string) => {
    if (field === 'loosePrice') setLooseManual(value.trim() !== '');
    setRow((r) => {
      const next = { ...r, [field]: value };
      if ((field === 'saleRate' || field === 'pack') && !looseManual) {
        next.loosePrice = computeDefaultLoosePriceText(next.saleRate, next.pack);
      }
      return next;
    });
  };
  const supplierOptions = useMemo(() => suppliers.map((s) => ({ value: s.name, label: s.name })), [suppliers]);

  const save = async () => {
    if (savingRef.current) return;
    setTried(true);
    const first = Object.values(errors)[0];
    if (first) { setError(first); return; }
    if (!Number(row.packsQty || 0) && !Number(row.unitsQty || 0)) { setError('Enter how many packs or units you are adding.'); return; }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await addStockBatch(p.id, row);
      onSaved();
    } catch (err: any) {
      setError(err?.message || 'The batch could not be saved.');
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Add New Batch" subtitle={p.name} onClose={onClose} onSubmit={save} footer={<div className="ps-modal-footer"><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? 'Adding…' : 'Add Batch (F2)'}</button></div>}>
      <div className="modal-body ps-modal-body">
        <ErrorBox message={error} />
        <div className="ps-form-grid">
          {BATCH_FIELDS.map((f) => (
            <Field key={f.field} label={f.label} htmlFor={`vs-b-${f.field}`}>
              <input id={`vs-b-${f.field}`} data-field className={`form-input ${tried && errors[f.field] ? 'vs-bad' : ''}`} placeholder={f.placeholder} value={row[f.field]} onChange={(e) => set(f.field)(e.target.value)} />
            </Field>
          ))}
          <Field label="Distributor Name" htmlFor="vs-b-supplier">
            <SearchSelect id="vs-b-supplier" value={row.supplierName} options={supplierOptions} placeholder="Type or Press Space" onChange={set('supplierName')} allowCustom dropUp />
          </Field>
        </div>
      </div>
    </ModalShell>
  );
};
