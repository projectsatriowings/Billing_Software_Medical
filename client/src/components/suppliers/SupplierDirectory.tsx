import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { api, adjustStock, type Party, type Shop, type Purchase, type Item } from '../../api.ts';
import './SupplierDirectory.css';

export interface SupplierDirectoryProps {
  parties: Party[];
  purchases?: Purchase[];
  items?: Item[];
  shop: Shop | null;
  canPayPurchases?: boolean;
  canManagePurchases?: boolean;
  onAddSupplier: () => void;
  onEditSupplier: (supplier: Party) => void;
  onPaySupplier: (supplier: Party) => void;
  onOpenLedger: (supplierId: string) => void;
  onNewPurchase: (supplierId?: string) => void;
  onRepeatPurchase?: (purchase: Purchase) => void;
  onToggleActive: (supplier: Party) => void;
  onDeleteSupplier?: (supplier: Party) => void;
  onRefresh?: () => void;
  showToast?: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

export function formatRupees(paise: number = 0): string {
  return '₹' + (paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function getAvatarColor(name: string): { bg: string; text: string; border: string } {
  const colors = [
    { bg: '#eef2ff', text: '#4f46e5', border: '#c7d2fe' }, // Indigo
    { bg: '#ecfdf5', text: '#059669', border: '#a7f3d0' }, // Emerald
    { bg: '#fdf4ff', text: '#9333ea', border: '#f0abfc' }, // Purple
    { bg: '#fff7ed', text: '#ea580c', border: '#fed7aa' }, // Orange
    { bg: '#f0fdfa', text: '#0d9488', border: '#99f6e4' }, // Teal
    { bg: '#eff6ff', text: '#2563eb', border: '#bfdbfe' }, // Blue
  ];
  let hash = 0;
  for (let i = 0; i < (name || '').length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return colors[Math.abs(hash) % colors.length];
}

// Calculate days difference relative to today
function getDueDateStatus(dueDateStr?: string | null): { isOverdue: boolean; daysDiff: number; label: string } | null {
  if (!dueDateStr) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const due = new Date(dueDateStr);
  due.setHours(0, 0, 0, 0);

  if (isNaN(due.getTime())) return null;

  const diffTime = due.getTime() - today.getTime();
  const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));

  if (diffDays < 0) {
    return {
      isOverdue: true,
      daysDiff: Math.abs(diffDays),
      label: `Overdue by ${Math.abs(diffDays)} day${Math.abs(diffDays) === 1 ? '' : 's'}`,
    };
  } else if (diffDays === 0) {
    return {
      isOverdue: false,
      daysDiff: 0,
      label: 'Due Today',
    };
  } else if (diffDays <= 7) {
    return {
      isOverdue: false,
      daysDiff: diffDays,
      label: `Due in ${diffDays} day${diffDays === 1 ? '' : 's'}`,
    };
  } else {
    return {
      isOverdue: false,
      daysDiff: diffDays,
      label: `Due ${dueDateStr}`,
    };
  }
}

export const SupplierDirectory: React.FC<SupplierDirectoryProps> = ({
  parties,
  purchases = [],
  items: itemsProp = [],
  shop,
  canPayPurchases = true,
  canManagePurchases = true,
  onAddSupplier,
  onEditSupplier,
  onPaySupplier,
  onOpenLedger,
  onNewPurchase,
  onRepeatPurchase,
  onToggleActive,
  onDeleteSupplier,
  onRefresh,
  showToast,
}) => {
  // State
  const [searchTerm, setSearchTerm] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'has_dues' | 'overdue' | 'zero_dues' | 'inactive'>('all');
  const [sortBy, setSortBy] = useState<'payable_desc' | 'due_date_asc' | 'name_asc'>('name_asc');
  const [selectedSupplier, setSelectedSupplier] = useState<Party | null>(null);
  const [actionMenuOpenId, setActionMenuOpenId] = useState<string | null>(null);

  // Supplier Delete Confirmation Dialog State
  const [supplierToDelete, setSupplierToDelete] = useState<Party | null>(null);
  const [isDeletingSupplier, setIsDeletingSupplier] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteSuccessMsg, setDeleteSuccessMsg] = useState<string | null>(null);

  // Return Damaged Product to Supplier Modal State
  const [returnSupplier, setReturnSupplier] = useState<Party | null>(null);
  const [returnItemsList, setReturnItemsList] = useState<Item[]>([]);
  const [returnSupplierPurchases, setReturnSupplierPurchases] = useState<Purchase[]>([]);
  const [returnPurchaseItemIds, setReturnPurchaseItemIds] = useState<Set<string> | null>(null);
  const [isLoadingReturnData, setIsLoadingReturnData] = useState<boolean>(false);
  const [returnItemSearch, setReturnItemSearch] = useState<string>('');
  const [returnItemId, setReturnItemId] = useState<string>('');
  const [returnQty, setReturnQty] = useState<string>('1');
  const [returnType, setReturnType] = useState<'REPLACEMENT' | 'CREDIT_NOTE' | 'REFUND'>('REPLACEMENT');
  const [returnReason, setReturnReason] = useState<string>('Damaged on delivery');
  const [returnPurchaseId, setReturnPurchaseId] = useState<string>('');
  const [returnPurchaseSearch, setReturnPurchaseSearch] = useState<string>('');
  const [showPurchaseDropdown, setShowPurchaseDropdown] = useState<boolean>(false);
  const [returnNotes, setReturnNotes] = useState<string>('');
  const [isSubmittingReturn, setIsSubmittingReturn] = useState<boolean>(false);
  const [returnError, setReturnError] = useState<string | null>(null);
  const [returnSuccessMsg, setReturnSuccessMsg] = useState<string | null>(null);
  const [actionTooltip, setActionTooltip] = useState<{
    label: string;
    left: number;
    top: number;
    arrowOffset: number;
    placeBelow: boolean;
  } | null>(null);

  const showActionTooltip = (e: React.SyntheticEvent<HTMLButtonElement>, label: string) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rawCenterX = rect.left + rect.width / 2;
    const clampedX = Math.min(Math.max(rawCenterX, 82), window.innerWidth - 82);
    const placeBelow = rect.top < 46;
    setActionTooltip({
      label,
      left: clampedX,
      top: placeBelow ? rect.bottom + 8 : rect.top - 8,
      arrowOffset: rawCenterX - clampedX,
      placeBelow,
    });
  };

  const getActionTooltipProps = (label: string) => ({
    'aria-label': label,
    onMouseEnter: (e: React.MouseEvent<HTMLButtonElement>) => showActionTooltip(e, label),
    onMouseLeave: () => setActionTooltip(null),
    onFocus: (e: React.FocusEvent<HTMLButtonElement>) => showActionTooltip(e, label),
    onBlur: () => setActionTooltip(null),
  });

  const handleOpenReturnModal = async (supplier: Party) => {
    closeMenu();
    setReturnSupplier(supplier);
    setReturnItemsList([]);
    setReturnSupplierPurchases(
      purchases.filter((p) => p.supplierId === supplier.id && p.status !== 'voided')
    );
    setReturnPurchaseItemIds(null);
    setIsLoadingReturnData(true);
    setReturnItemSearch('');
    setReturnItemId('');
    setReturnQty('1');
    setReturnType('REPLACEMENT');
    setReturnReason('Damaged on delivery');
    setReturnPurchaseId('');
    setReturnPurchaseSearch('');
    setShowPurchaseDropdown(false);
    setReturnNotes('');
    setReturnError(null);
    setReturnSuccessMsg(null);

    let supplierItems: Item[] = itemsProp.filter((it) => it.preferredSupplierId === supplier.id);
    try {
      const [itemsRes, purchasesRes] = await Promise.all([
        api<{ items: Item[] }>(`/api/items?supplierId=${encodeURIComponent(supplier.id)}&limit=500`),
        api<{ purchases: Purchase[] }>(`/api/purchases?supplierId=${encodeURIComponent(supplier.id)}&limit=200`),
      ]);
      if (Array.isArray(itemsRes?.items)) {
        supplierItems = itemsRes.items;
      }
      if (Array.isArray(purchasesRes?.purchases)) {
        setReturnSupplierPurchases(
          purchasesRes.purchases.filter((p) => p.supplierId === supplier.id && p.status !== 'voided')
        );
      }
    } catch {
      // Fall back to strictly supplier-linked itemsProp if network fetch fails
    } finally {
      setIsLoadingReturnData(false);
    }

    const activeInStock = supplierItems
      .filter((it) => it.active !== false && (it.trackStock === false || (it.currentStockMilli ?? 0) > 0))
      .sort((a, b) => a.name.localeCompare(b.name));
    setReturnItemsList(activeInStock);
    setReturnItemId(activeInStock[0]?.id || '');
  };

