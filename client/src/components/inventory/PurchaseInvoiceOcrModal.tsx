import React, { useRef, useState } from 'react';
import {
  scanPurchaseInvoiceOcr,
  type Item,
  type Party,
  type PurchaseInvoiceOcrLineItem,
  type PurchaseInvoiceOcrResult,
} from '../../api.ts';
import {
  Camera,
  Upload,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  X,
  Plus,
  Trash2,
  Loader2,
  FileText,
} from 'lucide-react';
import './PurchaseBentoModal.css';

export interface OcrPurchaseApplyPayload {
  supplierId?: string;
  invoiceNumber?: string;
  invoiceDate?: string;
  otherChargesRupees?: number;
  note?: string;
  attachmentName?: string;
  attachmentData?: string;
  lines: Array<{
    itemId: string;
    name: string;
    unit: string;
    receivedQty: number;
    billedQty: number;
    costRupees: number;
    taxRateBp: number;
    discountRupees: number;
    batchNo: string;
    expiry: string;
    trackBatch: boolean;
    sellingPriceMinor: number;
  }>;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  suppliers: Party[];
  items: Item[];
  onApplyToPurchase: (payload: OcrPurchaseApplyPayload) => void;
  showToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

export const PurchaseInvoiceOcrModal: React.FC<Props> = ({
  isOpen,
  onClose,
  suppliers,
  items,
  onApplyToPurchase,
  showToast = (m) => alert(m),
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const [scanning, setScanning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [previewName, setPreviewName] = useState<string>('');
  const [attachmentData, setAttachmentData] = useState<string>('');
  const [ocrResult, setOcrResult] = useState<PurchaseInvoiceOcrResult | null>(null);

  // Editable reviewed state
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>('');
  const [invoiceNumber, setInvoiceNumber] = useState<string>('');
  const [invoiceDate, setInvoiceDate] = useState<string>(new Date().toISOString().slice(0, 10));
  const [otherChargesRupees, setOtherChargesRupees] = useState<string>('0');
  const [reviewedItems, setReviewedItems] = useState<PurchaseInvoiceOcrLineItem[]>([]);
  const [showRawText, setShowRawText] = useState(false);

  if (!isOpen) return null;

  const resetAll = () => {
    setScanning(false);
    setErrorMsg('');
    setPreviewName('');
    setAttachmentData('');
    setOcrResult(null);
    setSelectedSupplierId('');
    setInvoiceNumber('');
    setInvoiceDate(new Date().toISOString().slice(0, 10));
    setOtherChargesRupees('0');
    setReviewedItems([]);
    setShowRawText(false);
  };

  const handleClose = () => {
    resetAll();
    onClose();
  };

  const handleProcessFile = async (file?: File | null) => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setErrorMsg('File exceeds 10 MB size limit. Compress or capture a lighter image/PDF.');
      return;
    }

    setScanning(true);
    setErrorMsg('');
    setPreviewName(file.name);

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(file);
      });

      setAttachmentData(dataUrl);
      const res = await scanPurchaseInvoiceOcr({
        fileName: file.name,
        fileData: dataUrl,
        mimeType: file.type || undefined,
      });

