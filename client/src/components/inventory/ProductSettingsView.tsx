import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, CirclePlay, ClipboardPen, RotateCcw, Search, SquarePen, Trash2 } from 'lucide-react';
import type { Category, Party, ProductSettings } from '../../api.ts';
import { bulkDeleteProductSettings, fetchProductSettings } from '../../api.ts';
import { formatPct, marginDiscountPct, marginPct, missingSettings, netMarginPct, PRODUCT_FORMS } from '../../../../shared/productSettings.ts';
import { ProductImage } from './ProductImage.tsx';
import { ConfirmModal } from '../common/ConfirmModal.tsx';
import { ScanManufacturerBarcodeModal } from '../ScanManufacturerBarcodeModal.tsx';
import { BulkUpdateHelpModal, BulkUpdateSettingsModal, EditProductSettingsModal } from './ProductSettingsModals.tsx';
import './ProductSettings.css';
import './BulkUploadStock.css';

interface Props {
  categoriesList: Category[];
  suppliers: Party[];
  shopName?: string;
  showToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
  /** Reloads the shared product list so the billing screen sees the new settings. */
  onReloadItems: () => void;
  onAssignBarcode: (id: number | string, barcode: string | null, type?: 'MANUFACTURER' | 'INTERNAL' | null) => Promise<void>;
}

type SortKey = 'name' | 'margin' | 'discount' | 'netMargin';
type Dialog = { kind: 'bulk' } | { kind: 'edit'; id: string } | { kind: 'help' } | null;

const NO_FILTERS = { search: '', initials: [] as string[], company: '', location: '', category: '' };
const ROWS_PER_STEP = 100;

