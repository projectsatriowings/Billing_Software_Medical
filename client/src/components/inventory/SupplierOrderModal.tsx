import React, { useState, useEffect, useMemo } from 'react';
import type { Item, Party, SupplierOrderLine } from '../../api.ts';
import { createSupplierOrder, openSupplierOrderPrintWindow } from '../../api.ts';
import { formatIndianCurrency } from '../../../../shared/inventorySummary.ts';
import { XIcon, PlusIcon, Trash2Icon, PrinterIcon, SearchIcon, Building2Icon } from './InventoryIcons.tsx';

export interface SupplierOrderModalProps {
  isOpen: boolean;
  onClose: () => void;
  items: Item[];
  suppliers: Party[];
  initialLines?: SupplierOrderLine[];
  initialSupplierId?: string | null;
  initialNotes?: string;
  onCreated?: () => void;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

export const SupplierOrderModal: React.FC<SupplierOrderModalProps> = ({
  isOpen,
  onClose,
  items,
  suppliers,
  initialLines,
  initialSupplierId,
  initialNotes = '',
  onCreated,
  showToast,
}) => {
  const [supplierId, setSupplierId] = useState<string>('');
  const [customSupplierName, setCustomSupplierName] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [lines, setLines] = useState<SupplierOrderLine[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen) return;
    setSupplierId(initialSupplierId || '');
    setCustomSupplierName('');
    setNotes(initialNotes || '');
    setLines(initialLines ? initialLines.map((l) => ({ ...l })) : []);
    setSearchQuery('');
  }, [isOpen, initialLines, initialSupplierId, initialNotes]);

  const activeSuppliers = useMemo(
    () => suppliers.filter((s) => s.type === 'supplier' && s.active !== false),
    [suppliers],
  );

  const selectedSupplier = useMemo(
    () => activeSuppliers.find((s) => s.id === supplierId) || null,
    [activeSuppliers, supplierId],
  );

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const existingIds = new Set(lines.map((l) => l.itemId).filter(Boolean));
    return items
      .filter((it) => !existingIds.has(it.id))
      .filter(
        (it) =>
          it.name.toLowerCase().includes(q) ||
          (it.sku || '').toLowerCase().includes(q) ||
          (it.company || '').toLowerCase().includes(q),
      )
      .slice(0, 8);
  }, [items, lines, searchQuery]);

  const estimatedTotalMinor = useMemo(
    () => lines.reduce((sum, l) => sum + (l.orderPacks || 0) * (l.unitCostMinor || 0), 0),
    [lines],
  );

  const totalPacks = useMemo(
    () => lines.reduce((sum, l) => sum + (l.orderPacks || 0), 0),
    [lines],
  );

  if (!isOpen) return null;

  const handleAddProduct = (item: Item) => {
    const pack = item.unitsPerPack && item.unitsPerPack > 0 ? item.unitsPerPack : 1;
    setLines((prev) => [
      ...prev,
      {
        itemId: item.id,
        itemName: item.name,
        company: item.company || null,
        sku: item.sku || null,
        hsn: item.hsn || null,
        unitsPerPack: pack,
        orderPacks: 5,
        unitCostMinor: item.costMinor || 0,
      },
    ]);
    setSearchQuery('');
  };

  const handleQtyChange = (idx: number, val: string) => {
    const num = Math.max(1, parseInt(val.replace(/[^0-9]/g, ''), 10) || 1);
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, orderPacks: num } : l)));
  };

  const handleRemoveLine = (idx: number) => {
    setLines((prev) => prev.filter((_, i) => i !== idx));
  };

  const buildWhatsAppText = () => {
    const supName = selectedSupplier?.name || customSupplierName.trim() || 'Supplier';
    const header = `*Stock Refill Order — ${supName}*`;
    const rows = lines.map(
      (l, i) => `${i + 1}. ${l.itemName} (${l.unitsPerPack}'s) — *${l.orderPacks} packs*`,
    );
    const footer = notes.trim() ? `\nNote: ${notes.trim()}` : '';
    return `${header}\n\n${rows.join('\n')}${footer}`;
  };

  const handleCopyWhatsApp = async () => {
    if (lines.length === 0) return;
    try {
      await navigator.clipboard.writeText(buildWhatsAppText());
      showToast('Order list copied for WhatsApp!', 'success');
    } catch {
      showToast('Could not copy to clipboard', 'error');
    }
  };

  const handleSubmit = async (status: 'draft' | 'sent', openPrint: boolean) => {
    if (lines.length === 0) {
      showToast('Please add at least one product to order.', 'error');
      return;
    }
    try {
      setSubmitting(true);
      const res = await createSupplierOrder({
        supplierId: supplierId || null,
        supplierName: selectedSupplier?.name || customSupplierName.trim() || 'General Supplier',
        supplierPhone: selectedSupplier?.phone || null,
        notes: notes.trim() || null,
        status,
        lines,
      });
      showToast(`Order ${res.order.orderNumber} saved (${lines.length} items).`, 'success');
      if (openPrint) {
        await openSupplierOrderPrintWindow(res.order.id);
      }
      onCreated?.();
      onClose();
    } catch (err: any) {
      showToast(err?.message || 'Failed to create supplier order', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(48, 42, 49, 0.45)',
        backdropFilter: 'blur(3px)',
        zIndex: 1200,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: '#FFFFFF',
          borderRadius: '14px',
          border: '1px solid #E8E3E8',
          boxShadow: '0 20px 50px rgba(73, 54, 74, 0.22)',
          width: '100%',
          maxWidth: '820px',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '1rem 1.35rem',
            borderBottom: '1px solid #F0ECF0',
            background: '#FAF9FA',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem' }}>
            <div
              style={{
                width: '38px',
                height: '38px',
                borderRadius: '10px',
                background: '#EAE5EA',
                color: '#49364A',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Building2Icon size={18} />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#302A31' }}>
                Create Supplier Refill Order
              </h3>
              <p style={{ margin: 0, fontSize: '0.78rem', color: '#746D75' }}>
                Generate a printable Purchase Order / Refill Slip to send to your distributor
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: '#FFFFFF',
              border: '1px solid #DDD6DE',
              borderRadius: '8px',
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              color: '#746D75',
            }}
          >
            <XIcon size={16} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: '1.15rem 1.35rem', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {/* Supplier & Notes */}
          <div style={{ display: 'grid', gridTemplateColumns: supplierId ? '1fr 1fr' : '1fr 1fr 1fr', gap: '0.75rem' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 600, color: '#746D75', marginBottom: '4px' }}>
                Supplier / Distributor
              </label>
              <select
                className="form-input"
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                style={{ width: '100%', height: '40px', borderRadius: '8px', borderColor: '#DDD6DE' }}
              >
                <option value="">Custom / General Supplier</option>
                {activeSuppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} {s.phone ? `(${s.phone})` : ''}
                  </option>
                ))}
              </select>
            </div>
            {!supplierId && (
              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 600, color: '#746D75', marginBottom: '4px' }}>
                  Supplier Name (Optional)
                </label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="e.g. Sri Balaji Pharma"
                  value={customSupplierName}
                  onChange={(e) => setCustomSupplierName(e.target.value)}
                  style={{ width: '100%', height: '40px', borderRadius: '8px', borderColor: '#DDD6DE' }}
                />
              </div>
            )}
            <div>
              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 600, color: '#746D75', marginBottom: '4px' }}>
                Order Note (Optional)
              </label>
              <input
                type="text"
                className="form-input"
                placeholder="e.g. Urgent delivery, fresh expiry"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                style={{ width: '100%', height: '40px', borderRadius: '8px', borderColor: '#DDD6DE' }}
              />
            </div>
          </div>

          {/* Add Product Search */}
          <div style={{ position: 'relative' }}>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <SearchIcon size={15} style={{ position: 'absolute', left: '12px', color: '#A29AA3', pointerEvents: 'none' }} />
              <input
                type="text"
                className="form-input"
                placeholder="Search & add product by name, SKU, or company..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{ width: '100%', paddingLeft: '36px', height: '40px', borderRadius: '8px', borderColor: '#DDD6DE' }}
              />
            </div>
            {searchResults.length > 0 && (
              <div
                style={{
                  position: 'absolute',
                  top: '44px',
                  left: 0,
                  right: 0,
                  background: '#FFFFFF',
                  border: '1px solid #DDD6DE',
                  borderRadius: '10px',
                  boxShadow: '0 10px 28px rgba(73, 54, 74, 0.14)',
                  zIndex: 10,
                  maxHeight: '220px',
                  overflowY: 'auto',
                }}
              >
                {searchResults.map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => handleAddProduct(it)}
                    style={{
                      width: '100%',
                      padding: '0.6rem 0.9rem',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      background: 'transparent',
                      border: 'none',
                      borderBottom: '1px solid #F0ECF0',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '0.85rem', color: '#302A31' }}>{it.name}</div>
                      <div style={{ fontSize: '0.73rem', color: '#746D75' }}>
                        {[it.company, it.sku ? `SKU: ${it.sku}` : null].filter(Boolean).join(' • ')}
                      </div>
                    </div>
                    <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#49364A', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <PlusIcon size={13} /> Add
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Lines Table */}
          <div style={{ border: '1px solid #E8E3E8', borderRadius: '10px', overflow: 'hidden' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.83rem' }}>
              <thead>
                <tr style={{ background: '#F4F0F4', color: '#49364A', textTransform: 'uppercase', fontSize: '0.72rem' }}>
                  <th style={{ padding: '0.6rem 0.75rem', textAlign: 'left' }}>Product / Medicine</th>
                  <th style={{ padding: '0.6rem 0.5rem', textAlign: 'center' }}>Pack</th>
                  <th style={{ padding: '0.6rem 0.5rem', textAlign: 'right', width: '110px' }}>Order Packs</th>
                  <th style={{ padding: '0.6rem 0.75rem', textAlign: 'right' }}>Est. Rate</th>
                  <th style={{ padding: '0.6rem 0.75rem', textAlign: 'right' }}>Est. Total</th>
                  <th style={{ padding: '0.6rem 0.5rem', width: '40px' }}></th>
                </tr>
              </thead>
              <tbody>
                {lines.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ padding: '1.75rem', textAlign: 'center', color: '#746D75' }}>
                      No items added yet. Search above to add products to this supplier order.
                    </td>
                  </tr>
                ) : (
                  lines.map((l, idx) => (
                    <tr key={`${l.itemId || l.itemName}-${idx}`} style={{ borderTop: '1px solid #F0ECF0' }}>
                      <td style={{ padding: '0.55rem 0.75rem' }}>
                        <div style={{ fontWeight: 600, color: '#302A31' }}>{l.itemName}</div>
                        {(l.company || l.sku) && (
                          <div style={{ fontSize: '0.72rem', color: '#746D75' }}>
                            {[l.company, l.sku ? `SKU: ${l.sku}` : null].filter(Boolean).join(' • ')}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '0.55rem 0.5rem', textAlign: 'center', color: '#746D75' }}>
                        {l.unitsPerPack}'s
                      </td>
                      <td style={{ padding: '0.55rem 0.5rem', textAlign: 'right' }}>
                        <input
                          type="number"
                          min={1}
                          value={l.orderPacks}
                          onChange={(e) => handleQtyChange(idx, e.target.value)}
                          style={{
                            width: '76px',
                            textAlign: 'right',
                            padding: '0.3rem 0.5rem',
                            border: '1px solid #DDD6DE',
                            borderRadius: '6px',
                            fontWeight: 700,
                            color: '#49364A',
                          }}
                        />
                      </td>
                      <td style={{ padding: '0.55rem 0.75rem', textAlign: 'right', color: '#746D75' }}>
                        {l.unitCostMinor > 0 ? formatIndianCurrency(l.unitCostMinor / 100) : '—'}
                      </td>
                      <td style={{ padding: '0.55rem 0.75rem', textAlign: 'right', fontWeight: 600, color: '#302A31' }}>
                        {l.unitCostMinor > 0 ? formatIndianCurrency((l.orderPacks * l.unitCostMinor) / 100) : '—'}
                      </td>
                      <td style={{ padding: '0.55rem 0.5rem', textAlign: 'center' }}>
                        <button
                          type="button"
                          onClick={() => handleRemoveLine(idx)}
                          title="Remove item"
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: '#D64C4C',
                            cursor: 'pointer',
                            padding: '4px',
                          }}
                        >
                          <Trash2Icon size={14} />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.75rem',
            padding: '0.9rem 1.35rem',
            borderTop: '1px solid #E8E3E8',
            background: '#FAF9FA',
          }}
        >
          <div style={{ fontSize: '0.84rem', color: '#746D75' }}>
            <strong style={{ color: '#302A31' }}>{lines.length}</strong> items &bull;{' '}
            <strong style={{ color: '#302A31' }}>{totalPacks}</strong> packs &bull; Est. Value:{' '}
            <strong style={{ color: '#49364A', fontSize: '0.95rem' }}>{formatIndianCurrency(estimatedTotalMinor / 100)}</strong>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={handleCopyWhatsApp}
              disabled={lines.length === 0 || submitting}
              style={{
                padding: '0.5rem 0.9rem',
                borderRadius: '8px',
                border: '1px solid #DDD6DE',
                background: '#FFFFFF',
                color: '#302A31',
                fontWeight: 600,
                fontSize: '0.82rem',
                cursor: 'pointer',
              }}
            >
              Copy WhatsApp Text
            </button>
            <button
              type="button"
              onClick={() => handleSubmit('draft', false)}
              disabled={lines.length === 0 || submitting}
              style={{
                padding: '0.5rem 0.95rem',
                borderRadius: '8px',
                border: '1px solid #DDD6DE',
                background: '#EAE5EA',
                color: '#49364A',
                fontWeight: 600,
                fontSize: '0.82rem',
                cursor: 'pointer',
              }}
            >
              Save Draft
            </button>
            <button
              type="button"
              onClick={() => handleSubmit('sent', true)}
              disabled={lines.length === 0 || submitting}
              style={{
                padding: '0.5rem 1.1rem',
                borderRadius: '8px',
                border: '1px solid #49364A',
                background: '#49364A',
                color: '#FFFFFF',
                fontWeight: 600,
                fontSize: '0.82rem',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <PrinterIcon size={14} /> Save &amp; Print Order Slip
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