      const ocr = res.ocr;
      setOcrResult(ocr);
      setSelectedSupplierId(ocr.supplier.matchedSupplierId || suppliers[0]?.id || '');
      setInvoiceNumber(ocr.invoice.invoiceNumber || '');
      setInvoiceDate(ocr.invoice.invoiceDate || new Date().toISOString().slice(0, 10));
      setOtherChargesRupees(String(ocr.invoice.otherChargesRupees ?? 0));
      setReviewedItems(ocr.items || []);
      showToast(`OCR extracted ${ocr.items.length} line item(s) via ${ocr.provider}.`, 'success');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to scan purchase invoice with Google Vision OCR.');
    } finally {
      setScanning(false);
    }
  };

  const handleUpdateLine = (index: number, patch: Partial<PurchaseInvoiceOcrLineItem>) => {
    setReviewedItems((prev) =>
      prev.map((row, idx) => {
        if (idx !== index) return row;
        const next = { ...row, ...patch };
        if (patch.matchedItemId !== undefined) {
          const catalogItem = items.find((it) => it.id === patch.matchedItemId);
          if (catalogItem) {
            next.matchedItemName = catalogItem.name;
            next.unit = catalogItem.unit || next.unit;
            if (!next.hsn && catalogItem.hsn) next.hsn = catalogItem.hsn;
            if (!next.gstRatePct && catalogItem.taxRateBp) {
              next.gstRatePct = Number(catalogItem.taxRateBp) / 100;
            }
          } else {
            next.matchedItemName = null;
          }
        }
        return next;
      }),
    );
  };

  const handleAddBlankLine = () => {
    const first = items[0];
    setReviewedItems((prev) => [
      ...prev,
      {
        id: `manual-${Date.now()}`,
        description: first?.name || 'New Line Item',
        matchedItemId: first?.id || null,
        matchedItemName: first?.name || null,
        sku: first?.sku || '',
        hsn: first?.hsn || '',
        unit: first?.unit || 'pcs',
        qty: 1,
        unitCostRupees: first?.costMinor ? first.costMinor / 100 : 0,
        discountRupees: 0,
        gstRatePct: first?.taxRateBp ? first.taxRateBp / 100 : 0,
        batchNo: '',
        expiry: '',
        lineTotalRupees: first?.costMinor ? first.costMinor / 100 : 0,
        confidence: 'medium',
        uncertainFields: [],
      },
    ]);
  };

  const handleRemoveLine = (index: number) => {
    setReviewedItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleApply = () => {
    const validLines = reviewedItems
      .filter((r) => (r.matchedItemId || items[0]?.id) && r.qty > 0)
      .map((r) => {
        const catalogItem =
          items.find((it) => it.id === r.matchedItemId) ||
          items[0];
        const qty = Number(r.qty) > 0 ? Number(r.qty) : 1;
        return {
          itemId: catalogItem?.id || '',
          name: r.matchedItemName || r.description || catalogItem?.name || 'Scanned Item',
          unit: r.unit || catalogItem?.unit || 'pcs',
          receivedQty: qty,
          billedQty: qty,
          costRupees: Number(r.unitCostRupees) >= 0 ? Number(r.unitCostRupees) : 0,
          taxRateBp: Math.round((Number(r.gstRatePct) || 0) * 100),
          discountRupees: Number(r.discountRupees) >= 0 ? Number(r.discountRupees) : 0,
          batchNo: r.batchNo || '',
          expiry: r.expiry || '',
          trackBatch: Boolean((catalogItem as any)?.trackBatch ?? (catalogItem as any)?.track_batch),
          sellingPriceMinor: catalogItem?.priceMinor || 0,
        };
      });

    if (validLines.length === 0) {
      setErrorMsg('Map or keep at least one valid product row before importing into Purchase Bill.');
      return;
    }

    onApplyToPurchase({
      supplierId: selectedSupplierId || undefined,
      invoiceNumber: invoiceNumber.trim() || undefined,
      invoiceDate: invoiceDate || undefined,
      otherChargesRupees: Number(otherChargesRupees) || 0,
      note: ocrResult?.supplier.extractedName
        ? `OCR scanned from ${ocrResult.supplier.extractedName}`
        : 'Scanned via Google Cloud Vision OCR',
      attachmentName: previewName || undefined,
      attachmentData: attachmentData || undefined,
      lines: validLines,
    });
    handleClose();
  };

  return (
    <div className="pbm-modal-overlay" role="dialog" aria-modal="true" aria-label="Scan Purchase Invoice OCR">
      <div className="pbm-modal-container" style={{ maxWidth: '1080px' }}>
        <div className="pbm-header">
          <div className="pbm-header-left">
            <div className="pbm-header-icon-box">
              <Sparkles size={20} />
            </div>
            <div>
              <h2 className="pbm-header-title">Scan Supplier Purchase Bill (Google Cloud Vision OCR)</h2>
              <p className="pbm-header-sub">
                Capture camera photo or upload PDF/image bill — extract supplier, GSTIN, invoice totals, and stock rows.
              </p>
            </div>
          </div>
          <button type="button" className="pbm-btn-close" onClick={handleClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="pbm-body">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.pdf"
            style={{ display: 'none' }}
            onChange={(e) => {
              handleProcessFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: 'none' }}
            onChange={(e) => {
              handleProcessFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          {errorMsg && (
            <div
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                color: '#991b1b',
                borderRadius: '12px',
                padding: '0.8rem 1rem',
                fontSize: '0.84rem',
                fontWeight: 600,
              }}
            >
              {errorMsg}
            </div>
          )}

          <div className="pbm-ocr-dropzone">
            {scanning ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
                <Loader2 size={28} style={{ color: '#6d4aff', animation: 'spin 1s linear infinite' }} />
                <div style={{ fontWeight: 800, color: '#1e293b' }}>
                  Analyzing {previewName || 'invoice'} with Google Cloud Vision...
                </div>
              </div>
            ) : (
              <>
                <div style={{ fontWeight: 800, color: '#1e293b', fontSize: '0.96rem' }}>
                  {ocrResult
                    ? `Scanned: ${previewName} (${ocrResult.pages} page${ocrResult.pages > 1 ? 's' : ''})`
                    : 'Upload or Capture Supplier Purchase Invoice'}
                </div>
                <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                  Supports JPG, PNG, WEBP, TIFF, or PDF (max 10 MB)
                </div>
                <div className="pbm-ocr-actions-row">
                  <button
                    type="button"
                    className="pbm-btn-primary"
                    style={{ padding: '0.55rem 1.05rem', fontSize: '0.82rem' }}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={15} /> Upload Image / PDF
                  </button>
                  <button
                    type="button"
                    className="pbm-ocr-secondary-btn"
                    onClick={() => cameraInputRef.current?.click()}
                  >
                    <Camera size={15} /> Capture with Camera
                  </button>
                  {ocrResult && (
                    <button
                      type="button"
                      className="pbm-ocr-secondary-btn"
                      onClick={() => setShowRawText((v) => !v)}
                    >
                      <FileText size={15} /> {showRawText ? 'Hide Raw OCR Text' : 'Inspect Raw OCR Text'}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          {ocrResult && (
            <>
              {ocrResult.warnings.length > 0 && (
                <div
                  style={{
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    color: '#92400e',
                    borderRadius: '12px',
                    padding: '0.7rem 0.95rem',
                    fontSize: '0.8rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.25rem',
                  }}
                >
                  {ocrResult.warnings.map((w, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <AlertTriangle size={14} /> <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {showRawText && (
                <div className="pbm-bento-tile">
                  <div className="pbm-tile-heading">Raw OCR Text ({ocrResult.provider})</div>
                  <pre
                    style={{
                      margin: 0,
                      maxHeight: '180px',
                      overflow: 'auto',
                      fontSize: '0.75rem',
                      background: '#0f172a',
                      color: '#e2e8f0',
                      padding: '0.75rem',
                      borderRadius: '10px',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {ocrResult.rawText}
                  </pre>
                </div>
              )}

              <div className="pbm-bento-tile">
                <div className="pbm-tile-heading">
                  <span>Extracted Invoice Header</span>
                  {ocrResult.supplier.extractedGstin && (
                    <span className="pbm-ocr-badge-ok">GSTIN: {ocrResult.supplier.extractedGstin}</span>
                  )}
                </div>

                <div className="pbm-grid-credentials">
                  <div className="pbm-form-field">
                    <div className="pbm-label-row">
                      <span>Matched Supplier</span>
                      {ocrResult.supplier.extractedName && (
                        <span style={{ fontSize: '0.7rem', color: '#64748b' }}>
                          OCR: {ocrResult.supplier.extractedName}
                        </span>
                      )}
                    </div>
                    <select
                      className="pbm-select"
                      value={selectedSupplierId}
                      onChange={(e) => setSelectedSupplierId(e.target.value)}
                    >
                      <option value="">-- Select Supplier --</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} {s.gstin ? `(${s.gstin})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="pbm-form-field">
                    <div className="pbm-label-row"><span>Supplier Invoice #</span></div>
                    <input
                      className="pbm-input"
                      value={invoiceNumber}
                      onChange={(e) => setInvoiceNumber(e.target.value)}
                      placeholder="Invoice No"
                    />
                  </div>

                  <div className="pbm-form-field">
                    <div className="pbm-label-row"><span>Invoice Date</span></div>
                    <input
                      type="date"
                      className="pbm-input"
                      value={invoiceDate}
                      onChange={(e) => setInvoiceDate(e.target.value)}
                    />
                  </div>

                  <div className="pbm-form-field">
                    <div className="pbm-label-row"><span>Freight / Other Charges (₹)</span></div>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className="pbm-input"
                      value={otherChargesRupees}
                      onChange={(e) => setOtherChargesRupees(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="pbm-bento-tile">
                <div className="pbm-tile-heading">
                  <span>Extracted Line Items ({reviewedItems.length})</span>
                  <button
                    type="button"
                    className="pbm-ocr-secondary-btn"
                    style={{ padding: '0.3rem 0.65rem', fontSize: '0.75rem' }}
                    onClick={handleAddBlankLine}
                  >
                    <Plus size={13} /> Add Row
                  </button>
                </div>

                <div className="pbm-ocr-table-wrap">
                  <table className="pbm-ocr-table">
                    <thead>
                      <tr>
                        <th>OCR Description</th>
                        <th>Catalog Match</th>
                        <th>HSN</th>
                        <th style={{ width: '74px' }}>Qty</th>
                        <th style={{ width: '96px' }}>Rate (₹)</th>
                        <th style={{ width: '74px' }}>GST %</th>
                        <th style={{ width: '96px' }}>Batch</th>
                        <th style={{ width: '88px' }}>Expiry</th>
                        <th>Status</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {reviewedItems.map((line, idx) => (
                        <tr key={line.id}>
                          <td>
                            <input
                              className="pbm-input"
                              style={{ height: '32px', minWidth: '160px' }}
                              value={line.description}
                              onChange={(e) => handleUpdateLine(idx, { description: e.target.value })}
                            />
                          </td>
                          <td>
                            <select
                              className="pbm-select"
                              style={{ height: '32px', minWidth: '175px' }}
                              value={line.matchedItemId || ''}
                              onChange={(e) => handleUpdateLine(idx, { matchedItemId: e.target.value || null })}
                            >
                              <option value="">Use default / first item</option>
                              {items.map((it) => (
                                <option key={it.id} value={it.id}>
                                  {it.name} ({it.unit || 'pcs'})
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <input
                              className="pbm-input"
                              style={{ height: '32px', width: '78px' }}
                              value={line.hsn}
                              onChange={(e) => handleUpdateLine(idx, { hsn: e.target.value })}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              min="0.001"
                              step="any"
                              className="pbm-input"
                              style={{ height: '32px' }}
                              value={line.qty}
                              onChange={(e) => handleUpdateLine(idx, { qty: parseFloat(e.target.value) || 0 })}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              className="pbm-input"
                              style={{ height: '32px' }}
                              value={line.unitCostRupees}
                              onChange={(e) =>
                                handleUpdateLine(idx, { unitCostRupees: parseFloat(e.target.value) || 0 })
                              }
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              min="0"
                              step="0.1"
                              className="pbm-input"
                              style={{ height: '32px' }}
                              value={line.gstRatePct}
                              onChange={(e) =>
                                handleUpdateLine(idx, { gstRatePct: parseFloat(e.target.value) || 0 })
                              }
                            />
                          </td>
                          <td>
                            <input
                              className="pbm-input"
                              style={{ height: '32px' }}
                              value={line.batchNo}
                              onChange={(e) => handleUpdateLine(idx, { batchNo: e.target.value })}
                              placeholder="Batch"
                            />
                          </td>
                          <td>
                            <input
                              className="pbm-input"
                              style={{ height: '32px' }}
                              value={line.expiry}
                              onChange={(e) => handleUpdateLine(idx, { expiry: e.target.value })}
                              placeholder="MM/YY"
                            />
                          </td>
                          <td>
                            {line.matchedItemId ? (
                              <span className="pbm-ocr-badge-ok">
                                <CheckCircle2 size={11} /> Matched
                              </span>
                            ) : (
                              <span className="pbm-ocr-badge-warn">
                                <AlertTriangle size={11} /> Verify
                              </span>
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              onClick={() => handleRemoveLine(idx)}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#dc2626',
                                cursor: 'pointer',
                                padding: '4px',
                              }}
                              aria-label="Remove line"
                            >
                              <Trash2 size={15} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>

        <div
          style={{
            padding: '0.9rem 1.35rem',
            borderTop: '1px solid #e2e8f0',
            background: '#ffffff',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
          }}
        >
          <button type="button" className="pbm-ocr-secondary-btn" onClick={handleClose}>
            Cancel
          </button>
          <button
            type="button"
            className="pbm-btn-primary"
            style={{ padding: '0.65rem 1.25rem', fontSize: '0.85rem' }}
            disabled={!ocrResult || reviewedItems.length === 0 || scanning}
            onClick={handleApply}
          >
            <CheckCircle2 size={16} /> Apply Extracted Lines to Purchase Bill
          </button>
        </div>
      </div>
    </div>
  );
};
