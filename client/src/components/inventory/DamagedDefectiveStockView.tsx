import React, { useState, useEffect, useCallback } from 'react';
import type { Item, Party, Role, DamagedStockItem, DamagedStockStats } from '../../api.ts';
import { fetchDamagedStock, fetchDamagedStockStats, scrapDamagedStock } from '../../api.ts';
import { DamagedStockModal } from './DamagedStockModal.tsx';
import { SupplierReturnModal } from './SupplierReturnModal.tsx';
import {
  AlertOctagonIcon,
  AlertTriangleIcon,
  PlusIcon,
  RotateCcwIcon,
  ClockIcon,
  TruckIcon,
  CheckCircleIcon,
  Trash2Icon,
  SearchIcon,
  EyeIcon,
} from './InventoryIcons.tsx';
import { Pagination } from '../common/Pagination.tsx';
import { StatCard } from '../common/BentoUI.tsx';

interface DamagedDefectiveStockViewProps {
  items: Item[];
  suppliers: Party[];
  userRole?: Role;
  onInventoryUpdated: () => void;
  showToast: (msg: string) => void;
  onNavigateToReturns?: () => void;
}

export const DamagedDefectiveStockView: React.FC<DamagedDefectiveStockViewProps> = ({
  items,
  suppliers,
  userRole,
  onInventoryUpdated,
  showToast,
  onNavigateToReturns,
}) => {
  const [damagedItems, setDamagedItems] = useState<DamagedStockItem[]>([]);
  const [stats, setStats] = useState<DamagedStockStats | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [search, setSearch] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [classificationFilter, setClassificationFilter] = useState<string>('ALL');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);

  const [isRecordModalOpen, setIsRecordModalOpen] = useState<boolean>(false);
  const [isReturnModalOpen, setIsReturnModalOpen] = useState<boolean>(false);
  const [selectedForReturn, setSelectedForReturn] = useState<DamagedStockItem | null>(null);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [stockRes, statsRes] = await Promise.all([
        fetchDamagedStock({
          search: search || undefined,
          status: statusFilter !== 'ALL' ? statusFilter : undefined,
          classification: classificationFilter !== 'ALL' ? classificationFilter : undefined,
        }),
        fetchDamagedStockStats(),
      ]);
      setDamagedItems(stockRes.damagedStock || []);
      setStats(statsRes.stats || null);
    } catch (err: any) {
      showToast(err.message || 'Failed to load damaged stock data.');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, classificationFilter, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const formatDate = (val?: string | Date | null) => {
    if (!val) return '—';
    try {
      const d = new Date(val);
      if (isNaN(d.getTime())) return String(val);
      return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    } catch {
      return String(val);
    }
  };

  const handleScrap = async (item: DamagedStockItem) => {
    const dmgNum = item.damageNumber || item.damage_number;
    const name = item.itemName || item.item_name;
    if (!window.confirm(`Are you sure you want to write off / scrap ${dmgNum} (${name})?`)) {
      return;
    }
    const reason = window.prompt('Enter scrap / disposal reason:', 'Total fabric tear / non-recoverable defect');
    if (reason === null) return;

    try {
      await scrapDamagedStock(item.id, reason);
      showToast(`Damaged item ${dmgNum} written off.`);
      loadData();
      onInventoryUpdated();
    } catch (err: any) {
      showToast(err.message || 'Failed to scrap damaged item.');
    }
  };

  const handleInitiateReturn = (item: DamagedStockItem) => {
    setSelectedForReturn(item);
    setIsReturnModalOpen(true);
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'DAMAGED':
        return <span style={{ backgroundColor: '#fee2e2', color: '#b91c1c', padding: '0.2rem 0.6rem', borderRadius: '9999px', fontSize: '0.75rem', fontWeight: 600 }}>Damaged</span>;
      case 'DEFECTIVE':
        return <span style={{ backgroundColor: '#fef3c7', color: '#b45309', padding: '0.2rem 0.6rem', borderRadius: '9999px', fontSize: '0.75rem', fontWeight: 600 }}>Defective</span>;
      case 'RETURN_PENDING':
        return <span style={{ backgroundColor: '#e0e7ff', color: '#4338ca', padding: '0.2rem 0.6rem', borderRadius: '9999px', fontSize: '0.75rem', fontWeight: 600 }}>Return Pending</span>;
      case 'SENT_TO_SUPPLIER':
        return <span style={{ backgroundColor: '#f3e8ff', color: '#7e22ce', padding: '0.2rem 0.6rem', borderRadius: '9999px', fontSize: '0.75rem', fontWeight: 600 }}>Sent to Supplier</span>;
      case 'REPLACEMENT_PENDING':
        return <span style={{ backgroundColor: '#ffedd5', color: '#c2410c', padding: '0.2rem 0.6rem', borderRadius: '9999px', fontSize: '0.75rem', fontWeight: 600 }}>Replacement Pending</span>;
      case 'SCRAPPED':
        return <span style={{ backgroundColor: '#f3f4f6', color: '#4b5563', padding: '0.2rem 0.6rem', borderRadius: '9999px', fontSize: '0.75rem', fontWeight: 600 }}>Written Off</span>;
      case 'RESOLVED':
        return <span style={{ backgroundColor: '#d1fae5', color: '#065f46', padding: '0.2rem 0.6rem', borderRadius: '9999px', fontSize: '0.75rem', fontWeight: 600 }}>Resolved</span>;
      default:
        return <span>{status}</span>;
    }
  };

  const damagedQty = (((stats?.damagedQtyMilli ?? stats?.damaged_qty_milli ?? 0) / 1000)).toFixed(1);
  const defectiveQty = (((stats?.defectiveQtyMilli ?? stats?.defective_qty_milli ?? 0) / 1000)).toFixed(1);
  const returnPendingQty = (((stats?.returnPendingQtyMilli ?? stats?.return_pending_qty_milli ?? 0) / 1000)).toFixed(1);
  const sentToSupplierQty = (((stats?.sentToSupplierQtyMilli ?? stats?.sent_to_supplier_qty_milli ?? 0) / 1000)).toFixed(1);
  const resolvedQty = (((stats?.resolvedQtyMilli ?? stats?.resolved_qty_milli ?? 0) / 1000)).toFixed(1);
  const scrappedQty = (((stats?.scrappedQtyMilli ?? stats?.scrapped_qty_milli ?? 0) / 1000)).toFixed(1);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', minHeight: '100%' }}>
      {/* Bento 3D Header Card */}
      <div className="cat-bento-header-card bento-card-3d" style={{ marginBottom: 0 }}>
        <div className="cat-bento-header-content">
          <div className="cat-bento-title-group">
            <div className="cat-bento-icon-box" style={{ background: '#FEF2F2', color: '#DC2626', borderColor: '#FECACA' }}>
              <AlertOctagonIcon size={20} color="#DC2626" />
            </div>
            <div>
              <div className="cat-bento-title-row" style={{ margin: 0, marginBottom: '2px', gap: '8px' }}>
                <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#10302C', margin: 0 }}>
                  Damaged &amp; Defective Stock
                </h2>
                <span className="cat-badge-live-sync">
                  <span className="live-indicator-dot"></span>
                  Live Audit
                </span>
              </div>
              <p className="cat-bento-subtitle" style={{ margin: 0 }}>
                Batch damage tracking, defect isolation, expiry/scrap write-offs, and supplier return initiation
              </p>
            </div>
          </div>

          <div className="cat-bento-header-actions">
            <button
              type="button"
              onClick={() => setIsRecordModalOpen(true)}
              style={{
                padding: '0.6rem 1.15rem',
                backgroundColor: '#DC2626',
                color: '#FFFFFF',
                border: '1px solid #B91C1C',
                borderRadius: '10px',
                fontWeight: 600,
                fontSize: '0.85rem',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.5rem',
                boxShadow: '0 2px 6px rgba(220, 38, 38, 0.22)',
              }}
            >
              <PlusIcon size={16} color="#FFFFFF" /> Record Damaged / Defective Stock
            </button>
          </div>
        </div>
      </div>

      {/* Bento 3D KPI Grid (3x2) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: '16px',
        }}
      >
        <StatCard
          icon={<AlertTriangleIcon size={16} />}
          iconVariant="red"
          label="DAMAGED STOCK"
          statusPill={{ text: `${stats?.damagedCount ?? stats?.damaged_count ?? 0} Incidents`, variant: 'red' }}
          count={<>{damagedQty} <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#647A77' }}>units</span></>}
          countColor={Number(damagedQty) > 0 ? '#DC2626' : '#10302C'}
          hint={statusFilter === 'DAMAGED' ? '✓ Filter active (Click to reset)' : 'Physical / transit damage'}
          isSelected={statusFilter === 'DAMAGED'}
          useSansFont={true}
          onClick={() => setStatusFilter((prev) => (prev === 'DAMAGED' ? 'ALL' : 'DAMAGED'))}
        />

        <StatCard
          icon={<AlertOctagonIcon size={16} />}
          iconVariant="amber"
          label="DEFECTIVE STOCK"
          statusPill={{ text: `${stats?.defectiveCount ?? stats?.defective_count ?? 0} Incidents`, variant: 'amber' }}
          count={<>{defectiveQty} <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#647A77' }}>units</span></>}
          countColor={Number(defectiveQty) > 0 ? '#D97706' : '#10302C'}
          hint={statusFilter === 'DEFECTIVE' ? '✓ Filter active (Click to reset)' : 'Quality / seal defects'}
          isSelected={statusFilter === 'DEFECTIVE'}
          useSansFont={true}
          onClick={() => setStatusFilter((prev) => (prev === 'DEFECTIVE' ? 'ALL' : 'DEFECTIVE'))}
        />

        <StatCard
          icon={<ClockIcon size={16} />}
          iconVariant="indigo"
          label="RETURN PENDING"
          statusPill={{ text: 'Queue', variant: 'indigo' }}
          count={<>{returnPendingQty} <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#647A77' }}>units</span></>}
          countColor={Number(returnPendingQty) > 0 ? '#4338CA' : '#10302C'}
          hint={statusFilter === 'RETURN_PENDING' ? '✓ Filter active (Click to reset)' : 'Ready for supplier dispatch'}
          isSelected={statusFilter === 'RETURN_PENDING'}
          useSansFont={true}
          onClick={() => setStatusFilter((prev) => (prev === 'RETURN_PENDING' ? 'ALL' : 'RETURN_PENDING'))}
        />

        <StatCard
          icon={<TruckIcon size={16} />}
          iconVariant="amber"
          label="SENT TO SUPPLIER"
          statusPill={{ text: 'In Transit', variant: 'amber' }}
          count={<>{sentToSupplierQty} <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#647A77' }}>units</span></>}
          countColor={Number(sentToSupplierQty) > 0 ? '#EA580C' : '#10302C'}
          hint={statusFilter === 'SENT_TO_SUPPLIER' ? '✓ Filter active (Click to reset)' : 'Awaiting replacement / credit'}
          isSelected={statusFilter === 'SENT_TO_SUPPLIER'}
          useSansFont={true}
          onClick={() => setStatusFilter((prev) => (prev === 'SENT_TO_SUPPLIER' ? 'ALL' : 'SENT_TO_SUPPLIER'))}
        />

        <StatCard
          icon={<CheckCircleIcon size={16} />}
          iconVariant="green"
          label="RESOLVED / REPLACED"
          statusPill={{ text: 'Done', variant: 'green' }}
          count={<>{resolvedQty} <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#647A77' }}>units</span></>}
          countColor={Number(resolvedQty) > 0 ? '#15803D' : '#10302C'}
          hint={statusFilter === 'RESOLVED' ? '✓ Filter active (Click to reset)' : 'Completed workflows'}
          isSelected={statusFilter === 'RESOLVED'}
          useSansFont={true}
          onClick={() => setStatusFilter((prev) => (prev === 'RESOLVED' ? 'ALL' : 'RESOLVED'))}
        />

        <StatCard
          icon={<Trash2Icon size={16} />}
          iconVariant="slate"
          label="WRITTEN OFF / SCRAP"
          statusPill={{ text: 'Write-off', variant: 'slate' }}
          count={<>{scrappedQty} <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#647A77' }}>units</span></>}
          countColor="#10302C"
          hint={statusFilter === 'SCRAPPED' ? '✓ Filter active (Click to reset)' : 'Loss recognized'}
          isSelected={statusFilter === 'SCRAPPED'}
          useSansFont={true}
          onClick={() => setStatusFilter((prev) => (prev === 'SCRAPPED' ? 'ALL' : 'SCRAPPED'))}
        />
      </div>

      {/* Bento 3D Filter Toolbar */}
      <div className="inventory-toolbar-card bento-card-3d" style={{ marginBottom: 0 }}>
        <div className="toolbar-top-row" style={{ marginBottom: 0 }}>
          <div className="search-box-wrap" style={{ flex: 1, minWidth: '240px' }}>
            <SearchIcon size={16} className="search-icon" />
            <input
              type="text"
              className="search-input-styled"
              placeholder="Search by Ref #, Product, SKU, Batch..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div className="toolbar-actions-group">
            <select
              className="filter-select-styled"
              value={classificationFilter}
              onChange={(e) => setClassificationFilter(e.target.value)}
            >
              <option value="ALL">All Classifications</option>
              <option value="DAMAGED">Damaged Only</option>
              <option value="DEFECTIVE">Defective Only</option>
            </select>

            <select
              className="filter-select-styled"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="ALL">All Statuses</option>
              <option value="DAMAGED">Damaged</option>
              <option value="DEFECTIVE">Defective</option>
              <option value="RETURN_PENDING">Return Pending</option>
              <option value="SENT_TO_SUPPLIER">Sent to Supplier</option>
              <option value="REPLACEMENT_PENDING">Replacement Pending</option>
              <option value="SCRAPPED">Written Off / Scrapped</option>
              <option value="RESOLVED">Resolved</option>
            </select>

            <button
              type="button"
              className="btn-action-small"
              onClick={loadData}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', padding: '0.52rem 0.9rem', fontWeight: 600 }}
            >
              <RotateCcwIcon size={14} /> Refresh
            </button>
          </div>
        </div>
      </div>

      {/* Bento 3D Data Table */}
      <div className="ledger-table-wrap bento-card-3d">
        <table className="inventory-data-table" style={{ textAlign: 'left' }}>
          <thead>
            <tr>
              <th>Damage Ref</th>
              <th>Product &amp; Attributes</th>
              <th>Affected Qty</th>
              <th>Reason / Defect</th>
              <th>Supplier</th>
              <th>Status</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} style={{ padding: '2rem', textAlign: 'center', color: '#94a9a5' }}>
                  Loading damaged stock records...
                </td>
              </tr>
            ) : damagedItems.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ padding: '2.5rem', textAlign: 'center', color: '#94a9a5' }}>
                  No damaged or defective stock found matching current filters.
                </td>
              </tr>
            ) : (
              (() => {
                const startIdx = (page - 1) * pageSize;
                const paginatedItems = damagedItems.slice(startIdx, startIdx + pageSize);
                return paginatedItems.map((item) => (
                  <tr key={item.id} style={{ borderBottom: '1px solid #eef5f3' }}>
                    <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top' }}>
                      <div style={{ fontWeight: 700, color: '#10302c' }}>{item.damageNumber || item.damage_number}</div>
                      <div style={{ fontSize: '0.75rem', color: '#b45309', fontWeight: 600 }}>Cust Return: {formatDate(item.damageDate || item.damage_date)}</div>
                    </td>
                    <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top' }}>
                      <div style={{ fontWeight: 600, color: '#10302c' }}>{item.itemName || item.item_name}</div>
                      <div style={{ fontSize: '0.75rem', color: '#647a77', display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.2rem' }}>
                        {item.sku && <span>SKU: {item.sku}</span>}
                        {(item.rollNo || item.roll_no) && <span style={{ backgroundColor: '#eef5f3', padding: '0.1rem 0.4rem', borderRadius: '4px' }}>Roll: {item.rollNo || item.roll_no}</span>}
                        {(item.batchNo || item.batch_no) && <span style={{ backgroundColor: '#eef5f3', padding: '0.1rem 0.4rem', borderRadius: '4px' }}>Batch: {item.batchNo || item.batch_no}</span>}
                        {item.size && <span>Size: {item.size}</span>}
                        {item.colour && <span>Color: {item.colour}</span>}
                      </div>
                    </td>
                    <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top' }}>
                      <strong style={{ color: '#dc2626' }}>
                        {(((item.qtyMilli ?? item.qty_milli ?? 0) / 1000)).toFixed(2)} {item.unit}
                      </strong>
                    </td>
                    <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top' }}>
                      <div style={{ fontWeight: 500, color: '#2b4a46' }}>{item.damageReason || item.damage_reason}</div>
                      {item.notes && <div style={{ fontSize: '0.75rem', color: '#647a77', marginTop: '0.2rem' }}>{item.notes}</div>}
                    </td>
                    <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top' }}>
                      <div style={{ color: '#2b4a46', fontWeight: 600 }}>{item.supplierName || item.supplier_name || '—'}</div>
                      {(item.supplierReturnDate || item.supplier_return_date) && (
                        <div style={{ fontSize: '0.75rem', color: '#2563eb' }}>
                          Shop Return: {formatDate(item.supplierReturnDate || item.supplier_return_date)} ({item.supplierReturnNumber || item.supplier_return_number})
                        </div>
                      )}
                      {(item.dispatchDate || item.dispatch_date) && (
                        <div style={{ fontSize: '0.75rem', color: '#0284c7' }}>
                          Dispatched: {formatDate(item.dispatchDate || item.dispatch_date)}
                        </div>
                      )}
                      {(item.replacementReceivedDate || item.replacement_received_date) && (
                        <div style={{ fontSize: '0.75rem', color: '#059669', fontWeight: 600 }}>
                          Replaced: {formatDate(item.replacementReceivedDate || item.replacement_received_date)}
                        </div>
                      )}
                      {(item.originalPurchaseNumber || item.original_purchase_number) && (
                        <div style={{ fontSize: '0.75rem', color: '#647a77' }}>Pur: {item.originalPurchaseNumber || item.original_purchase_number}</div>
                      )}
                    </td>
                    <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top' }}>
                      {getStatusBadge(item.status)}
                    </td>
                    <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top', textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', alignItems: 'center' }}>
                        {(item.status === 'DAMAGED' || item.status === 'DEFECTIVE') && (
                          <>
                            <button
                              onClick={() => handleInitiateReturn(item)}
                              title="Create Supplier Return"
                              style={{
                                padding: '0.35rem 0.75rem',
                                backgroundColor: '#eff6ff',
                                color: '#2563eb',
                                border: '1px solid #bfdbfe',
                                borderRadius: '6px',
                                fontSize: '0.75rem',
                                fontWeight: 600,
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '5px',
                              }}
                            >
                              <RotateCcwIcon size={13} color="#2563eb" /> Return to Supplier
                            </button>
                            <button
                              onClick={() => handleScrap(item)}
                              title="Scrap / Write-off"
                              style={{
                                padding: '0.35rem 0.6rem',
                                backgroundColor: '#fef2f2',
                                color: '#dc2626',
                                border: '1px solid #fecaca',
                                borderRadius: '6px',
                                fontSize: '0.75rem',
                                fontWeight: 600,
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '5px',
                              }}
                            >
                              <Trash2Icon size={13} color="#dc2626" /> Scrap
                            </button>
                          </>
                        )}
                        {item.status === 'SENT_TO_SUPPLIER' && onNavigateToReturns && (
                          <button
                            onClick={onNavigateToReturns}
                            style={{
                              padding: '0.35rem 0.75rem',
                              backgroundColor: '#f6faf9',
                              color: '#4a625f',
                              border: '1px solid #c9dad6',
                              borderRadius: '6px',
                              fontSize: '0.75rem',
                              fontWeight: 500,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '5px',
                            }}
                          >
                            <EyeIcon size={13} color="#4a625f" /> View Return
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ));
              })()
            )}
          </tbody>
        </table>
        <Pagination
          currentPage={page}
          totalItems={damagedItems.length}
          pageSize={pageSize}
          onPageChange={(p) => setPage(p)}
          onPageSizeChange={(sz) => {
            setPageSize(sz);
            setPage(1);
          }}
          pageSizeOptions={[5, 10, 20, 50]}
          itemLabel="damaged records"
        />
      </div>

      {/* Record Modal */}
      <DamagedStockModal
        isOpen={isRecordModalOpen}
        onClose={() => setIsRecordModalOpen(false)}
        items={items}
        suppliers={suppliers}
        onSuccess={() => {
          loadData();
          onInventoryUpdated();
        }}
        showToast={showToast}
      />

      {/* Supplier Return Modal */}
      <SupplierReturnModal
        isOpen={isReturnModalOpen}
        onClose={() => {
          setIsReturnModalOpen(false);
          setSelectedForReturn(null);
        }}
        suppliers={suppliers}
        availableDamagedStock={damagedItems}
        preselectedDamagedItem={selectedForReturn}
        onSuccess={() => {
          loadData();
          onInventoryUpdated();
        }}
        showToast={showToast}
      />
    </div>
  );
};