const initialOf = (name: string) => {
  const c = name.trim().charAt(0).toUpperCase();
  return /[\p{L}\p{N}]/u.test(c) ? c : '#';
};
const uniqueSorted = (values: (string | null)[]) =>
  [...new Set(values.filter((v): v is string => Boolean(v)))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
const percent = (v: number | null) => (v === null ? '-' : `${v}%`);

const marginOf = (p: ProductSettings) => marginPct(p.costMinor, p.priceMinor);
const netMarginOf = (p: ProductSettings) => netMarginPct(p.costMinor, p.priceMinor, marginDiscountPct(p.discount, p.maxSaleDiscount));

export const ProductSettingsView: React.FC<Props> = ({ categoriesList, suppliers, shopName, showToast, onReloadItems, onAssignBarcode }) => {
  const [products, setProducts] = useState<ProductSettings[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [showFilters, setShowFilters] = useState(true);
  const [initialsOpen, setInitialsOpen] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'name', desc: false });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [rowLimit, setRowLimit] = useState(ROWS_PER_STEP);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [barcodeFor, setBarcodeFor] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ ids: string[]; label: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const initialsRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetchProductSettings();
      setProducts(res.products);
      setLoadError(null);
    } catch (err: any) {
      setLoadError(err?.message || 'Product settings could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // ── Filters ──
  const options = useMemo(() => ({
    initials: uniqueSorted(products.map((p) => initialOf(p.name))),
    companies: uniqueSorted(products.map((p) => p.company)),
    racks: uniqueSorted(products.map((p) => p.stockLocation)),
    forms: uniqueSorted(products.map((p) => p.productForm)),
    categories: uniqueSorted(products.map((p) => p.category)),
  }), [products]);
  const productForms = useMemo(() => [...new Set([...PRODUCT_FORMS, ...options.forms])], [options.forms]);
  const supplierOptions = useMemo(
    () => suppliers.map((s) => ({ value: s.id, label: s.name })).sort((a, b) => a.label.localeCompare(b.label)),
    [suppliers],
  );

  const changeFilter = (patch: Partial<typeof NO_FILTERS>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setSelected(new Set());
    setFocusedId(null);
    setRowLimit(ROWS_PER_STEP);
    scrollRef.current?.scrollTo({ top: 0 });
  };
  const resetFilters = () => {
    changeFilter(NO_FILTERS);
    setInitialsOpen(false);
    load();
  };

  const rows = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    const [locationKind, locationValue] = [filters.location.slice(0, 5), filters.location.slice(5)];
    const list = products.filter((p) =>
      (!q || [p.name, p.company, p.stockLocation].some((v) => v?.toLowerCase().includes(q))) &&
      (filters.initials.length === 0 || filters.initials.includes(initialOf(p.name))) &&
      (!filters.company || p.company === filters.company) &&
      (!filters.location || (locationKind === 'rack:' ? p.stockLocation : p.productForm) === locationValue) &&
      (!filters.category || p.category === filters.category));
    const value = (p: ProductSettings) =>
      sort.key === 'margin' ? marginOf(p) : sort.key === 'netMargin' ? netMarginOf(p) : p.discount;
    return list.sort((a, b) => {
      const cmp = sort.key === 'name'
        ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
        : (value(a) ?? -Infinity) - (value(b) ?? -Infinity) || 0;
      return sort.desc ? -cmp : cmp;
    });
  }, [products, filters, sort]);

  // ── Selection ── (only ever counts rows that are in the current list)
  const selectedRows = useMemo(() => rows.filter((p) => selected.has(p.id)), [rows, selected]);
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(rows.map((p) => p.id)));
  const toggleRow = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const focusedIndex = rows.findIndex((p) => p.id === focusedId);
  const focusRow = (index: number) => {
    const row = rows[index];
    if (!row) return;
    setFocusedId(row.id);
    if (index >= rowLimit - 1) setRowLimit(index + ROWS_PER_STEP);
  };
  useEffect(() => {
    if (focusedId) scrollRef.current?.querySelector('tr.ps-focused')?.scrollIntoView({ block: 'nearest' });
  }, [focusedId]);

  const openBulk = () => { if (selectedRows.length > 0) setDialog({ kind: 'bulk' }); };
  const openEdit = (id: string) => { setFocusedId(id); setDialog({ kind: 'edit', id }); };
  const askBulkDelete = () => {
    if (selectedRows.length === 0) return;
    setDeleteTarget({
      ids: selectedRows.map((p) => p.id),
      label: selectedRows.length === 1 ? `"${selectedRows[0].name}"` : `${selectedRows.length} selected products`,
    });
  };
  const askSingleDelete = (p: ProductSettings) => {
    setDeleteTarget({ ids: [p.id], label: `"${p.name}"` });
  };
  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const res = await bulkDeleteProductSettings(deleteTarget.ids);
      const removed = new Set(res.ids);
      setProducts((list) => list.filter((p) => !removed.has(p.id)));
      setSelected((prev) => {
        const next = new Set(prev);
        for (const id of removed) next.delete(id);
        return next;
      });
      setDeleteTarget(null);
      showToast(`Deleted ${res.deleted} ${res.deleted === 1 ? 'product' : 'products'} permanently`, 'success');
      onReloadItems();
    } catch (err: any) {
      showToast(err?.message || 'Failed to delete product(s).', 'error');
    } finally {
      setDeleting(false);
    }
  };

  // ── Keyboard ──
  useEffect(() => {
    if (dialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      // A dialog from elsewhere in the app (barcode labels, bulk upload, logout...) is open on top.
      if (document.querySelector('[class*="modal-overlay"], [role="dialog"]')) return;

      if (e.key === 'F2') {
        e.preventDefault();
        openBulk();
        return;
      }
      if (e.key === 'F4') {
        e.preventDefault();
        const id = rows[focusedIndex]?.id ?? selectedRows[0]?.id;
        if (id) openEdit(id);
        return;
      }
      const el = e.target as HTMLElement;
      const inTable = Boolean(el.closest?.('.ps-table-scroll'));
      const inSearch = el.id === 'ps-search';
      const onPage = el === document.body || inTable;
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (onPage || inSearch)) {
        e.preventDefault();
        focusRow(focusedIndex < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, focusedIndex + (e.key === 'ArrowDown' ? 1 : -1))));
        if (inSearch) scrollRef.current?.focus({ preventScroll: true }); // so Space now selects instead of typing
      } else if (e.key === ' ' && onPage && !el.closest?.('button')) {
        e.preventDefault();
        if (focusedIndex >= 0) toggleRow(rows[focusedIndex].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    if (!initialsOpen) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !initialsRef.current?.contains(e.target as Node)) setInitialsOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [initialsOpen]);

  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const t = e.currentTarget;
    if (rowLimit < rows.length && t.scrollTop + t.clientHeight > t.scrollHeight - 600) setRowLimit((n) => n + ROWS_PER_STEP);
  };

  const closeDialog = () => {
    setDialog(null);
    scrollRef.current?.focus({ preventScroll: true });
  };

  const sortHeader = (key: SortKey, label: string) => (
    <th aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
      <button type="button" className={`ps-sort ${sort.key === key ? 'on' : ''}`} onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== 'name' }))}>
        {label}<span aria-hidden="true">{sort.key === key ? (sort.desc ? '▼' : '▲') : '⇅'}</span>
      </button>
    </th>
  );

  const editing = dialog?.kind === 'edit' ? products.find((p) => p.id === dialog.id) : undefined;
  const barcodeProduct = barcodeFor ? products.find((p) => p.id === barcodeFor) : undefined;

  return (
    <div className="card ps-page">
      <div className="ps-head">
        <div>
          <h2 className="ps-title">Product Settings</h2>
          <p className="ps-subtitle">View or Modify the Settings for Stock Products</p>
        </div>
        <div className="ps-head-actions">
          <button type="button" className="ps-link" onClick={() => setDialog({ kind: 'help' })}>
            <CirclePlay size={16} aria-hidden="true" /> How to Bulk Update?
          </button>
          {selectedRows.length > 0 && <span className="ps-count" role="status">{selectedRows.length} Selected</span>}
          <button
            type="button"
            className="btn"
            disabled={selectedRows.length === 0 || deleting}
            onClick={askBulkDelete}
            style={{
              background: '#dc2626',
              color: '#ffffff',
              border: 'none',
              opacity: selectedRows.length === 0 || deleting ? 0.45 : 1,
            }}
          >
            <Trash2 size={16} aria-hidden="true" /> {selectedRows.length > 0 ? `Delete Selected (${selectedRows.length})` : 'Bulk Delete'}
          </button>
          <button type="button" className="btn btn-primary" disabled={selectedRows.length === 0} onClick={openBulk}>
            <ClipboardPen size={16} aria-hidden="true" /> Bulk Update (F2)
          </button>
        </div>
      </div>

      <div className="ps-filter-bar">
        <button type="button" className="ps-link" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>
          Search | Filter | Sort <span aria-hidden="true" className={showFilters ? '' : 'ps-closed'}>▼</span>
        </button>
        <button type="button" className="ps-link" onClick={resetFilters}>
          <RotateCcw size={14} aria-hidden="true" /> Reset Filter
        </button>
      </div>

      {showFilters && (
        <div className="ps-filters">
          <div>
            <label className="form-label" htmlFor="ps-search">SEARCH PRODUCT</label>
            <div className="ps-search">
              <input
                id="ps-search"
                className="form-input"
                autoComplete="off"
                placeholder="Search by Name or Company or Rack"
                value={filters.search}
                onChange={(e) => changeFilter({ search: e.target.value })}
              />
              <Search size={16} aria-hidden="true" />
            </div>
          </div>
          <div ref={initialsRef} className="ps-initials">
            <label className="form-label" htmlFor="ps-initials">INITIALS</label>
            <button id="ps-initials" type="button" className="form-input ps-select-btn" aria-haspopup="true" aria-expanded={initialsOpen} onClick={() => setInitialsOpen((v) => !v)}>
              <span className={filters.initials.length ? '' : 'ps-placeholder'}>{filters.initials.length ? `${filters.initials.length} Selected` : 'Initials'}</span>
              <ChevronDown size={16} aria-hidden="true" />
            </button>
            {initialsOpen && (
              <div className="ps-initials-menu">
                {options.initials.map((c) => (
                  <label key={c}>
                    <input
                      type="checkbox"
                      checked={filters.initials.includes(c)}
                      onChange={() => changeFilter({ initials: filters.initials.includes(c) ? filters.initials.filter((x) => x !== c) : [...filters.initials, c] })}
                    />
                    {c}
                  </label>
                ))}
              </div>
            )}
          </div>
          <div>
            <label className="form-label" htmlFor="ps-company">COMPANY</label>
            <select id="ps-company" className={`form-input ${filters.company ? '' : 'ps-placeholder'}`} value={filters.company} onChange={(e) => changeFilter({ company: e.target.value })}>
              <option value="">Company</option>
              {options.companies.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label" htmlFor="ps-location">LOCATION</label>
            <select id="ps-location" className={`form-input ${filters.location ? '' : 'ps-placeholder'}`} value={filters.location} onChange={(e) => changeFilter({ location: e.target.value })}>
              <option value="">Location</option>
              {options.racks.length > 0 && <optgroup label="Rack">{options.racks.map((r) => <option key={r} value={`rack:${r}`}>{r}</option>)}</optgroup>}
              {options.forms.length > 0 && <optgroup label="Product form">{options.forms.map((f) => <option key={f} value={`form:${f}`}>{f}</option>)}</optgroup>}
            </select>
          </div>
          <div>
            <label className="form-label" htmlFor="ps-category">CATEGORY</label>
            <select id="ps-category" className={`form-input ${filters.category ? '' : 'ps-placeholder'}`} value={filters.category} onChange={(e) => changeFilter({ category: e.target.value })}>
              <option value="">Category</option>
              {options.categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        </div>
      )}

      <div className="ps-table-scroll" ref={scrollRef} tabIndex={0} aria-label="Products" onScroll={onScroll}>
        <table className="data-table ps-table">
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  aria-label="Select all products in this list"
                  checked={allSelected}
                  disabled={rows.length === 0}
                  ref={(el) => { if (el) el.indeterminate = selectedRows.length > 0 && !allSelected; }}
                  onChange={toggleAll}
                />
              </th>
              <th>IMAGE</th>
              {sortHeader('name', 'PRODUCT')}
              <th>LOCATION</th>
              <th>LOOSE SALE</th>
              <th>CATEGORY</th>
              <th>MIN</th>
              <th>MAX</th>
              <th>PREFER DISTRIBUTOR</th>
              {sortHeader('margin', 'MARGIN')}
              {sortHeader('discount', 'DISCOUNT')}
              {sortHeader('netMargin', 'NET MARGIN')}
              <th>SELL ONLINE</th>
              <th aria-label="Edit" />
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, rowLimit).map((p) => {
              const isSelected = selected.has(p.id);
              const missing = missingSettings(p);
              return (
                <tr
                  key={p.id}
                  aria-selected={isSelected}
                  className={`${isSelected ? 'ps-selected' : ''} ${p.id === focusedId ? 'ps-focused' : ''}`}
                  onClick={() => setFocusedId(p.id)}
                >
                  <td><input type="checkbox" tabIndex={-1} aria-label={`Select ${p.name}`} checked={isSelected} onChange={() => toggleRow(p.id)} /></td>
                  <td>
                    <ProductImage name={p.name} imageUrl={p.imageUrl} />
                  </td>
                  <td className="ps-product">
                    <strong>{p.name}</strong>
                    {missing.length > 0
                      ? <span className="ps-flag warn" role="img" aria-label={`Missing: ${missing.join(', ')}`} title={`Missing: ${missing.join(', ')}`}>!</span>
                      : (
                        <span className="ps-flag ok" role="img" aria-label="Settings complete" title="Settings complete">
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
                    <small>{p.company || '-'}</small>
                  </td>
                  <td><strong>{p.stockLocation || '-'}</strong><small>{p.productForm || p.subcategory || '-'}</small></td>
                  <td>{p.looseSale ? <><strong>Enabled</strong><small>Pack: {p.unitsPerPack ?? '-'}</small></> : '-'}</td>
                  <td>{p.category || '-'}{p.subcategory && <small>{p.subcategory}</small>}</td>
                  <td>{percent(p.minSaleDiscount)}</td>
                  <td>{percent(p.maxSaleDiscount)}</td>
                  <td>{p.preferredSupplierName || '-'}</td>
                  <td title="(Sale rate − purchase rate) ÷ sale rate">{formatPct(marginOf(p))}</td>
                  <td>{p.discount > 0 ? `${p.discount}%` : '-'}</td>
                  <td title={`Margin − ${marginDiscountPct(p.discount, p.maxSaleDiscount)}% (the product's discount or max sale discount, whichever is higher)`}><strong>{formatPct(netMarginOf(p))}</strong></td>
                  <td>{p.sellOnline ? <span className="ps-online"><i aria-hidden="true" />Online</span> : '-'}</td>
                  <td>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <button type="button" tabIndex={-1} className="ps-icon-btn" title="Edit (F4)" aria-label={`Edit ${p.name}`} onClick={() => openEdit(p.id)}>
                        <SquarePen size={17} />
                      </button>
                      <button
                        type="button"
                        tabIndex={-1}
                        className="ps-icon-btn bs-delete"
                        title="Delete permanently"
                        aria-label={`Delete ${p.name}`}
                        onClick={(e) => { e.stopPropagation(); askSingleDelete(p); }}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="ps-empty">
            {loading ? 'Loading products…' : loadError ? (
              <>{loadError} <button type="button" className="ps-link" onClick={load}>Try again</button></>
            ) : products.length === 0 ? 'No products yet. Add products or use Bulk Upload Stock first.' : 'No products match these filters.'}
          </div>
        )}
      </div>

      <div className="ps-shortcuts">
        Move Up or Down - <strong>Arrow Keys</strong> | Select or Unselect - <strong>Space</strong> | To Edit - <strong>F4</strong> | Bulk Update - <strong>F2</strong>
      </div>

      {dialog?.kind === 'help' && <BulkUpdateHelpModal onClose={closeDialog} />}
      {dialog?.kind === 'bulk' && (
        <BulkUpdateSettingsModal
          products={selectedRows}
          categories={categoriesList}
          productForms={productForms}
          suppliers={supplierOptions}
          onClose={closeDialog}
          onApplied={(count) => {
            closeDialog();
            setSelected(new Set());
            showToast(`Settings updated for ${count} products`, 'success');
            load();
            onReloadItems();
          }}
        />
      )}
      {editing && (
        <EditProductSettingsModal
          key={editing.id}
          product={editing}
          categories={categoriesList}
          productForms={productForms}
          companies={options.companies}
          suppliers={supplierOptions}
          barcodeDialogOpen={Boolean(barcodeProduct)}
          onEditBarcode={() => setBarcodeFor(editing.id)}
          onClose={closeDialog}
          onSaved={(saved) => {
            setProducts((list) => list.map((p) => (p.id === saved.id ? saved : p)));
            closeDialog();
            showToast(`Settings updated for ${saved.name}`, 'success');
            onReloadItems();
          }}
        />
      )}
      {barcodeProduct && createPortal(
        <ScanManufacturerBarcodeModal
          targets={[{
            id: barcodeProduct.id,
            rowNum: 1,
            name: barcodeProduct.name,
            sku: '',
            barcode: barcodeProduct.barcode ?? '',
            barcodeType: barcodeProduct.barcode ? (/^20\d{11}$/.test(barcodeProduct.barcode) ? 'INTERNAL' : 'MANUFACTURER') : null,
            category: barcodeProduct.category ?? '',
            priceFormatted: `₹${(barcodeProduct.priceMinor / 100).toFixed(2)}`,
            priceMinor: barcodeProduct.priceMinor,
            unit: barcodeProduct.unit,
          }]}
          takenCatalogBarcodes={new Map(products.filter((p) => p.barcode && p.branchId === barcodeProduct.branchId).map((p) => [p.barcode!, { name: p.name, id: p.id }]))}
          initialSelectedId={barcodeProduct.id}
          shopName={shopName}
          onAssign={async (id, barcode, type) => {
            await onAssignBarcode(id, barcode, type);
            setProducts((list) => list.map((p) => (p.id === id ? { ...p, barcode } : p)));
          }}
          onClose={() => setBarcodeFor(null)}
        />,
        document.body,
      )}
      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        title="Delete permanently from database?"
        message={`This will permanently delete ${deleteTarget?.label || 'the selected product(s)'} along with stock batches and stock movements. Past invoice/purchase history is preserved.`}
        confirmText={deleting ? 'Deleting...' : 'Delete Permanently'}
        variant="danger"
        onCancel={() => { if (!deleting) setDeleteTarget(null); }}
        onConfirm={() => { void confirmDelete(); }}
      />
    </div>
  );
};
