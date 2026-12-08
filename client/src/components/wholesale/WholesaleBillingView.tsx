import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ChevronDown,
  FileText,
  MessageCircle,
  Package,
  Printer,
  Search,
  ShoppingBag,
  Trash2,
  UserPlus,
  Users,
  Warehouse,
  X,
} from 'lucide-react';
import {
  amountToIndianWords,
  calculateWholesaleCart,
  detectInterstate,
  formatPaise,
  formatStockUnit,
  type WholesaleCartLine,
} from '../../../../shared/wholesaleCalculations.ts';
import {
  buildWholesaleWhatsAppUrl,
  createWholesaleCustomer,
  createWholesaleInvoice,
  fetchWholesaleCustomers,
  fetchWholesaleInvoiceDetail,
  fetchWholesaleProducts,
  openWholesalePrintWindow,
  type WholesaleCustomerDTO,
  type WholesaleInvoiceDTO,
  type WholesaleInvoiceLineDTO,
  type WholesaleProductDTO,
  type WholesaleShopProfileDTO,
} from './wholesaleApi.ts';
import './wholesale.css';

interface Props {
  selectedBranchScope?: string;
  onNavigateToInvoices?: () => void;
}

export const WholesaleBillingView: React.FC<Props> = ({
  selectedBranchScope,
  onNavigateToInvoices,
}) => {
  const [customers, setCustomers] = useState<WholesaleCustomerDTO[]>([]);
  const [products, setProducts] = useState<WholesaleProductDTO[]>([]);
  const [branchInfo, setBranchInfo] = useState<{ branchId: string; branchCode: string; branchName: string }>({
    branchId: 'MAIN',
    branchCode: 'MAIN',
    branchName: 'Main Branch',
  });
  const [shopProfile, setShopProfile] = useState<WholesaleShopProfileDTO | null>(null);
  const [loading, setLoading] = useState(true);

  // Buyer state
  const [selectedCustId, setSelectedCustId] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [custQuery, setCustQuery] = useState('');
  const [shippingAddress, setShippingAddress] = useState('');

  // Product picker & cart state
  const [prodQuery, setProdQuery] = useState('');
  const [prodDropdownOpen, setProdDropdownOpen] = useState(false);
  const [showCatalogModal, setShowCatalogModal] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [cart, setCart] = useState<WholesaleCartLine[]>([]);

  // Summary & Payment state
  const [billDiscountRupees, setBillDiscountRupees] = useState(0);
  const [paymentMode, setPaymentMode] = useState<'cash' | 'upi' | 'cheque' | 'credit'>('cash');
  const [paidInput, setPaidInput] = useState('');
  const [reference, setReference] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // New customer modal
  const [showNewCustModal, setShowNewCustModal] = useState(false);
  const [custForm, setCustForm] = useState({
    companyName: '',
    contactPerson: '',
    phone: '',
    email: '',
    gstin: '',
    billingAddress: '',
    shippingAddress: '',
    creditLimitRupees: '0',
  });
  const [custSaving, setCustSaving] = useState(false);
  const [custFormErr, setCustFormErr] = useState<string | null>(null);

  // Success modal
  const [successDetail, setSuccessDetail] = useState<{
    invoice: WholesaleInvoiceDTO;
    lines: WholesaleInvoiceLineDTO[];
    shopProfile?: WholesaleShopProfileDTO | null;
  } | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const branchParam =
        selectedBranchScope && selectedBranchScope.toLowerCase() !== 'all' ? selectedBranchScope : undefined;
      const [custRes, prodRes] = await Promise.all([
        fetchWholesaleCustomers(),
        fetchWholesaleProducts('', branchParam),
      ]);
      setCustomers(custRes.customers || []);
      setShopProfile(custRes.shopProfile || null);
      setProducts(prodRes.products || []);
      if (prodRes.branch) setBranchInfo(prodRes.branch);
    } catch (err: any) {
      setSubmitError(err?.message || 'Failed to load wholesale data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [selectedBranchScope]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustId) || null,
    [customers, selectedCustId],
  );

  const filteredCustomers = useMemo(() => {
    const q = custQuery.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.companyName && c.companyName.toLowerCase().includes(q)) ||
        (c.contactPerson && c.contactPerson.toLowerCase().includes(q)) ||
        (c.phone && c.phone.includes(q)) ||
        (c.gstin && c.gstin.toLowerCase().includes(q)),
    );
  }, [customers, custQuery]);

  const filteredProducts = useMemo(() => {
    const q = prodQuery.trim().toLowerCase();
    if (!q) return products.slice(0, 12);
    return products
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.sku && p.sku.toLowerCase().includes(q)) ||
          (p.barcode && p.barcode.toLowerCase().includes(q)) ||
          (p.hsn && p.hsn.toLowerCase().includes(q)),
      )
      .slice(0, 20);
  }, [products, prodQuery]);

  const catalogProducts = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.sku && p.sku.toLowerCase().includes(q)) ||
        (p.barcode && p.barcode.toLowerCase().includes(q)),
    );
  }, [products, catalogSearch]);

  const isInterstate = useMemo(
    () =>
      detectInterstate(
        shopProfile?.gstin,
        selectedCustomer?.gstin,
        selectedCustomer?.stateCode,
        shopProfile?.stateCode || '33',
      ),
    [shopProfile, selectedCustomer],
  );

  const totals = useMemo(
    () => calculateWholesaleCart(cart, billDiscountRupees, isInterstate),
    [cart, billDiscountRupees, isInterstate],
  );

  const paidRupees = useMemo(() => {
    if (paymentMode === 'credit') return 0;
    if (!paidInput.trim()) return totals.roundedTotalRupees;
    return Math.min(totals.roundedTotalRupees, Math.max(0, Number(paidInput) || 0));
  }, [paymentMode, paidInput, totals.roundedTotalRupees]);

  const creditBalanceRupees = Math.max(0, totals.roundedTotalRupees - paidRupees);

  const creditStatus = useMemo(() => {
    if (!selectedCustomer) return null;
    const limit = selectedCustomer.creditLimitMinor || 0;
    const dues = selectedCustomer.unpaidInvoicesMinor || 0;
    const available = Math.max(0, limit - dues);
    const exceeded = limit > 0 && Math.round(creditBalanceRupees * 100) > available;
    return { limit, dues, available, exceeded };
  }, [selectedCustomer, creditBalanceRupees]);

  const addProductToCart = (prod: WholesaleProductDTO) => {
    const maxStockUnits = prod.trackStock ? Math.max(0, prod.currentStockMilli / 1000) : 999999;
    if (prod.trackStock && prod.currentStockMilli <= 0) {
      setSubmitError(`"${prod.name}" has zero stock in ${branchInfo.branchName}.`);
      return;
    }
    setSubmitError(null);
    setCart((prev) => {
      const idx = prev.findIndex((l) => l.itemId === prod.id);
      if (idx >= 0) {
        return prev.map((l, i) => {
          if (i !== idx) return l;
          const nextQty = prod.trackStock ? Math.min(maxStockUnits, l.qty + 1) : l.qty + 1;
          return { ...l, qty: nextQty };
        });
      }
      const defaultQty = Math.max(1, Math.min(maxStockUnits, (prod.minWholesaleQtyMilli || 1000) / 1000));
      return [
        ...prev,
        {
          itemId: prod.id,
          name: prod.name,
          sku: prod.sku || undefined,
          hsn: prod.hsn || '',
          unit: prod.unit || 'pcs',
          qty: prod.trackStock ? Math.min(maxStockUnits, defaultQty) : defaultQty,
          maxStock: maxStockUnits,
          trackStock: prod.trackStock,
          rateRupees: Number(((prod.wholesalePriceMinor || prod.retailPriceMinor || 0) / 100).toFixed(2)),
          discountRupees: 0,
          gstRateBp: prod.taxRateBp || 0,
        },
      ];
    });
    setProdQuery('');
    setProdDropdownOpen(false);
  };

  const updateLine = (index: number, patch: Partial<WholesaleCartLine>) => {
    setCart((prev) =>
      prev.map((line, i) => {
        if (i !== index) return line;
        const next = { ...line, ...patch };
        if (next.trackStock && next.qty > next.maxStock) {
          next.qty = next.maxStock;
        }
        return next;
      }),
    );
  };

  const handleSaveNewCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setCustFormErr(null);
    if (!custForm.companyName.trim()) {
      setCustFormErr('Company / Business name is required.');
      return;
    }
    if (custForm.gstin.trim() && custForm.gstin.trim().length !== 15) {
      setCustFormErr('GSTIN must be 15 characters when provided.');
      return;
    }
    setCustSaving(true);
    try {
      const res = await createWholesaleCustomer({
        companyName: custForm.companyName.trim(),
        name: custForm.companyName.trim(),
        contactPerson: custForm.contactPerson.trim() || undefined,
        phone: custForm.phone.trim() || undefined,
        email: custForm.email.trim() || undefined,
        gstin: custForm.gstin.trim().toUpperCase() || undefined,
        billingAddress: custForm.billingAddress.trim() || undefined,
        shippingAddress: custForm.shippingAddress.trim() || custForm.billingAddress.trim() || undefined,
        creditLimitMinor: Math.max(0, Math.round((Number(custForm.creditLimitRupees) || 0) * 100)),
      });
      setCustomers((prev) => [res.customer, ...prev]);
      setSelectedCustId(res.customer.id);
      setShippingAddress(res.customer.shippingAddress || res.customer.billingAddress || '');
      setShowNewCustModal(false);
      setCustForm({
        companyName: '',
        contactPerson: '',
        phone: '',
        email: '',
        gstin: '',
        billingAddress: '',
        shippingAddress: '',
        creditLimitRupees: '0',
      });
    } catch (err: any) {
      setCustFormErr(err?.message || 'Could not create wholesale customer.');
    } finally {
      setCustSaving(false);
    }
  };

  const handleCheckout = async () => {
    if (!selectedCustomer || cart.length === 0 || creditStatus?.exceeded) return;
    setSubmitError(null);
    setSubmitting(true);
    try {
      const res = await createWholesaleInvoice({
        wholesaleCustomerId: selectedCustomer.id,
        branchId: branchInfo.branchId,
        shippingAddress: shippingAddress.trim(),
        billDiscountMinor: Math.round((Number(billDiscountRupees) || 0) * 100),
        lines: cart.map((l) => ({
          itemId: l.itemId,
          qtyMilli: Math.max(1, Math.round(l.qty * 1000)),
          priceMinor: Math.round(l.rateRupees * 100),
          discountMinor: Math.round(l.discountRupees * 100),
          taxRateBp: l.gstRateBp,
        })),
        payment: {
          mode: paymentMode,
          amountMinor: Math.round(paidRupees * 100),
          reference: reference.trim() || undefined,
        },
      });
      const detail = await fetchWholesaleInvoiceDetail(res.id);
      setSuccessDetail({ invoice: detail.invoice, lines: detail.lines, shopProfile: detail.shopProfile });
      setCart([]);
      setBillDiscountRupees(0);
      setPaidInput('');
      setReference('');
      await loadData();
    } catch (err: any) {
      setSubmitError(err?.message || 'Failed to generate wholesale invoice.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="wholesale-billing-container">
      {/* HEADER BAR */}
      <header className="wholesale-header-bar">
        <div className="wholesale-header-title-wrap">
          <div className="wholesale-header-icon">
            <Warehouse size={22} />
          </div>
          <div>
            <h2 className="wholesale-header-title">Wholesale B2B Billing</h2>
            <p className="wholesale-header-sub">
              Bulk GST invoicing, intra/inter-state tax split &amp; customer credit ledger
            </p>
          </div>
        </div>
        <div className="wholesale-header-badges">
          <span className="wholesale-chip-badge">
            <Building2 size={14} /> Branch: {branchInfo.branchName} ({branchInfo.branchCode})
          </span>
          <span className="wholesale-chip-badge gst">
            {shopProfile?.gstin
              ? `GSTIN: ${shopProfile.gstin}`
              : `Shop State Code: ${shopProfile?.stateCode || '33'}`}
          </span>
          {onNavigateToInvoices && (
            <button type="button" className="btn-wholesale-new-cust" onClick={onNavigateToInvoices}>
              <FileText size={14} /> Invoices &amp; Ledger
            </button>
          )}
        </div>
      </header>

      {submitError && (
        <div className="wholesale-credit-banner danger" style={{ marginBottom: '1rem' }}>
          <AlertTriangle size={16} />
          <span>{submitError}</span>
        </div>
      )}

      <div className="wholesale-billing-grid">
        {/* LEFT COLUMN */}
        <div className="wholesale-left-col">
          {/* STEP 1: BUYER */}
          <section className="wholesale-step-card">
            <div className="wholesale-step1-header">
              <div className="wholesale-step-title-wrap">
                <span className="wholesale-step-icon-tile">
                  <Users size={16} />
                </span>
                <span className="wholesale-step-title">Step 1: Select Wholesale Buyer</span>
              </div>
              <button
                type="button"
                className="btn-wholesale-new-cust"
                onClick={() => setShowNewCustModal(true)}
              >
                <UserPlus size={15} /> + New Wholesale Customer
              </button>
            </div>

            <div className="wholesale-customer-dropdown-container">
              <button
                type="button"
                className={`wholesale-customer-selector-trigger ${dropdownOpen ? 'open' : ''}`}
                onClick={() => setDropdownOpen((v) => !v)}
              >
                <div className="wholesale-cust-trigger-left">
                  <div className="wholesale-cust-avatar">
                    <Users size={16} />
                  </div>
                  {selectedCustomer ? (
                    <div className="wholesale-cust-selected-info">
                      <span className="wholesale-cust-selected-name">
                        {selectedCustomer.companyName || selectedCustomer.name}
                      </span>
                      <div className="wholesale-cust-selected-meta">
                        <span>{selectedCustomer.contactPerson || selectedCustomer.phone || 'No Phone'}</span>
                        <span>•</span>
                        <span
                          className={`wholesale-buyer-badge ${
                            selectedCustomer.gstin ? 'gst-badge' : 'unreg-badge'
                          }`}
                        >
                          {selectedCustomer.gstin
                            ? `GST Registered • ${selectedCustomer.gstin}`
                            : 'Unregistered Buyer'}
                        </span>
                        {selectedCustomer.stateCode && (
                          <span className="wholesale-buyer-badge unreg-badge">
                            State: {selectedCustomer.stateCode}
                          </span>
                        )}
                      </div>
                    </div>
                  ) : (
                    <span className="wholesale-cust-placeholder">
                      {loading ? 'Loading wholesale buyers...' : 'Search & select B2B customer by name, phone, or GSTIN...'}
                    </span>
                  )}
                </div>
                <div className="wholesale-cust-trigger-actions">
                  {selectedCustomer && (
                    <span
                      className="wholesale-cust-clear-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedCustId('');
                        setShippingAddress('');
                      }}
                    >
                      <X size={14} />
                    </span>
                  )}
                  <ChevronDown size={16} className={`wholesale-chevron ${dropdownOpen ? 'rotated' : ''}`} />
                </div>
              </button>

              {dropdownOpen && (
                <div className="wholesale-customer-dropdown-menu">
                  <div className="wholesale-cust-search-wrap">
                    <Search size={14} className="wholesale-cust-search-icon" />
                    <input
                      className="wholesale-cust-search-input"
                      placeholder="Filter by company, contact person, phone, GSTIN..."
                      value={custQuery}
                      onChange={(e) => setCustQuery(e.target.value)}
                      autoFocus
                    />
                  </div>
                  <div className="wholesale-cust-options-list">
                    {filteredCustomers.length === 0 ? (
                      <div className="wholesale-cust-empty">No wholesale customers found</div>
                    ) : (
                      filteredCustomers.map((cust) => (
                        <div
                          key={cust.id}
                          className={`wholesale-cust-option-row ${cust.id === selectedCustId ? 'selected' : ''}`}
                          onClick={() => {
                            setSelectedCustId(cust.id);
                            setShippingAddress(cust.shippingAddress || cust.billingAddress || '');
                            setDropdownOpen(false);
                          }}
                        >
                          <div>
                            <div className="wholesale-option-name">{cust.companyName || cust.name}</div>
                            <div className="wholesale-option-meta">
                              <span>{cust.contactPerson ? `${cust.contactPerson} • ` : ''}{cust.phone || '—'}</span>
                              <span
                                className={`wholesale-buyer-badge ${
                                  cust.gstin ? 'gst-badge' : 'unreg-badge'
                                }`}
                              >
                                {cust.gstin || 'Unregistered'}
                              </span>
                              <span>Dues: {formatPaise(cust.unpaidInvoicesMinor)}</span>
                            </div>
                          </div>
                          {cust.id === selectedCustId && <CheckCircle2 size={16} style={{ color: '#49364A' }} />}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {selectedCustomer && (
              <>
                <div className="wholesale-buyer-stats-strip">
                  <span className="wholesale-stat-pill dues">
                    Current Unpaid Dues: {formatPaise(selectedCustomer.unpaidInvoicesMinor)}
                  </span>
                  <span className="wholesale-stat-pill credit">
                    Available Credit:{' '}
                    {selectedCustomer.creditLimitMinor > 0
                      ? formatPaise(Math.max(0, selectedCustomer.creditLimitMinor - selectedCustomer.unpaidInvoicesMinor))
                      : 'Unlimited'}
                  </span>
                </div>
                <div>
                  <label className="wholesale-field-label">Shipping / Delivery Address</label>
                  <input
                    className="wholesale-input"
                    value={shippingAddress}
                    onChange={(e) => setShippingAddress(e.target.value)}
                    placeholder="Enter delivery address for this dispatch..."
                  />
                </div>
              </>
            )}
          </section>

          {/* STEP 2: BULK CART */}
          <section className="wholesale-step-card">
            <div className="wholesale-step2-header">
              <div className="wholesale-step-title-wrap">
                <span className="wholesale-step-icon-tile">
                  <Package size={16} />
                </span>
                <span className="wholesale-step-title">Step 2: Add Bulk Products &amp; Order Cart</span>
                <span className="wholesale-step-subtitle">({cart.length} lines)</span>
              </div>
              <button
                type="button"
                className="btn-wholesale-new-cust"
                onClick={() => setShowCatalogModal(true)}
              >
                <ShoppingBag size={15} /> Browse Catalog ({products.length})
              </button>
            </div>

            <div className="wholesale-product-search-bar">
              <div className="wholesale-product-search-input-wrap">
                <Search size={14} className="wholesale-cust-search-icon" />
                <input
                  className="wholesale-cust-search-input"
                  placeholder="Search products by name, SKU, barcode or HSN..."
                  value={prodQuery}
                  onFocus={() => setProdDropdownOpen(true)}
                  onChange={(e) => {
                    setProdQuery(e.target.value);
                    setProdDropdownOpen(true);
                  }}
                />
                {prodDropdownOpen && prodQuery.trim().length > 0 && (
                  <div className="wholesale-product-results-menu">
                    {filteredProducts.length === 0 ? (
                      <div className="wholesale-cust-empty">No matching products in {branchInfo.branchName}</div>
                    ) : (
                      filteredProducts.map((p) => (
                        <div
                          key={p.id}
                          className="wholesale-product-option"
                          onClick={() => addProductToCart(p)}
                        >
                          <div>
                            <div className="wholesale-line-name">{p.name}</div>
                            <div className="wholesale-line-meta">
                              SKU: {p.sku || '—'} • HSN: {p.hsn || '—'} • Stock:{' '}
                              {p.trackStock ? formatStockUnit(p.currentStockMilli, p.unit) : 'Untracked'}
                            </div>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            <strong>{formatPaise(p.wholesalePriceMinor)}</strong>
                            <div className="wholesale-line-meta">GST {(p.taxRateBp / 100).toFixed(1)}%</div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="wholesale-cart-table-wrap">
              <table className="wholesale-cart-table">
                <thead>
                  <tr>
                    <th>Item / HSN</th>
                    <th>Stock</th>
                    <th>Qty</th>
                    <th>Rate (₹)</th>
                    <th>Disc (₹)</th>
                    <th>{isInterstate ? 'IGST' : 'CGST + SGST'}</th>
                    <th style={{ textAlign: 'right' }}>Total (₹)</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {cart.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="wholesale-cart-empty">
                        Search above or click Browse Catalog to add bulk products to the order.
                      </td>
                    </tr>
                  ) : (
                    cart.map((line, idx) => {
                      const base = Math.max(0, line.qty * line.rateRupees - line.discountRupees);
                      const halfBp = Math.floor(line.gstRateBp / 2);
                      const cgst = isInterstate ? 0 : (base * halfBp) / 10000;
                      const sgst = isInterstate ? 0 : (base * (line.gstRateBp - halfBp)) / 10000;
                      const igst = isInterstate ? (base * line.gstRateBp) / 10000 : 0;
                      const tax = cgst + sgst + igst;
                      const stockLabel = line.trackStock
                        ? formatStockUnit(Math.round(line.maxStock * 1000), line.unit)
                        : 'Untracked';
                      const stockLow = line.trackStock && line.qty > line.maxStock;
                      return (
                        <tr key={line.itemId}>
                          <td>
                            <div className="wholesale-line-name">{line.name}</div>
                            <div className="wholesale-line-meta">
                              HSN: {line.hsn || '—'} • {line.unit}
                            </div>
                          </td>
                          <td>
                            <span className={`wholesale-stock-pill ${stockLow ? 'low' : ''}`}>
                              {stockLabel}
                            </span>
                          </td>
                          <td>
                            <input
                              type="number"
                              min={0.001}
                              max={line.trackStock ? line.maxStock : undefined}
                              step="any"
                              className="wholesale-cell-input"
                              value={line.qty}
                              onChange={(e) => updateLine(idx, { qty: Math.max(0, Number(e.target.value)) })}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              className="wholesale-cell-input"
                              value={line.rateRupees}
                              onChange={(e) => updateLine(idx, { rateRupees: Math.max(0, Number(e.target.value)) })}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              className="wholesale-cell-input"
                              value={line.discountRupees}
                              onChange={(e) =>
                                updateLine(idx, { discountRupees: Math.max(0, Number(e.target.value)) })
                              }
                            />
                          </td>
                          <td>
                            {isInterstate ? (
                              <span>
                                {(line.gstRateBp / 100).toFixed(1)}% (₹{igst.toFixed(2)})
                              </span>
                            ) : (
                              <span style={{ fontSize: '0.78rem' }}>
                                ₹{cgst.toFixed(2)} + ₹{sgst.toFixed(2)}
                              </span>
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }} className="wholesale-line-total">
                            ₹{(base + tax).toFixed(2)}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="wholesale-remove-btn"
                              onClick={() => setCart((p) => p.filter((_, i) => i !== idx))}
                            >
                              <Trash2 size={15} />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* RIGHT STICKY PANEL */}
        <aside className="wholesale-summary-card">
          <div className="wholesale-summary-header">
            <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800 }}>B2B Invoice Summary</h3>
            <span className={`wholesale-pos-badge ${isInterstate ? 'inter' : 'intra'}`}>
              {isInterstate ? 'Inter-State (IGST)' : 'Intra-State (CGST + SGST)'}
            </span>
          </div>

          <div className="wholesale-summary-rows">
            <div className="wholesale-summary-row">
              <span>Subtotal ({totals.totalQty} units)</span>
              <span>₹{totals.subtotalRupees.toFixed(2)}</span>
            </div>
            <div className="wholesale-summary-row">
              <span>Line Discounts</span>
              <span>-₹{totals.lineDiscountsRupees.toFixed(2)}</span>
            </div>
            <div className="wholesale-summary-row">
              <span>Bill Discount (₹)</span>
              <input
                type="number"
                min={0}
                className="wholesale-discount-input"
                value={billDiscountRupees}
                onChange={(e) => setBillDiscountRupees(Math.max(0, Number(e.target.value)))}
              />
            </div>
            <div className="wholesale-summary-row">
              <span>Net Taxable</span>
              <span>₹{totals.netTaxableRupees.toFixed(2)}</span>
            </div>
            {isInterstate ? (
              <div className="wholesale-summary-row">
                <span>IGST</span>
                <span>₹{totals.igstRupees.toFixed(2)}</span>
              </div>
            ) : (
              <>
                <div className="wholesale-summary-row">
                  <span>CGST</span>
                  <span>₹{totals.cgstRupees.toFixed(2)}</span>
                </div>
                <div className="wholesale-summary-row">
                  <span>SGST</span>
                  <span>₹{totals.sgstRupees.toFixed(2)}</span>
                </div>
              </>
            )}
            <div className="wholesale-summary-row">
              <span>Round Off</span>
              <span>
                {totals.roundOffDiffRupees >= 0 ? '+' : ''}₹{totals.roundOffDiffRupees.toFixed(2)}
              </span>
            </div>
            <div className="wholesale-summary-grand">
              <span>Grand Total</span>
              <span>₹{totals.roundedTotalRupees.toLocaleString('en-IN')}</span>
            </div>
          </div>

          <div className="wholesale-words-box">{amountToIndianWords(totals.roundedTotalRupees)}</div>

          <div>
            <label className="wholesale-field-label">Payment Mode</label>
            <div className="wholesale-mode-grid">
              {(['cash', 'upi', 'cheque', 'credit'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`wholesale-mode-btn ${paymentMode === mode ? 'active' : ''}`}
                  onClick={() => setPaymentMode(mode)}
                >
                  {mode === 'credit' ? 'Full Credit' : mode.toUpperCase()}
                </button>
              ))}
            </div>

            {paymentMode !== 'credit' && (
              <div className="wholesale-payment-inputs">
                <input
                  type="number"
                  min={0}
                  max={totals.roundedTotalRupees}
                  className="wholesale-input"
                  placeholder={`Paid Amount (default ₹${totals.roundedTotalRupees})`}
                  value={paidInput}
                  onChange={(e) => setPaidInput(e.target.value)}
                />
                <input
                  type="text"
                  className="wholesale-input"
                  placeholder="UTR / Cheque / Ref No. (optional)"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                />
              </div>
            )}

            {creditBalanceRupees > 0 && (
              <div className={`wholesale-credit-banner ${creditStatus?.exceeded ? 'danger' : 'warn'}`}>
                <AlertTriangle size={16} />
                <span>
                  {creditStatus?.exceeded
                    ? `Credit limit exceeded! Available: ₹${((creditStatus.available || 0) / 100).toFixed(2)}`
                    : `Balance ₹${creditBalanceRupees.toFixed(2)} will be added to Customer Credit Balance.`}
                </span>
              </div>
            )}

            <button
              type="button"
              className="btn-wholesale-submit"
              disabled={submitting || !selectedCustomer || cart.length === 0 || Boolean(creditStatus?.exceeded)}
              onClick={handleCheckout}
            >
              {submitting ? 'Generating Invoice...' : `Generate Wholesale Invoice (₹${totals.roundedTotalRupees})`}
            </button>
          </div>
        </aside>
      </div>

      {/* NEW WHOLESALE CUSTOMER MODAL */}
      {showNewCustModal && (
        <div className="ws-modal-backdrop" onClick={() => setShowNewCustModal(false)}>
          <div className="ws-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="ws-modal-header">
              <h3 style={{ margin: 0, fontWeight: 800 }}>New Wholesale Customer</h3>
              <button type="button" className="wholesale-remove-btn" onClick={() => setShowNewCustModal(false)}>
                <X size={18} />
              </button>
            </div>
            {custFormErr && (
              <div className="wholesale-credit-banner danger">{custFormErr}</div>
            )}
            <form onSubmit={handleSaveNewCustomer} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div className="ws-form-grid-2">
                <div>
                  <label className="wholesale-field-label">Company / Business Name *</label>
                  <input
                    className="wholesale-input"
                    value={custForm.companyName}
                    onChange={(e) => setCustForm({ ...custForm, companyName: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label className="wholesale-field-label">Contact Person</label>
                  <input
                    className="wholesale-input"
                    value={custForm.contactPerson}
                    onChange={(e) => setCustForm({ ...custForm, contactPerson: e.target.value })}
                  />
                </div>
              </div>
              <div className="ws-form-grid-2">
                <div>
                  <label className="wholesale-field-label">Phone</label>
                  <input
                    className="wholesale-input"
                    value={custForm.phone}
                    onChange={(e) => setCustForm({ ...custForm, phone: e.target.value })}
                  />
                </div>
                <div>
                  <label className="wholesale-field-label">Email</label>
                  <input
                    type="email"
                    className="wholesale-input"
                    value={custForm.email}
                    onChange={(e) => setCustForm({ ...custForm, email: e.target.value })}
                  />
                </div>
              </div>
              <div className="ws-form-grid-2">
                <div>
                  <label className="wholesale-field-label">15-Char GSTIN (optional)</label>
                  <input
                    className="wholesale-input"
                    maxLength={15}
                    placeholder="33ABCDE1234F1Z5"
                    value={custForm.gstin}
                    onChange={(e) => setCustForm({ ...custForm, gstin: e.target.value.toUpperCase() })}
                  />
                </div>
                <div>
                  <label className="wholesale-field-label">Credit Limit (₹)</label>
                  <input
                    type="number"
                    min={0}
                    className="wholesale-input"
                    value={custForm.creditLimitRupees}
                    onChange={(e) => setCustForm({ ...custForm, creditLimitRupees: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <label className="wholesale-field-label">Billing Address</label>
                <input
                  className="wholesale-input"
                  value={custForm.billingAddress}
                  onChange={(e) => setCustForm({ ...custForm, billingAddress: e.target.value })}
                />
              </div>
              <div>
                <label className="wholesale-field-label">Shipping Address</label>
                <input
                  className="wholesale-input"
                  value={custForm.shippingAddress}
                  onChange={(e) => setCustForm({ ...custForm, shippingAddress: e.target.value })}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', marginTop: '0.5rem' }}>
                <button type="button" className="btn-wholesale-new-cust" onClick={() => setShowNewCustModal(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn-wholesale-primary-sm" disabled={custSaving}>
                  {custSaving ? 'Saving...' : 'Create Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* BROWSE CATALOG MODAL */}
      {showCatalogModal && (
        <div className="ws-modal-backdrop" onClick={() => setShowCatalogModal(false)}>
          <div className="ws-modal-card wide" onClick={(e) => e.stopPropagation()}>
            <div className="ws-modal-header">
              <h3 style={{ margin: 0, fontWeight: 800 }}>
                Browse Catalog — {branchInfo.branchName}
              </h3>
              <button type="button" className="wholesale-remove-btn" onClick={() => setShowCatalogModal(false)}>
                <X size={18} />
              </button>
            </div>
            <input
              className="wholesale-input"
              placeholder="Search catalog by name, SKU, barcode..."
              value={catalogSearch}
              onChange={(e) => setCatalogSearch(e.target.value)}
              style={{ marginBottom: '0.85rem' }}
            />
            <div className="wholesale-cart-table-wrap" style={{ maxHeight: '420px', overflowY: 'auto' }}>
              <table className="wholesale-cart-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>HSN</th>
                    <th>Branch Stock</th>
                    <th>Wholesale Rate</th>
                    <th>GST</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {catalogProducts.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <div className="wholesale-line-name">{p.name}</div>
                        <div className="wholesale-line-meta">{p.sku || p.barcode || '—'}</div>
                      </td>
                      <td>{p.hsn || '—'}</td>
                      <td>
                        {p.trackStock ? formatStockUnit(p.currentStockMilli, p.unit) : 'Untracked'}
                      </td>
                      <td>{formatPaise(p.wholesalePriceMinor)}</td>
                      <td>{(p.taxRateBp / 100).toFixed(1)}%</td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          type="button"
                          className="btn-wholesale-primary-sm"
                          disabled={p.trackStock && p.currentStockMilli <= 0}
                          onClick={() => addProductToCart(p)}
                        >
                          + Add
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* INVOICE SUCCESS MODAL */}
      {successDetail && (
        <div className="ws-modal-backdrop" onClick={() => setSuccessDetail(null)}>
          <div className="ws-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="ws-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <CheckCircle2 size={22} style={{ color: '#059669' }} />
                <h3 style={{ margin: 0, fontWeight: 800 }}>
                  Invoice {successDetail.invoice.number} Generated!
                </h3>
              </div>
              <button type="button" className="wholesale-remove-btn" onClick={() => setSuccessDetail(null)}>
                <X size={18} />
              </button>
            </div>
            <p style={{ margin: '0 0 0.75rem', fontSize: '0.9rem' }}>
              Buyer: <strong>{successDetail.invoice.customerCompany || successDetail.invoice.customerName}</strong>
            </p>
            <div className="wholesale-buyer-stats-strip">
              <span className="wholesale-stat-pill">
                Grand Total: {formatPaise(successDetail.invoice.totalMinor)}
              </span>
              <span className="wholesale-stat-pill credit">
                Paid: {formatPaise(successDetail.invoice.paidMinor)}
              </span>
              <span className="wholesale-stat-pill dues">
                Credit Balance: {formatPaise(successDetail.invoice.balanceMinor)}
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', marginTop: '1rem' }}>
              <button
                type="button"
                className="btn-wholesale-new-cust"
                onClick={() => openWholesalePrintWindow(successDetail, 'thermal')}
              >
                <Printer size={15} /> Print Thermal
              </button>
              <button
                type="button"
                className="btn-wholesale-primary-sm"
                onClick={() => openWholesalePrintWindow(successDetail, 'a4')}
              >
                <FileText size={15} /> Download A4 PDF
              </button>
              <a
                className="btn-wholesale-new-cust"
                style={{ textDecoration: 'none' }}
                href={buildWholesaleWhatsAppUrl(successDetail.invoice, successDetail.shopProfile?.name)}
                target="_blank"
                rel="noreferrer"
              >
                <MessageCircle size={15} /> WhatsApp Share
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
