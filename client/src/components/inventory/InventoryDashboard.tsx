import { handleProductImageError } from '../../imageUtils';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import * as XLSX from 'xlsx';

import type { Item, Party, Role, InventoryDashboardStats, Category, SupplierOrderLine } from '../../api.ts';
import {
  formatIndianCurrency,
  formatStockQuantity,
  determineStockStatus,
  calculateInventorySummary,
  parseNumberSafe,
} from '../../../../shared/inventorySummary.ts';
import { formatExpiry, splitQty } from '../../../../shared/stockImport.ts';
import {
  fetchInventoryDashboard,
  fetchInventoryItems,
  can,
} from '../../api.ts';
import { StatCard } from '../common/BentoUI.tsx';
import { AnimatedCounter } from '../common/AnimatedCounter.tsx';
import { Pagination } from '../common/Pagination.tsx';
import { StockLedgerView } from './StockLedgerView.tsx';
import { StockAdjustmentModal } from './StockAdjustmentModal.tsx';
import { PhysicalStockCountView } from './PhysicalStockCountView.tsx';
import { ReorderConfigModal } from './ReorderConfigModal.tsx';
import { SupplierOrdersView } from './SupplierOrdersView.tsx';
import { SupplierOrderModal } from './SupplierOrderModal.tsx';
import { Skeleton } from '../common/Skeleton.tsx';
import { TableSkeleton, type TableSkeletonColumn } from '../common/TableSkeleton.tsx';
import { useDelayedLoading } from '../../hooks/useDelayedLoading.ts';
import {
  TagIcon,
  SlidersIcon,
  PackageIcon,
  CheckCircleIcon,
  AlertTriangleIcon,
  AlertOctagonIcon,
  RupeeIcon,
  LayersIcon,
  LockIcon,
  FileTextIcon,
  ClipboardCheckIcon,
  SearchIcon,
  XIcon,
  Edit3Icon,
  Building2Icon,
  DownloadIcon,
  LightbulbIcon,
  ArrowRightIcon,
  ImageIcon,
  RefreshCwIcon,
} from './InventoryIcons.tsx';

interface InventoryDashboardProps {
  selectedBranch?: string;
  shop?: any;
  branches?: import('../../api.ts').Branch[];
  items: Item[];
  categories: string[];
  categoriesList?: Category[];
  suppliers: Party[];
  userRole?: Role;
  businessType?: string;
  allowNegativeStock?: boolean;
  initialTab?: 'overview' | 'ledger' | 'counts' | 'supplier_orders';
  onNavigateToPurchases?: (supplierId?: string, itemId?: string) => void;
  onNavigateToCategories?: () => void;
  onNavigateToProductAnalysis?: () => void;
  onOpenSupplierInvoiceConverter?: () => void;
  showToast: (msg: string) => void;
  onReloadItems: () => void;
}

