import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { Category, ProductSettings, ProductSettingsChanges } from '../../api.ts';
import { updateProductSettings, updateProductSettingsBulk } from '../../api.ts';
import { discountError, STOCK_LOCATION_MAX, type ShortageCalculation } from '../../../../shared/productSettings.ts';
import { AlertTriangleIcon, XIcon } from './InventoryIcons.tsx';

export interface SelectOption { value: string; label: string }

/** Active categories as "Main / Sub" options. */
export function categoryOptions(categories: Category[]): SelectOption[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  return categories
    .filter((c) => c.active)
    .map((c) => {
      const parent = c.parentId ? byId.get(c.parentId) : undefined;
      return { value: c.id, label: parent ? `${parent.name} / ${c.name}` : c.name };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** '' -> undefined (untouched), otherwise the number (NaN when it is not one). */
const parseDiscount = (s: string): number | undefined => (s.trim() === '' ? undefined : Number(s));
const decimalOnly = (s: string) => s.replace(/[^0-9.]/g, '');

// ── Searchable dropdown ─────────────────────────────────────────────────────

interface SearchSelectProps {
  id: string;
  label?: string;
  value: string;
  options: SelectOption[];
  placeholder: string;
  onChange: (value: string) => void;
  /** Keep whatever was typed even if it is not in the list. */
  allowCustom?: boolean;
  dropUp?: boolean;
}

export const SearchSelect: React.FC<SearchSelectProps> = ({ id, label: ariaLabel, value, options, placeholder, onChange, allowCustom, dropUp }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null); // null = not typing, show the selected label
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const label = options.find((o) => o.value === value)?.label ?? (allowCustom ? value : '');
  const matches = useMemo(() => {
    const q = (query ?? '').trim().toLowerCase();
    const found = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
    return found.slice(0, 100); // long lists: type to narrow them down
  }, [options, query]);

  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const choose = (v: string) => { onChange(v); setQuery(null); setOpen(false); };

  const commitTyped = () => {
    if (query !== null) {
      const typed = query.trim();
      const exact = options.find((o) => o.label.toLowerCase() === typed.toLowerCase());
      if (typed === '') onChange('');
      else if (exact) onChange(exact.value);
      else if (allowCustom) onChange(typed);
      else if (matches.length === 1) onChange(matches[0].value);
      // Otherwise the typed text matches nothing: fall back to the value that was selected before.
    }
    setQuery(null);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === ' ' && !open && !(query ?? label)) {
      e.preventDefault();
      setOpen(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) setOpen(true);
      else setActive((i) => Math.max(0, Math.min(matches.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter' && open && matches[active] && !(allowCustom && query?.trim())) {
      choose(matches[active].value); // the modal then moves on to the next field
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      setQuery(null);
      setOpen(false);
    }
  };

  return (
    <div className="ps-search-select">
      <input
        id={id}
        className="form-input"
        data-field
        role="combobox"
        aria-label={ariaLabel}
        title={label || undefined}
        aria-expanded={open}
        aria-controls={listId}
        autoComplete="off"
        placeholder={placeholder}
        value={query ?? label}
        onClick={() => setOpen(true)}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onBlur={commitTyped}
        onKeyDown={onKeyDown}
      />
      {open && (
        <ul id={listId} ref={listRef} role="listbox" className={`ps-options ${dropUp ? 'up' : ''}`}>
          {matches.length === 0 && (
            <li className="ps-option-empty">{allowCustom && query?.trim() ? `Use "${query.trim()}"` : 'No match found'}</li>
          )}
          {matches.map((o, i) => (
            <li
              key={o.value}
              role="option"
              aria-selected={o.value === value}
              className={`ps-option ${i === active ? 'active' : ''}`}
              // mousedown, not click: the input's blur would close the list first
              onMouseDown={(e) => { e.preventDefault(); choose(o.value); }}
            >
              {o.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

// ── Shared modal shell ──────────────────────────────────────────────────────

interface ShellProps {
  title: string;
  subtitle: string;
  headerAction?: React.ReactNode;
  footer?: React.ReactNode;
  onClose: () => void;
  onSubmit?: () => void;
  width?: number;
  /** Another dialog is open: step aside, keeping what was typed. */
  suspended?: boolean;
  children: React.ReactNode;
}

export const ModalShell: React.FC<ShellProps> = ({ title, subtitle, headerAction, footer, onClose, onSubmit, width = 620, suspended, children }) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;

  useEffect(() => {
    boxRef.current?.querySelector<HTMLElement>('[data-field]')?.focus();
  }, []);

  useEffect(() => {
    if (suspended) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        if (e.repeat) return;
        // Leave the field first, so a value that is still being typed is included.
        flushSync(() => (document.activeElement as HTMLElement | null)?.blur());
        submitRef.current?.();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Enter' && (e.target as HTMLElement)?.matches?.('[data-field]')) {
        e.preventDefault();
        const fields = [...(boxRef.current?.querySelectorAll<HTMLElement>('[data-field]') ?? [])];
        fields[fields.indexOf(e.target as HTMLElement) + 1]?.focus();
      } else if (e.key === 'Tab' && boxRef.current) {
        // Keep the keyboard inside the dialog.
        const all = [...boxRef.current.querySelectorAll<HTMLElement>('button, input, select, a[href]')].filter((el) => !el.hasAttribute('disabled') && el.tabIndex >= 0);
        const first = all[0];
        const last = all[all.length - 1];
        const inside = boxRef.current.contains(document.activeElement);
        if (e.shiftKey ? document.activeElement === first || !inside : document.activeElement === last || !inside) {
          e.preventDefault();
          (e.shiftKey ? last : first)?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, suspended]);

  // In <body>: the page card's blur would otherwise trap a fixed overlay inside the card.
  return createPortal(
    <div className="modal-overlay" style={suspended ? { display: 'none' } : undefined}>
      <div ref={boxRef} className="modal-content ps-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} style={{ maxWidth: width }}>
        <div className="modal-header">
          <div>
            <h2 id={titleId} className="ps-modal-title">{title}</h2>
            <p className="ps-modal-subtitle">{subtitle}</p>
          </div>
          <div className="ps-modal-actions">
            {headerAction}
            <button type="button" className="ps-icon-btn" onClick={onClose} aria-label="Close" title="Close">
              <XIcon size={18} />
            </button>
          </div>
        </div>
        {children}
        {footer}
      </div>
    </div>,
    document.body,
  );
};

export const ErrorBox: React.FC<{ message: string | null }> = ({ message }) =>
  message ? (
    <div className="ps-error" role="alert">
      <AlertTriangleIcon size={16} />
      <span>{message}</span>
    </div>
  ) : null;

export const Field: React.FC<{ label: string; htmlFor?: string; hint?: React.ReactNode; full?: boolean; children: React.ReactNode }> = ({ label, htmlFor, hint, full, children }) => (
  <div className={`ps-field ${full ? 'full' : ''}`}>
    <div className="ps-field-head">
      <label className="form-label" htmlFor={htmlFor}>{label}</label>
      {hint && <span className="ps-field-hint">{hint}</span>}
    </div>
    {children}
  </div>
);

const LocationInput: React.FC<{ id: string; value: string; onChange: (v: string) => void }> = ({ id, value, onChange }) => (
  <div className="ps-counted">
    <input id={id} data-field className="form-input" maxLength={STOCK_LOCATION_MAX} value={value} onChange={(e) => onChange(e.target.value)} />
    <span className="ps-counter">{value.length}/{STOCK_LOCATION_MAX}</span>
  </div>
);

const DiscountInput: React.FC<{ id: string; value: string; placeholder: string; onChange: (v: string) => void }> = ({ id, value, placeholder, onChange }) => (
  <input id={id} data-field className="form-input" inputMode="decimal" placeholder={placeholder} value={value} onChange={(e) => onChange(decimalOnly(e.target.value))} />
);

/** Checkbox that can also stand for "the selected products differ" (null). */
const CheckBoxField: React.FC<{ id: string; label: string; checked: boolean | null; onChange: (v: boolean) => void }> = ({ id, label, checked, onChange }) => (
  <label className="ps-check-box" htmlFor={id}>
    <input
      id={id}
      data-field
      type="checkbox"
      checked={checked === true}
      ref={(el) => { if (el) el.indeterminate = checked === null; }}
      onChange={(e) => onChange(e.target.checked)}
    />
    <span>{label}</span>
    {checked === null && <span className="ps-field-hint">Mixed</span>}
  </label>
);

// ── Bulk Update Settings ────────────────────────────────────────────────────

/** The value every selected product shares, or null when they differ. */
function common<T>(products: ProductSettings[], pick: (p: ProductSettings) => T): T | null {
  const first = pick(products[0]);
  return products.every((p) => pick(p) === first) ? first : null;
}

interface BulkProps {
  products: ProductSettings[];
  categories: Category[];
  productForms: string[];
  suppliers: SelectOption[];
  onClose: () => void;
  onApplied: (count: number) => void;
}

export const BulkUpdateSettingsModal: React.FC<BulkProps> = ({ products, categories, productForms, suppliers, onClose, onApplied }) => {
  // Checkboxes and the radio open showing what the selected products have now. Only a value that differs from this
  // opening state counts as changed.
  const [opened] = useState(() => ({
    looseSale: common(products, (p) => p.looseSale),
    shortageCalculation: common(products, (p) => p.shortageCalculation),
    sellOnline: common(products, (p) => p.sellOnline),
  }));
  const [productForm, setProductForm] = useState('');
  const [stockLocation, setStockLocation] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [looseSale, setLooseSale] = useState<boolean | null>(opened.looseSale);
  const [shortage, setShortage] = useState<ShortageCalculation | null>(opened.shortageCalculation);
  const [minSale, setMinSale] = useState('');
  const [maxSale, setMaxSale] = useState('');
  const [sellOnline, setSellOnline] = useState<boolean | null>(opened.sellOnline);
  const [onlineDiscount, setOnlineDiscount] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const catOptions = useMemo(() => categoryOptions(categories), [categories]);

  const apply = async () => {
    if (savingRef.current) return;
    const changes: ProductSettingsChanges = {};
    if (productForm) changes.productForm = productForm;
    if (stockLocation.trim()) changes.stockLocation = stockLocation.trim();
    if (categoryId) changes.categoryId = categoryId;
    if (looseSale !== null && looseSale !== opened.looseSale) changes.looseSale = looseSale;
    if (shortage !== null && shortage !== opened.shortageCalculation) changes.shortageCalculation = shortage;
    if (sellOnline !== null && sellOnline !== opened.sellOnline) changes.sellOnline = sellOnline;
    const min = parseDiscount(minSale);
    const max = parseDiscount(maxSale);
    const online = parseDiscount(onlineDiscount);
    if (min !== undefined) changes.minSaleDiscount = min;
    if (max !== undefined) changes.maxSaleDiscount = max;
    if (online !== undefined) changes.onlineDiscount = online;
    if (supplierId) changes.preferredSupplierId = supplierId;

    const problem = discountError(changes) ?? (Object.keys(changes).length === 0 ? 'Fill or change at least one setting to apply.' : null);
    if (problem) { setError(problem); return; }

    setError(null);
    savingRef.current = true;
    setSaving(true);
    try {
      const res = await updateProductSettingsBulk(products.map((p) => p.id), changes);
      onApplied(res.updated);
    } catch (err: any) {
      setError(err?.message || 'The settings could not be updated. Nothing was changed.');
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title="Bulk Update Settings"
      subtitle="Fill in the details below to Update"
      onClose={onClose}
      onSubmit={apply}
      headerAction={
        <button type="button" className="btn btn-primary" onClick={apply} disabled={saving}>
          {saving ? 'APPLYING…' : 'APPLY (F2)'}
        </button>
      }
      footer={
        <div className="ps-shortcuts">
          Apply - <strong>F2</strong> | Next - <strong>Enter</strong> | Back - <strong>Shift + Tab</strong> | Close - <strong>ESC</strong>
        </div>
      }
    >
      <div className="modal-body ps-modal-body">
        <ErrorBox message={error} />
        <div className="ps-form-grid">
          <Field label="PRODUCT FORM" htmlFor="ps-b-form" hint="Optional">
            <select id="ps-b-form" data-field className="form-input" value={productForm} onChange={(e) => setProductForm(e.target.value)}>
              <option value="">Select Product Form</option>
              {productForms.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </Field>
          <Field label="LOCATION" htmlFor="ps-b-loc" hint="Optional">
            <LocationInput id="ps-b-loc" value={stockLocation} onChange={setStockLocation} />
          </Field>
          <Field label="PRODUCT CATEGORY" htmlFor="ps-b-cat" hint="Optional">
            <select id="ps-b-cat" data-field className="form-input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">Select Category</option>
              {catOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Field>
          <Field label="SALE QTY" hint="Optional">
            <CheckBoxField id="ps-b-loose" label="Enable Loose Billing" checked={looseSale} onChange={setLooseSale} />
          </Field>
          <Field label="SHORTAGE CALCULATION" hint="Optional" full>
            <div className="ps-radio-row" role="radiogroup" aria-label="Shortage calculation">
              {(['consider', 'ignore'] as const).map((v) => (
                <label key={v}>
                  <input type="radio" data-field name="ps-b-shortage" checked={shortage === v} onChange={() => setShortage(v)} />
                  <span>{v.toUpperCase()}</span>
                </label>
              ))}
              {opened.shortageCalculation === null && shortage === null && <span className="ps-field-hint">Mixed</span>}
            </div>
          </Field>
          <Field label="MIN SALE DISCOUNT" htmlFor="ps-b-min" hint="Optional">
            <DiscountInput id="ps-b-min" value={minSale} placeholder="Enter Min Sale Discount" onChange={setMinSale} />
          </Field>
          <Field label="MAX SALE DISCOUNT" htmlFor="ps-b-max" hint="Optional">
            <DiscountInput id="ps-b-max" value={maxSale} placeholder="Enter Max Sale Discount" onChange={setMaxSale} />
          </Field>
          <Field label="ONLINE STORE" hint="Optional">
            <CheckBoxField id="ps-b-online" label="Listed on Online Store" checked={sellOnline} onChange={setSellOnline} />
          </Field>
          <Field label="ONLINE DISCOUNT" htmlFor="ps-b-odisc" hint="Optional">
            <DiscountInput id="ps-b-odisc" value={onlineDiscount} placeholder="Enter Online Store Discount" onChange={setOnlineDiscount} />
          </Field>
          <Field label="PREFERRED DISTRIBUTOR" htmlFor="ps-b-sup" hint="Optional" full>
            <SearchSelect id="ps-b-sup" value={supplierId} options={suppliers} placeholder="Type or Press Space" onChange={setSupplierId} dropUp />
          </Field>
        </div>
      </div>
    </ModalShell>
  );
};

// ── Single product settings ─────────────────────────────────────────────────

type Tab = 'Product' | 'Discount' | 'Orderbook';
const CURRENT_CATEGORY = '__current';

interface EditProps {
  product: ProductSettings;
  categories: Category[];
  productForms: string[];
  companies: string[];
  suppliers: SelectOption[];
  barcodeDialogOpen: boolean;
  onEditBarcode: () => void;
  onClose: () => void;
  onSaved: (product: ProductSettings) => void;
}

const asText = (n: number | null) => (n === null ? '' : String(n));

export const EditProductSettingsModal: React.FC<EditProps> = ({
  product, categories, productForms, companies, suppliers, barcodeDialogOpen, onEditBarcode, onClose, onSaved,
}) => {
  const [initial] = useState(() => ({
    company: product.company ?? '',
    composition: product.composition ?? '',
    productForm: product.productForm ?? '',
    stockLocation: product.stockLocation ?? '',
    // Older products can have a category name without a link to the category list.
    categoryId: product.subcategoryId ?? product.categoryId ?? (product.category ? CURRENT_CATEGORY : ''),
    looseSale: product.looseSale,
    unitsPerPack: asText(product.unitsPerPack),
    minSale: asText(product.minSaleDiscount),
    maxSale: asText(product.maxSaleDiscount),
    online: asText(product.onlineDiscount),
    reorder: String(product.reorderMilli / 1000),
    supplierId: product.preferredSupplierId ?? '',
  }));
  const [form, setForm] = useState(initial);
  const [tab, setTab] = useState<Tab>('Product');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const set = <K extends keyof typeof initial>(key: K) => (value: (typeof initial)[K]) => setForm((f) => ({ ...f, [key]: value }));

  const catOptions = useMemo(() => {
    const opts = categoryOptions(categories);
    if (initial.categoryId && !opts.some((o) => o.value === initial.categoryId)) {
      opts.unshift({ value: initial.categoryId, label: [product.category, product.subcategory].filter(Boolean).join(' / ') });
    }
    return opts;
  }, [categories, initial.categoryId, product]);
  const companyOptions = useMemo(() => companies.map((c) => ({ value: c, label: c })), [companies]);

  const fail = (message: string, onTab: Tab) => { setError(message); setTab(onTab); };

  const save = async () => {
    if (savingRef.current) return;
    if (!form.categoryId) return fail('Category is required.', 'Product');
    const units = form.unitsPerPack.trim() === '' ? null : Number(form.unitsPerPack);
    if (units !== null && (!Number.isInteger(units) || units < 1 || units > 1000)) return fail('Units per pack must be a whole number from 1 to 1000.', 'Product');
    const discounts = {
      minSaleDiscount: parseDiscount(form.minSale) ?? null,
      maxSaleDiscount: parseDiscount(form.maxSale) ?? null,
      onlineDiscount: parseDiscount(form.online) ?? null,
    };
    const problem = discountError(discounts);
    if (problem) return fail(problem, 'Discount');
    const reorder = Number(form.reorder || 0);
    if (!Number.isFinite(reorder) || reorder < 0) return fail('Reorder level must be zero or more.', 'Orderbook');

    const changed = (k: keyof typeof initial) => form[k] !== initial[k];
    const changes: ProductSettingsChanges = {};
    if (changed('company')) changes.company = form.company.trim() || null;
    if (changed('composition')) changes.composition = form.composition.trim() || null;
    if (changed('productForm')) changes.productForm = form.productForm || null;
    if (changed('stockLocation')) changes.stockLocation = form.stockLocation.trim() || null;
    if (changed('categoryId')) changes.categoryId = form.categoryId;
    if (changed('looseSale')) changes.looseSale = form.looseSale;
    if (changed('unitsPerPack')) changes.unitsPerPack = units;
    if (changed('minSale')) changes.minSaleDiscount = discounts.minSaleDiscount;
    if (changed('maxSale')) changes.maxSaleDiscount = discounts.maxSaleDiscount;
    if (changed('online')) changes.onlineDiscount = discounts.onlineDiscount;
    if (changed('reorder')) changes.reorderMilli = Math.round(reorder * 1000);
    if (changed('supplierId')) changes.preferredSupplierId = form.supplierId || null;
    if (Object.keys(changes).length === 0) { onClose(); return; }

    setError(null);
    savingRef.current = true;
    setSaving(true);
    try {
      const res = await updateProductSettings(product.id, changes);
      onSaved(res.product);
    } catch (err: any) {
      setError(err?.message || 'The settings could not be saved.');
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={`Settings : ${product.name}`}
      subtitle="Fill in the details below to Update"
      onClose={onClose}
      width={520}
      suspended={barcodeDialogOpen}
      footer={
        <div className="ps-modal-footer">
          <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Updating…' : 'Update'}</button>
        </div>
      }
    >
      <div className="ps-tabs" role="tablist">
        {(['Product', 'Discount', 'Orderbook'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      <div className="modal-body ps-modal-body" role="tabpanel" aria-label={tab}>
        <ErrorBox message={error} />
        {tab === 'Product' && (
          <div className="ps-form-grid">
            <Field label="Company" htmlFor="ps-e-company" full>
              <SearchSelect id="ps-e-company" value={form.company} options={companyOptions} placeholder="Select or type a company" onChange={set('company')} allowCustom />
            </Field>
            <Field label="Composition" htmlFor="ps-e-comp" full>
              <input id="ps-e-comp" data-field className="form-input" maxLength={300} placeholder="e.g. Paracetamol (650mg)" value={form.composition} onChange={(e) => set('composition')(e.target.value)} />
            </Field>
            <Field label="Product Form" htmlFor="ps-e-form">
              <select id="ps-e-form" data-field className="form-input" value={form.productForm} onChange={(e) => set('productForm')(e.target.value)}>
                <option value="">Select Product Form</option>
                {productForms.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </Field>
            <Field label="Stock Location" htmlFor="ps-e-loc">
              <LocationInput id="ps-e-loc" value={form.stockLocation} onChange={set('stockLocation')} />
            </Field>
            <Field label="Item Barcode" full>
              <div className="ps-barcode-row">
                <span className="mono">{product.barcode || 'No barcode'}</span>
                <button type="button" className="ps-link" onClick={onEditBarcode}>Edit Barcode</button>
              </div>
            </Field>
            <Field label="Category *" htmlFor="ps-e-cat" full>
              <select id="ps-e-cat" data-field required className="form-input" value={form.categoryId} onChange={(e) => set('categoryId')(e.target.value)}>
                <option value="" disabled>Select Category</option>
                {catOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </Field>
            <Field label="Sale Quantity" full={!form.looseSale}>
              <CheckBoxField id="ps-e-loose" label="Enable Loose Billing" checked={form.looseSale} onChange={set('looseSale')} />
            </Field>
            {form.looseSale && (
              <Field label="Units per Pack" htmlFor="ps-e-pack">
                <input id="ps-e-pack" data-field className="form-input" inputMode="numeric" placeholder="e.g. 15 tablets in a strip" value={form.unitsPerPack} onChange={(e) => set('unitsPerPack')(e.target.value.replace(/[^0-9]/g, ''))} />
              </Field>
            )}
          </div>
        )}
        {tab === 'Discount' && (
          <div className="ps-form-grid">
            <Field label="Min Sale Discount" htmlFor="ps-e-min" hint="%">
              <DiscountInput id="ps-e-min" value={form.minSale} placeholder="Enter Min Sale Discount" onChange={set('minSale')} />
            </Field>
            <Field label="Max Sale Discount" htmlFor="ps-e-max" hint="%">
              <DiscountInput id="ps-e-max" value={form.maxSale} placeholder="Enter Max Sale Discount" onChange={set('maxSale')} />
            </Field>
            <Field label="Online Discount" htmlFor="ps-e-online" hint="%" full>
              <DiscountInput id="ps-e-online" value={form.online} placeholder="Enter Online Store Discount" onChange={set('online')} />
            </Field>
          </div>
        )}
        {tab === 'Orderbook' && (
          <div className="ps-form-grid">
            <Field label="Reorder Level" htmlFor="ps-e-reorder" hint={product.unit} full>
              <DiscountInput id="ps-e-reorder" value={form.reorder} placeholder="e.g. 20" onChange={set('reorder')} />
            </Field>
            <Field label="Preferred Distributor" htmlFor="ps-e-sup" full>
              <SearchSelect id="ps-e-sup" value={form.supplierId} options={suppliers} placeholder="Type or Press Space" onChange={set('supplierId')} />
            </Field>
          </div>
        )}
      </div>
    </ModalShell>
  );
};

// ── How to Bulk Update? ─────────────────────────────────────────────────────

export const BulkUpdateHelpModal: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <ModalShell title="How to Bulk Update?" subtitle="Change settings on many products at once" onClose={onClose} width={480}>
    <div className="modal-body ps-modal-body">
      <ol className="ps-help-list">
        <li>Use Search, Initials, Company, Location or Category to find the products you want to change.</li>
        <li>Tick the products one by one, or tick the box in the table header to select the whole filtered list.</li>
        <li>Press <strong>F2</strong> or click <strong>Bulk Update (F2)</strong>.</li>
        <li>Fill only the settings you want to change. Anything you leave empty stays as it is on every product.</li>
        <li>Press <strong>F2</strong> again, or click <strong>APPLY (F2)</strong>. All selected products change together, or none do.</li>
      </ol>
    </div>
  </ModalShell>
);
