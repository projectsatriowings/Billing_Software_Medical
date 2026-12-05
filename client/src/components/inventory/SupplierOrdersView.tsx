import React, { useState, useEffect, useCallback } from 'react';
import type { Item, Party, SupplierOrder } from '../../api.ts';
import {
  fetchSupplierOrders,
  fetchSupplierOrderDetail,
  updateSupplierOrderStatus,
  openSupplierOrderPrintWindow,
} from '../../api.ts';
import { formatIndianCurrency } from '../../../../shared/inventorySummary.ts';
import { StatCard } from '../common/BentoUI.tsx';
import { SupplierOrderModal } from './SupplierOrderModal.tsx';
import {
  Building2Icon,
  PlusIcon,
  PrinterIcon,
  CheckCircleIcon,
  ClockIcon,
  TruckIcon,
  FileTextIcon,
  RefreshCwIcon,
  DownloadIcon,
} from './InventoryIcons.tsx';

interface SupplierOrdersViewProps {
  items: Item[];
  suppliers: Party[];
  onNavigateToPurchases?: (supplierId?: string) => void;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

export const SupplierOrdersView: React.FC<SupplierOrdersViewProps> = ({
  items,
  suppliers,
  onNavigateToPurchases,
  showToast,
}) => {
  const [orders, setOrders] = useState<SupplierOrder[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);

  const loadOrders = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetchSupplierOrders(statusFilter);
      setOrders(res.orders || []);
    } catch (err: any) {
      showToast(err?.message || 'Failed to load supplier orders', 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, showToast]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const handleStatusChange = async (id: string, nextStatus: 'sent' | 'received' | 'cancelled') => {
    try {
      await updateSupplierOrderStatus(id, nextStatus);
      showToast(`Order marked as ${nextStatus}.`, 'success');
      loadOrders();
    } catch (err: any) {
      showToast(err?.message || 'Failed to update status', 'error');
    }
  };

  const handleCopyWhatsApp = async (order: SupplierOrder) => {
    try {
      const detail = await fetchSupplierOrderDetail(order.id);
      const header = `*Stock Refill Order ${order.orderNumber} — ${order.supplierName}*`;
      const rows = (detail.lines || []).map(
        (l, i) => `${i + 1}. ${l.itemName} (${l.unitsPerPack}'s) — *${l.orderPacks} packs*`,
      );
      const footer = order.notes ? `\nNote: ${order.notes}` : '';
      await navigator.clipboard.writeText(`${header}\n\n${rows.join('\n')}${footer}`);
      showToast(`Copied ${order.orderNumber} for WhatsApp!`, 'success');
    } catch {
      showToast('Could not copy order text', 'error');
    }
  };

  const draftCount = orders.filter((o) => o.status === 'draft').length;
  const sentCount = orders.filter((o) => o.status === 'sent').length;
  const receivedCount = orders.filter((o) => o.status === 'received').length;

  const renderStatusPill = (status: SupplierOrder['status']) => {
    const styles: Record<string, { bg: string; color: string; label: string }> = {
      draft: { bg: '#746D75', color: '#FFFFFF', label: 'Draft' },
      sent: { bg: '#C48722', color: '#FFFFFF', label: 'Sent to Supplier' },
      received: { bg: '#16865F', color: '#FFFFFF', label: 'Received' },
      cancelled: { bg: '#D64C4C', color: '#FFFFFF', label: 'Cancelled' },
    };
    const s = styles[status] || styles.draft;
    return (
      <span
        style={{
          display: 'inline-block',
          padding: '0.22rem 0.65rem',
          borderRadius: '9999px',
          fontSize: '0.73rem',
          fontWeight: 700,
          backgroundColor: s.bg,
          color: s.color,
          whiteSpace: 'nowrap',
        }}
      >
        {s.label}
      </span>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Bento 3D Header Card */}
      <div className="cat-bento-header-card bento-card-3d" style={{ marginBottom: 0 }}>
        <div className="cat-bento-header-content">
          <div className="cat-bento-title-group">
            <div className="cat-bento-icon-box">
              <Building2Icon size={20} />
            </div>
            <div>
              <div className="cat-bento-title-row" style={{ margin: 0, marginBottom: '2px', gap: '8px' }}>
                <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#302A31', margin: 0 }}>
                  Supplier Refill Orders
                </h2>
                <span className="cat-badge-live-sync">
                  <span className="live-indicator-dot"></span>
                  Purchase Orders
                </span>
              </div>
              <p className="cat-bento-subtitle" style={{ margin: 0 }}>
                Create printable stock refill slips from Shortbook or low-stock alerts and track supplier deliveries
              </p>
            </div>
          </div>

          <div className="cat-bento-header-actions" style={{ display: 'flex', gap: '0.5rem' }}>
            <button
              type="button"
              className="btn-action-small"
              onClick={loadOrders}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', height: '38px', padding: '0 0.9rem', fontWeight: 600 }}
            >
              <RefreshCwIcon size={14} /> Refresh
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={() => setShowCreateModal(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                backgroundColor: '#49364A',
                borderColor: '#49364A',
                borderRadius: '10px',
                padding: '0.55rem 1.15rem',
                fontWeight: 600,
              }}
            >
              <PlusIcon size={16} /> New Supplier Order
            </button>
          </div>
        </div>
      </div>

      {/* Single-row 3D Stat Cards */}
      <div className="inventory-stat-cards-grid" style={{ marginBottom: 0 }}>
        <StatCard
          icon={<FileTextIcon size={16} />}
          iconVariant="purple"
          label="TOTAL ORDERS"
          statusPill={{ text: 'All', variant: 'purple' }}
          count={orders.length}
          countColor="#302A31"
          hint="Click to show all orders"
          isSelected={statusFilter === 'ALL'}
          onClick={() => setStatusFilter('ALL')}
          useSansFont={true}
        />
        <StatCard
          icon={<ClockIcon size={16} />}
          iconVariant="slate"
          label="DRAFT SLIPS"
          statusPill={{ text: 'Draft', variant: 'slate' }}
          count={draftCount}
          countColor="#302A31"
          hint="Ready to review & send"
          isSelected={statusFilter === 'draft'}
          onClick={() => setStatusFilter((p) => (p === 'draft' ? 'ALL' : 'draft'))}
          useSansFont={true}
        />
        <StatCard
          icon={<TruckIcon size={16} />}
          iconVariant="amber"
          label="SENT TO SUPPLIER"
          statusPill={{ text: 'Pending', variant: 'amber' }}
          count={sentCount}
          countColor={sentCount > 0 ? '#C48722' : '#302A31'}
          hint="Awaiting stock delivery"
          isSelected={statusFilter === 'sent'}
          onClick={() => setStatusFilter((p) => (p === 'sent' ? 'ALL' : 'sent'))}
          useSansFont={true}
        />
        <StatCard
          icon={<CheckCircleIcon size={16} />}
          iconVariant="green"
          label="RECEIVED"
          statusPill={{ text: 'Done', variant: 'green' }}
          count={receivedCount}
          countColor={receivedCount > 0 ? '#16865F' : '#302A31'}
          hint="Stock delivered"
          isSelected={statusFilter === 'received'}
          onClick={() => setStatusFilter((p) => (p === 'received' ? 'ALL' : 'received'))}
          useSansFont={true}
        />
      </div>

      {/* Orders Table */}
      <div className="ledger-table-wrap bento-card-3d">
        <table className="inventory-data-table" style={{ textAlign: 'left' }}>
          <thead>
            <tr>
              <th>Order #</th>
              <th>Supplier</th>
              <th style={{ textAlign: 'center' }}>Items / Packs</th>
              <th style={{ textAlign: 'right' }}>Est. Amount</th>
              <th>Status</th>
              <th>Created</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} style={{ padding: '2rem', textAlign: 'center', color: '#746D75' }}>
                  Loading supplier orders...
                </td>
              </tr>
            ) : orders.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ padding: '2.5rem', textAlign: 'center', color: '#746D75' }}>
                  No supplier orders found. Click <strong>New Supplier Order</strong> or generate one from{' '}
                  <strong>Shortbook</strong> or <strong>Replenishment Suggestions</strong>.
                </td>
              </tr>
            ) : (
              orders.map((o) => (
                <tr key={o.id}>
                  <td>
                    <div style={{ fontWeight: 700, color: '#49364A', fontFamily: 'monospace' }}>{o.orderNumber}</div>
                    {o.notes && <div style={{ fontSize: '0.73rem', color: '#746D75' }}>{o.notes}</div>}
                  </td>
                  <td>
                    <div style={{ fontWeight: 600, color: '#302A31' }}>{o.supplierName}</div>
                    {o.supplierPhone && <div style={{ fontSize: '0.75rem', color: '#746D75' }}>{o.supplierPhone}</div>}
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    <span style={{ fontWeight: 600, color: '#302A31' }}>{o.lineCount}</span> items &bull;{' '}
                    <span style={{ fontWeight: 700, color: '#49364A' }}>{o.totalPacks}</span> packs
                  </td>
                  <td style={{ textAlign: 'right', fontWeight: 700, color: '#302A31', fontVariantNumeric: 'tabular-nums' }}>
                    {formatIndianCurrency((o.estimatedTotalMinor || 0) / 100)}
                  </td>
                  <td>{renderStatusPill(o.status)}</td>
                  <td style={{ fontSize: '0.8rem', color: '#746D75', whiteSpace: 'nowrap' }}>
                    {o.createdAt ? new Date(o.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn-action-small"
                        onClick={() => openSupplierOrderPrintWindow(o.id)}
                        title="Print / Save PDF Order Slip"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                      >
                        <PrinterIcon size={13} /> Print / PDF
                      </button>
                      <button
                        type="button"
                        className="btn-action-small"
                        onClick={() => handleCopyWhatsApp(o)}
                        title="Copy order text for WhatsApp"
                      >
                        WhatsApp
                      </button>
                      {o.status === 'draft' && (
                        <button
                          type="button"
                          className="btn-action-small primary"
                          onClick={() => handleStatusChange(o.id, 'sent')}
                        >
                          Mark Sent
                        </button>
                      )}
                      {o.status === 'sent' && (
                        <button
                          type="button"
                          className="btn-action-small primary"
                          onClick={() => handleStatusChange(o.id, 'received')}
                        >
                          Mark Received
                        </button>
                      )}
                      {onNavigateToPurchases && o.status !== 'cancelled' && (
                        <button
                          type="button"
                          className="btn-action-small"
                          onClick={() => onNavigateToPurchases(o.supplierId || undefined)}
                          title="Record Purchase Bill when stock arrives"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        >
                          <DownloadIcon size={13} /> Bill
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <SupplierOrderModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        items={items}
        suppliers={suppliers}
        onCreated={loadOrders}
        showToast={showToast}
      />
    </div>
  );
};