export const InventoryDashboard: React.FC<InventoryDashboardProps> = ({
  selectedBranch,
  shop,
  branches = [],
  items,
  categories,
  categoriesList = [],
  suppliers,
  userRole,
  businessType = 'retail',
  allowNegativeStock = false,
  initialTab = 'overview',
  onNavigateToPurchases,
  onNavigateToCategories,
  onNavigateToProductAnalysis,
  onOpenSupplierInvoiceConverter,
  showToast,
  onReloadItems,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'overview' | 'ledger' | 'counts' | 'supplier_orders'>(initialTab);
  const [showReplenishOrderModal, setShowReplenishOrderModal] = useState<boolean>(false);
  const [replenishOrderDraft, setReplenishOrderDraft] = useState<{ lines: SupplierOrderLine[]; supplierId?: string | null; notes?: string }>({ lines: [] });

  const isSuperAdmin = userRole === 'owner' || String(userRole).toUpperCase() === 'SUPER_ADMIN';
  const isOwnerOrManager = can(userRole, 'stock.adjust');
  const isAuthorizedForCost = ['owner', 'manager', 'accountant'].includes(userRole || '') || isSuperAdmin;

  const itemsRef = useRef<Item[]>(items || []);
  useEffect(() => {
    itemsRef.current = items || [];
  }, [items]);

  // Helper to scope items to active branch
  const getBranchScopedItems = useCallback((rawItems: Item[]) => {
    if (!rawItems || rawItems.length === 0) return [];
    if (!selectedBranch || selectedBranch.toLowerCase() === 'all') {
      return rawItems.filter((it) => it.active !== false);
    }
    const matchBr = branches.find(
      (b) => b.id === selectedBranch || (b.code && b.code.toUpperCase() === selectedBranch.toUpperCase())
    );
    const targetId = matchBr?.id || selectedBranch;
    const targetCode = matchBr?.code?.toUpperCase();

    // Canonical alias check for main store (code: 'MAIN', id: 'br_main_store')
    const isMainBranchTarget =
      selectedBranch.toUpperCase() === 'MAIN' ||
      selectedBranch === 'br_main_store' ||
      targetCode === 'MAIN' ||
      targetId === 'br_main_store';

    return rawItems.filter((it) => {
      if (it.active === false) return false;
      // Global items without branch assignment are visible to all branches
      if (!it.branchId) return true;
      if (targetId && it.branchId === targetId) return true;
      if (targetCode && (it as any).branchCode && (it as any).branchCode.toUpperCase() === targetCode) return true;
      if (targetCode && it.branchId.toUpperCase() === targetCode) return true;
      if (it.branchId === selectedBranch) return true;
      if (isMainBranchTarget && (it.branchId === 'br_main_store' || it.branchId.toUpperCase() === 'MAIN')) return true;
      return false;
    });
  }, [branches, selectedBranch]);

  // Filters and pagination state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sortField, setSortField] = useState<string>('name_asc');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(15);
  const [mobileTableView, setMobileTableView] = useState<'cards' | 'table'>('cards');

  // Helper to filter and sort items locally as immediate fallback
  const getLocalFilteredItems = useCallback((rawItems: Item[]) => {
    let result = getBranchScopedItems(rawItems);

    if (categoryFilter && categoryFilter !== 'ALL') {
      result = result.filter((it) => it.category === categoryFilter);
    }

    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      result = result.filter(
        (it) =>
          it.name?.toLowerCase().includes(q) ||
          it.sku?.toLowerCase().includes(q) ||
          it.barcode?.toLowerCase().includes(q)
      );
    }

    if (statusFilter && statusFilter !== 'all') {
      result = result.filter((it) => {
        const stockMilli = it.currentStockMilli ?? ((it as any).stock ? Number((it as any).stock) * 1000 : 0);
        const reorderMilli = it.reorderMilli ?? 0;
        if (statusFilter === 'in_stock') {
          return stockMilli > 0 && (reorderMilli === 0 || stockMilli > reorderMilli);
        } else if (statusFilter === 'low_stock') {
          return stockMilli > 0 && reorderMilli > 0 && stockMilli <= reorderMilli;
        } else if (statusFilter === 'out_of_stock') {
          return stockMilli <= 0;
        } else if (statusFilter === 'zero_stock') {
          return stockMilli === 0;
        } else if (statusFilter === 'negative_stock') {
          return stockMilli < 0;
        } else if (statusFilter === 'unconfigured') {
          return reorderMilli === 0;
        }
        return true;
      });
    }

    result.sort((a, b) => {
      if (sortField === 'name_desc') return (b.name || '').localeCompare(a.name || '');
      if (sortField === 'stock_asc') return (a.currentStockMilli ?? 0) - (b.currentStockMilli ?? 0);
      if (sortField === 'stock_desc') return (b.currentStockMilli ?? 0) - (a.currentStockMilli ?? 0);
      return (a.name || '').localeCompare(b.name || '');
    });

    return result;
  }, [getBranchScopedItems, categoryFilter, searchQuery, statusFilter, sortField]);

  // Compute immediate initial stats if items are already loaded
  const initialScoped = useMemo(() => {
    return getBranchScopedItems(items || []);
  }, [getBranchScopedItems, items]);

  const [stats, setStats] = useState<InventoryDashboardStats | null>(() => {
    if (initialScoped.length > 0) {
      const summary = calculateInventorySummary(initialScoped);
      return {
        totalActiveProducts: summary.totalActive,
        inStockCount: summary.inStockCount,
        lowStockCount: summary.lowStockCount,
        outOfStockCount: summary.outOfStockCount,
        zeroStockCount: summary.zeroStockCount,
        negativeStockCount: summary.negativeStockCount,
        unconfiguredCount: summary.unconfiguredCount,
        distinctCategoryCount: summary.distinctCategoryCount,
        totalStockValueMinor: isAuthorizedForCost ? summary.totalStockValueMinor : null,
        categoryBreakdown: [],
        recentMovements: [],
        replenishmentNeeded: [],
      };
    }
    return null;
  });
  const [statsLoading, setStatsLoading] = useState<boolean>(true);

  // Items table state
  const [tableItems, setTableItems] = useState<Item[]>([]);
  const [totalItems, setTotalItems] = useState<number>(0);
  const [itemsLoading, setItemsLoading] = useState<boolean>(true);
  const [expandedProductIds, setExpandedProductIds] = useState<Set<string>>(new Set());

  const toggleProductExpand = (id: string) => {
    setExpandedProductIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Tab-specific caching & cancellation
  const tabCacheRef = useRef<{
    overview: boolean;
    ledger: boolean;
    counts: boolean;
  }>({
    overview: false,
    ledger: false,
    counts: false,
  });

  const tabAbortControllerRef = useRef<AbortController | null>(null);

  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Debounce search query by 300ms to preserve focus and reduce network pressure
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 300);
    return () => clearTimeout(handler);
  }, [searchQuery]);

  // Delayed loading states (300ms wait, 400ms minDuration, 8000ms slow threshold)
  const {
    showSkeleton: showOverviewDelayed,
    isSlow: isOverviewSlow,
    cancelSlow: cancelOverviewSlow,
  } = useDelayedLoading(itemsLoading && !tabCacheRef.current.overview, 300, 400, 8000);

  // Show skeleton immediately on first load/tab switch before cached; otherwise delayed
  const showOverviewSkeleton = (itemsLoading && !tabCacheRef.current.overview) || showOverviewDelayed;
  const isOverviewRefreshing = itemsLoading && tabCacheRef.current.overview;

  const handleSwitchTab = (tab: 'overview' | 'ledger' | 'counts') => {
    if (tabAbortControllerRef.current) {
      tabAbortControllerRef.current.abort();
    }
    tabAbortControllerRef.current = new AbortController();
    setActiveSubTab(tab);

    if (tab === 'overview') {
      loadTableItems();
    }
  };

  const overviewSkeletonColumns: TableSkeletonColumn[] = [
    {
      header: 'Image',
      width: '64px',
      minWidth: '64px',
      align: 'center',
      renderSkeleton: () => (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <Skeleton width={48} height={48} radius={8} />
        </div>
      ),
    },
    {
      header: 'Product & Identifiers',
      minWidth: '170px',
      renderSkeleton: () => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
          <Skeleton width={180} height={14} radius={4} />
          <Skeleton width={220} height={11} radius={4} />
        </div>
      ),
    },
    {
      header: 'Category',
      minWidth: '115px',
      renderSkeleton: () => <Skeleton width={100} height={24} radius={9999} />,
    },
    {
      header: 'Location',
      minWidth: '75px',
      align: 'center',
      renderSkeleton: () => (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <Skeleton width={48} height={22} radius={6} />
        </div>
      ),
    },
    {
      header: 'Batch',
      minWidth: '85px',
      renderSkeleton: () => <Skeleton width={68} height={12} radius={4} />,
    },
    {
      header: 'Expiry',
      minWidth: '75px',
      align: 'center',
      renderSkeleton: () => <Skeleton width={52} height={12} radius={4} />,
    },
    {
      header: 'Pack',
      minWidth: '65px',
      align: 'center',
      renderSkeleton: () => <Skeleton width={40} height={12} radius={4} />,
    },
    {
      header: 'Current Stock',
      minWidth: '100px',
      align: 'right',
      renderSkeleton: () => (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Skeleton width={60} height={12} radius={4} />
        </div>
      ),
    },
    {
      header: 'Status',
      minWidth: '110px',
      renderSkeleton: () => <Skeleton width={90} height={28} radius={9999} />,
    },
    {
      header: 'Reorder Level',
      minWidth: '95px',
      align: 'right',
      renderSkeleton: () => (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Skeleton width={60} height={12} radius={4} />
        </div>
      ),
    },
    ...(isAuthorizedForCost
      ? [
        {
          header: 'Unit Cost',
          minWidth: '85px',
          align: 'right' as const,
          renderSkeleton: () => (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Skeleton width={75} height={12} radius={4} />
            </div>
          ),
        },
        {
          header: 'Total Value',
          minWidth: '95px',
          align: 'right' as const,
          renderSkeleton: () => (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Skeleton width={85} height={12} radius={4} />
            </div>
          ),
        },
      ]
      : []),
    {
      header: 'Supplier',
      minWidth: '160px',
      renderSkeleton: () => <Skeleton width={100} height={12} radius={4} />,
    },
    {
      header: 'Actions',
      minWidth: '120px',
      align: 'right',
      renderSkeleton: () => (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Skeleton width={80} height={30} radius={6} />
        </div>
      ),
    },
  ];

  // Fallback function to populate table from local catalog items if API fails or times out
  const fallbackToLocalItems = useCallback(() => {
    const local = getLocalFilteredItems(itemsRef.current || []);
    const paged = local.slice((page - 1) * pageSize, page * pageSize);
    setTableItems(paged);
    setTotalItems(local.length);
  }, [getLocalFilteredItems, page, pageSize]);

  // Modals state
  const [adjustmentTargetItem, setAdjustmentTargetItem] = useState<Item | null>(null);
  const [adjustmentTargetVariantId, setAdjustmentTargetVariantId] = useState<string | null>(null);
  const [showAdjustmentModal, setShowAdjustmentModal] = useState<boolean>(false);

  const [reorderTargetItem, setReorderTargetItem] = useState<Item | null>(null);
  const [showReorderModal, setShowReorderModal] = useState<boolean>(false);

  const [selectedLedgerItemId, setSelectedLedgerItemId] = useState<string | undefined>(undefined);
  const [selectedLedgerVariantId, setSelectedLedgerVariantId] = useState<string | undefined>(undefined);

  // Request sequencing to prevent racing updates from overwriting newer branch selections
  const statsReqSeq = useRef<number>(0);
  const itemsReqSeq = useRef<number>(0);

  // Load dashboard stats from server - never blank out existing data with skeletons
  const loadDashboardStats = useCallback(async () => {
    const seq = ++statsReqSeq.current;
    setStatsLoading(true);

    const timer = setTimeout(() => {
      if (statsReqSeq.current === seq) {
        if (itemsRef.current && itemsRef.current.length > 0) {
          const scoped = getBranchScopedItems(itemsRef.current);
          const fallback = calculateInventorySummary(scoped);
          setStats((prev) => prev || {
            totalActiveProducts: fallback.totalActive,
            inStockCount: fallback.inStockCount,
            lowStockCount: fallback.lowStockCount,
            outOfStockCount: fallback.outOfStockCount,
            zeroStockCount: fallback.zeroStockCount,
            negativeStockCount: fallback.negativeStockCount,
            unconfiguredCount: fallback.unconfiguredCount,
            distinctCategoryCount: fallback.distinctCategoryCount,
            totalStockValueMinor: isAuthorizedForCost ? fallback.totalStockValueMinor : null,
            categoryBreakdown: [],
            recentMovements: [],
          });
        }
        setStatsLoading(false);
      }
    }, 2500);

    try {
      const res = await fetchInventoryDashboard(selectedBranch, tabAbortControllerRef.current?.signal);
      if (statsReqSeq.current === seq) {
        clearTimeout(timer);
        if (res && res.stats) {
          setStats(res.stats);
        } else if (itemsRef.current && itemsRef.current.length > 0) {
          const scoped = getBranchScopedItems(itemsRef.current);
          const fallback = calculateInventorySummary(scoped);
          setStats({
            totalActiveProducts: fallback.totalActive,
            inStockCount: fallback.inStockCount,
            lowStockCount: fallback.lowStockCount,
            outOfStockCount: fallback.outOfStockCount,
            zeroStockCount: fallback.zeroStockCount,
            negativeStockCount: fallback.negativeStockCount,
            unconfiguredCount: fallback.unconfiguredCount,
            distinctCategoryCount: fallback.distinctCategoryCount,
            totalStockValueMinor: isAuthorizedForCost ? fallback.totalStockValueMinor : null,
            categoryBreakdown: [],
            recentMovements: [],
          });
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      console.error('Failed to load inventory stats:', err);
      if (statsReqSeq.current === seq) {
        clearTimeout(timer);
        if (itemsRef.current && itemsRef.current.length > 0) {
          const scoped = getBranchScopedItems(itemsRef.current);
          const fallback = calculateInventorySummary(scoped);
          setStats({
            totalActiveProducts: fallback.totalActive,
            inStockCount: fallback.inStockCount,
            lowStockCount: fallback.lowStockCount,
            outOfStockCount: fallback.outOfStockCount,
            zeroStockCount: fallback.zeroStockCount,
            negativeStockCount: fallback.negativeStockCount,
            unconfiguredCount: fallback.unconfiguredCount,
            distinctCategoryCount: fallback.distinctCategoryCount,
            totalStockValueMinor: isAuthorizedForCost ? fallback.totalStockValueMinor : null,
            categoryBreakdown: [],
            recentMovements: [],
          });
        }
      }
    } finally {
      if (statsReqSeq.current === seq) {
        clearTimeout(timer);
        setStatsLoading(false);
      }
    }
  }, [selectedBranch, isAuthorizedForCost, getBranchScopedItems]);

  // Load items table with watchdog timeout - never blank out existing table items
  const loadTableItems = useCallback(async () => {
    const seq = ++itemsReqSeq.current;
    setItemsLoading(true);
    setOverviewError(null);

    const timer = setTimeout(() => {
      if (itemsReqSeq.current === seq) {
        fallbackToLocalItems();
        setItemsLoading(false);
      }
    }, 2500);

    try {
      const res = await fetchInventoryItems(
        {
          q: debouncedSearch.trim() || undefined,
          category: categoryFilter !== 'ALL' ? categoryFilter : undefined,
          status: statusFilter !== 'all' ? statusFilter : undefined,
          sort: sortField,
          branchId: selectedBranch,
          limit: pageSize,
          offset: (page - 1) * pageSize,
          branch: selectedBranch,
        },
        tabAbortControllerRef.current?.signal
      );

      if (itemsReqSeq.current === seq) {
        clearTimeout(timer);
        if (res && Array.isArray(res.items)) {
          setTableItems(res.items);
          setTotalItems(res.total ?? res.items.length);
          tabCacheRef.current.overview = true;
        } else {
          fallbackToLocalItems();
          tabCacheRef.current.overview = true;
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      console.error('Failed to load inventory items:', err);
      if (itemsReqSeq.current === seq) {
        clearTimeout(timer);
        fallbackToLocalItems();
        if (tableItems.length === 0) {
          setOverviewError(err?.message || 'Failed to load stock items');
        }
      }
    } finally {
      if (itemsReqSeq.current === seq) {
        clearTimeout(timer);
        setItemsLoading(false);
      }
    }
  }, [debouncedSearch, categoryFilter, statusFilter, sortField, selectedBranch, page, pageSize, fallbackToLocalItems]);

  // 1. Initial mount and branch change: load stats & items
  useEffect(() => {
    loadDashboardStats();
    loadTableItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBranch]);

  // 2. Filters / search / pagination change: reload items
  useEffect(() => {
    loadTableItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch, categoryFilter, statusFilter, sortField, page, pageSize]);

  // 3. Global branch switching and billing events
  useEffect(() => {
    const handleBranchChanged = () => {
      loadDashboardStats();
      loadTableItems();
    };
    const handleBillCompleted = () => {
      loadDashboardStats();
      loadTableItems();
    };
    window.addEventListener('branch_scope_changed', handleBranchChanged);
    window.addEventListener('bill_completed', handleBillCompleted);
    return () => {
      window.removeEventListener('branch_scope_changed', handleBranchChanged);
      window.removeEventListener('bill_completed', handleBillCompleted);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 5. When items catalog prop updates from App.tsx, keep itemsRef in sync and populate if empty
  useEffect(() => {
    itemsRef.current = items || [];
    if (items) {
      if (items.length > 0) {
        setTableItems((prev) => {
          if (prev.length === 0) {
            const local = getLocalFilteredItems(items);
            return local.slice((page - 1) * pageSize, page * pageSize);
          }
          return prev;
        });
        setTotalItems((prev) => (prev === 0 ? getLocalFilteredItems(items).length : prev));
        setStats((prev) => {
          if (!prev) {
            const scoped = getBranchScopedItems(items);
            const summary = calculateInventorySummary(scoped);
            return {
              totalActiveProducts: summary.totalActive,
              inStockCount: summary.inStockCount,
              lowStockCount: summary.lowStockCount,
              outOfStockCount: summary.outOfStockCount,
              zeroStockCount: summary.zeroStockCount,
              negativeStockCount: summary.negativeStockCount,
              unconfiguredCount: summary.unconfiguredCount,
              distinctCategoryCount: summary.distinctCategoryCount,
              totalStockValueMinor: isAuthorizedForCost ? summary.totalStockValueMinor : null,
              categoryBreakdown: [],
              recentMovements: [],
            };
          }
          return prev;
        });
      }
      setItemsLoading(false);
      setStatsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, selectedBranch, page, pageSize, isAuthorizedForCost]);

  const handleRefreshAll = () => {
    loadDashboardStats();
    loadTableItems();
    onReloadItems();
  };

  const handleAdjustmentSuccess = (_resultingMilli: number, itemName: string) => {
    showToast(`Stock for "${itemName}" updated successfully!`);
    handleRefreshAll();
  };

  const handleReorderSuccess = (updatedItem: any) => {
    showToast(`Reorder levels for "${updatedItem.name}" updated!`);
    handleRefreshAll();
  };

  const [isExporting, setIsExporting] = useState<boolean>(false);

  const handleExportExcel = async () => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      let itemsToExport: Item[] = [];

      // Try fetching all filtered items from server (up to 10000 items matching current search/filter/branch)
      try {
        const res = await fetchInventoryItems({
          q: (searchQuery || debouncedSearch || '').trim() || undefined,
          category: categoryFilter !== 'ALL' ? categoryFilter : undefined,
          status: statusFilter !== 'all' ? statusFilter : undefined,
          sort: sortField,
          branchId: selectedBranch,
          limit: 10000,
          offset: 0,
          branch: selectedBranch,
        });
        if (res && Array.isArray(res.items) && res.items.length > 0) {
          itemsToExport = res.items;
        }
      } catch (fetchErr) {
        console.warn('Server fetch for export failed, falling back to local items:', fetchErr);
      }

      // Fallback to local filtered items if server fetch returned nothing or failed
      if (itemsToExport.length === 0) {
        if (itemsRef.current && itemsRef.current.length > 0) {
          itemsToExport = getLocalFilteredItems(itemsRef.current);
        } else if (tableItems && tableItems.length > 0) {
          itemsToExport = tableItems;
        }
      }

      if (itemsToExport.length === 0) {
        showToast('No inventory items found to export.');
        return;
      }

      const rows = itemsToExport.map((item, idx) => {
        const currentUnits = (item.currentStockMilli ?? 0) / 1000;
        const reorderUnits = ((item.reorderMilli ?? item.reorderLevelMilli) || 0) / 1000;
        const unit = item.unit || 'pcs';
        const statusRaw = determineStockStatus(currentUnits, reorderUnits);
        const statusLabel =
          statusRaw === 'negative_stock'
            ? 'Negative Stock'
            : statusRaw === 'out_of_stock'
              ? 'Out of Stock'
              : statusRaw === 'low_stock'
                ? 'Low Stock'
                : 'In Stock';

        const row: Record<string, any> = {
          'S.No': idx + 1,
          'Product Name': item.name || '',
          'Company': item.company || '—',
          'SKU': item.sku || '—',
          'Barcode': item.barcode || '—',
          'Category': item.category || item.categoryName || 'General',
          'Location': item.stockLocation || '—',
          'Batch No': item.batchNo || '—',
          'Expiry': item.expiry ? formatExpiry(item.expiry) : '—',
          'Current Stock': currentUnits,
          'Unit': unit,
          'Status': statusLabel,
          'Reorder Level': reorderUnits,
        };

        if (isAuthorizedForCost) {
          row['Unit Cost (₹)'] = item.costMinor ? item.costMinor / 100 : 0;
        }
        row['MRP (₹)'] = item.mrpMinor ? item.mrpMinor / 100 : (item.priceMinor ? item.priceMinor / 100 : 0);
        row['Selling Price (₹)'] = item.priceMinor ? item.priceMinor / 100 : 0;
        if (isAuthorizedForCost) {
          const val = item.stockValueMinor != null ? item.stockValueMinor / 100 : (currentUnits * (item.costMinor || 0)) / 100;
          row['Total Stock Value (₹)'] = Math.round(val * 100) / 100;
        }
        row['Supplier'] = item.preferredSupplierName || (item as any).supplier || (item as any).supplierName || '—';

        return row;
      });

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(rows);

      // Auto-fit column widths
      const colWidths = Object.keys(rows[0] || {}).map((key) => {
        const maxLen = Math.max(
          key.length,
          ...rows.map((r) => (r[key] != null ? String(r[key]).length : 0))
        );
        return { wch: Math.min(Math.max(maxLen + 3, 10), 40) };
      });
      ws['!cols'] = colWidths;

      XLSX.utils.book_append_sheet(wb, ws, 'Inventory');
      const dateStr = new Date().toISOString().slice(0, 10);
      XLSX.writeFile(wb, `inventory_report_${dateStr}.xlsx`);
      showToast(`Exported ${rows.length} product(s) to Excel!`);
    } catch (err: any) {
      console.error('Export Excel failed:', err);
      showToast(err?.message || 'Failed to export Excel.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleOpenItemLedger = (item: Item) => {
    setSelectedLedgerItemId(item.id);
    setSelectedLedgerVariantId(undefined);
    setActiveSubTab('ledger');
  };

  const handleOpenVariantLedger = (itemId: string, variantId?: string) => {
    setSelectedLedgerItemId(itemId);
    setSelectedLedgerVariantId(variantId);
    setActiveSubTab('ledger');
  };

  const handleOpenVariantAdjustment = (item: Item, variantId?: string) => {
    setAdjustmentTargetItem(item);
    setAdjustmentTargetVariantId(variantId || null);
    setShowAdjustmentModal(true);
  };

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));

  // Service business notice
  const isServiceBusiness = businessType === 'service';

  const totalProducts = stats?.totalActiveProducts ?? (items && items.length > 0 ? calculateInventorySummary(items).totalActive : 0);
  const inStockCount = stats?.inStockCount ?? 0;
  const lowStockCount = stats?.lowStockCount ?? 0;
  const outOfStockCount = stats?.outOfStockCount ?? 0;
  const unconfiguredCount = stats?.unconfiguredCount ?? 0;
  const distinctCategoryCount = stats?.distinctCategoryCount ?? (stats?.categoryBreakdown && stats.categoryBreakdown.length > 0 ? stats.categoryBreakdown.length : (categoriesList && categoriesList.length > 0 ? categoriesList.filter((c) => c.active).length : categories.length));
  const inStockPct = totalProducts > 0 ? Math.round((inStockCount / totalProducts) * 100) : 0;
  const lowStockPct = totalProducts > 0 ? Math.round((lowStockCount / totalProducts) * 100) : 0;
  const outOfStockPct = totalProducts > 0 ? Math.max(0, 100 - inStockPct - lowStockPct) : 0;

  return (
    <div className="inventory-module-wrapper">

      {/* Service Business Banner */}
      {isServiceBusiness && (
        <div className="service-business-notice-card">
          <LightbulbIcon size={20} style={{ color: '#16a34a', flexShrink: 0 }} />
          <div>
            <strong>Service Business Notice:</strong> This business is configured for services and consulting with zero
            mandatory inventory. Inventory features are optional and will only apply if you sell physical consumables or goods.
          </div>
        </div>
      )}

      {/* 2. Portfolio Valuation & Restock Status Hero Cards */}
      <div className="inventory-hero-grid">
        {/* HERO CARD 1: Portfolio Valuation */}
        <div
          className="bento-hero-card"
          style={{ cursor: isAuthorizedForCost ? 'pointer' : 'default' }}
          onClick={() => {
            if (isAuthorizedForCost) {
              setActiveSubTab('overview');
              setSortField('value_desc');
              setStatusFilter('in_stock');
              setPage(1);
            }
          }}
          title={
            isAuthorizedForCost
              ? 'Stock Value at Current Item Master Cost. Click to sort by value.'
              : 'Restricted to owner/manager/accountant'
          }
        >
          <div className="cat-kpi-header" style={{ marginBottom: '14px' }}>
            <div className="cat-kpi-header-left">
              <div className="cat-icon-badge indigo">
                <RupeeIcon size={16} />
              </div>
              <div>
                <span className="cat-kpi-title" style={{ display: 'block', fontSize: '13px', fontWeight: 600, letterSpacing: '0.5px' }}>
                  PORTFOLIO VALUATION
                </span>
                <span style={{ fontSize: '12px', color: '#746D75', fontWeight: 500 }}>
                  Real-time inventory worth
                </span>
              </div>
            </div>
            <span className="kpi-sub-badge green" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#10B981', display: 'inline-block' }}></span>
              Live Sync
            </span>
          </div>

          <div
            style={{
              fontFamily: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
              fontSize: '32px',
              fontWeight: 700,
              color: '#302A31',
              lineHeight: 1.2,
              fontVariantNumeric: 'tabular-nums',
              margin: '0.25rem 0 1rem',
            }}
          >
            {isAuthorizedForCost ? (
              statsLoading ? (
                <span className="skeleton-line" style={{ display: 'inline-block', width: '160px', height: '36px', borderRadius: '6px' }} />
              ) : (
                <AnimatedCounter
                  value={(stats?.totalStockValueMinor || 0) / 100}
                  formatter={(val) => formatIndianCurrency(val)}
                  triggerKey={stats?.totalStockValueMinor}
                />
              )
            ) : (
              <span style={{ fontSize: '1rem', color: '#746D75' }}>Restricted (Staff)</span>
            )}
          </div>

          <div className="bento-health-section" style={{ marginTop: 'auto' }}>
            {totalProducts === 0 ? (
              <div
                style={{
                  height: '8px',
                  borderRadius: '9999px',
                  backgroundColor: '#E5E7F0',
                  width: '100%',
                  marginBottom: '10px',
                }}
                title="No items in inventory"
              />
            ) : (
              <div
                style={{
                  display: 'flex',
                  height: '8px',
                  borderRadius: '9999px',
                  overflow: 'hidden',
                  backgroundColor: '#F4F0F4',
                  gap: '2px',
                  marginBottom: '10px',
                }}
              >
                {inStockPct > 0 && (
                  <div
                    style={{ width: `${inStockPct}%`, background: '#22C55E', transition: 'width 0.4s ease' }}
                    title={`In-Stock: ${inStockCount} (${inStockPct}%)`}
                  />
                )}
                {lowStockPct > 0 && (
                  <div
                    style={{ width: `${lowStockPct}%`, background: '#F59E0B', transition: 'width 0.4s ease' }}
                    title={`Low Stock: ${lowStockCount} (${lowStockPct}%)`}
                  />
                )}
                {outOfStockPct > 0 && (
                  <div
                    style={{ width: `${outOfStockPct}%`, background: '#EF4444', transition: 'width 0.4s ease' }}
                    title={`Out of Stock: ${outOfStockCount} (${outOfStockPct}%)`}
                  />
                )}
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap', fontSize: '12px', color: '#746D75' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#22C55E' }}></span>
                In-Stock: <strong style={{ color: totalProducts > 0 && inStockCount > 0 ? '#15803D' : '#302A31', fontWeight: 600 }}>{totalProducts > 0 ? inStockPct : 0}%</strong> (<AnimatedCounter value={inStockCount} triggerKey={inStockCount} />)
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#F59E0B' }}></span>
                Low: <strong style={{ color: totalProducts > 0 && lowStockCount > 0 ? '#B45309' : '#302A31', fontWeight: 600 }}>{totalProducts > 0 ? lowStockPct : 0}%</strong> (<AnimatedCounter value={lowStockCount} triggerKey={lowStockCount} />)
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#EF4444' }}></span>
                Out: <strong style={{ color: totalProducts > 0 && outOfStockCount > 0 ? '#B91C1C' : '#302A31', fontWeight: 600 }}>{totalProducts > 0 ? outOfStockPct : 0}%</strong> (<AnimatedCounter value={outOfStockCount} triggerKey={outOfStockCount} />)
              </span>
            </div>
          </div>
        </div>

        {/* HERO CARD 2: Restock Status */}
        {statsLoading ? (
          <div className="bento-hero-card">
            <div className="cat-kpi-header" style={{ marginBottom: '14px' }}>
              <div className="cat-kpi-header-left">
                <div className="cat-icon-badge slate">
                  <PackageIcon size={16} />
                </div>
                <div>
                  <span className="cat-kpi-title" style={{ display: 'block', fontSize: '13px', fontWeight: 600, letterSpacing: '0.5px' }}>
                    RESTOCK STATUS
                  </span>
                  <span style={{ fontSize: '12px', color: '#746D75', fontWeight: 500 }}>
                    Monitoring inventory levels
                  </span>
                </div>
              </div>
            </div>
            <div className="skeleton-line" style={{ width: '180px', height: '28px', borderRadius: '6px', margin: '0.25rem 0 0.5rem' }} />
            <div className="skeleton-line" style={{ width: '220px', height: '16px', borderRadius: '4px', marginTop: 'auto' }} />
          </div>
        ) : totalProducts === 0 ? (
          <div className="bento-hero-card">
            <div className="cat-kpi-header" style={{ marginBottom: '14px' }}>
              <div className="cat-kpi-header-left">
                <div className="cat-icon-badge slate">
                  <PackageIcon size={16} />
                </div>
                <div>
                  <span className="cat-kpi-title" style={{ display: 'block', fontSize: '13px', fontWeight: 600, letterSpacing: '0.5px' }}>
                    RESTOCK STATUS
                  </span>
                  <span style={{ fontSize: '12px', color: '#746D75', fontWeight: 500 }}>
                    Catalog status
                  </span>
                </div>
              </div>
              <span className="kpi-sub-badge slate">No Data</span>
            </div>
            <div
              style={{
                fontFamily: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
                fontSize: '22px',
                fontWeight: 700,
                color: '#746D75',
                lineHeight: 1.2,
                margin: '0.25rem 0 0.5rem',
              }}
            >
              No inventory data
            </div>
            <div className="cat-kpi-footer" style={{ marginTop: 'auto', borderTop: 'none', paddingTop: 0 }}>
              <span style={{ color: '#746D75', fontSize: '13px' }}>
                Add products to begin tracking stock levels
              </span>
            </div>
          </div>
        ) : (outOfStockCount > 0 || lowStockCount > 0) ? (
          <div className="bento-hero-card">
            <div className="cat-kpi-header" style={{ marginBottom: '14px' }}>
              <div className="cat-kpi-header-left">
                <div className={`cat-icon-badge ${outOfStockCount > 0 ? 'red' : 'amber'}`}>
                  {outOfStockCount > 0 ? <AlertOctagonIcon size={16} /> : <AlertTriangleIcon size={16} />}
                </div>
                <div>
                  <span className="cat-kpi-title" style={{ display: 'block', fontSize: '13px', fontWeight: 600, letterSpacing: '0.5px' }}>
                    RESTOCK STATUS
                  </span>
                  <span style={{ fontSize: '12px', color: '#746D75', fontWeight: 500 }}>
                    {outOfStockCount > 0 ? 'Supply replenishment required' : 'Low stock alert'}
                  </span>
                </div>
              </div>
              <span className={`kpi-sub-badge ${outOfStockCount > 0 ? 'red' : 'amber'}`}>
                {outOfStockCount > 0 ? 'Critical' : 'Low Stock'}
              </span>
            </div>

            <div style={{ fontSize: '18px', fontWeight: 700, margin: '0.25rem 0 1rem', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              {outOfStockCount > 0 && (
                <span style={{ color: '#B91C1C' }}>
                  <strong>{outOfStockCount}</strong> Out of Stock
                </span>
              )}
              {outOfStockCount > 0 && lowStockCount > 0 && (
                <span style={{ color: '#DDD6DE' }}>•</span>
              )}
              {lowStockCount > 0 && (
                <span style={{ color: '#B45309' }}>
                  <strong>{lowStockCount}</strong> Low Stock
                </span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: 'auto', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="cat-btn-primary"
                style={{
                  height: '36px',
                  borderRadius: '10px',
                  fontSize: '13px',
                  fontWeight: 600,
                  background: outOfStockCount > 0 ? '#DC2626' : '#D97706',
                  boxShadow: 'none',
                }}
                onClick={() => {
                  setActiveSubTab('overview');
                  setStatusFilter(outOfStockCount > 0 ? 'out_of_stock' : 'low_stock');
                  setPage(1);
                }}
              >
                Review Items <ArrowRightIcon size={12} />
              </button>
            </div>
          </div>
        ) : (
          <div className="bento-hero-card">
            <div className="cat-kpi-header" style={{ marginBottom: '14px' }}>
              <div className="cat-kpi-header-left">
                <div className="cat-icon-badge green">
                  <CheckCircleIcon size={16} />
                </div>
                <div>
                  <span className="cat-kpi-title" style={{ display: 'block', fontSize: '13px', fontWeight: 600, letterSpacing: '0.5px' }}>
                    RESTOCK STATUS
                  </span>
                  <span style={{ fontSize: '12px', color: '#746D75', fontWeight: 500 }}>
                    Healthy inventory posture
                  </span>
                </div>
              </div>
              <span className="kpi-sub-badge green">Healthy</span>
            </div>

            <div
              style={{
                fontFamily: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
                fontSize: '22px',
                fontWeight: 700,
                color: '#302A31',
                lineHeight: 1.2,
                margin: '0.25rem 0 0.5rem',
              }}
            >
              All Shelves Sufficient
            </div>

            <div className="cat-kpi-footer" style={{ marginTop: 'auto', borderTop: 'none', paddingTop: 0 }}>
              <span style={{ color: '#746D75', fontSize: '13px' }}>
                Zero critical stockout alerts across catalog
              </span>
            </div>
          </div>
        )}
      </div>

      {/* 3. Stat Cards Row (4 Bento KPI Cards) */}
      <div className="inventory-stat-cards-grid">
        {/* Stat Card 1: Active Items */}
        <StatCard
          icon={<PackageIcon size={16} />}
          iconVariant="purple"
          label="ACTIVE ITEMS"
          statusPill={{ text: `${distinctCategoryCount} Cats`, variant: 'purple' }}
          count={statsLoading ? <span className="skeleton-line" style={{ display: 'inline-block', width: '48px', height: '24px', borderRadius: '4px' }} /> : <AnimatedCounter value={totalProducts} triggerKey={totalProducts} />}
          countColor="#302A31"
          hint={
            statusFilter === 'all' && categoryFilter === 'ALL' && !searchQuery
              ? (unconfiguredCount > 0 ? `${unconfiguredCount} without reorder level` : '✓ Showing all items')
              : 'In product master'
          }
          isSelected={statusFilter === 'all' && categoryFilter === 'ALL' && !searchQuery}
          useSansFont={true}
          onClick={() => {
            setActiveSubTab('overview');
            setStatusFilter('all');
            setCategoryFilter('ALL');
            setSearchQuery('');
            setPage(1);
          }}
          title="Click to view all active catalog items"
        />

        {/* Stat Card 2: In-Stock */}
        <StatCard
          icon={<CheckCircleIcon size={16} />}
          iconVariant="green"
          label="IN-STOCK"
          statusPill={{ text: `${inStockPct}%`, variant: 'green' }}
          count={statsLoading ? <span className="skeleton-line" style={{ display: 'inline-block', width: '48px', height: '24px', borderRadius: '4px' }} /> : <AnimatedCounter value={inStockCount} triggerKey={inStockCount} />}
          countColor={inStockCount > 0 ? '#15803D' : '#302A31'}
          hint={
            statusFilter === 'in_stock'
              ? '✓ Filter active (Click to reset)'
              : (unconfiguredCount > 0 ? `${unconfiguredCount} without reorder level` : 'Sufficient shelf stock')
          }
          isSelected={statusFilter === 'in_stock'}
          useSansFont={true}
          onClick={() => {
            setActiveSubTab('overview');
            setStatusFilter((prev) => (prev === 'in_stock' ? 'all' : 'in_stock'));
            setPage(1);
          }}
          title={statusFilter === 'in_stock' ? 'Click to clear in-stock filter' : 'Click to filter in-stock items'}
        />

        {/* Stat Card 3: Low Stock */}
        <StatCard
          icon={<AlertTriangleIcon size={16} />}
          iconVariant="amber"
          label="LOW STOCK"
          statusPill={lowStockCount > 0 ? { text: 'Alert', variant: 'amber' } : { text: 'OK', variant: 'green' }}
          count={statsLoading ? <span className="skeleton-line" style={{ display: 'inline-block', width: '48px', height: '24px', borderRadius: '4px' }} /> : <AnimatedCounter value={lowStockCount} triggerKey={lowStockCount} />}
          countColor={lowStockCount > 0 ? '#B45309' : '#302A31'}
          hint={statusFilter === 'low_stock' ? '✓ Filter active (Click to reset)' : 'At or below reorder'}
          isSelected={statusFilter === 'low_stock'}
          useSansFont={true}
          onClick={() => {
            setActiveSubTab('overview');
            setStatusFilter((prev) => (prev === 'low_stock' ? 'all' : 'low_stock'));
            setPage(1);
          }}
          title={statusFilter === 'low_stock' ? 'Click to clear low stock filter' : 'Click to filter low stock items'}
        />

        {/* Stat Card 4: Out of Stock */}
        <StatCard
          icon={<AlertOctagonIcon size={16} />}
          iconVariant="red"
          label="OUT OF STOCK"
          statusPill={
            (stats?.negativeStockCount || 0) > 0
              ? { text: `${stats?.negativeStockCount} Neg`, variant: 'purple' }
              : outOfStockCount > 0
                ? { text: 'Alert', variant: 'red' }
                : { text: 'OK', variant: 'green' }
          }
          count={statsLoading ? <span className="skeleton-line" style={{ display: 'inline-block', width: '48px', height: '24px', borderRadius: '4px' }} /> : <AnimatedCounter value={outOfStockCount} triggerKey={outOfStockCount} />}
          countColor={outOfStockCount > 0 ? '#B91C1C' : '#302A31'}
          hint={
            statusFilter === 'out_of_stock' || statusFilter === 'zero_stock' || statusFilter === 'negative_stock'
              ? '✓ Filter active (Click to reset)'
              : (stats?.negativeStockCount || 0) > 0
                ? `Zero: ${stats?.zeroStockCount ?? 0} | Neg: ${stats?.negativeStockCount}`
                : 'Zero or negative'
          }
          isSelected={statusFilter === 'out_of_stock' || statusFilter === 'zero_stock' || statusFilter === 'negative_stock'}
          useSansFont={true}
          onClick={() => {
            setActiveSubTab('overview');
            setStatusFilter((prev) =>
              prev === 'out_of_stock' || prev === 'zero_stock' || prev === 'negative_stock' ? 'all' : 'out_of_stock'
            );
            setPage(1);
          }}
          title={statusFilter === 'out_of_stock' ? 'Click to clear out of stock filter' : 'Click to filter out of stock items'}
        />
      </div>

      {/* Navigation Tabs (Sub-Navigation) */}
      <div className="inventory-nav-tabs-bar">
        <button
          type="button"
          className={`inv-tab-btn ${activeSubTab === 'overview' ? 'active' : ''}`}
          onClick={() => {
            handleSwitchTab('overview');
            setStatusFilter('all');
          }}
        >
          <PackageIcon size={16} />
          <span>Stock Overview & Items</span>
        </button>
        <button
          type="button"
          className={`inv-tab-btn ${activeSubTab === 'ledger' ? 'active' : ''}`}
          onClick={() => {
            setSelectedLedgerItemId(undefined);
            setSelectedLedgerVariantId(undefined);
            handleSwitchTab('ledger');
          }}
        >
          <FileTextIcon size={16} />
          <span>Stock Movement Ledger</span>
        </button>
        <button
          type="button"
          className={`inv-tab-btn ${activeSubTab === 'counts' ? 'active' : ''}`}
          onClick={() => handleSwitchTab('counts')}
        >
          <ClipboardCheckIcon size={16} />
          <span>Physical Stock Counts</span>
        </button>
        <button
          type="button"
          className={`inv-tab-btn ${activeSubTab === 'supplier_orders' ? 'active' : ''}`}
          onClick={() => handleSwitchTab('supplier_orders' as any)}
        >
          <Building2Icon size={16} />
          <span>Supplier Orders</span>
        </button>
      </div>

      {/* SUB-VIEW 1: Stock Overview & Items */}
      {activeSubTab === 'overview' && (
        <div className="inv-subview-content">
          {/* Filters Bar */}
          <div className="inv-table-filters-card inv-filter-bar">
            <div className="inv-search-box">
              <SearchIcon size={16} style={{ position: 'absolute', left: '0.75rem', color: 'var(--text-dim)', pointerEvents: 'none' }} />
              <input
                type="text"
                className="inv-search-input"
                placeholder="Search products by name, SKU, or barcode..."
                value={searchQuery}
                disabled={showOverviewSkeleton}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="clear-search-btn"
                  disabled={showOverviewSkeleton}
                  onClick={() => {
                    setSearchQuery('');
                    setPage(1);
                  }}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                >
                  <XIcon size={12} />
                </button>
              )}
            </div>

            <div className="inv-filter-group">
              <div className="inv-actions-grid">
                {isOwnerOrManager && (
                  <button
                    type="button"
                    className={`cat-btn-primary btn-stock-adjustment ${isSuperAdmin ? 'btn-stock-adjust-deep-plum' : ''}`}
                    disabled={showOverviewSkeleton}
                    onClick={() => {
                      setAdjustmentTargetItem(null);
                      setAdjustmentTargetVariantId(null);
                      setShowAdjustmentModal(true);
                    }}
                    title="Create a manual stock increase, decrease or count discrepancy adjustment"
                    style={{
                      height: '38px',
                      borderRadius: '10px',
                      fontSize: '13px',
                      fontWeight: 600,
                      padding: '0 16px',
                      background: '#49364A',
                      color: '#FFFFFF',
                      border: '1px solid #49364A',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      whiteSpace: 'nowrap',
                      cursor: showOverviewSkeleton ? 'not-allowed' : 'pointer',
                      boxShadow: isSuperAdmin ? '0 2px 6px rgba(48, 42, 49, 0.25)' : 'none',
                      transition: 'all 0.15s ease',
                      opacity: showOverviewSkeleton ? 0.65 : 1,
                    }}
                    onMouseEnter={(e) => {
                      if (isSuperAdmin && !showOverviewSkeleton) {
                        e.currentTarget.style.background = '#49364A';
                        e.currentTarget.style.borderColor = '#302A31';
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (isSuperAdmin && !showOverviewSkeleton) {
                        e.currentTarget.style.background = '#302A31';
                        e.currentTarget.style.borderColor = '#382A39';
                      }
                    }}
                    onMouseDown={(e) => {
                      if (isSuperAdmin && !showOverviewSkeleton) {
                        e.currentTarget.style.background = '#382A39';
                      }
                    }}
                    onMouseUp={(e) => {
                      if (isSuperAdmin && !showOverviewSkeleton) {
                        e.currentTarget.style.background = '#49364A';
                      }
                    }}
                  >
                    <SlidersIcon size={14} style={{ color: '#FFFFFF' }} /> Stock Adjustment
                  </button>
                )}
                <button
                  type="button"
                  className="cat-btn-secondary btn-export-excel"
                  disabled={showOverviewSkeleton || isExporting}
                  onClick={handleExportExcel}
                  title="Export inventory catalog to Excel (.xlsx)"
                  style={{
                    height: '38px',
                    borderRadius: '10px',
                    fontSize: '13px',
                    fontWeight: 600,
                    padding: '0 14px',
                    background: '#FAF9FA',
                    color: '#49364A',
                    border: '1.5px solid #E8E3E8',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    whiteSpace: 'nowrap',
                    cursor: showOverviewSkeleton || isExporting ? 'not-allowed' : 'pointer',
                    boxShadow: '0 1px 3px rgba(73, 54, 74, 0.08)',
                    transition: 'all 0.15s ease',
                    opacity: showOverviewSkeleton || isExporting ? 0.65 : 1,
                  }}
                  onMouseEnter={(e) => {
                    if (!showOverviewSkeleton && !isExporting) {
                      e.currentTarget.style.background = '#F4F0F4';
                      e.currentTarget.style.borderColor = '#A0C6C1';
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (!showOverviewSkeleton && !isExporting) {
                      e.currentTarget.style.background = '#FAF9FA';
                      e.currentTarget.style.borderColor = '#E8E3E8';
                    }
                  }}
                >
                  <DownloadIcon size={14} style={{ color: '#49364A' }} />
                  <span>{isExporting ? 'Exporting...' : 'Export Excel'}</span>
                </button>
                {isOwnerOrManager && onOpenSupplierInvoiceConverter && !isSuperAdmin && (
                  <button
                    type="button"
                    className="cat-btn-secondary btn-convert-invoice"
                    disabled={showOverviewSkeleton}
                    onClick={onOpenSupplierInvoiceConverter}
                    title="Convert Supplier Invoice PDF/Image into Excel for Import"
                    style={{
                      height: '38px',
                      borderRadius: '10px',
                      fontSize: '13px',
                      fontWeight: 600,
                      padding: '0 14px',
                      background: '#FFFFFF',
                      color: '#382A39',
                      border: '1.5px solid #DDD6DE',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      whiteSpace: 'nowrap',
                      cursor: showOverviewSkeleton ? 'not-allowed' : 'pointer',
                      opacity: showOverviewSkeleton ? 0.65 : 1,
                    }}
                  >
                    <FileTextIcon size={14} /> Convert Invoice to Excel
                  </button>
                )}
              </div>

              {/* Selects Grid: Categories, Statuses, Sorting */}
              <div className="inv-selects-grid">
                {/* Category Filter */}
                <select
                  className="inv-select"
                  value={categoryFilter}
                  disabled={showOverviewSkeleton}
                  onChange={(e) => {
                    setCategoryFilter(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="ALL">All Categories</option>
                  {categoriesList && categoriesList.length > 0
                    ? categoriesList
                      .filter((c) => c.active)
                      .map((c) => (
                        <option key={c.id} value={c.name}>
                          {c.parentName ? `${c.parentName} → ${c.name}` : c.name}
                        </option>
                      ))
                    : categories.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                </select>

                {/* Status Filter */}
                <select
                  className="inv-select"
                  value={statusFilter}
                  disabled={showOverviewSkeleton}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="all">All Stock Statuses</option>
                  <option value="in_stock">In Stock (Healthy)</option>
                  <option value="low_stock">Low Stock (At Reorder Point)</option>
                  <option value="out_of_stock">Out of Stock (0 or Negative)</option>
                  <option value="zero_stock">Zero Stock (Exactly 0)</option>
                  <option value="negative_stock">Negative Stock (Oversold / &lt; 0)</option>
                  <option value="unconfigured">Unconfigured (No Reorder Level)</option>
                </select>

                {/* Sorting */}
                <select
                  className="inv-select inv-select-sort"
                  value={sortField}
                  disabled={showOverviewSkeleton}
                  onChange={(e) => {
                    setSortField(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="name_asc">Name (A-Z)</option>
                  <option value="name_desc">Name (Z-A)</option>
                  <option value="stock_asc">Stock (Lowest First)</option>
                  <option value="stock_desc">Stock (Highest First)</option>
                  {isAuthorizedForCost && <option value="value_desc">Valuation (Highest First)</option>}
                </select>
              </div>
            </div>
          </div>

          {/* Refresh Indeterminate Progress Bar */}
          {isOverviewRefreshing && (
            <div className="refresh-progress-bar-wrap">
              <div className="progress-line" />
            </div>
          )}

          {/* Meta Bar: Product count, View toggle, Scroll hint */}
          <div className="inv-meta-bar">
            <div className="inv-view-toggle">
              <button
                type="button"
                onClick={() => setMobileTableView('cards')}
                className={`inv-toggle-btn ${mobileTableView === 'cards' ? 'active' : ''}`}
                title="Card View (Mobile Optimized)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="7" />
                  <rect x="14" y="3" width="7" height="7" />
                  <rect x="14" y="14" width="7" height="7" />
                  <rect x="3" y="14" width="7" height="7" />
                </svg>
                <span>Cards</span>
              </button>
              <button
                type="button"
                onClick={() => setMobileTableView('table')}
                className={`inv-toggle-btn ${mobileTableView === 'table' ? 'active' : ''}`}
                title="Table View (Full Columns)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 3h18v18H3z" />
                  <path d="M3 9h18" />
                  <path d="M3 15h18" />
                  <path d="M9 3v18" />
                </svg>
                <span>Table</span>
              </button>
            </div>

            <div className="inv-scroll-hint">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="18 8 22 12 18 16" />
                <polyline points="6 8 2 12 6 16" />
                <line x1="2" y1="12" x2="22" y2="12" />
              </svg>
              <span>Swipe horizontally to view full columns</span>
            </div>
          </div>

          {/* 1. Mobile Cards View (Visible on mobile <= 768px when Cards view is selected) */}
          <div className={`inv-mobile-cards-wrap ${mobileTableView === 'cards' ? 'active' : ''}`}>
            {tableItems.map((item) => {
              const currentUnits = item.currentStockMilli / 1000;
              const reorderUnits = (item.reorderMilli || 0) / 1000;
              const unit = item.unit || 'pcs';
              const status = determineStockStatus(currentUnits, reorderUnits);
              const matchedGlobal = items?.find((it) => it.id === item.id);
              const imgUrl = item.imageUrl || (item as any).image || matchedGlobal?.imageUrl || (matchedGlobal as any)?.image;

              const catName = item.category || 'General';
              const catLower = catName.toLowerCase();
              let catClass = '';
              if (catLower.includes('grain') || catLower.includes('staple') || catLower.includes('rice') || catLower.includes('dal') || catLower.includes('atta')) catClass = 'cat-grains';
              else if (catLower.includes('dairy') || catLower.includes('milk') || catLower.includes('curd') || catLower.includes('paneer') || catLower.includes('cheese')) catClass = 'cat-dairy';
              else if (catLower.includes('snack') || catLower.includes('biscuit') || catLower.includes('cookie') || catLower.includes('bakery') || catLower.includes('chip')) catClass = 'cat-snacks';
              else if (catLower.includes('grocer') || catLower.includes('oil') || catLower.includes('spice') || catLower.includes('masala')) catClass = 'cat-groceries';
              else if (catLower.includes('beverage') || catLower.includes('drink') || catLower.includes('juice') || catLower.includes('tea') || catLower.includes('coffee')) catClass = 'cat-beverages';

              return (
                <div key={`inv-m-${item.id}`} className="inv-mobile-card">
                  {/* Header: Thumbnail + Name + Badges */}
                  <div className="inv-mobile-card-header">
                    <div className="inv-mobile-img-box">
                      {imgUrl ? (
                        <img
                          src={imgUrl}
                          alt={item.name}
                          referrerPolicy="no-referrer"
                          onError={(e) => handleProductImageError(e, imgUrl)}
                        />
                      ) : (
                        <div className="product-thumb-placeholder" style={{ display: 'inline-flex' }}>
                          <ImageIcon size={18} />
                        </div>
                      )}
                    </div>
                    <div className="inv-mobile-title-block">
                      <div className="inv-mobile-title">{item.name}</div>
                      <div className="inv-mobile-sub">
                        {item.sku ? `SKU: ${item.sku}` : ''}
                        {item.sku && item.barcode ? ' • ' : ''}
                        {item.barcode ? `Barcode: ${item.barcode}` : ''}
                      </div>
                      {(() => {
                        const itemVariants = (item.variants && item.variants.length > 0)
                          ? item.variants
                          : ((matchedGlobal?.variants && matchedGlobal.variants.length > 0) ? matchedGlobal.variants : []);
                        return (
                          <div className="inv-mobile-badges">
                            <span className={`category-pill ${catClass}`}>
                              <TagIcon size={11} style={{ opacity: 0.65, flexShrink: 0 }} />
                              <span>{catName}</span>
                            </span>
                            {itemVariants.length > 0 && (
                              <button
                                type="button"
                                onClick={() => toggleProductExpand(item.id)}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                  padding: '0.2rem 0.55rem',
                                  borderRadius: '12px',
                                  border: '1px solid #DDD6DE',
                                  background: expandedProductIds.has(item.id) ? '#382A39' : '#eef2ff',
                                  color: expandedProductIds.has(item.id) ? '#ffffff' : '#382A39',
                                  fontSize: '0.72rem',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                                title="Click to view all variant sizes and colours"
                              >
                                <span>{itemVariants.length} Variant{itemVariants.length !== 1 ? 's' : ''}</span>
                                <span style={{ fontSize: '0.62rem' }}>{expandedProductIds.has(item.id) ? '▲' : '▼'}</span>
                              </button>
                            )}
                            <span
                              className={`status-pill ${status === 'negative_stock'
                                ? 'purple'
                                : status === 'out_of_stock'
                                  ? 'red'
                                  : status === 'low_stock'
                                    ? 'amber'
                                    : 'green'
                                }`}
                            >
                              {status === 'negative_stock'
                                ? 'Negative Stock'
                                : status === 'out_of_stock'
                                  ? 'Out of Stock'
                                  : status === 'low_stock'
                                    ? 'Low Stock'
                                    : 'In Stock'}
                            </span>
                          </div>
                        );
                      })()}
                    </div>
                  </div>

                  {/* Spec Grid */}
                  <div className="inv-mobile-spec-grid">
                    <div className="inv-mobile-spec-item">
                      <span className="inv-mobile-spec-label">Current Stock</span>
                      <span className="inv-mobile-spec-val stock">
                        <span className={`stock-number-pill ${currentUnits < 0 ? 'negative' : currentUnits === 0 ? 'zero' : ''}`}>
                          {(() => {
                            const pack = item.unitsPerPack && item.unitsPerPack > 1 ? item.unitsPerPack : 1;
                            const { packs, units } = splitQty(item.currentStockMilli, pack);
                            return pack > 1 && units !== 0 ? `${packs}p ${units}u` : `${packs} pack${Math.abs(packs) === 1 ? '' : 's'}`;
                          })()}
                        </span>
                      </span>
                    </div>

                    <div className="inv-mobile-spec-item">
                      <span className="inv-mobile-spec-label">Reorder Point</span>
                      <span className="inv-mobile-spec-val">
                        {reorderUnits > 0 ? (
                          <span
                            className="editable-reorder-link"
                            title="Click to change reorder point"
                            onClick={() => {
                              setReorderTargetItem(item);
                              setShowReorderModal(true);
                            }}
                          >
                            {formatStockQuantity(reorderUnits, unit)}
                            <Edit3Icon size={11} style={{ display: 'inline', marginLeft: 3, verticalAlign: 'middle', opacity: 0.7 }} />
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="btn-configure-tag"
                            onClick={() => {
                              setReorderTargetItem(item);
                              setShowReorderModal(true);
                            }}
                          >
                            + Set Reorder
                          </button>
                        )}
                      </span>
                    </div>

                    {item.stockLocation && (
                      <div className="inv-mobile-spec-item">
                        <span className="inv-mobile-spec-label">Location</span>
                        <span className="inv-mobile-spec-val" style={{ fontSize: '0.78rem', fontWeight: 700, color: '#49364A' }}>
                          {item.stockLocation}
                        </span>
                      </div>
                    )}

                    {(item.batchNo || item.expiry) && (
                      <div className="inv-mobile-spec-item">
                        <span className="inv-mobile-spec-label">Batch / Expiry</span>
                        <span className="inv-mobile-spec-val" style={{ fontSize: '0.78rem', color: '#746D75' }}>
                          {item.batchNo || '—'}{item.expiry ? ` • Exp ${formatExpiry(item.expiry)}` : ''}
                        </span>
                      </div>
                    )}

                    {(item.mrpMinor || item.priceMinor) ? (
                      <div className="inv-mobile-spec-item">
                        <span className="inv-mobile-spec-label">MRP / Sale</span>
                        <span className="inv-mobile-spec-val" style={{ fontSize: '0.78rem', color: '#302A31' }}>
                          {formatIndianCurrency((item.mrpMinor || item.priceMinor || 0) / 100)} / {formatIndianCurrency((item.priceMinor || 0) / 100)}
                        </span>
                      </div>
                    ) : null}

                    {item.preferredSupplierName ? (
                      <div className="inv-mobile-spec-item">
                        <span className="inv-mobile-spec-label">Supplier</span>
                        <span className="inv-mobile-spec-val" style={{ fontSize: '0.78rem', color: '#746D75' }}>
                          {item.preferredSupplierName}
                        </span>
                      </div>
                    ) : isAuthorizedForCost ? (
                      <div className="inv-mobile-spec-item">
                        <span className="inv-mobile-spec-label">Unit Cost</span>
                        <span className="inv-mobile-spec-val" style={{ fontSize: '0.8rem', color: '#746D75' }}>
                          {formatIndianCurrency(item.costMinor / 100)}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {/* Mobile Expanded Variants Matrix */}
                  {(() => {
                    const itemVariants = (item.variants && item.variants.length > 0)
                      ? item.variants
                      : ((matchedGlobal?.variants && matchedGlobal.variants.length > 0) ? matchedGlobal.variants : []);
                    if (!expandedProductIds.has(item.id) || itemVariants.length === 0) return null;
                    return (
                      <div style={{ margin: '0.65rem 0', background: '#FAF9FA', border: '1px solid #DDD6DE', borderRadius: '8px', padding: '0.6rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.4rem', borderBottom: '1px solid #E8E3E8', paddingBottom: '0.3rem' }}>
                          <div style={{ fontWeight: 700, fontSize: '0.78rem', color: '#302A31' }}>
                            Variants Matrix for &ldquo;{item.name}&rdquo; ({itemVariants.length})
                          </div>
                          <div style={{ fontSize: '0.72rem', color: '#746D75' }}>
                            Total Stock: <strong>{currentUnits} {unit}</strong>
                          </div>
                        </div>
                        <div style={{ overflowX: 'auto' }}>
                          <table style={{ width: '100%', fontSize: '0.74rem', borderCollapse: 'collapse' }}>
                            <thead>
                              <tr style={{ background: '#F4F0F4', color: '#746D75', textAlign: 'left', borderBottom: '1px solid #DDD6DE' }}>
                                <th style={{ padding: '0.3rem 0.45rem' }}>Size</th>
                                <th style={{ padding: '0.3rem 0.45rem' }}>SKU</th>
                                <th style={{ padding: '0.3rem 0.45rem' }}>Barcode</th>
                                {isAuthorizedForCost && <th style={{ padding: '0.3rem 0.45rem' }}>Cost Price</th>}
                                <th style={{ padding: '0.3rem 0.45rem' }}>Selling Price</th>
                                <th style={{ padding: '0.3rem 0.45rem' }}>MRP</th>
                                <th style={{ padding: '0.3rem 0.45rem' }}>Stock</th>
                                <th style={{ padding: '0.3rem 0.45rem' }}>Status</th>
                                <th style={{ padding: '0.3rem 0.45rem', textAlign: 'right' }}>Actions</th>
                              </tr>
                            </thead>
                            <tbody>
                              {itemVariants.map((v: any, vIdx: number) => {
                                const vStockUnits = (v.stockMilli ?? 0) / 1000;
                                return (
                                  <tr key={v.id || vIdx} style={{ borderBottom: '1px solid #E8E3E8' }}>
                                    <td style={{ padding: '0.3rem 0.45rem', fontWeight: 600 }}>
                                      <span className="badge badge-slate" style={{ fontSize: '0.68rem' }}>{v.size || 'Free Size'}</span>
                                    </td>
                                    <td style={{ padding: '0.3rem 0.45rem', fontFamily: 'monospace', color: '#746D75' }}>{v.sku || '—'}</td>
                                    <td style={{ padding: '0.3rem 0.45rem', fontFamily: 'monospace', color: '#746D75' }}>{v.barcode || '—'}</td>
                                    {isAuthorizedForCost && (
                                      <td style={{ padding: '0.3rem 0.45rem', fontFamily: 'monospace', fontWeight: 600, color: '#302A31' }}>
                                        {v.costMinor ? formatIndianCurrency(v.costMinor / 100) : (item.costMinor ? formatIndianCurrency(item.costMinor / 100) : '—')}
                                      </td>
                                    )}
                                    <td style={{ padding: '0.3rem 0.45rem', fontWeight: 700, color: '#382A39' }}>
                                      {formatIndianCurrency((v.priceMinor ?? item.priceMinor ?? 0) / 100)}
                                    </td>
                                    <td style={{ padding: '0.3rem 0.45rem', color: '#746D75' }}>
                                      {v.mrpMinor ? formatIndianCurrency(v.mrpMinor / 100) : '—'}
                                    </td>
                                    <td style={{ padding: '0.3rem 0.45rem' }}>
                                      <span className={`badge ${vStockUnits > 0 ? 'badge-emerald' : 'badge-amber'}`}>
                                        {vStockUnits} {unit}
                                      </span>
                                    </td>
                                    <td style={{ padding: '0.3rem 0.45rem' }}>
                                      <span className={`badge ${v.active !== false && vStockUnits > 0 ? 'badge-emerald' : 'badge-amber'}`}>
                                        {v.active !== false && vStockUnits > 0 ? 'Active' : 'Inactive'}
                                      </span>
                                    </td>
                                    <td style={{ padding: '0.3rem 0.45rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                      <div style={{ display: 'inline-flex', gap: '4px', justifyContent: 'flex-end', alignItems: 'center' }}>
                                        <button
                                          type="button"
                                          className="btn-action-ghost"
                                          title={`View Stock Ledger for Size ${v.size || ''}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleOpenVariantLedger(item.id, v.id);
                                          }}
                                          style={{ padding: '2px 6px', fontSize: '0.68rem', borderRadius: '4px', border: '1px solid #DDD6DE', background: '#fff', cursor: 'pointer' }}
                                        >
                                          Ledger
                                        </button>
                                        <button
                                          type="button"
                                          title={`Adjust Stock for Size ${v.size || ''}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleOpenVariantAdjustment(item, v.id);
                                          }}
                                          style={{ padding: '2px 6px', fontSize: '0.68rem', borderRadius: '4px', border: '1px solid #49364A', background: '#49364A', color: '#fff', fontWeight: 600, cursor: 'pointer' }}
                                        >
                                          Adjust
                                        </button>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Actions Row */}
                  <div className="inv-mobile-actions-row">
                    <button
                      type="button"
                      className="inv-mobile-action-btn ledger"
                      title="View stock movement history for this item"
                      onClick={() => handleOpenItemLedger(item)}
                    >
                      <FileTextIcon size={13} />
                      <span>Ledger</span>
                    </button>
                    {isOwnerOrManager && (
                      <button
                        type="button"
                        className="inv-mobile-action-btn adjust"
                        title="Adjust physical or system stock"
                        onClick={() => {
                          setAdjustmentTargetItem(item);
                          setShowAdjustmentModal(true);
                        }}
                      >
                        <SlidersIcon size={13} />
                        <span>Adjust Stock</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {tableItems.length === 0 && !showOverviewSkeleton && !overviewError && (
              <div style={{ textAlign: 'center', padding: '2rem 1rem', color: '#A29AA3' }}>
                No items match your search or filter criteria.
              </div>
            )}
          </div>

          {/* Items Table */}
          <div className={`ledger-table-wrap ${mobileTableView === 'cards' ? 'mobile-hidden' : 'mobile-active'}`}>
            {showOverviewSkeleton ? (
              <TableSkeleton
                columns={overviewSkeletonColumns}
                rowCount={8}
                rowHeight={64}
                isSlow={isOverviewSlow}
                onCancel={() => {
                  if (tabAbortControllerRef.current) tabAbortControllerRef.current.abort();
                  setItemsLoading(false);
                  cancelOverviewSlow();
                }}
                loadingText="Loading stock items..."
              />
            ) : overviewError ? (
              <div className="inline-error-card-state">
                <div className="error-icon-box">
                  <AlertTriangleIcon size={24} />
                </div>
                <h4>Couldn't load stock items</h4>
                <p>{overviewError}</p>
                <button type="button" className="error-retry-btn" onClick={loadTableItems}>
                  Retry Loading
                </button>
              </div>
            ) : tableItems.length === 0 ? (
              <div className="table-empty-state">
                <div className="table-empty-icon-wrap">
                  <PackageIcon size={32} />
                </div>
                <h3>
                  {statusFilter === 'out_of_stock'
                    ? 'No Out of Stock Items'
                    : statusFilter === 'low_stock'
                      ? 'No Low Stock Items'
                      : statusFilter !== 'all' || categoryFilter !== 'ALL' || searchQuery
                        ? 'No Matching Items Found'
                        : 'No Items in Inventory'}
                </h3>
                <p>
                  {statusFilter === 'out_of_stock'
                    ? 'Great news! All products in your catalog are currently in stock. None are out of stock or negative.'
                    : statusFilter === 'low_stock'
                      ? 'All inventory items are currently above their minimum reorder levels.'
                      : 'No inventory items matched your current search or filter criteria.'}
                </p>
                {(statusFilter !== 'all' || categoryFilter !== 'ALL' || searchQuery) && (
                  <button
                    type="button"
                    className="reset-filter-btn"
                    onClick={() => {
                      setStatusFilter('all');
                      setCategoryFilter('ALL');
                      setSearchQuery('');
                      setPage(1);
                    }}
                  >
                    <RefreshCwIcon size={15} />
                    <span>Clear Filters & Show All Products ({stats?.totalActiveProducts ?? items.length})</span>
                  </button>
                )}
              </div>
            ) : (() => {
              const hasAnyVariants = tableItems.some((it) => {
                const mg = items?.find((g) => g.id === it.id);
                return (it.variants?.length || 0) > 0 || (mg?.variants?.length || 0) > 0;
              });
              const totalCols = (hasAnyVariants ? 14 : 13) + (isAuthorizedForCost ? 2 : 0);
              return (
                <table className={`inventory-data-table ${isOverviewRefreshing ? 'table-refreshing-dim' : 'skeleton-fade-in'}`}>
                  <thead>
                    <tr>
                      <th style={{ minWidth: '165px' }} className="col-sticky-prod">Product & Identifiers</th>
                      <th style={{ minWidth: '115px', textAlign: 'left', whiteSpace: 'nowrap' }}>Category</th>
                      <th style={{ minWidth: '75px', textAlign: 'center', whiteSpace: 'nowrap' }}>Location</th>
                      <th style={{ minWidth: '85px', textAlign: 'left', whiteSpace: 'nowrap' }}>Batch</th>
                      <th style={{ minWidth: '75px', textAlign: 'center', whiteSpace: 'nowrap' }}>Expiry</th>
                      <th style={{ minWidth: '65px', textAlign: 'center', whiteSpace: 'nowrap' }}>Pack</th>
                      {hasAnyVariants && <th style={{ minWidth: '95px', textAlign: 'center', whiteSpace: 'nowrap' }}>Variants</th>}
                      <th style={{ minWidth: '90px', textAlign: 'right' }}>Current Stock</th>
                      <th style={{ minWidth: '95px' }}>Status</th>
                      <th style={{ minWidth: '90px', textAlign: 'right' }}>Reorder Level</th>
                      {isAuthorizedForCost && <th style={{ minWidth: '75px', textAlign: 'right' }}>Unit Cost</th>}
                      <th style={{ minWidth: '75px', textAlign: 'right', whiteSpace: 'nowrap' }}>MRP</th>
                      <th style={{ minWidth: '80px', textAlign: 'right', whiteSpace: 'nowrap' }}>Sale Rate</th>
                      {isAuthorizedForCost && <th style={{ minWidth: '85px', textAlign: 'right' }}>Total Value</th>}
                      <th style={{ minWidth: '130px', textAlign: 'left' }}>Supplier</th>
                      <th style={{ minWidth: '130px', textAlign: 'right' }} className="col-sticky-actions">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tableItems.map((item) => {
                      const currentUnits = item.currentStockMilli / 1000;
                      const reorderUnits = (item.reorderMilli || 0) / 1000;
                      const unit = item.unit || 'pcs';
                      const matchedGlobal = items?.find((it) => it.id === item.id);
                      const itemVariants = (item.variants && item.variants.length > 0)
                        ? item.variants
                        : ((matchedGlobal?.variants && matchedGlobal.variants.length > 0) ? matchedGlobal.variants : []);

                      return (
                        <React.Fragment key={item.id}>
                          <tr className="item-row">
                            <td style={{ minWidth: '165px', maxWidth: '220px' }} className="col-sticky-prod">
                              <div className="item-cell-title" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.name}</div>
                              <div className="item-cell-sub" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {[
                                  item.company || null,
                                  item.sku ? `SKU: ${item.sku}` : null,
                                  item.hsn ? `HSN: ${item.hsn}` : null,
                                  item.unitsPerPack && item.unitsPerPack > 1 ? `Pack: ${item.unitsPerPack}'s` : null,
                                  item.barcode ? `Barcode: ${item.barcode}` : null,
                                ].filter(Boolean).join(' • ')}
                              </div>
                            </td>
                            <td style={{ minWidth: '115px', textAlign: 'left', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                              {(() => {
                                const catName = item.category || 'General';
                                const catLower = catName.toLowerCase();
                                let catClass = '';
                                if (catLower.includes('grain') || catLower.includes('staple') || catLower.includes('rice') || catLower.includes('dal') || catLower.includes('atta')) catClass = 'cat-grains';
                                else if (catLower.includes('dairy') || catLower.includes('milk') || catLower.includes('curd') || catLower.includes('paneer') || catLower.includes('cheese')) catClass = 'cat-dairy';
                                else if (catLower.includes('snack') || catLower.includes('biscuit') || catLower.includes('cookie') || catLower.includes('bakery') || catLower.includes('chip')) catClass = 'cat-snacks';
                                else if (catLower.includes('grocer') || catLower.includes('oil') || catLower.includes('spice') || catLower.includes('masala')) catClass = 'cat-groceries';
                                else if (catLower.includes('beverage') || catLower.includes('drink') || catLower.includes('juice') || catLower.includes('tea') || catLower.includes('coffee')) catClass = 'cat-beverages';

                                const matched = categoriesList?.find((c) => c.name.toLowerCase() === catLower);
                                const titleText = matched && matched.parentName ? `${matched.parentName} → ${catName}` : catName;

                                return (
                                  <span className={`category-pill ${catClass}`} title={titleText}>
                                    <TagIcon size={11} style={{ opacity: 0.65, flexShrink: 0 }} />
                                    <span>{catName}</span>
                                  </span>
                                );
                              })()}
                            </td>
                            <td style={{ textAlign: 'center', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                              {item.stockLocation ? (
                                <span
                                  style={{
                                    display: 'inline-block',
                                    padding: '0.18rem 0.55rem',
                                    borderRadius: '6px',
                                    background: '#F4F0F4',
                                    border: '1px solid #DDD6DE',
                                    color: '#302A31',
                                    fontSize: '0.76rem',
                                    fontWeight: 700,
                                  }}
                                >
                                  {item.stockLocation}
                                </span>
                              ) : (
                                <span style={{ color: '#A29AA3', fontSize: '0.78rem' }}>--</span>
                              )}
                            </td>
                            <td style={{ textAlign: 'left', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                              {item.batchNo ? (
                                <span style={{ fontSize: '0.78rem', fontWeight: 600, color: '#302A31', fontFamily: 'monospace' }}>
                                  {item.batchNo}
                                </span>
                              ) : (
                                <span style={{ color: '#A29AA3', fontSize: '0.78rem' }}>--</span>
                              )}
                            </td>
                            <td style={{ textAlign: 'center', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                              {item.expiry ? (
                                <span style={{ fontSize: '0.78rem', fontWeight: 600, color: '#302A31', fontVariantNumeric: 'tabular-nums' }}>
                                  {formatExpiry(item.expiry)}
                                </span>
                              ) : (
                                <span style={{ color: '#A29AA3', fontSize: '0.78rem' }}>--</span>
                              )}
                            </td>
                            <td style={{ textAlign: 'center', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                              <span style={{ fontSize: '0.78rem', fontWeight: 600, color: '#746D75' }}>
                                {item.unitsPerPack ? `${item.unitsPerPack}'s` : "1's"}
                              </span>
                            </td>
                            {hasAnyVariants && (
                              <td style={{ textAlign: 'center', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                                {itemVariants.length > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => toggleProductExpand(item.id)}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px',
                                      padding: '0.2rem 0.55rem',
                                      borderRadius: '12px',
                                      border: '1px solid #DDD6DE',
                                      background: expandedProductIds.has(item.id) ? '#382A39' : '#eef2ff',
                                      color: expandedProductIds.has(item.id) ? '#ffffff' : '#382A39',
                                      fontSize: '0.74rem',
                                      fontWeight: 700,
                                      cursor: 'pointer',
                                      transition: 'all 0.15s ease',
                                    }}
                                    title="Click to view all variant sizes and colours"
                                  >
                                    <span>{itemVariants.length} Variant{itemVariants.length !== 1 ? 's' : ''}</span>
                                    <span style={{ fontSize: '0.65rem' }}>{expandedProductIds.has(item.id) ? '▲' : '▼'}</span>
                                  </button>
                                ) : (
                                  <span style={{ color: '#A29AA3', fontSize: '0.75rem' }}>—</span>
                                )}
                              </td>
                            )}
                            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                              <span
                                className={`stock-number-pill ${currentUnits < 0 ? 'negative' : currentUnits === 0 ? 'zero' : ''
                                  }`}
                              >
                                {(() => {
                                  const pack = item.unitsPerPack && item.unitsPerPack > 1 ? item.unitsPerPack : 1;
                                  const { packs, units } = splitQty(item.currentStockMilli, pack);
                                  return pack > 1 && units !== 0
                                    ? `${packs} packs ${units} units`
                                    : `${packs} pack${Math.abs(packs) === 1 ? '' : 's'}`;
                                })()}
                              </span>
                            </td>
                            <td>
                              {(() => {
                                const status = determineStockStatus(currentUnits, reorderUnits);
                                return (
                                  <span
                                    className={`status-pill ${status === 'negative_stock'
                                      ? 'purple'
                                      : status === 'out_of_stock'
                                        ? 'red'
                                        : status === 'low_stock'
                                          ? 'amber'
                                          : 'green'
                                      }`}
                                  >
                                    {status === 'negative_stock'
                                      ? 'Negative Stock'
                                      : status === 'out_of_stock'
                                        ? 'Out of Stock'
                                        : status === 'low_stock'
                                          ? 'Low Stock'
                                          : 'In Stock'}
                                  </span>
                                );
                              })()}
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              {reorderUnits > 0 ? (
                                <span
                                  className="editable-reorder-link"
                                  title="Click to change reorder point"
                                  onClick={() => {
                                    setReorderTargetItem(item);
                                    setShowReorderModal(true);
                                  }}
                                >
                                  {formatStockQuantity(reorderUnits, unit)}
                                  <Edit3Icon size={12} style={{ display: 'inline', marginLeft: 4, verticalAlign: 'middle', opacity: 0.7 }} />
                                </span>
                              ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
                                  <button
                                    type="button"
                                    className="btn-configure-tag"
                                    onClick={() => {
                                      setReorderTargetItem(item);
                                      setShowReorderModal(true);
                                    }}
                                  >
                                    + Set Reorder
                                  </button>
                                  <span style={{ fontSize: '0.68rem', color: 'var(--text-dim)' }}>Not Configured</span>
                                </div>
                              )}
                            </td>

                            {isAuthorizedForCost && (
                              <td style={{ textAlign: 'right', color: '#746D75', fontVariantNumeric: 'tabular-nums' }}>
                                {formatIndianCurrency(item.costMinor / 100)}
                              </td>
                            )}
                            <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: '#302A31', fontWeight: 600 }}>
                              {formatIndianCurrency((item.mrpMinor || item.priceMinor || 0) / 100)}
                            </td>
                            <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: '#49364A', fontWeight: 600 }}>
                              {formatIndianCurrency((item.priceMinor || 0) / 100)}
                            </td>
                            {isAuthorizedForCost && (
                              <td style={{ textAlign: 'right', fontWeight: 600, color: '#302A31', fontVariantNumeric: 'tabular-nums' }}>
                                {formatIndianCurrency((item.stockValueMinor || 0) / 100)}
                              </td>
                            )}
                            <td style={{ minWidth: '130px', maxWidth: '180px' }}>
                              {item.preferredSupplierName ? (
                                <span
                                  className="supplier-chip"
                                  title={item.preferredSupplierPhone ? `${item.preferredSupplierName} • Phone: ${item.preferredSupplierPhone}` : item.preferredSupplierName}
                                >
                                  <Building2Icon size={12} style={{ flexShrink: 0, opacity: 0.75 }} />
                                  <span className="supplier-name-text">{item.preferredSupplierName}</span>
                                </span>
                              ) : (
                                <span style={{ color: 'var(--text-dim)', fontSize: '0.8rem', paddingLeft: '0.25rem' }}>--</span>
                              )}
                            </td>
                            <td style={{ textAlign: 'right' }} className="col-sticky-actions">
                              <div className="table-actions-cluster">
                                <button
                                  type="button"
                                  className="btn-action-small"
                                  title="View stock movement history for this item"
                                  onClick={() => handleOpenItemLedger(item)}
                                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                                >
                                  <FileTextIcon size={13} /> Ledger
                                </button>
                                {isOwnerOrManager && (
                                  <button
                                    type="button"
                                    className="btn-action-small primary"
                                    title="Adjust physical or system stock"
                                    onClick={() => {
                                      setAdjustmentTargetItem(item);
                                      setShowAdjustmentModal(true);
                                    }}
                                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                                  >
                                    <SlidersIcon size={13} /> Adjust
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                          {expandedProductIds.has(item.id) && itemVariants.length > 0 && (
                            <tr key={`variants-subtable-${item.id}`} style={{ background: '#FAF9FA' }}>
                              <td colSpan={totalCols} style={{ padding: '0.65rem 1rem 0.85rem 2.2rem' }}>
                                <div style={{ background: '#ffffff', border: '1px solid #DDD6DE', borderRadius: '8px', padding: '0.75rem', boxShadow: '0 2px 4px rgba(0,0,0,0.04)' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem', borderBottom: '1px solid #E8E3E8', paddingBottom: '0.4rem' }}>
                                    <div style={{ fontWeight: 700, fontSize: '0.82rem', color: '#302A31', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                      <span> Variants Matrix for &ldquo;{item.name}&rdquo;</span>
                                      <span style={{ fontSize: '0.75rem', fontWeight: 500, color: '#746D75' }}>({itemVariants.length} Variants)</span>
                                    </div>
                                    <div style={{ fontSize: '0.75rem', color: '#746D75' }}>
                                      Total Stock: <strong>{currentUnits} {unit}</strong>
                                    </div>
                                  </div>
                                  <div style={{ overflowX: 'auto' }}>
                                    <table style={{ width: '100%', fontSize: '0.78rem', borderCollapse: 'collapse' }}>
                                      <thead>
                                        <tr style={{ background: '#F4F0F4', color: '#746D75', textAlign: 'left', borderBottom: '1px solid #DDD6DE' }}>
                                          <th style={{ padding: '0.35rem 0.55rem' }}>Size</th>
                                          <th style={{ padding: '0.35rem 0.55rem' }}>SKU</th>
                                          <th style={{ padding: '0.35rem 0.55rem' }}>Barcode</th>
                                          {isAuthorizedForCost && <th style={{ padding: '0.35rem 0.55rem' }}>Cost Price</th>}
                                          <th style={{ padding: '0.35rem 0.55rem' }}>Selling Price</th>
                                          <th style={{ padding: '0.35rem 0.55rem' }}>MRP</th>
                                          <th style={{ padding: '0.35rem 0.55rem' }}>Stock</th>
                                          <th style={{ padding: '0.35rem 0.55rem' }}>Status</th>
                                          <th style={{ padding: '0.35rem 0.55rem', textAlign: 'right' }}>Actions</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {itemVariants.map((v: any, vIdx: number) => {
                                          const vStockUnits = (v.stockMilli ?? 0) / 1000;
                                          return (
                                            <tr key={v.id || vIdx} style={{ borderBottom: '1px solid #F4F0F4' }}>
                                              <td style={{ padding: '0.35rem 0.55rem', fontWeight: 600 }}>
                                                <span className="badge badge-slate" style={{ fontSize: '0.72rem' }}>{v.size || 'Free Size'}</span>
                                              </td>
                                              <td style={{ padding: '0.35rem 0.55rem', fontFamily: 'monospace', color: '#746D75' }}>{v.sku || '—'}</td>
                                              <td style={{ padding: '0.35rem 0.55rem', fontFamily: 'monospace', color: '#746D75' }}>{v.barcode || '—'}</td>
                                              {isAuthorizedForCost && (
                                                <td style={{ padding: '0.35rem 0.55rem', fontFamily: 'monospace', fontWeight: 600, color: '#302A31' }}>
                                                  {v.costMinor ? formatIndianCurrency(v.costMinor / 100) : (item.costMinor ? formatIndianCurrency(item.costMinor / 100) : '—')}
                                                </td>
                                              )}
                                              <td style={{ padding: '0.35rem 0.55rem', fontWeight: 700, color: '#382A39' }}>
                                                {formatIndianCurrency((v.priceMinor ?? item.priceMinor ?? 0) / 100)}
                                              </td>
                                              <td style={{ padding: '0.35rem 0.55rem', color: '#746D75' }}>
                                                {v.mrpMinor ? formatIndianCurrency(v.mrpMinor / 100) : '—'}
                                              </td>
                                              <td style={{ padding: '0.35rem 0.55rem' }}>
                                                <span className={`badge ${vStockUnits > 0 ? 'badge-emerald' : 'badge-amber'}`}>
                                                  {vStockUnits} {unit}
                                                </span>
                                              </td>
                                              <td style={{ padding: '0.35rem 0.55rem' }}>
                                                <span className={`badge ${v.active !== false && vStockUnits > 0 ? 'badge-emerald' : 'badge-amber'}`}>
                                                  {v.active !== false && vStockUnits > 0 ? 'Active' : 'Inactive'}
                                                </span>
                                              </td>
                                              <td style={{ padding: '0.35rem 0.55rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                                <div style={{ display: 'inline-flex', gap: '6px', justifyContent: 'flex-end', alignItems: 'center' }}>
                                                  <button
                                                    type="button"
                                                    className="btn-action-ghost"
                                                    title={`View Stock Ledger for Size ${v.size || ''}`}
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      handleOpenVariantLedger(item.id, v.id);
                                                    }}
                                                    style={{
                                                      padding: '3px 8px',
                                                      fontSize: '0.72rem',
                                                      borderRadius: '5px',
                                                      border: '1px solid #DDD6DE',
                                                      background: '#ffffff',
                                                      cursor: 'pointer',
                                                    }}
                                                  >
                                                    Ledger
                                                  </button>
                                                  <button
                                                    type="button"
                                                    title={`Adjust Stock for Size ${v.size || ''}`}
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      handleOpenVariantAdjustment(item, v.id);
                                                    }}
                                                    style={{
                                                      padding: '3px 8px',
                                                      fontSize: '0.72rem',
                                                      borderRadius: '5px',
                                                      border: '1px solid #49364A',
                                                      background: '#49364A',
                                                      color: '#ffffff',
                                                      fontWeight: 600,
                                                      cursor: 'pointer',
                                                    }}
                                                  >
                                                    Adjust
                                                  </button>
                                                </div>
                                              </td>
                                            </tr>
                                          );
                                        })}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                    {isOverviewRefreshing && (
                      <>
                        {Array.from({ length: 3 }).map((_, rIdx) => (
                          <tr
                            key={`more-skel-${rIdx}`}
                            className="table-skeleton-row"
                            style={{
                              height: 64,
                              opacity: rIdx === 2 ? 0.5 : 0.85,
                            }}
                          >
                            {overviewSkeletonColumns.map((col, cIdx) => (
                              <td
                                key={`more-skel-${rIdx}-${cIdx}`}
                                style={{
                                  width: col.width,
                                  minWidth: col.minWidth,
                                  textAlign: col.align || 'left',
                                  padding: '0.65rem 0.85rem',
                                }}
                              >
                                {col.renderSkeleton ? (
                                  col.renderSkeleton(rIdx)
                                ) : (
                                  <Skeleton
                                    width={`${Math.floor(65 + ((rIdx * 19 + cIdx * 13) % 30))}%`}
                                    height={14}
                                    radius={4}
                                  />
                                )}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </>
                    )}
                  </tbody>
                </table>
              );
            })()}
            {isOverviewRefreshing && tableItems.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '10px 0', color: '#746D75', fontSize: '13px' }}>
                <div className="slow-load-spinner" style={{ width: 14, height: 14, borderTopColor: '#49364A', borderColor: '#E8E3E8' }} />
                <span>Loading 25 more…</span>
              </div>
            )}
          </div>

          {/* Modern Unified Pagination */}
          <Pagination
            currentPage={page}
            totalItems={totalItems}
            pageSize={pageSize}
            onPageChange={(p) => setPage(p)}
            onPageSizeChange={(sz) => {
              setPageSize(sz);
              setPage(1);
            }}
            pageSizeOptions={[8, 10, 15, 20, 50]}
            itemLabel="products"
          />
        </div>
      )}

      {/* SUB-VIEW 2: Stock Movement Ledger */}
      {activeSubTab === 'ledger' && (
        <div className="inv-subview-content">
          <StockLedgerView
            initialItemId={selectedLedgerItemId}
            initialVariantId={selectedLedgerVariantId}
            items={items}
          />
        </div>
      )}

      {/* SUB-VIEW 3: Physical Stock Counts */}
      {activeSubTab === 'counts' && (
        <div className="inv-subview-content">
          <PhysicalStockCountView
            categories={categories}
            categoriesList={categoriesList}
            userRole={userRole}
            onInventoryUpdated={handleRefreshAll}
            showToast={showToast}
          />
        </div>
      )}

      {/* SUB-VIEW 9: Supplier Orders */}
      {activeSubTab === 'supplier_orders' && (
        <div className="inv-subview-content">
          <SupplierOrdersView
            items={items}
            suppliers={suppliers}
            onNavigateToPurchases={(supId) => onNavigateToPurchases?.(supId)}
            showToast={showToast}
          />
        </div>
      )}

      <SupplierOrderModal
        isOpen={showReplenishOrderModal}
        onClose={() => setShowReplenishOrderModal(false)}
        items={items}
        suppliers={suppliers}
        initialLines={replenishOrderDraft.lines}
        initialSupplierId={replenishOrderDraft.supplierId}
        initialNotes={replenishOrderDraft.notes}
        onCreated={() => setActiveSubTab('supplier_orders')}
        showToast={showToast}
      />

      {showAdjustmentModal && (
        <StockAdjustmentModal
          isOpen={showAdjustmentModal}
          onClose={() => {
            setShowAdjustmentModal(false);
            setAdjustmentTargetVariantId(null);
          }}
          onSuccess={handleAdjustmentSuccess}
          items={items}
          preselectedItem={adjustmentTargetItem}
          preselectedVariantId={adjustmentTargetVariantId}
          userRole={userRole}
          allowNegativeStock={allowNegativeStock}
        />
      )}

      {/* Reorder Config Modal */}
      {showReorderModal && reorderTargetItem && (
        <ReorderConfigModal
          isOpen={showReorderModal}
          onClose={() => {
            setShowReorderModal(false);
            setReorderTargetItem(null);
          }}
          onSuccess={handleReorderSuccess}
          item={reorderTargetItem}
          suppliers={suppliers}
        />
      )}
    </div>
  );
};
