import React, { useState, useEffect } from 'react';
import type { Item, SupplierReturn, Role } from '../../api.ts';
import { createSupplierReplacement, fetchPendingSupplierClaims } from '../../api.ts';

interface SupplierReplacementModalProps {
  isOpen: boolean;
  onClose: () => void;
  supplierReturn: SupplierReturn;
  items: Item[];
  onSuccess: () => void;
  showToast: (msg: string) => void;
  userRole?: Role;
}

export const SupplierReplacementModal: React.FC<SupplierReplacementModalProps> = ({
  isOpen,
  onClose,
  supplierReturn,
  items,
  onSuccess,
  showToast,
  userRole,
}) => {
  const lines = supplierReturn.lines || [];
  const [selectedLineId, setSelectedLineId] = useState<string>(lines[0]?.id || '');
  const [replacementItemId, setReplacementItemId] = useState<string>(lines[0]?.item_id || '');

  // Delivery & Allocation
  const [deliveredQtyStr, setDeliveredQtyStr] = useState<string>('1');
  const [claimedQtyStr, setClaimedQtyStr] = useState<string>('1');

  // Condition Inspection
  const [originalCondition, setOriginalCondition] = useState<'GOOD' | 'DAMAGED' | 'DEFECTIVE' | 'PENDING_INSPECTION'>('GOOD');
  const [originalDamagedQtyStr, setOriginalDamagedQtyStr] = useState<string>('0');

  // Extra Quantity Classification
  const [extraClassification, setExtraClassification] = useState<'NONE' | 'FREE_REPLACEMENT' | 'CLAIM_ADJUSTMENT' | 'PAID_PURCHASE' | 'UNVERIFIED'>('NONE');
  const [extraCondition, setExtraCondition] = useState<'GOOD' | 'DAMAGED' | 'DEFECTIVE' | 'PENDING_INSPECTION'>('GOOD');
  const [extraDamagedQtyStr, setExtraDamagedQtyStr] = useState<string>('0');

  // Claim Adjustment Selection
  const [pendingClaims, setPendingClaims] = useState<any[]>([]);
  const [loadingClaims, setLoadingClaims] = useState<boolean>(false);
  const [selectedAdjustedLineId, setSelectedAdjustedLineId] = useState<string>('');

  // Paid Purchase Details
  const [extraCostStr, setExtraCostStr] = useState<string>('');
  const [extraTaxRateBp, setExtraTaxRateBp] = useState<number>(500); // 5% default
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState<string>('');
  const [supplierInvoiceDate, setSupplierInvoiceDate] = useState<string>(() => new Date().toISOString().slice(0, 10));

  // Common metadata
  const [supplierConfirmationNotes, setSupplierConfirmationNotes] = useState<string>('');
  const [challanNo, setChallanNo] = useState<string>('');
  const [receivedDate, setReceivedDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [rollNo, setRollNo] = useState<string>('');
  const [batchNo, setBatchNo] = useState<string>('');
  const [size, setSize] = useState<string>('');
  const [colour, setColour] = useState<string>('');
  const [design, setDesign] = useState<string>('');
  const [fabricType, setFabricType] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);

  const selectedLine = lines.find((l) => l.id === selectedLineId) || lines[0];
  const pendingUnits = selectedLine ? (selectedLine.pendingQtyMilli ?? selectedLine.pending_qty_milli ?? 0) / 1000 : 0;
  const originalDefectiveUnits = selectedLine ? (selectedLine.qtyMilli ?? selectedLine.qty_milli ?? 0) / 1000 : 0;
  const previouslyReplacedUnits = selectedLine ? (selectedLine.replacedQtyMilli ?? selectedLine.replaced_qty_milli ?? 0) / 1000 : 0;

  // Selected item reference
  const currentItem = items.find((it) => it.id === (replacementItemId || selectedLine?.itemId || selectedLine?.item_id));

  // Initialize form when opened
  useEffect(() => {
    if (!isOpen) return;
    const lns = supplierReturn.lines || [];
    const first = lns[0];
    if (first) {
      setSelectedLineId(first.id);
      setReplacementItemId(first.itemId || first.item_id || '');
      const pQty = (first.pendingQtyMilli ?? first.pending_qty_milli ?? 0) / 1000;
      setDeliveredQtyStr(pQty > 0 ? String(pQty) : '1');
      setClaimedQtyStr(pQty > 0 ? String(pQty) : '1');
      setSize(first.size || '');
      setColour(first.colour || '');
      setDesign(first.design || '');
      setFabricType(first.fabricType || first.fabric_type || '');
      setRollNo(first.rollNo || first.roll_no || '');
      setBatchNo(first.batchNo || first.batch_no || '');
    }
    setOriginalCondition('GOOD');
    setOriginalDamagedQtyStr('0');
    setExtraClassification('NONE');
    setExtraCondition('GOOD');
    setExtraDamagedQtyStr('0');
    setSelectedAdjustedLineId('');
    setSupplierConfirmationNotes('');
    setChallanNo('');
    setNotes('');

    const defaultCost = currentItem?.cost_minor ? (currentItem.cost_minor / 100).toFixed(2) : '0';
    setExtraCostStr(defaultCost);
  }, [isOpen, supplierReturn]);

  // Handle line selection change
  const handleLineChange = (lineId: string) => {
    setSelectedLineId(lineId);
    const line = lines.find((l) => l.id === lineId);
    if (line) {
      setReplacementItemId(line.itemId || line.item_id || '');
      const pQty = (line.pendingQtyMilli ?? line.pending_qty_milli ?? 0) / 1000;
      setDeliveredQtyStr(pQty > 0 ? String(pQty) : '1');
      setClaimedQtyStr(pQty > 0 ? String(pQty) : '1');
      setSize(line.size || '');
      setColour(line.colour || '');
      setDesign(line.design || '');
      setFabricType(line.fabricType || line.fabric_type || '');
      setRollNo(line.rollNo || line.roll_no || '');
      setBatchNo(line.batchNo || line.batch_no || '');
    }
  };

  // Live parsed values
  const deliveredQty = Math.max(0, parseFloat(deliveredQtyStr) || 0);
  const claimedQty = Math.min(deliveredQty, Math.max(0, parseFloat(claimedQtyStr) || 0));
  const extraQty = Math.max(0, Number((deliveredQty - claimedQty).toFixed(3)));

  // Auto-manage extra classification when extra qty changes
  useEffect(() => {
    if (extraQty > 0) {
      if (extraClassification === 'NONE') {
        setExtraClassification('FREE_REPLACEMENT');
      }
    } else {
      if (extraClassification !== 'NONE') {
        setExtraClassification('NONE');
      }
    }
  }, [extraQty]);

  // Load other pending claims from this supplier when claim adjustment selected
  useEffect(() => {
    if (extraClassification === 'CLAIM_ADJUSTMENT' && supplierReturn.supplier_id) {
      setLoadingClaims(true);
      fetchPendingSupplierClaims({
        supplierId: supplierReturn.supplier_id,
        excludeReturnId: supplierReturn.id,
        excludeLineId: selectedLineId,
      })
        .then((res) => {
          setPendingClaims(res.pendingClaims || []);
          if (res.pendingClaims && res.pendingClaims.length > 0) {
            setSelectedAdjustedLineId(res.pendingClaims[0].line_id);
          }
        })
        .catch((err) => {
          showToast(err.message || 'Failed to load other pending claims.');
        })
        .finally(() => setLoadingClaims(false));
    }
  }, [extraClassification, supplierReturn.supplier_id, supplierReturn.id, selectedLineId]);

  // Live breakdown calculations matching Section 9
  const origDamaged = originalCondition === 'GOOD'
    ? Math.min(claimedQty, parseFloat(originalDamagedQtyStr) || 0)
    : claimedQty;
  const origGood = Math.max(0, Number((claimedQty - origDamaged).toFixed(3)));

  let extraGood = 0;
  let extraDamaged = 0;
  let extraUnverified = 0;

  if (extraClassification === 'UNVERIFIED') {
    extraUnverified = extraQty;
  } else if (extraCondition === 'GOOD') {
    extraDamaged = Math.min(extraQty, parseFloat(extraDamagedQtyStr) || 0);
    extraGood = Math.max(0, Number((extraQty - extraDamaged).toFixed(3)));
  } else {
    extraDamaged = extraQty;
    extraGood = 0;
  }

  const additionalFreeAccepted = extraClassification === 'FREE_REPLACEMENT' ? extraGood : 0;
  const additionalAgainstAnotherClaim = extraClassification === 'CLAIM_ADJUSTMENT' ? extraGood : 0;
  const paidAdditionalPurchase = extraClassification === 'PAID_PURCHASE' ? extraGood : 0;
  const totalDamagedRejected = Number((origDamaged + extraDamaged).toFixed(3));
  const totalSaleableStockAddition = Number(
    (origGood + additionalFreeAccepted + additionalAgainstAnotherClaim + paidAdditionalPurchase).toFixed(3)
  );

  // Paid purchase preview math
  const extraCostMinor = Math.round((parseFloat(extraCostStr) || 0) * 100);
  const paidTaxableMinor = Math.round(extraQty * extraCostMinor);
  const paidTaxMinor = Math.round((paidTaxableMinor * extraTaxRateBp) / 10000);
  const paidTotalMinor = paidTaxableMinor + paidTaxMinor;

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLine) {
      showToast('No return line selected.');
      return;
    }

    if (deliveredQty <= 0) {
      showToast('Delivered quantity must be greater than zero.');
      return;
    }

    if (claimedQty > pendingUnits) {
      showToast(`Allocated replacement quantity (${claimedQty}) cannot exceed pending claim quantity (${pendingUnits}).`);
      return;
    }

    if (extraQty > 0 && extraClassification === 'NONE') {
      showToast('Please select a classification reason for the additional quantity.');
      return;
    }

    if (extraClassification === 'CLAIM_ADJUSTMENT' && !selectedAdjustedLineId) {
      showToast('Please select another pending supplier claim to adjust the extra quantity against.');
      return;
    }

    if (extraClassification === 'PAID_PURCHASE' && extraCostMinor <= 0) {
      showToast('Please enter an agreed purchase cost for the paid additional goods.');
      return;
    }

    if (!challanNo.trim()) {
      showToast('Supplier Delivery Challan / LR No is mandatory.');
      return;
    }

    const selectedAdjClaim = pendingClaims.find((c) => c.line_id === selectedAdjustedLineId);

    try {
      setSubmitting(true);
      const idempotencyKey = `srp-${supplierReturn.id}-${selectedLine.id}-${Date.now()}`;

      await createSupplierReplacement({
        returnId: supplierReturn.id,
        returnLineId: selectedLine.id,
        replacementItemId: replacementItemId || selectedLine.itemId || selectedLine.item_id,
        deliveredQty,
        claimedQty,
        extraQty,
        extraClassification,
        originalCondition,
        originalGoodQty: origGood,
        originalDamagedQty: origDamaged,
        extraCondition,
        extraGoodQty: extraGood,
        extraDamagedQty: extraDamaged,
        adjustedReturnId: selectedAdjClaim?.return_id || undefined,
        adjustedReturnLineId: selectedAdjustedLineId || undefined,
        extraCostMinor: extraClassification === 'PAID_PURCHASE' ? extraCostMinor : undefined,
        extraTaxRateBp: extraClassification === 'PAID_PURCHASE' ? extraTaxRateBp : undefined,
        supplierInvoiceNo: supplierInvoiceNo.trim() || undefined,
        supplierInvoiceDate: supplierInvoiceDate || receivedDate,
        supplierConfirmationNotes: supplierConfirmationNotes || undefined,
        challanNo: challanNo.trim(),
        receivedDate,
        batchNo: batchNo || undefined,
        rollNo: rollNo || undefined,
        size: size || undefined,
        colour: colour || undefined,
        design: design || undefined,
        fabricType: fabricType || undefined,
        notes: notes || undefined,
        idempotencyKey,
      });

      let toastMsg = `Recorded receipt of ${deliveredQty} ${selectedLine.unit || 'pcs'}. ${totalSaleableStockAddition} added to saleable stock.`;
      if (extraQty > 0) {
        toastMsg += ` (Original claim: ${claimedQty}, Extra ${extraClassification}: ${extraQty})`;
      }
      showToast(toastMsg);

      onSuccess();
      onClose();
    } catch (err: any) {
      showToast(err.message || 'Failed to record supplier replacement receiving.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.65)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
        padding: '1rem',
      }}
    >
      <div
        style={{
          backgroundColor: '#fff',
          borderRadius: '16px',
          width: '100%',
          maxWidth: '840px',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '1.25rem 1.75rem',
            borderBottom: '1px solid #e2e8f0',
            backgroundColor: '#f8fafc',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span style={{ fontSize: '1.3rem' }}>📦</span>
              <h3 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 700, color: '#0f172a' }}>
                Receive Supplier Replacement with Extra Quantity Handling
              </h3>
            </div>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.85rem', color: '#64748b' }}>
              Supplier: <strong style={{ color: '#0f172a' }}>{supplierReturn.supplier_name || 'Vendor'}</strong> | Return Ref: <strong style={{ color: '#2563eb' }}>{supplierReturn.return_number}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: '#f1f5f9',
              border: 'none',
              borderRadius: '8px',
              width: '32px',
              height: '32px',
              fontSize: '1.25rem',
              cursor: 'pointer',
              color: '#64748b',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            ×
          </button>
        </div>

        {/* Scrollable Form Content */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '1.5rem 1.75rem' }}>
          <form id="replacement-form" onSubmit={handleSubmit}>
            {/* 1. ORIGINAL REPLACEMENT DETAILS */}
            <div
              style={{
                backgroundColor: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '12px',
                padding: '1.25rem',
                marginBottom: '1.5rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', color: '#64748b', letterSpacing: '0.05em' }}>
                  Original Replacement Claim Details
                </span>
                {lines.length > 1 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span style={{ fontSize: '0.8rem', color: '#475569' }}>Return Line:</span>
                    <select
                      value={selectedLineId}
                      onChange={(e) => handleLineChange(e.target.value)}
                      style={{ padding: '0.25rem 0.5rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.8rem' }}
                    >
                      {lines.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.itemName || l.item_name} (Pending: {((l.pendingQtyMilli ?? l.pending_qty_milli ?? 0) / 1000).toFixed(1)} {l.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '1rem', fontSize: '0.85rem' }}>
                <div>
                  <span style={{ color: '#64748b', display: 'block', fontSize: '0.75rem' }}>Product & Variant</span>
                  <strong style={{ color: '#0f172a' }}>{selectedLine?.itemName || selectedLine?.item_name}</strong>
                  <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '0.15rem' }}>
                    SKU: {selectedLine?.sku || 'N/A'} | Barcode: {selectedLine?.barcode || 'N/A'}
                  </div>
                </div>

                <div>
                  <span style={{ color: '#64748b', display: 'block', fontSize: '0.75rem' }}>Textile Attributes</span>
                  <div style={{ color: '#334155', fontWeight: 500 }}>
                    {selectedLine?.size ? `Size: ${selectedLine.size} ` : ''}
                    {selectedLine?.colour ? `• Color: ${selectedLine.colour} ` : ''}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                    {selectedLine?.fabricType || selectedLine?.fabric_type ? `Fabric: ${selectedLine.fabricType || selectedLine.fabric_type} ` : ''}
                    {selectedLine?.batchNo || selectedLine?.batch_no ? `Batch: ${selectedLine.batchNo || selectedLine.batch_no} ` : ''}
                  </div>
                </div>

                <div>
                  <span style={{ color: '#64748b', display: 'block', fontSize: '0.75rem' }}>Purchase & Return Ref</span>
                  <span style={{ color: '#1e293b', fontWeight: 600 }}>
                    {supplierReturn.original_purchase_number || (selectedLine as any).original_purchase_number || 'Direct Defect'}
                  </span>
                  <div style={{ fontSize: '0.75rem', color: '#2563eb' }}>
                    Return #: {supplierReturn.return_number}
                  </div>
                </div>

                <div style={{ backgroundColor: '#fff', padding: '0.5rem 0.75rem', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
                  <span style={{ color: '#64748b', display: 'block', fontSize: '0.725rem' }}>Claim Quantities</span>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.2rem' }}>
                    <span style={{ color: '#475569', fontSize: '0.75rem' }}>Sent: {originalDefectiveUnits.toFixed(1)}</span>
                    <span style={{ color: '#059669', fontSize: '0.75rem' }}>Replaced: {previouslyReplacedUnits.toFixed(1)}</span>
                  </div>
                  <div style={{ marginTop: '0.2rem', paddingTop: '0.2rem', borderTop: '1px dashed #e2e8f0', display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ fontWeight: 700, color: '#d97706', fontSize: '0.8rem' }}>Remaining:</span>
                    <strong style={{ color: '#d97706', fontSize: '0.85rem' }}>{pendingUnits.toFixed(1)} {selectedLine?.unit}</strong>
                  </div>
                </div>
              </div>
            </div>

            {/* 2. ACTUAL SUPPLIER DELIVERY & CLAIM ALLOCATION */}
            <div style={{ marginBottom: '1.5rem' }}>
              <h4 style={{ margin: '0 0 0.75rem', fontSize: '0.95rem', fontWeight: 700, color: '#1e293b', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span>🚚</span> 1. Actual Delivery & Replacement Allocation
              </h4>

              <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1.2fr 1.5fr', gap: '1rem', backgroundColor: '#eff6ff', padding: '1rem', borderRadius: '10px', border: '1px solid #bfdbfe' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: '#1e40af', marginBottom: '0.35rem' }}>
                    Physical Qty Delivered * ({selectedLine?.unit || 'pcs'})
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0.001"
                    required
                    value={deliveredQtyStr}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDeliveredQtyStr(val);
                      const d = parseFloat(val) || 0;
                      // Auto-allocate up to remaining pending claim
                      const autoClaim = Math.min(d, pendingUnits);
                      setClaimedQtyStr(String(autoClaim));
                    }}
                    style={{
                      width: '100%',
                      padding: '0.6rem 0.75rem',
                      borderRadius: '8px',
                      border: '2px solid #3b82f6',
                      fontSize: '1rem',
                      fontWeight: 700,
                      color: '#1e3a8a',
                      backgroundColor: '#fff',
                      boxSizing: 'border-box',
                    }}
                  />
                  <span style={{ fontSize: '0.725rem', color: '#64748b', marginTop: '0.25rem', display: 'block' }}>
                    Physical pieces delivered by vendor today
                  </span>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: '#15803d', marginBottom: '0.35rem' }}>
                    Accepted Against Original Claim *
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    max={pendingUnits}
                    required
                    value={claimedQtyStr}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      if (val > pendingUnits) {
                        showToast(`Cannot allocate more than remaining claim of ${pendingUnits} ${selectedLine?.unit}.`);
                        setClaimedQtyStr(String(pendingUnits));
                      } else {
                        setClaimedQtyStr(e.target.value);
                      }
                    }}
                    style={{
                      width: '100%',
                      padding: '0.6rem 0.75rem',
                      borderRadius: '8px',
                      border: '2px solid #16a34a',
                      fontSize: '1rem',
                      fontWeight: 700,
                      color: '#14532d',
                      backgroundColor: '#fff',
                      boxSizing: 'border-box',
                    }}
                  />
                  <span style={{ fontSize: '0.725rem', color: '#64748b', marginTop: '0.25rem', display: 'block' }}>
                    Max eligible: {pendingUnits} {selectedLine?.unit}
                  </span>
                </div>

                <div style={{ backgroundColor: '#fff', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0.75rem', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.8rem', color: '#64748b' }}>Additional Delivered Qty:</span>
                    <strong style={{ fontSize: '1.15rem', color: extraQty > 0 ? '#b45309' : '#059669' }}>
                      {extraQty > 0 ? `+${extraQty.toFixed(2)}` : '0.00'} {selectedLine?.unit}
                    </strong>
                  </div>
                  <div style={{ fontSize: '0.725rem', color: extraQty > 0 ? '#b45309' : '#059669', marginTop: '0.25rem' }}>
                    {extraQty > 0
                      ? `⚠️ Extra quantity detected. Classify reason below.`
                      : `Exact settlement: 0 extra quantity delivered.`}
                  </div>
                </div>
              </div>
            </div>

            {/* 3. EXTRA QUANTITY CLASSIFICATION (Appears only if extraQty > 0) */}
            {extraQty > 0 && (
              <div
                style={{
                  marginBottom: '1.5rem',
                  padding: '1.25rem',
                  backgroundColor: '#fffbeb',
                  borderRadius: '12px',
                  border: '2px solid #fcd34d',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 700, color: '#92400e', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span>⚡</span> 2. Extra Quantity Classification for +{extraQty.toFixed(2)} {selectedLine?.unit}
                  </h4>
                  <span style={{ fontSize: '0.75rem', backgroundColor: '#fef3c7', color: '#b45309', padding: '0.2rem 0.5rem', borderRadius: '4px', fontWeight: 600 }}>
                    Reason Mandatory
                  </span>
                </div>

                <p style={{ margin: '0 0 1rem', fontSize: '0.8rem', color: '#78350f' }}>
                  The supplier delivered more items than the original defective claim ({pendingUnits} {selectedLine?.unit}). Select the confirmed business classification:
                </p>

                {/* 4 Classification Choices */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', marginBottom: '1rem' }}>
                  {/* Option A: Additional Free Replacement */}
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      padding: '0.85rem',
                      borderRadius: '8px',
                      border: `2px solid ${extraClassification === 'FREE_REPLACEMENT' ? '#059669' : '#e2e8f0'}`,
                      backgroundColor: extraClassification === 'FREE_REPLACEMENT' ? '#f0fdf4' : '#fff',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="radio"
                      name="extraClassification"
                      value="FREE_REPLACEMENT"
                      checked={extraClassification === 'FREE_REPLACEMENT'}
                      onChange={() => setExtraClassification('FREE_REPLACEMENT')}
                      style={{ marginTop: '0.2rem', marginRight: '0.6rem' }}
                    />
                    <div>
                      <strong style={{ display: 'block', fontSize: '0.85rem', color: extraClassification === 'FREE_REPLACEMENT' ? '#065f46' : '#1e293b' }}>
                        A. Free Replacement / Goodwill
                      </strong>
                      <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block', marginTop: '0.2rem' }}>
                        Supplier provides extra free of charge. No purchase payable or duplicate GST ITC created.
                      </span>
                    </div>
                  </label>

                  {/* Option B: Adjustment Against Another Pending Claim */}
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      padding: '0.85rem',
                      borderRadius: '8px',
                      border: `2px solid ${extraClassification === 'CLAIM_ADJUSTMENT' ? '#2563eb' : '#e2e8f0'}`,
                      backgroundColor: extraClassification === 'CLAIM_ADJUSTMENT' ? '#eff6ff' : '#fff',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="radio"
                      name="extraClassification"
                      value="CLAIM_ADJUSTMENT"
                      checked={extraClassification === 'CLAIM_ADJUSTMENT'}
                      onChange={() => setExtraClassification('CLAIM_ADJUSTMENT')}
                      style={{ marginTop: '0.2rem', marginRight: '0.6rem' }}
                    />
                    <div>
                      <strong style={{ display: 'block', fontSize: '0.85rem', color: extraClassification === 'CLAIM_ADJUSTMENT' ? '#1e40af' : '#1e293b' }}>
                        B. Settle Another Pending Claim
                      </strong>
                      <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block', marginTop: '0.2rem' }}>
                        Supplier delivers extra to settle another outstanding replacement claim from the same vendor.
                      </span>
                    </div>
                  </label>

                  {/* Option C: Paid Additional Purchase */}
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      padding: '0.85rem',
                      borderRadius: '8px',
                      border: `2px solid ${extraClassification === 'PAID_PURCHASE' ? '#7c3aed' : '#e2e8f0'}`,
                      backgroundColor: extraClassification === 'PAID_PURCHASE' ? '#f5f3ff' : '#fff',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="radio"
                      name="extraClassification"
                      value="PAID_PURCHASE"
                      checked={extraClassification === 'PAID_PURCHASE'}
                      onChange={() => setExtraClassification('PAID_PURCHASE')}
                      style={{ marginTop: '0.2rem', marginRight: '0.6rem' }}
                    />
                    <div>
                      <strong style={{ display: 'block', fontSize: '0.85rem', color: extraClassification === 'PAID_PURCHASE' ? '#5b21b6' : '#1e293b' }}>
                        C. Paid Additional Purchase
                      </strong>
                      <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block', marginTop: '0.2rem' }}>
                        Extra items are normal paid purchase. Follows purchase inward, supplier payable, and GST rules.
                      </span>
                    </div>
                  </label>

                  {/* Option D: Unconfirmed / Sent by Mistake */}
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      padding: '0.85rem',
                      borderRadius: '8px',
                      border: `2px solid ${extraClassification === 'UNVERIFIED' ? '#dc2626' : '#e2e8f0'}`,
                      backgroundColor: extraClassification === 'UNVERIFIED' ? '#fef2f2' : '#fff',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="radio"
                      name="extraClassification"
                      value="UNVERIFIED"
                      checked={extraClassification === 'UNVERIFIED'}
                      onChange={() => setExtraClassification('UNVERIFIED')}
                      style={{ marginTop: '0.2rem', marginRight: '0.6rem' }}
                    />
                    <div>
                      <strong style={{ display: 'block', fontSize: '0.85rem', color: extraClassification === 'UNVERIFIED' ? '#991b1b' : '#1e293b' }}>
                        D. Unconfirmed / Sent by Mistake
                      </strong>
                      <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block', marginTop: '0.2rem' }}>
                        Supplier reason unconfirmed. Held in quarantine OUT of saleable stock until verified.
                      </span>
                    </div>
                  </label>
                </div>

                {/* Sub-panels based on classification */}
                {extraClassification === 'CLAIM_ADJUSTMENT' && (
                  <div style={{ backgroundColor: '#fff', padding: '1rem', borderRadius: '8px', border: '1px solid #bfdbfe', marginTop: '0.75rem' }}>
                    <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, color: '#1e3a8a', marginBottom: '0.4rem' }}>
                      Select Pending Claim from {supplierReturn.supplier_name || 'Vendor'} to Settle *
                    </label>
                    {loadingClaims ? (
                      <div style={{ fontSize: '0.8rem', color: '#64748b', padding: '0.5rem 0' }}>Loading pending claims...</div>
                    ) : pendingClaims.length === 0 ? (
                      <div style={{ fontSize: '0.8rem', color: '#dc2626', backgroundColor: '#fee2e2', padding: '0.5rem', borderRadius: '6px' }}>
                        No other open return claims found for this supplier. Please choose a different classification.
                      </div>
                    ) : (
                      <select
                        value={selectedAdjustedLineId}
                        onChange={(e) => setSelectedAdjustedLineId(e.target.value)}
                        style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                      >
                        {pendingClaims.map((c) => (
                          <option key={c.line_id} value={c.line_id}>
                            Return {c.return_number} ({c.return_date}) - {c.item_name} [Pending: {(c.pending_qty_milli / 1000).toFixed(1)} {c.unit}]
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}

                {extraClassification === 'PAID_PURCHASE' && (
                  <div style={{ backgroundColor: '#fff', padding: '1rem', borderRadius: '8px', border: '1px solid #ddd6fe', marginTop: '0.75rem', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.75rem' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#4b5563', marginBottom: '0.25rem' }}>
                        Agreed Cost / Unit (₹) *
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        value={extraCostStr}
                        onChange={(e) => setExtraCostStr(e.target.value)}
                        style={{ width: '100%', padding: '0.45rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#4b5563', marginBottom: '0.25rem' }}>
                        GST Tax Rate (%)
                      </label>
                      <select
                        value={extraTaxRateBp}
                        onChange={(e) => setExtraTaxRateBp(Number(e.target.value))}
                        style={{ width: '100%', padding: '0.45rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                      >
                        <option value={0}>0% (Exempt)</option>
                        <option value={500}>5% GST</option>
                        <option value={1200}>12% GST</option>
                        <option value={1800}>18% GST</option>
                        <option value={2800}>28% GST</option>
                      </select>
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#4b5563', marginBottom: '0.25rem' }}>
                        Supplier Invoice #
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. INV-9041"
                        value={supplierInvoiceNo}
                        onChange={(e) => setSupplierInvoiceNo(e.target.value)}
                        style={{ width: '100%', padding: '0.45rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#4b5563', marginBottom: '0.25rem' }}>
                        Payable Added (₹)
                      </label>
                      <div style={{ padding: '0.45rem', backgroundColor: '#f5f3ff', borderRadius: '6px', fontWeight: 700, color: '#6d28d9', fontSize: '0.9rem' }}>
                        ₹{(paidTotalMinor / 100).toFixed(2)}
                      </div>
                    </div>
                  </div>
                )}

                {/* Supplier Confirmation Notes for Extra Goods */}
                <div style={{ marginTop: '0.75rem' }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#374151', marginBottom: '0.3rem' }}>
                    Supplier Confirmation & Reason Notes {extraClassification === 'FREE_REPLACEMENT' ? '*' : ''}
                  </label>
                  <input
                    type="text"
                    required={extraClassification === 'FREE_REPLACEMENT'}
                    placeholder={
                      extraClassification === 'FREE_REPLACEMENT'
                        ? 'e.g. Vendor agreed 3 pieces provided free of charge for customer goodwill'
                        : extraClassification === 'UNVERIFIED'
                        ? 'e.g. Delivered 3 extra pieces without paperwork; waiting for supplier sales rep confirmation'
                        : 'Notes regarding vendor confirmation...'
                    }
                    value={supplierConfirmationNotes}
                    onChange={(e) => setSupplierConfirmationNotes(e.target.value)}
                    style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem', boxSizing: 'border-box' }}
                  />
                </div>
              </div>
            )}

            {/* 4. STOCK RECEIVING & CONDITION INSPECTION */}
            <div style={{ marginBottom: '1.5rem' }}>
              <h4 style={{ margin: '0 0 0.75rem', fontSize: '0.95rem', fontWeight: 700, color: '#1e293b', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span>🔍</span> 3. Physical Condition Inspection
              </h4>

              <div style={{ display: 'grid', gridTemplateColumns: extraQty > 0 ? '1fr 1fr' : '1fr', gap: '1rem' }}>
                {/* Original claim condition */}
                <div style={{ padding: '0.85rem', borderRadius: '8px', border: '1px solid #e2e8f0', backgroundColor: '#f8fafc' }}>
                  <div style={{ fontWeight: 600, fontSize: '0.825rem', color: '#334155', marginBottom: '0.5rem' }}>
                    Original Replacement Pieces ({claimedQty} {selectedLine?.unit})
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                    <button
                      type="button"
                      onClick={() => { setOriginalCondition('GOOD'); setOriginalDamagedQtyStr('0'); }}
                      style={{
                        flex: 1,
                        padding: '0.4rem',
                        borderRadius: '6px',
                        border: originalCondition === 'GOOD' ? '2px solid #059669' : '1px solid #cbd5e1',
                        backgroundColor: originalCondition === 'GOOD' ? '#ecfdf5' : '#fff',
                        color: originalCondition === 'GOOD' ? '#047857' : '#475569',
                        fontWeight: 600,
                        fontSize: '0.775rem',
                        cursor: 'pointer',
                      }}
                    >
                      ✓ All Good / Saleable
                    </button>
                    <button
                      type="button"
                      onClick={() => setOriginalCondition('DAMAGED')}
                      style={{
                        flex: 1,
                        padding: '0.4rem',
                        borderRadius: '6px',
                        border: originalCondition === 'DAMAGED' ? '2px solid #dc2626' : '1px solid #cbd5e1',
                        backgroundColor: originalCondition === 'DAMAGED' ? '#fef2f2' : '#fff',
                        color: originalCondition === 'DAMAGED' ? '#b91c1c' : '#475569',
                        fontWeight: 600,
                        fontSize: '0.775rem',
                        cursor: 'pointer',
                      }}
                    >
                      ✗ Damaged on Arrival
                    </button>
                  </div>
                  {originalCondition === 'DAMAGED' && (
                    <div>
                      <label style={{ fontSize: '0.75rem', color: '#dc2626', fontWeight: 600 }}>Damaged Qty:</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        max={claimedQty}
                        value={originalDamagedQtyStr}
                        onChange={(e) => setOriginalDamagedQtyStr(e.target.value)}
                        style={{ width: '100%', padding: '0.35rem 0.5rem', borderRadius: '4px', border: '1px solid #f87171', fontSize: '0.8rem', marginTop: '0.2rem' }}
                      />
                    </div>
                  )}
                </div>

                {/* Extra goods condition (if applicable) */}
                {extraQty > 0 && (
                  <div style={{ padding: '0.85rem', borderRadius: '8px', border: '1px solid #e2e8f0', backgroundColor: '#f8fafc' }}>
                    <div style={{ fontWeight: 600, fontSize: '0.825rem', color: '#334155', marginBottom: '0.5rem' }}>
                      Additional Pieces (+{extraQty} {selectedLine?.unit})
                    </div>
                    {extraClassification === 'UNVERIFIED' ? (
                      <div style={{ fontSize: '0.8rem', color: '#dc2626', padding: '0.5rem', backgroundColor: '#fee2e2', borderRadius: '6px' }}>
                        ⚠️ Marked as UNVERIFIED. Automatically quarantined out of saleable stock.
                      </div>
                    ) : (
                      <>
                        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                          <button
                            type="button"
                            onClick={() => { setExtraCondition('GOOD'); setExtraDamagedQtyStr('0'); }}
                            style={{
                              flex: 1,
                              padding: '0.4rem',
                              borderRadius: '6px',
                              border: extraCondition === 'GOOD' ? '2px solid #059669' : '1px solid #cbd5e1',
                              backgroundColor: extraCondition === 'GOOD' ? '#ecfdf5' : '#fff',
                              color: extraCondition === 'GOOD' ? '#047857' : '#475569',
                              fontWeight: 600,
                              fontSize: '0.775rem',
                              cursor: 'pointer',
                            }}
                          >
                            ✓ All Good / Saleable
                          </button>
                          <button
                            type="button"
                            onClick={() => setExtraCondition('DAMAGED')}
                            style={{
                              flex: 1,
                              padding: '0.4rem',
                              borderRadius: '6px',
                              border: extraCondition === 'DAMAGED' ? '2px solid #dc2626' : '1px solid #cbd5e1',
                              backgroundColor: extraCondition === 'DAMAGED' ? '#fef2f2' : '#fff',
                              color: extraCondition === 'DAMAGED' ? '#b91c1c' : '#475569',
                              fontWeight: 600,
                              fontSize: '0.775rem',
                              cursor: 'pointer',
                            }}
                          >
                            ✗ Partial / Damaged
                          </button>
                        </div>
                        {extraCondition === 'DAMAGED' && (
                          <div>
                            <label style={{ fontSize: '0.75rem', color: '#dc2626', fontWeight: 600 }}>Extra Damaged Qty:</label>
                            <input
                              type="number"
                              step="any"
                              min="0"
                              max={extraQty}
                              value={extraDamagedQtyStr}
                              onChange={(e) => setExtraDamagedQtyStr(e.target.value)}
                              style={{ width: '100%', padding: '0.35rem 0.5rem', borderRadius: '4px', border: '1px solid #f87171', fontSize: '0.8rem', marginTop: '0.2rem' }}
                            />
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* 5. DELIVERY REFERENCE & TEXTILE ATTRIBUTES */}
            <div style={{ marginBottom: '1.5rem', padding: '1rem', backgroundColor: '#f8fafc', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1.2fr 1fr 1fr 1fr', gap: '0.75rem', marginBottom: '0.75rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>
                    Supplier Challan / LR # *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. DC-9841 / LR-224"
                    value={challanNo}
                    onChange={(e) => setChallanNo(e.target.value)}
                    style={{ width: '100%', padding: '0.45rem 0.6rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#0369a1', marginBottom: '0.25rem' }}>
                    Supplier Invoice # (Import Key)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. INV-2026-205"
                    value={supplierInvoiceNo}
                    onChange={(e) => setSupplierInvoiceNo(e.target.value.toUpperCase())}
                    style={{ width: '100%', padding: '0.45rem 0.6rem', borderRadius: '6px', border: '1.5px solid #38bdf8', fontSize: '0.85rem', background: '#f0f9ff', fontWeight: 600, color: '#0369a1' }}
                    title="Invoice number used later in Excel Product Import to automatically prevent duplicate stock"
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>
                    Delivery Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={receivedDate}
                    onChange={(e) => setReceivedDate(e.target.value)}
                    style={{ width: '100%', padding: '0.45rem 0.6rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>
                    New Batch #
                  </label>
                  <input
                    type="text"
                    placeholder="Batch"
                    value={batchNo}
                    onChange={(e) => setBatchNo(e.target.value)}
                    style={{ width: '100%', padding: '0.45rem 0.6rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>
                    New Roll #
                  </label>
                  <input
                    type="text"
                    placeholder="Roll"
                    value={rollNo}
                    onChange={(e) => setRollNo(e.target.value)}
                    style={{ width: '100%', padding: '0.45rem 0.6rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.75rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#4b5563', marginBottom: '0.25rem' }}>Size</label>
                  <input
                    type="text"
                    value={size}
                    onChange={(e) => setSize(e.target.value)}
                    style={{ width: '100%', padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.8rem' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#4b5563', marginBottom: '0.25rem' }}>Colour</label>
                  <input
                    type="text"
                    value={colour}
                    onChange={(e) => setColour(e.target.value)}
                    style={{ width: '100%', padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.8rem' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#4b5563', marginBottom: '0.25rem' }}>Design</label>
                  <input
                    type="text"
                    value={design}
                    onChange={(e) => setDesign(e.target.value)}
                    style={{ width: '100%', padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.8rem' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#4b5563', marginBottom: '0.25rem' }}>Fabric</label>
                  <input
                    type="text"
                    value={fabricType}
                    onChange={(e) => setFabricType(e.target.value)}
                    style={{ width: '100%', padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.8rem' }}
                  />
                </div>
              </div>
            </div>

            {/* 6. RECEIVING SCREEN SUMMARY (Section 9 Breakdown) */}
            <div
              style={{
                backgroundColor: '#f1f5f9',
                borderRadius: '12px',
                padding: '1.25rem',
                border: '1px solid #cbd5e1',
                marginBottom: '1rem',
              }}
            >
              <h4 style={{ margin: '0 0 0.75rem', fontSize: '0.9rem', fontWeight: 700, color: '#0f172a', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Pre-Confirmation Summary & Inventory Breakdown
              </h4>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '0.5rem', fontSize: '0.85rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.35rem 0.5rem', backgroundColor: '#fff', borderRadius: '6px' }}>
                  <span style={{ color: '#475569' }}>Original replacement quantity accepted:</span>
                  <strong style={{ color: '#059669' }}>{origGood.toFixed(1)} {selectedLine?.unit}</strong>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.35rem 0.5rem', backgroundColor: '#fff', borderRadius: '6px' }}>
                  <span style={{ color: '#475569' }}>Additional free quantity accepted:</span>
                  <strong style={{ color: '#059669' }}>{additionalFreeAccepted.toFixed(1)} {selectedLine?.unit}</strong>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.35rem 0.5rem', backgroundColor: '#fff', borderRadius: '6px' }}>
                  <span style={{ color: '#475569' }}>Additional quantity against another claim:</span>
                  <strong style={{ color: '#2563eb' }}>{additionalAgainstAnotherClaim.toFixed(1)} {selectedLine?.unit}</strong>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.35rem 0.5rem', backgroundColor: '#fff', borderRadius: '6px' }}>
                  <span style={{ color: '#475569' }}>Paid additional purchase:</span>
                  <strong style={{ color: '#7c3aed' }}>{paidAdditionalPurchase.toFixed(1)} {selectedLine?.unit}</strong>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.35rem 0.5rem', backgroundColor: '#fff', borderRadius: '6px' }}>
                  <span style={{ color: '#475569' }}>Damaged / rejected quantity:</span>
                  <strong style={{ color: totalDamagedRejected > 0 ? '#dc2626' : '#64748b' }}>
                    {totalDamagedRejected.toFixed(1)} {selectedLine?.unit}
                  </strong>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.35rem 0.5rem', backgroundColor: '#fff', borderRadius: '6px' }}>
                  <span style={{ color: '#475569' }}>Unverified quantity (quarantined):</span>
                  <strong style={{ color: extraUnverified > 0 ? '#ea580c' : '#64748b' }}>
                    {extraUnverified.toFixed(1)} {selectedLine?.unit}
                  </strong>
                </div>
              </div>

              <div
                style={{
                  marginTop: '0.75rem',
                  paddingTop: '0.75rem',
                  borderTop: '2px dashed #cbd5e1',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <div>
                  <span style={{ fontSize: '0.8rem', color: '#64748b' }}>Total Physical Received: </span>
                  <strong style={{ fontSize: '1rem', color: '#0f172a' }}>{deliveredQty.toFixed(1)} {selectedLine?.unit}</strong>
                </div>
                <div>
                  <span style={{ fontSize: '0.85rem', color: '#059669', fontWeight: 600 }}>Total Saleable Stock Addition: </span>
                  <strong style={{ fontSize: '1.15rem', color: '#059669', backgroundColor: '#d1fae5', padding: '0.2rem 0.6rem', borderRadius: '6px' }}>
                    +{totalSaleableStockAddition.toFixed(1)} {selectedLine?.unit}
                  </strong>
                </div>
              </div>
            </div>
          </form>
        </div>

        {/* Footer Actions */}
        <div
          style={{
            padding: '1.25rem 1.75rem',
            borderTop: '1px solid #e2e8f0',
            backgroundColor: '#f8fafc',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div style={{ fontSize: '0.8rem', color: '#64748b' }}>
            {claimedQty < pendingUnits && (
              <span style={{ color: '#d97706', fontWeight: 500 }}>
                Partial receipt: {(pendingUnits - claimedQty).toFixed(1)} {selectedLine?.unit} will remain pending on this return.
              </span>
            )}
          </div>

          <div style={{ display: 'flex', gap: '0.75rem' }}>
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              style={{
                padding: '0.6rem 1.25rem',
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                backgroundColor: '#fff',
                color: '#475569',
                fontWeight: 600,
                fontSize: '0.875rem',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="replacement-form"
              disabled={submitting}
              style={{
                padding: '0.6rem 1.5rem',
                border: 'none',
                borderRadius: '8px',
                backgroundColor: '#059669',
                color: '#fff',
                fontWeight: 700,
                fontSize: '0.875rem',
                cursor: submitting ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                boxShadow: '0 4px 6px -1px rgba(5, 150, 105, 0.3)',
              }}
            >
              {submitting ? 'Recording Receipt...' : 'Confirm Supplier Replacement Receipt'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