  const handleSelectReturnPurchaseBill = async (purchaseId: string) => {
    setReturnPurchaseId(purchaseId);
    if (!purchaseId) {
      setReturnPurchaseItemIds(null);
      setReturnItemId((prev) => (returnItemsList.some((it) => it.id === prev) ? prev : returnItemsList[0]?.id || ''));
      return;
    }

    try {
      const res = await api<{ purchase: Purchase }>(`/api/purchases/${encodeURIComponent(purchaseId)}`);
      const billItemIds = new Set(
        (res?.purchase?.lines || []).map((l) => l.itemId).filter((id): id is string => Boolean(id))
      );
      setReturnPurchaseItemIds(billItemIds);
      const firstMatch = returnItemsList.find((it) => billItemIds.has(it.id));
      setReturnItemId(firstMatch?.id || '');
    } catch {
      setReturnPurchaseItemIds(null);
    }
  };

  const handleSubmitSupplierReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnSupplier) return;
    const selectedItem = returnItemsList.find((it) => it.id === returnItemId);
    if (!selectedItem) {
      setReturnError('Please select a product to return.');
      return;
    }

    const qtyNum = parseFloat(returnQty);
    if (isNaN(qtyNum) || qtyNum <= 0) {
      setReturnError('Please enter a valid return quantity greater than 0.');
      return;
    }

    const availUnits = (selectedItem.currentStockMilli ?? 0) / 1000;
    if (selectedItem.trackStock !== false && qtyNum > availUnits) {
      setReturnError(
        `Insufficient stock for "${selectedItem.name}". Available: ${availUnits} ${selectedItem.unit || 'pcs'}.`
      );
      return;
    }

    const reasonText = returnReason.trim() || 'Damaged on delivery';
    setIsSubmittingReturn(true);
    setReturnError(null);

    try {
      const selectedBill = returnPurchaseId
        ? returnSupplierPurchases.find((p) => p.id === returnPurchaseId)
        : undefined;
      const billLabel = selectedBill
        ? selectedBill.purchaseNumber || selectedBill.billNo || selectedBill.id
        : undefined;
      const noteParts = [
        `Supplier Return (${returnType}) to ${returnSupplier.name}`,
        billLabel ? `Bill: ${billLabel}` : null,
        `Reason: ${reasonText}`,
        returnNotes.trim() ? `Notes: ${returnNotes.trim()}` : null,
      ].filter(Boolean);

      await adjustStock({
        itemId: selectedItem.id,
        adjustmentType: 'quantity',
        changeQtyMilli: -Math.round(qtyNum * 1000),
        reason: 'damaged',
        notes: noteParts.join(' | ').slice(0, 500),
      });

      const msg = `Returned ${qtyNum} ${selectedItem.unit || 'pcs'} of "${selectedItem.name}" to ${returnSupplier.name}. Product & inventory stock reduced.`;
      setReturnSuccessMsg(msg);
      if (showToast) showToast(msg, 'success');
      if (onRefresh) onRefresh();

      setTimeout(() => {
        setReturnSupplier(null);
        setReturnSuccessMsg(null);
      }, 900);
    } catch (err: any) {
      setReturnError(err.message || 'Failed to record damaged product return.');
    } finally {
      setIsSubmittingReturn(false);
    }
  };

  const handleDeleteSupplier = (supplier: Party) => {
    closeMenu();
    setDeleteError(null);
    setDeleteSuccessMsg(null);
    setSupplierToDelete(supplier);
  };

  const handleConfirmDelete = async () => {
    if (!supplierToDelete) return;
    setIsDeletingSupplier(true);
    setDeleteError(null);
    try {
      if (onDeleteSupplier) {
        await onDeleteSupplier(supplierToDelete);
      } else {
        await api(`/api/parties/${supplierToDelete.id}`, { method: 'DELETE' });
        if (onRefresh) onRefresh();
      }
      setDeleteSuccessMsg(`Supplier "${supplierToDelete.name}" was successfully deleted from database.`);
      if (onRefresh) onRefresh();
      setTimeout(() => {
        setSupplierToDelete(null);
        setDeleteSuccessMsg(null);
      }, 1000);
    } catch (err: any) {
      setDeleteError(err.message || 'Failed to delete supplier');
    } finally {
      setIsDeletingSupplier(false);
    }
  };
  const [menuPosition, setMenuPosition] = useState<{
    top?: number;
    bottom?: number;
    right: number;
    openUpward: boolean;
    maxHeight?: number;
  } | null>(null);
  const actionMenuAnchorRef = useRef<HTMLElement | null>(null);
  const dropdownMenuRef = useRef<HTMLDivElement | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const closeMenu = useCallback(() => {
    setActionMenuOpenId(null);
    actionMenuAnchorRef.current = null;
    setMenuPosition(null);
  }, []);

  const updateMenuPosition = useCallback(() => {
    if (!actionMenuAnchorRef.current) return;
    const rect = actionMenuAnchorRef.current.getBoundingClientRect();

    // If anchor is scrolled completely off the screen, close the menu
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      closeMenu();
      return;
    }

    const dropdownEstimatedHeight = 185;
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const openUpward = spaceBelow < dropdownEstimatedHeight && spaceAbove > spaceBelow;

    // Align right edge of dropdown with right edge of action button
    const right = Math.max(8, window.innerWidth - rect.right);

    if (openUpward) {
      setMenuPosition({
        bottom: window.innerHeight - rect.top + 6,
        right,
        openUpward: true,
        maxHeight: Math.min(spaceAbove - 16, 320),
      });
    } else {
      setMenuPosition({
        top: rect.bottom + 6,
        right,
        openUpward: false,
        maxHeight: Math.min(spaceBelow - 16, 320),
      });
    }
  }, [closeMenu]);

  const handleToggleActionMenu = (supplierId: string, buttonEl: HTMLElement) => {
    if (actionMenuOpenId === supplierId) {
      closeMenu();
    } else {
      actionMenuAnchorRef.current = buttonEl;
      setActionMenuOpenId(supplierId);

      const rect = buttonEl.getBoundingClientRect();
      const dropdownEstimatedHeight = 185;
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      const openUpward = spaceBelow < dropdownEstimatedHeight && spaceAbove > spaceBelow;
      const right = Math.max(8, window.innerWidth - rect.right);

      if (openUpward) {
        setMenuPosition({
          bottom: window.innerHeight - rect.top + 6,
          right,
          openUpward: true,
          maxHeight: Math.min(spaceAbove - 16, 320),
        });
      } else {
        setMenuPosition({
          top: rect.bottom + 6,
          right,
          openUpward: false,
          maxHeight: Math.min(spaceBelow - 16, 320),
        });
      }
    }
  };

  useEffect(() => {
    if (!actionMenuOpenId) return;

    const handleScroll = () => {
      updateMenuPosition();
    };

    const handleResize = () => {
      updateMenuPosition();
    };

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        dropdownMenuRef.current &&
        !dropdownMenuRef.current.contains(target) &&
        actionMenuAnchorRef.current &&
        !actionMenuAnchorRef.current.contains(target)
      ) {
        closeMenu();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeMenu();
      }
    };

    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [actionMenuOpenId, updateMenuPosition, closeMenu]);

  // Filter parties to suppliers only
  const suppliersList = useMemo(() => {
    return parties.filter((p) => p.type === 'supplier');
  }, [parties]);

  // Derived KPI stats
  const kpiStats = useMemo(() => {
    let totalSuppliers = suppliersList.length;
    let totalPayableMinor = 0;
    let totalOpenBills = 0;
    let overdueCount = 0;
    let overduePayableMinor = 0;
    let zeroDuesCount = 0;
    let hasDuesCount = 0;
    let inactiveCount = 0;

    suppliersList.forEach((s) => {
      if (s.active === false) inactiveCount++;

      const payable = s.payableMinor || 0;
      totalPayableMinor += payable;
      totalOpenBills += s.openPurchasesCount || 0;

      if (payable > 0) {
        hasDuesCount++;
        const status = getDueDateStatus(s.oldestDueDate);
        if (status && status.isOverdue) {
          overdueCount++;
          overduePayableMinor += payable;
        }
      } else {
        zeroDuesCount++;
      }
    });

    return {
      totalSuppliers,
      totalPayableMinor,
      totalOpenBills,
      hasDuesCount,
      overdueCount,
      overduePayableMinor,
      zeroDuesCount,
      inactiveCount,
    };
  }, [suppliersList]);

  // Filter and Sort suppliers
  const filteredSuppliers = useMemo(() => {
    return suppliersList
      .filter((s) => {
        // Mode filter
        if (filterMode === 'has_dues') {
          if ((s.payableMinor || 0) <= 0) return false;
        } else if (filterMode === 'overdue') {
          if ((s.payableMinor || 0) <= 0) return false;
          const status = getDueDateStatus(s.oldestDueDate);
          if (!status || !status.isOverdue) return false;
        } else if (filterMode === 'zero_dues') {
          if ((s.payableMinor || 0) > 0) return false;
        } else if (filterMode === 'inactive') {
          if (s.active !== false) return false;
        }

        // Search text
        if (!searchTerm.trim()) return true;
        const q = searchTerm.trim().toLowerCase();
        return (
          s.name.toLowerCase().includes(q) ||
          (s.phone && s.phone.includes(q)) ||
          (s.email && s.email.toLowerCase().includes(q)) ||
          (s.gstin && s.gstin.toLowerCase().includes(q)) ||
          (s.address && s.address.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (sortBy === 'payable_desc') {
          return (b.payableMinor || 0) - (a.payableMinor || 0);
        } else if (sortBy === 'due_date_asc') {
          const dateA = a.oldestDueDate || '9999-99-99';
          const dateB = b.oldestDueDate || '9999-99-99';
          return dateA.localeCompare(dateB);
        } else if (sortBy === 'name_asc') {
          return a.name.localeCompare(b.name);
        }
        return 0;
      });
  }, [suppliersList, filterMode, searchTerm, sortBy]);

  // Copy to clipboard helper
  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  // Export CSV
  const handleExportCSV = () => {
    const headers = [
      'Supplier / Vendor Name',
      'Mobile Phone',
      'Email',
      'GSTIN',
      'Address',
      'Outstanding Payable (INR)',
      'Open Purchases Count',
      'Oldest Due Date',
      'Status',
    ];

    const rows = filteredSuppliers.map((s) => {
      const payableRupees = ((s.payableMinor || 0) / 100).toFixed(2);
      return [
        `"${s.name.replace(/"/g, '""')}"`,
        `"${s.phone || ''}"`,
        `"${s.email || ''}"`,
        `"${s.gstin || ''}"`,
        `"${(s.address || '').replace(/"/g, '""')}"`,
        payableRupees,
        s.openPurchasesCount || 0,
        s.oldestDueDate || '',
        s.active !== false ? 'Active' : 'Inactive',
      ];
    });

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `supplier_directory_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="supplier-dir-root">
      {/* 1. TOP BENTO KPI CARDS STRIP */}
      <div className="supplier-kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 320px))' }}>
        {/* Total Registered Suppliers */}
        <div
          className={`supplier-kpi-card plum ${filterMode === 'all' ? 'selected' : ''}`}
          onClick={() => setFilterMode('all')}
          title="Click to view all registered suppliers"
        >
          <div className="kpi-card-header">
            <span className="kpi-icon-box plum">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <rect x="1" y="3" width="15" height="13"></rect>
                <polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon>
                <circle cx="5.5" cy="18.5" r="2.5"></circle>
                <circle cx="18.5" cy="18.5" r="2.5"></circle>
              </svg>
            </span>
            <span className="kpi-tag plum">Registered Vendors</span>
          </div>
          <div className="kpi-val mono">{kpiStats.totalSuppliers}</div>
          <div className="kpi-label">Total Suppliers</div>
          <div className="kpi-sub">Active supply chain partners for {shop?.name || 'Store'}</div>
        </div>


      </div>

      {/* 2. MAIN CARD & TOOLBAR */}
      <div className="supplier-main-card">
        <div className="supplier-card-header">
          <div className="header-info-group">

            <div>
              <p className="header-subtitle" style={{ margin: 0 }}>
                Purchase distributors, stock inward management, GSTIN verification &amp; payable settlements
              </p>
            </div>
          </div>

          <div className="header-actions-group">
            <button type="button" className="supplier-primary-add-btn" onClick={onAddSupplier}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <line x1="12" y1="5" x2="12" y2="19"></line>
                <line x1="5" y1="12" x2="19" y2="12"></line>
              </svg>
              <span>Add Supplier</span>
            </button>

            <div className="supplier-sub-actions-row">
              <button
                type="button"
                className="btn-export-csv"
                onClick={handleExportCSV}
                title="Download supplier directory as CSV"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                  <polyline points="7 10 12 15 17 10"></polyline>
                  <line x1="12" y1="15" x2="12" y2="3"></line>
                </svg>
                <span>Export CSV</span>
              </button>
            </div>
          </div>
        </div>

        {/* FILTER STRIP & SEARCH TOOLBAR */}
        <div className="supplier-filter-strip">
          <div className="filter-pills-row">
            <button
              type="button"
              className={`filter-pill ${filterMode === 'all' ? 'active' : ''}`}
              onClick={() => setFilterMode('all')}
            >
              All Vendors <span className="pill-count">{kpiStats.totalSuppliers}</span>
            </button>
            {kpiStats.inactiveCount > 0 && (
              <button
                type="button"
                className={`filter-pill slate ${filterMode === 'inactive' ? 'active' : ''}`}
                onClick={() => setFilterMode('inactive')}
              >
                Inactive <span className="pill-count">{kpiStats.inactiveCount}</span>
              </button>
            )}
          </div>

          <div className="search-and-sort-group">
            <div className="supplier-search-input-wrap">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="2.2">
                <circle cx="11" cy="11" r="8"></circle>
                <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
              </svg>
              <input
                type="text"
                placeholder="Search vendor name, phone, GSTIN, city..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
              {searchTerm && (
                <button type="button" className="clear-search-btn" onClick={() => setSearchTerm('')}>
                  ✕
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 3A. MOBILE CARDS VIEW (Always active on <= 768px) */}
        <div className="supplier-mobile-cards-wrap active">
          {filteredSuppliers.map((s) => {
            const avatarStyle = getAvatarColor(s.name);
            const payable = s.payableMinor || 0;
            const dueDateStatus = getDueDateStatus(s.oldestDueDate);

            return (
              <div
                key={s.id}
                className={`supplier-m-card ${s.active === false ? 'inactive-card' : ''}`}
                onClick={() => setSelectedSupplier(s)}
                title="Tap to view vendor profile & purchase history"
              >
                {/* Card Header: Avatar + Vendor Name + Address snippet + Inactive tag + Edit button */}
                <div className="supplier-m-header">
                  <div className="supplier-m-identity">
                    <div
                      className="supplier-avatar"
                      style={{
                        background: avatarStyle.bg,
                        color: avatarStyle.text,
                        borderColor: avatarStyle.border,
                      }}
                    >
                      {s.name.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="supplier-m-name-group">
                      <div className="supplier-m-name-row">
                        <span className="supplier-full-name">{s.name}</span>
                        {s.active === false && (
                          <span className="badge-inactive-tag">Inactive</span>
                        )}
                      </div>
                      {s.address ? (
                        <span className="supplier-address-snippet" title={s.address}>
                          📍 {s.address}
                        </span>
                      ) : (
                        <span className="text-muted" style={{ fontSize: '0.74rem' }}>Wholesale Vendor</span>
                      )}
                    </div>
                  </div>

                  <div className="supplier-m-quick-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="btn-action-edit mini"
                      style={{
                        width: '30px',
                        height: '30px',
                        padding: 0,
                        justifyContent: 'center',
                        color: '#2563eb',
                        background: '#eff6ff',
                        border: '1px solid #bfdbfe',
                      }}
                      onClick={() => {
                        setActionTooltip(null);
                        onEditSupplier(s);
                      }}
                      {...getActionTooltipProps('Edit supplier')}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm17.71-10.21a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82z" />
                      </svg>
                    </button>
                  </div>
                </div>

                {/* Contact info row: Phone with tap-to-call, Email, GSTIN */}
                <div className="supplier-m-contact-row" onClick={(e) => e.stopPropagation()}>
                  {s.phone && (
                    <div className="supplier-m-contact-item">
                      <a href={`tel:${s.phone}`} className="supplier-m-phone-link" title="Tap to call">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path>
                        </svg>
                        <span>{s.phone}</span>
                      </a>
                      <button
                        type="button"
                        className="phone-copy-mini-btn"
                        onClick={() => handleCopy(s.phone!, s.id + '-m-phone')}
                        title="Copy phone"
                      >
                        {copiedId === s.id + '-m-phone' ? 'Copied!' : '📋'}
                      </button>
                    </div>
                  )}

                  {s.gstin ? (
                    <div
                      className="supplier-m-gstin-badge"
                      onClick={() => handleCopy(s.gstin!, s.id + '-m-gstin')}
                      title="Click to copy GSTIN"
                    >
                      <span className="mono bold">{s.gstin}</span>
                      <span className="copy-label">{copiedId === s.id + '-m-gstin' ? 'Copied!' : '📋'}</span>
                    </div>
                  ) : (
                    <span className="badge-unregistered-tag" style={{ fontSize: '0.68rem' }}>Unregistered</span>
                  )}
                </div>

                {/* Footer Actions */}
                <div className="supplier-m-footer" onClick={(e) => e.stopPropagation()}>
                  <div className="supplier-m-footer-actions">
                    <button
                      type="button"
                      className="btn-action-edit mini"
                      style={{
                        width: '30px',
                        height: '30px',
                        padding: 0,
                        color: '#2563eb',
                        background: '#eff6ff',
                        border: '1px solid #bfdbfe',
                        borderRadius: '7px',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                      onClick={() => {
                        setActionTooltip(null);
                        onEditSupplier(s);
                      }}
                      {...getActionTooltipProps('Edit supplier')}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm17.71-10.21a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="btn-action-return mini"
                      style={{
                        width: '30px',
                        height: '30px',
                        padding: 0,
                        color: '#b45309',
                        background: '#fffbeb',
                        border: '1px solid #fde68a',
                        borderRadius: '7px',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                      onClick={() => {
                        setActionTooltip(null);
                        handleOpenReturnModal(s);
                      }}
                      {...getActionTooltipProps('Return damaged product')}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M12.5 8c-2.65 0-5.05 1-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="btn-action-delete mini"
                      style={{
                        width: '30px',
                        height: '30px',
                        padding: 0,
                        color: '#dc2626',
                        background: '#fef2f2',
                        border: '1px solid #fecaca',
                        borderRadius: '7px',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                      onClick={() => {
                        setActionTooltip(null);
                        handleDeleteSupplier(s);
                      }}
                      {...getActionTooltipProps('Delete supplier')}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" />
                      </svg>
                    </button>
                  </div>

                  <span
                    className="supplier-m-view-link"
                    onClick={() => setSelectedSupplier(s)}
                  >
                    <span>Profile</span>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                      <polyline points="9 18 15 12 9 6" />
                    </svg>
                  </span>
                </div>
              </div>
            );
          })}

          {filteredSuppliers.length === 0 && (
            <div className="supplier-empty-state">
              <div className="empty-icon-box">
                <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="1.8">
                  <rect x="1" y="3" width="15" height="13"></rect>
                  <polygon points="16 8 20 8 23 11 23 16 16 16 8"></polygon>
                  <circle cx="5.5" cy="18.5" r="2.5"></circle>
                  <circle cx="18.5" cy="18.5" r="2.5"></circle>
                </svg>
              </div>
              <h3>No suppliers matched your criteria</h3>
              <p>Try searching for a different vendor name, phone, or GSTIN.</p>
              <button
                type="button"
                className="btn-reset-filters"
                onClick={() => {
                  setSearchTerm('');
                  setFilterMode('all');
                }}
              >
                Reset All Filters
              </button>
            </div>
          )}
        </div>

        {/* 3B. DESKTOP SUPPLIERS DATA TABLE (Hidden on mobile <= 768px) */}
        <div className="supplier-table-container">
          <table className="supplier-modern-table">
            <thead>
              <tr>
                <th className="col-sticky-supplier" style={{ width: '38%', minWidth: '220px' }}>SUPPLIER / VENDOR NAME</th>
                <th style={{ width: '24%', minWidth: '170px' }}>CONTACT</th>
                <th style={{ width: '20%', minWidth: '150px' }}>GSTIN</th>
                <th style={{ width: '18%', minWidth: '120px', textAlign: 'right' }}>ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {filteredSuppliers.map((s) => {
                const avatarStyle = getAvatarColor(s.name);

                return (
                  <tr
                    key={s.id}
                    className={`supplier-row ${s.active === false ? 'inactive-row' : ''}`}
                    onClick={() => setSelectedSupplier(s)}
                  >
                    {/* Supplier Identity & Avatar (Sticky on horizontal scroll) */}
                    <td className="col-sticky-supplier">
                      <div className="supplier-cell-identity">
                        <div
                          className="supplier-avatar"
                          style={{
                            background: avatarStyle.bg,
                            color: avatarStyle.text,
                            borderColor: avatarStyle.border,
                          }}
                        >
                          {(s.name || 'S').slice(0, 2).toUpperCase()}
                        </div>
                        <div className="supplier-name-group">
                          <span className="supplier-full-name">{s.name}</span>
                          <div className="supplier-sub-details">
                            {s.address ? (
                              <span className="supplier-address-snippet" title={s.address}>
                                📍 {s.address}
                              </span>
                            ) : (
                              <span className="text-muted">Wholesale Vendor</span>
                            )}
                            {s.active === false && (
                              <span className="badge-inactive-tag">Inactive</span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Contact (Phone & Email) */}
                    <td>
                      <div className="supplier-contact-cell">
                        {s.phone ? (
                          <div
                            className="phone-copy-chip"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCopy(s.phone!, s.id + '-phone');
                            }}
                            title="Click to copy contact number"
                          >
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path>
                            </svg>
                            <span className="mono bold">{s.phone}</span>
                            <span className="copy-label">{copiedId === s.id + '-phone' ? 'Copied!' : '📋'}</span>
                          </div>
                        ) : (
                          <span className="text-muted">No phone</span>
                        )}
                        {s.email && (
                          <span className="supplier-email-sub" title={s.email}>
                            ✉️ {s.email}
                          </span>
                        )}
                      </div>
                    </td>

                    {/* GSTIN */}
                    <td>
                      <div className="supplier-gstin-cell">
                        {s.gstin ? (
                          <div
                            className="gstin-chip"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCopy(s.gstin!, s.id + '-gstin');
                            }}
                            title="Click to copy GSTIN"
                          >
                            <span className="mono bold">{s.gstin}</span>
                            <span className="gstin-status">✓ Tax Registered</span>
                          </div>
                        ) : (
                          <span className="badge-unregistered-tag">Unregistered</span>
                        )}
                      </div>
                    </td>

                    {/* Action Controls - Edit, Return & Delete Icon Buttons */}
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div className="supplier-actions-row" style={{ justifyContent: 'flex-end', gap: '0.45rem' }} onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="btn-action-edit"
                          style={{
                            width: '34px',
                            height: '34px',
                            padding: 0,
                            color: '#2563eb',
                            background: '#eff6ff',
                            border: '1px solid #bfdbfe',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            transition: 'all 0.15s ease',
                          }}
                          onClick={() => {
                            setActionTooltip(null);
                            onEditSupplier(s);
                          }}
                          {...getActionTooltipProps('Edit supplier')}
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm17.71-10.21a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82z" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="btn-action-return"
                          style={{
                            width: '34px',
                            height: '34px',
                            padding: 0,
                            color: '#b45309',
                            background: '#fffbeb',
                            border: '1px solid #fde68a',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            transition: 'all 0.15s ease',
                          }}
                          onClick={() => {
                            setActionTooltip(null);
                            handleOpenReturnModal(s);
                          }}
                          {...getActionTooltipProps('Return damaged product')}
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M12.5 8c-2.65 0-5.05 1-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="btn-action-delete"
                          style={{
                            width: '34px',
                            height: '34px',
                            padding: 0,
                            color: '#dc2626',
                            background: '#fef2f2',
                            border: '1px solid #fecaca',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            transition: 'all 0.15s ease',
                          }}
                          onClick={() => {
                            setActionTooltip(null);
                            handleDeleteSupplier(s);
                          }}
                          {...getActionTooltipProps('Delete supplier')}
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" />
                          </svg>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}

              {filteredSuppliers.length === 0 && (
                <tr>
                  <td colSpan={4}>
                    <div className="supplier-empty-state">
                      <div className="empty-icon-box">
                        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="1.8">
                          <rect x="1" y="3" width="15" height="13"></rect>
                          <polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon>
                          <circle cx="5.5" cy="18.5" r="2.5"></circle>
                          <circle cx="18.5" cy="18.5" r="2.5"></circle>
                        </svg>
                      </div>
                      <h3>No suppliers matched your criteria</h3>
                      <p>Try searching for a different vendor name, phone, or GSTIN.</p>
                      <button
                        type="button"
                        className="btn-reset-filters"
                        onClick={() => {
                          setSearchTerm('');
                          setFilterMode('all');
                        }}
                      >
                        Reset All Filters
                      </button>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 4. SUPPLIER 360° PROFILE DRAWER */}
      {selectedSupplier && (
        <div className="supplier-drawer-backdrop" onClick={() => setSelectedSupplier(null)}>
          <div className="supplier-drawer-panel" onClick={(e) => e.stopPropagation()}>
            {/* Drawer Header */}
            <div className="drawer-header">
              <div className="drawer-supplier-title">
                {(() => {
                  const style = getAvatarColor(selectedSupplier.name);
                  return (
                    <div
                      className="drawer-avatar"
                      style={{
                        background: style.bg,
                        color: style.text,
                        borderColor: style.border,
                      }}
                    >
                      {(selectedSupplier.name || 'S').slice(0, 2).toUpperCase()}
                    </div>
                  );
                })()}
                <div>
                  <h3 className="drawer-name">{selectedSupplier.name}</h3>
                  <div className="drawer-badges">
                    <span className={`status-badge-chip ${selectedSupplier.active !== false ? 'active' : 'inactive'}`}>
                      ● {selectedSupplier.active !== false ? 'Active Supplier' : 'Inactive'}
                    </span>
                    {selectedSupplier.gstin && (
                      <span className="gstin-verified-tag">✓ GST Registered</span>
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="drawer-close-btn"
                onClick={() => setSelectedSupplier(null)}
                title="Close Profile"
              >
                ✕
              </button>
            </div>

            {/* Drawer Body */}
            <div className="drawer-body">
              {/* DIGITAL SUPPLIER OUTSTANDING CARD */}
              <div className="supplier-digital-card">
                <div className="card-top-row">
                  <div className="card-brand">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                      <rect x="1" y="3" width="15" height="13"></rect>
                      <polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon>
                      <circle cx="5.5" cy="18.5" r="2.5"></circle>
                      <circle cx="18.5" cy="18.5" r="2.5"></circle>
                    </svg>
                    <span>{shop?.name ? shop.name.toUpperCase() : 'STORE'} VENDOR DESK</span>
                  </div>
                  <span className="card-badge">PURCHASE MASTER</span>
                </div>

                <div className="card-middle-payable">
                  <div className="card-payable-label">CURRENT OUTSTANDING DUE</div>
                  <div className="card-payable-val mono">
                    {formatRupees(selectedSupplier.payableMinor || 0)}
                  </div>
                  <div className="card-bills-equiv">
                    {(selectedSupplier.payableMinor || 0) > 0 ? (
                      <span>
                        {selectedSupplier.openPurchasesCount || 1} Unpaid Inward Bill{(selectedSupplier.openPurchasesCount || 1) > 1 ? 's' : ''}
                        {selectedSupplier.oldestDueDate ? ` • Due: ${selectedSupplier.oldestDueDate}` : ''}
                      </span>
                    ) : (
                      <span style={{ color: '#86efac' }}>✓ All invoices settled in full</span>
                    )}
                  </div>
                </div>

                <div className="card-bottom-row">
                  <div className="card-holder-info">
                    <span className="c-label">VENDOR NAME</span>
                    <span className="c-name">{selectedSupplier.name.toUpperCase()}</span>
                  </div>
                  <div className="card-phone-info">
                    <span className="c-label">GSTIN / TAX NO</span>
                    <span className="c-phone mono">{selectedSupplier.gstin || 'UNREGISTERED'}</span>
                  </div>
                </div>
              </div>

              {/* Status Alert */}
              {(() => {
                const status = getDueDateStatus(selectedSupplier.oldestDueDate);
                const payable = selectedSupplier.payableMinor || 0;

                if (payable > 0 && status && status.isOverdue) {
                  return (
                    <div className="drawer-alert-card overdue">
                      <span className="alert-emoji">⚠️</span>
                      <div>
                        <div className="alert-title">Payment Overdue</div>
                        <div className="alert-desc">
                          This supplier has bills past due by {status.daysDiff} days. Settle dues promptly to maintain credit terms.
                        </div>
                      </div>
                    </div>
                  );
                } else if (payable > 0) {
                  return (
                    <div className="drawer-alert-card due-soon">
                      <span className="alert-emoji">⏱️</span>
                      <div>
                        <div className="alert-title">Payment Due Soon</div>
                        <div className="alert-desc">
                          Current payment due date: {selectedSupplier.oldestDueDate || 'Upon statement'}.
                        </div>
                      </div>
                    </div>
                  );
                } else {
                  return (
                    <div className="drawer-alert-card settled">
                      <span className="alert-emoji">✓</span>
                      <div>
                        <div className="alert-title">Account In Good Standing</div>
                        <div className="alert-desc">
                          No outstanding dues pending with this vendor.
                        </div>
                      </div>
                    </div>
                  );
                }
              })()}

              {/* Vendor Contact Details */}
              <div className="drawer-section">
                <h4 className="section-heading">Contact &amp; Tax Information</h4>
                <div className="drawer-info-list">
                  <div className="drawer-info-item">
                    <span className="info-key">Phone Number</span>
                    <span className="info-val mono bold">{selectedSupplier.phone || 'Not registered'}</span>
                  </div>
                  {selectedSupplier.email && (
                    <div className="drawer-info-item">
                      <span className="info-key">Email Address</span>
                      <span className="info-val">{selectedSupplier.email}</span>
                    </div>
                  )}
                  {selectedSupplier.gstin && (
                    <div className="drawer-info-item">
                      <span className="info-key">GSTIN Number</span>
                      <span className="info-val mono bold text-indigo">{selectedSupplier.gstin}</span>
                    </div>
                  )}
                  {selectedSupplier.address && (
                    <div className="drawer-info-item">
                      <span className="info-key">Warehouse / Office</span>
                      <span className="info-val">{selectedSupplier.address}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Recent Inward Purchases from this Supplier */}
              {(() => {
                const vendorPurchases = purchases.filter(
                  (p) => p.supplierId === selectedSupplier.id || p.supplierName === selectedSupplier.name
                );

                return (
                  <div className="drawer-section">
                    <h4 className="section-heading">Recent Stock Inwards ({vendorPurchases.length})</h4>
                    <div className="purchases-history-list">
                      {vendorPurchases.length > 0 ? (
                        vendorPurchases.slice(0, 5).map((pur) => (
                          <div key={pur.id} className="history-purchase-row">
                            <div className="history-purchase-left">
                              <span className={`pur-status-dot ${pur.status === 'posted' ? 'received' : 'draft'}`}></span>
                              <div>
                                <div className="history-bill-no">Bill #{pur.billNo || pur.supplierInvoiceNumber || pur.purchaseNumber || pur.id.slice(0, 8)}</div>
                                <div className="history-bill-date">
                                  {pur.bdate || pur.purchaseDate || 'Recent'}
                                </div>
                              </div>
                            </div>
                            <div className="history-purchase-right">
                              <div className="pur-total-val mono">{formatRupees(pur.totalMinor)}</div>
                              <span className={`pur-paid-badge ${(pur.balanceMinor || 0) > 0 ? 'due' : 'paid'}`}>
                                {(pur.balanceMinor || 0) > 0 ? `Due: ${formatRupees(pur.balanceMinor)}` : 'Fully Paid'}
                              </span>
                              {onRepeatPurchase && (
                                <button
                                  type="button"
                                  className="btn-reorder-mini"
                                  style={{ marginTop: '4px', padding: '3px 8px', fontSize: '0.72rem', background: '#e0e7ff', color: '#4338ca', border: '1px solid #c7d2fe', borderRadius: '5px', cursor: 'pointer', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '3px' }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRepeatPurchase(pur);
                                    setSelectedSupplier(null);
                                  }}
                                  title="Reorder all products from this past bill"
                                >
                                  <span>🔄 Reorder</span>
                                </button>
                              )}
                            </div>
                          </div>
                        ))
                      ) : (
                        <div className="no-purchases-note">
                          No stock inward bills recorded for this supplier yet.
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Drawer Quick Action Buttons */}
              <div className="drawer-actions-box">
                {canPayPurchases && (selectedSupplier.payableMinor || 0) > 0 && (
                  <button
                    type="button"
                    className="drawer-btn primary-pay"
                    onClick={() => {
                      onPaySupplier(selectedSupplier);
                      setSelectedSupplier(null);
                    }}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                      <rect x="1" y="4" width="22" height="16" rx="2" ry="2"></rect>
                      <line x1="1" y1="10" x2="23" y2="10"></line>
                    </svg>
                    <span>💳 Settle Supplier Dues (FIFO)</span>
                  </button>
                )}

                {canManagePurchases && (
                  <div className="drawer-dual-btn-row">
                    <button
                      type="button"
                      className="drawer-btn secondary"
                      onClick={() => {
                        onNewPurchase(selectedSupplier.id);
                        setSelectedSupplier(null);
                      }}
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <polyline points="7 10 12 15 17 10"></polyline>
                        <line x1="12" y1="15" x2="12" y2="3"></line>
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                      </svg>
                      <span>+ New Inward</span>
                    </button>

                    <button
                      type="button"
                      className="drawer-btn secondary"
                      onClick={() => {
                        onOpenLedger(selectedSupplier.id);
                        setSelectedSupplier(null);
                      }}
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path>
                        <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path>
                      </svg>
                      <span>Ledger Statement</span>
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  className="drawer-btn edit-outline"
                  onClick={() => {
                    onEditSupplier(selectedSupplier);
                    setSelectedSupplier(null);
                  }}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
                  </svg>
                  <span>Edit Supplier Details</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PORTAL-BASED ACTION DROPDOWN (Prevents overflow clipping & handles viewport bounds) */}
      {typeof document !== 'undefined' && actionMenuOpenId && menuPosition && (() => {
        const activeSupplier = suppliersList.find((s) => s.id === actionMenuOpenId);
        if (!activeSupplier) return null;

        return createPortal(
          <div
            ref={dropdownMenuRef}
            className={`action-dropdown-menu ${menuPosition.openUpward ? 'open-upward' : 'open-downward'}`}
            style={{
              position: 'fixed',
              top: menuPosition.top !== undefined ? `${menuPosition.top}px` : undefined,
              bottom: menuPosition.bottom !== undefined ? `${menuPosition.bottom}px` : undefined,
              right: `${menuPosition.right}px`,
              maxHeight: menuPosition.maxHeight ? `${menuPosition.maxHeight}px` : undefined,
              zIndex: 9999,
              maxWidth: 'calc(100vw - 16px)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {canManagePurchases && (
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  closeMenu();
                  onNewPurchase(activeSupplier.id);
                }}
              >
                <span>📥 + Add Supplier Bill</span>
              </button>
            )}

            {canManagePurchases && (
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  closeMenu();
                  onOpenLedger(activeSupplier.id);
                }}
              >
                <span>📖 View Running Ledger</span>
              </button>
            )}

            <button
              type="button"
              className="dropdown-item"
              onClick={() => {
                closeMenu();
                onEditSupplier(activeSupplier);
              }}
            >
              <span>✏️ Edit Supplier Details</span>
            </button>

            <button
              type="button"
              className={`dropdown-item ${activeSupplier.active !== false ? 'danger' : 'success'}`}
              onClick={() => {
                closeMenu();
                onToggleActive(activeSupplier);
              }}
            >
              <span>{activeSupplier.active !== false ? '🚫 Deactivate Supplier' : '✓ Activate Supplier'}</span>
            </button>

            {canManagePurchases && (
              <button
                type="button"
                className="dropdown-item danger"
                style={{ color: '#dc2626', borderTop: '1px solid #fee2e2' }}
                onClick={() => {
                  closeMenu();
                  handleDeleteSupplier(activeSupplier);
                }}
              >
                <span>🗑️ Delete Supplier</span>
              </button>
            )}
          </div>,
          document.body
        );
      })()}

      {/* SUPPLIER DELETE CONFIRMATION MODAL */}
      {supplierToDelete && (
        <div
          className="modal-overlay"
          style={{ zIndex: 1000010 }}
          onClick={(e) => {
            if (e.target === e.currentTarget && !isDeletingSupplier) {
              setSupplierToDelete(null);
              setDeleteError(null);
            }
          }}
        >
          <div
            className="modal-content"
            style={{
              maxWidth: '480px',
              width: '95%',
              background: '#ffffff',
              borderRadius: '16px',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              overflow: 'hidden',
              padding: 0,
              zIndex: 1000011,
            }}
          >
            {/* Modal Header */}
            <div
              style={{
                padding: '1.25rem 1.5rem',
                borderBottom: '1px solid #fee2e2',
                background: '#fff5f5',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
              }}
            >
              <div
                style={{
                  width: '40px',
                  height: '40px',
                  borderRadius: '50%',
                  background: '#fecaca',
                  color: '#dc2626',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <polyline points="3 6 5 6 21 6"></polyline>
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                  <line x1="10" y1="11" x2="10" y2="17"></line>
                  <line x1="14" y1="11" x2="14" y2="17"></line>
                </svg>
              </div>
              <div style={{ flex: 1 }}>
                <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: '#991b1b' }}>
                  Delete Supplier
                </h3>
                <p style={{ margin: '2px 0 0 0', fontSize: '0.82rem', color: '#b91c1c' }}>
                  Confirm permanent removal of supplier
                </p>
              </div>
              {!isDeletingSupplier && (
                <button
                  type="button"
                  style={{
                    background: 'none',
                    border: 'none',
                    fontSize: '1.25rem',
                    cursor: 'pointer',
                    color: '#9ca3af',
                  }}
                  onClick={() => {
                    setSupplierToDelete(null);
                    setDeleteError(null);
                  }}
                >
                  ✕
                </button>
              )}
            </div>

            {/* Modal Body */}
            <div style={{ padding: '1.5rem' }}>
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: '10px',
                  padding: '1rem',
                  marginBottom: '1rem',
                }}
              >
                <div style={{ fontWeight: 700, fontSize: '1rem', color: '#0f172a' }}>
                  {supplierToDelete.name}
                </div>
                {supplierToDelete.phone && (
                  <div style={{ fontSize: '0.82rem', color: '#64748b', marginTop: '4px' }}>
                    📞 {supplierToDelete.phone}
                  </div>
                )}
                {supplierToDelete.gstin && (
                  <div style={{ fontSize: '0.82rem', color: '#64748b', marginTop: '2px' }}>
                    🏛️ GSTIN: {supplierToDelete.gstin}
                  </div>
                )}
              </div>

              <p style={{ fontSize: '0.875rem', color: '#475569', lineHeight: 1.5, margin: 0 }}>
                Are you sure you want to permanently delete this supplier? This action will remove the supplier record from the database.
              </p>

              {deleteError && (
                <div
                  style={{
                    marginTop: '1rem',
                    padding: '0.75rem 1rem',
                    background: '#fef2f2',
                    border: '1px solid #fecaca',
                    borderRadius: '8px',
                    color: '#b91c1c',
                    fontSize: '0.85rem',
                    lineHeight: 1.4,
                  }}
                >
                  <strong>Cannot Delete:</strong> {deleteError}
                </div>
              )}

              {deleteSuccessMsg && (
                <div
                  style={{
                    marginTop: '1rem',
                    padding: '0.75rem 1rem',
                    background: '#ecfdf5',
                    border: '1px solid #a7f3d0',
                    borderRadius: '8px',
                    color: '#047857',
                    fontSize: '0.85rem',
                    lineHeight: 1.4,
                  }}
                >
                  ✓ {deleteSuccessMsg}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div
              style={{
                padding: '1rem 1.5rem',
                borderTop: '1px solid #f1f5f9',
                background: '#fafafa',
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '0.75rem',
              }}
            >
              <button
                type="button"
                className="btn btn-secondary"
                disabled={isDeletingSupplier}
                onClick={() => {
                  setSupplierToDelete(null);
                  setDeleteError(null);
                }}
                style={{ padding: '0.5rem 1.15rem' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingSupplier || Boolean(deleteSuccessMsg)}
                onClick={handleConfirmDelete}
                style={{
                  padding: '0.5rem 1.25rem',
                  fontSize: '0.875rem',
                  fontWeight: 600,
                  color: '#ffffff',
                  background: isDeletingSupplier ? '#f87171' : '#dc2626',
                  border: 'none',
                  borderRadius: '8px',
                  cursor: isDeletingSupplier ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 2px 4px rgba(220, 38, 38, 0.2)',
                }}
              >
                {isDeletingSupplier ? (
                  <>
                    <svg className="animate-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <circle cx="12" cy="12" r="10" strokeDasharray="32" strokeDashoffset="12"></circle>
                    </svg>
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                      <polyline points="3 6 5 6 21 6"></polyline>
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                    </svg>
                    <span>Permanently Delete</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Return Damaged Product to Supplier Modal */}
      {returnSupplier && createPortal(
        <div
          className="modal-overlay"
          style={{
            zIndex: 1000010,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
          }}
          onClick={() => !isSubmittingReturn && setReturnSupplier(null)}
        >
          <div
            className="modal-content"
            style={{
              maxWidth: '520px',
              width: '100%',
              background: '#ffffff',
              borderRadius: '14px',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.15)',
              overflow: 'hidden',
              padding: 0,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                padding: '1rem 1.25rem',
                borderBottom: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: '#fffbeb',
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#92400e' }}>
                  Return Damaged Product to Supplier
                </h3>
                <div style={{ fontSize: '0.78rem', color: '#b45309', marginTop: '2px' }}>
                  Vendor: <strong>{returnSupplier.name}</strong> • Reduces Product &amp; Inventory stock
                </div>
              </div>
              <button
                type="button"
                disabled={isSubmittingReturn}
                onClick={() => setReturnSupplier(null)}
                style={{
                  background: '#ffffff',
                  border: '1px solid #fde68a',
                  borderRadius: '8px',
                  width: '30px',
                  height: '30px',
                  cursor: 'pointer',
                  color: '#92400e',
                  fontWeight: 700,
                }}
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitSupplierReturn} style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              {returnError && (
                <div style={{ padding: '0.65rem 0.85rem', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: '0.82rem', fontWeight: 600 }}>
                  {returnError}
                </div>
              )}
              {returnSuccessMsg && (
                <div style={{ padding: '0.65rem 0.85rem', borderRadius: '8px', background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46', fontSize: '0.82rem', fontWeight: 600 }}>
                  {returnSuccessMsg}
                </div>
              )}

              {returnSupplierPurchases.length > 0 && (
                <div style={{ position: 'relative' }}>
                  <label className="form-label" style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '0.3rem' }}>
                    {returnSupplier.name} Purchase Bill (Optional)
                  </label>
                  <div style={{ position: 'relative' }}>
                    <input
                      type="text"
                      className="form-input"
                      placeholder={`Search ${returnSupplier.name} purchase bill no or date...`}
                      value={returnPurchaseSearch}
                      onFocus={() => setShowPurchaseDropdown(true)}
                      onBlur={() => setTimeout(() => setShowPurchaseDropdown(false), 150)}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReturnPurchaseSearch(val);
                        setShowPurchaseDropdown(true);
                        const trimmed = val.trim().toLowerCase();
                        if (!trimmed) {
                          if (returnPurchaseId) handleSelectReturnPurchaseBill('');
                          return;
                        }
                        const exact = returnSupplierPurchases.find((p) => {
                          const label = (p.purchaseNumber || p.billNo || p.id).toLowerCase();
                          const fullLabel = `${p.purchaseNumber || p.billNo || p.id} (${p.purchaseDate ? String(p.purchaseDate).slice(0, 10) : ''})`.toLowerCase();
                          return label === trimmed || fullLabel === trimmed;
                        });
                        if (exact && exact.id !== returnPurchaseId) {
                          handleSelectReturnPurchaseBill(exact.id);
                        } else if (!exact && returnPurchaseId) {
                          handleSelectReturnPurchaseBill('');
                        }
                      }}
                    />
                    {(returnPurchaseSearch || returnPurchaseId) && (
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setReturnPurchaseSearch('');
                          setShowPurchaseDropdown(false);
                          handleSelectReturnPurchaseBill('');
                        }}
                        style={{
                          position: 'absolute',
                          right: '0.6rem',
                          top: '50%',
                          transform: 'translateY(-50%)',
                          background: 'transparent',
                          border: 'none',
                          color: '#64748b',
                          cursor: 'pointer',
                          fontSize: '0.85rem',
                          fontWeight: 700,
                          padding: '0.15rem 0.35rem',
                        }}
                        title="Clear purchase bill filter"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  {showPurchaseDropdown && (() => {
                    const pq = returnPurchaseSearch.trim().toLowerCase();
                    const matchingBills = returnSupplierPurchases.filter((p) => {
                      if (!pq) return true;
                      const billCode = (p.purchaseNumber || p.billNo || p.id).toLowerCase();
                      const billDate = p.purchaseDate ? String(p.purchaseDate).slice(0, 10).toLowerCase() : '';
                      return billCode.includes(pq) || billDate.includes(pq);
                    });
                    return (
                      <div
                        style={{
                          position: 'absolute',
                          top: '100%',
                          left: 0,
                          right: 0,
                          zIndex: 30,
                          marginTop: '0.2rem',
                          maxHeight: '180px',
                          overflowY: 'auto',
                          background: '#ffffff',
                          border: '1px solid #cbd5e1',
                          borderRadius: '10px',
                          boxShadow: '0 10px 25px rgba(15, 23, 42, 0.12)',
                        }}
                      >
                        {matchingBills.length === 0 ? (
                          <div style={{ padding: '0.55rem 0.75rem', fontSize: '0.82rem', color: '#64748b' }}>
                            No matching purchase bills for {returnSupplier.name}
                          </div>
                        ) : (
                          matchingBills.map((p) => {
                            const label = `${p.purchaseNumber || p.billNo || p.id}${p.purchaseDate ? ` (${String(p.purchaseDate).slice(0, 10)})` : ''}`;
                            const isSelected = p.id === returnPurchaseId;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  setReturnPurchaseSearch(label);
                                  setShowPurchaseDropdown(false);
                                  handleSelectReturnPurchaseBill(p.id);
                                }}
                                style={{
                                  display: 'block',
                                  width: '100%',
                                  textAlign: 'left',
                                  padding: '0.5rem 0.75rem',
                                  border: 'none',
                                  background: isSelected ? '#eff6ff' : '#ffffff',
                                  color: isSelected ? '#1d4ed8' : '#0f172a',
                                  fontWeight: isSelected ? 700 : 500,
                                  fontSize: '0.84rem',
                                  cursor: 'pointer',
                                  borderBottom: '1px solid #f1f5f9',
                                }}
                              >
                                {label}
                              </button>
                            );
                          })
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              <div>
                <label className="form-label" style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '0.3rem' }}>
                  Search Product
                </label>
                <input
                  type="text"
                  className="form-input"
                  placeholder={`Filter ${returnSupplier.name} products by name, SKU, or barcode...`}
                  value={returnItemSearch}
                  onChange={(e) => setReturnItemSearch(e.target.value)}
                />
              </div>

              <div>
                <label className="form-label" style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '0.3rem' }}>
                  Damaged Product *
                </label>
                {(() => {
                  const q = returnItemSearch.trim().toLowerCase();
                  const filtered = returnItemsList.filter((it) => {
                    if (returnPurchaseItemIds && !returnPurchaseItemIds.has(it.id)) {
                      return false;
                    }
                    return (
                      !q ||
                      it.name.toLowerCase().includes(q) ||
                      (it.sku && it.sku.toLowerCase().includes(q)) ||
                      (it.barcode && it.barcode.toLowerCase().includes(q))
                    );
                  });
                  return (
                    <select
                      className="form-input"
                      required
                      disabled={isLoadingReturnData}
                      value={returnItemId}
                      onChange={(e) => setReturnItemId(e.target.value)}
                    >
                      <option value="">
                        {isLoadingReturnData
                          ? 'Loading supplier products...'
                          : filtered.length === 0
                            ? `No in-stock products found for ${returnSupplier.name}`
                            : '-- Select Product --'}
                      </option>
                      {filtered.map((it) => {
                        const stockQty = (it.currentStockMilli ?? 0) / 1000;
                        return (
                          <option key={it.id} value={it.id}>
                            {it.name} {it.sku ? `(${it.sku})` : ''} — Stock: {stockQty} {it.unit || 'pcs'}
                          </option>
                        );
                      })}
                    </select>
                  );
                })()}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <div>
                  <label className="form-label" style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '0.3rem' }}>
                    Return Qty *
                  </label>
                  <input
                    type="number"
                    className="form-input"
                    min="0.001"
                    step="any"
                    required
                    value={returnQty}
                    onChange={(e) => setReturnQty(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label" style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '0.3rem' }}>
                    Settlement Type
                  </label>
                  <select
                    className="form-input"
                    value={returnType}
                    onChange={(e) => setReturnType(e.target.value as 'REPLACEMENT' | 'CREDIT_NOTE' | 'REFUND')}
                  >
                    <option value="REPLACEMENT">Replacement</option>
                    <option value="CREDIT_NOTE">Credit Note</option>
                    <option value="REFUND">Refund</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="form-label" style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '0.3rem' }}>
                  Damage / Return Reason *
                </label>
                <input
                  type="text"
                  className="form-input"
                  required
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                  placeholder="e.g. Damaged on delivery, broken seal, defective piece"
                />
              </div>

              <div>
                <label className="form-label" style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '0.3rem' }}>
                  Notes (Optional)
                </label>
                <input
                  type="text"
                  className="form-input"
                  value={returnNotes}
                  onChange={(e) => setReturnNotes(e.target.value)}
                  placeholder="Optional batch, invoice, or damage notes"
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', borderTop: '1px solid #e2e8f0', paddingTop: '0.85rem', marginTop: '0.25rem' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={isSubmittingReturn}
                  onClick={() => setReturnSupplier(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingReturn || Boolean(returnSuccessMsg) || !returnItemId}
                  style={{
                    padding: '0.5rem 1.15rem',
                    fontSize: '0.86rem',
                    fontWeight: 700,
                    color: '#ffffff',
                    background: isSubmittingReturn ? '#fbbf24' : '#d97706',
                    border: 'none',
                    borderRadius: '8px',
                    cursor: isSubmittingReturn ? 'not-allowed' : 'pointer',
                  }}
                >
                  {isSubmittingReturn ? 'Returning...' : 'Confirm Return & Reduce Stock'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Styled Tooltip for Action Icon Buttons */}
      {actionTooltip && createPortal(
        <div
          role="tooltip"
          style={{
            position: 'fixed',
            left: `${actionTooltip.left}px`,
            top: `${actionTooltip.top}px`,
            transform: actionTooltip.placeBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
            zIndex: 99999,
            pointerEvents: 'none',
            background: '#0f172a',
            color: '#f8fafc',
            fontSize: '0.74rem',
            fontWeight: 600,
            letterSpacing: '0.01em',
            padding: '0.38rem 0.68rem',
            borderRadius: '7px',
            boxShadow: '0 8px 20px rgba(15, 23, 42, 0.24)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            whiteSpace: 'nowrap',
            lineHeight: 1.2,
          }}
        >
          {actionTooltip.label}
          <span
            style={{
              position: 'absolute',
              left: `calc(50% + ${actionTooltip.arrowOffset}px)`,
              transform: 'translateX(-50%) rotate(45deg)',
              width: '8px',
              height: '8px',
              background: '#0f172a',
              ...(actionTooltip.placeBelow
                ? { top: '-4px', borderTop: '1px solid rgba(255,255,255,0.08)', borderLeft: '1px solid rgba(255,255,255,0.08)' }
                : { bottom: '-4px', borderBottom: '1px solid rgba(255,255,255,0.08)', borderRight: '1px solid rgba(255,255,255,0.08)' }),
            }}
          />
        </div>,
        document.body
      )}
    </div>
  );
};
