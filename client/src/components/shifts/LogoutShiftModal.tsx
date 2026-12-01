import { createPortal } from 'react-dom';
import React, { useEffect } from 'react';
import {
  LockIcon,
  StoreIcon,
  ClockIcon,
  CheckCircle2Icon,
  ArrowRightIcon,
  AlertTriangleIcon,
  WalletIcon,
} from '../inventory/InventoryIcons.tsx';

export interface LogoutShiftModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirmCloseAndLogout: () => void;
  onReconcileFirst: () => void;
  shiftNumber?: string | null;
  counterName?: string;
  branchName?: string;
}

export const LogoutShiftModal: React.FC<LogoutShiftModalProps> = ({
  isOpen,
  onClose,
  onConfirmCloseAndLogout,
  onReconcileFirst,
  shiftNumber,
  counterName = 'Counter 1',
  branchName = 'Main Branch',
}) => {
  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div
      className="modal-overlay theme-cashier"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 999999,
        background: 'rgba(16, 48, 44, 0.65)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
        animation: 'fadeInModal 0.18s ease-out',
      }}
    >
      <div
        className="shift-bento-dialog logout-shift-bento-dialog"
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: '560px',
          width: '92vw',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--surface, #ffffff)',
          borderRadius: '20px',
          overflow: 'hidden',
          boxShadow: '0 25px 60px -15px rgba(11, 43, 39, 0.3), 0 10px 24px -5px rgba(11, 43, 39, 0.1)',
          border: '1.5px solid var(--border, #dde9e6)',
          animation: 'scaleInModal 0.22s cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        {/* Top Accent Gradient Bar */}
        <div
          style={{
            height: '4px',
            background: 'linear-gradient(90deg, var(--sidebar, #0B2B27) 0%, var(--primary, #0E5E55) 50%, var(--ring, #1BA394) 100%)',
          }}
        />

        {/* 1. Header */}
        <div
          style={{
            padding: '1.2rem 1.6rem',
            borderBottom: '1px solid var(--border, #dde9e6)',
            background: 'var(--surface, #ffffff)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '1rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
            <div
              style={{
                width: '44px',
                height: '44px',
                borderRadius: '12px',
                background: 'rgba(217, 119, 6, 0.12)',
                color: '#d97706',
                border: '1.2px solid rgba(217, 119, 6, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 2px 8px rgba(217, 119, 6, 0.15)',
                flexShrink: 0,
              }}
            >
              <AlertTriangleIcon size={22} />
            </div>
            <div>
              <h3
                style={{
                  margin: 0,
                  fontSize: '1.18rem',
                  fontWeight: 800,
                  color: 'var(--sidebar, #0B2B27)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  letterSpacing: '-0.01em',
                }}
              >
                <span>Active Register Shift Open</span>
                <span
                  style={{
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: '20px',
                    background: '#fef3c7',
                    color: '#b45309',
                    border: '1px solid #fde68a',
                  }}
                >
                  Shift #{shiftNumber || 'ACTIVE'}
                </span>
              </h3>
              <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.82rem', color: 'var(--text-muted, #4a625f)' }}>
                You have a live register drawer currently active on this station.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            title="Close"
            style={{
              background: 'var(--surface, #ffffff)',
              border: '1px solid var(--border, #dde9e6)',
              borderRadius: '10px',
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              color: 'var(--text-muted, #4a625f)',
              transition: 'all 0.15s ease',
              flexShrink: 0,
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* 2. Body */}
        <div style={{ padding: '1.4rem 1.6rem', background: 'var(--bg, #f6faf9)', flex: 1, overflowY: 'auto' }}>
          {/* Context Ribbon (Station & Shift Info) */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '0.75rem',
              marginBottom: '1.15rem',
            }}
          >
            <div
              style={{
                background: 'var(--surface, #ffffff)',
                border: '1px solid var(--border, #dde9e6)',
                borderRadius: '12px',
                padding: '0.85rem 1rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                <span style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--text-muted, #4a625f)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Assigned Station
                </span>
                <StoreIcon size={13} style={{ color: 'var(--primary, #0E5E55)' }} />
              </div>
              <div style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--sidebar, #0B2B27)' }}>
                {counterName}
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted, #4a625f)' }}>
                Branch: {branchName}
              </div>
            </div>

            <div
              style={{
                background: 'var(--surface, #ffffff)',
                border: '1px solid var(--border, #dde9e6)',
                borderRadius: '12px',
                padding: '0.85rem 1rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                <span style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--text-muted, #4a625f)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Drawer Status
                </span>
                <WalletIcon size={13} style={{ color: '#d97706' }} />
              </div>
              <div style={{ fontSize: '1rem', fontWeight: 800, color: '#b45309', display: 'flex', alignItems: 'center', gap: '5px' }}>
                <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: '#22c55e', display: 'inline-block' }} />
                Shift #{shiftNumber || 'ACTIVE'}
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted, #4a625f)' }}>
                Station currently occupied
              </div>
            </div>
          </div>

          {/* Explanation Alert Bento Box */}
          <div
            style={{
              background: 'var(--surface, #ffffff)',
              border: '1.5px solid var(--border, #dde9e6)',
              borderRadius: '14px',
              padding: '1.1rem 1.25rem',
              marginBottom: '1rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem' }}>
              <div
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '8px',
                  background: 'var(--primary-soft, #E3F2EF)',
                  color: 'var(--primary, #0E5E55)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <LockIcon size={16} />
              </div>
              <div>
                <div style={{ fontSize: '0.88rem', fontWeight: 800, color: 'var(--sidebar, #0B2B27)', marginBottom: '0.35rem' }}>
                  Release counter for the next cashier?
                </div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted, #4a625f)', lineHeight: 1.45 }}>
                  While your shift is active, <strong>{counterName}</strong> is locked under your name. To allow your colleague or friend to select and use this counter immediately, your shift should be closed.
                </div>
              </div>
            </div>
          </div>

          {/* Action Choice Notice */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '0.65rem',
            }}
          >
            <div
              onClick={onConfirmCloseAndLogout}
              style={{
                background: 'var(--surface, #ffffff)',
                border: '1.5px solid rgba(27, 163, 148, 0.45)',
                borderRadius: '12px',
                padding: '0.9rem 1.1rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem',
                transition: 'all 0.15s ease',
                boxShadow: '0 2px 6px rgba(14, 63, 58, 0.08)',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.borderColor = 'var(--primary, #0E5E55)';
                e.currentTarget.style.transform = 'translateY(-1px)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.borderColor = 'rgba(27, 163, 148, 0.45)';
                e.currentTarget.style.transform = 'none';
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <div
                  style={{
                    width: '32px',
                    height: '32px',
                    borderRadius: '8px',
                    background: 'var(--primary-soft, #E3F2EF)',
                    color: 'var(--primary, #0E5E55)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <CheckCircle2Icon size={16} />
                </div>
                <div>
                  <div style={{ fontSize: '0.86rem', fontWeight: 800, color: 'var(--sidebar, #0B2B27)' }}>
                    Close Shift & Logout (Recommended)
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted, #4a625f)' }}>
                    Safely closes register drawer, frees {counterName}, and logs out.
                  </div>
                </div>
              </div>
              <ArrowRightIcon size={16} style={{ color: 'var(--primary, #0E5E55)', flexShrink: 0 }} />
            </div>

            <div
              onClick={onReconcileFirst}
              style={{
                background: 'var(--surface, #ffffff)',
                border: '1.5px solid var(--border, #dde9e6)',
                borderRadius: '12px',
                padding: '0.9rem 1.1rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem',
                transition: 'all 0.15s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.borderColor = 'var(--primary, #0E5E55)';
                e.currentTarget.style.transform = 'translateY(-1px)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.borderColor = 'var(--border, #dde9e6)';
                e.currentTarget.style.transform = 'none';
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <div
                  style={{
                    width: '32px',
                    height: '32px',
                    borderRadius: '8px',
                    background: 'rgba(0, 0, 0, 0.05)',
                    color: 'var(--text-muted, #4a625f)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <ClockIcon size={16} />
                </div>
                <div>
                  <div style={{ fontSize: '0.86rem', fontWeight: 800, color: 'var(--sidebar, #0B2B27)' }}>
                    Reconcile Drawer First
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted, #4a625f)' }}>
                    Count cash, check drawer variance, and print shift closing report.
                  </div>
                </div>
              </div>
              <ArrowRightIcon size={16} style={{ color: 'var(--text-muted, #4a625f)', flexShrink: 0 }} />
            </div>
          </div>
        </div>

        {/* 3. Footer */}
        <div className="logout-shift-modal-footer">
          <button
            type="button"
            onClick={onClose}
            className="logout-modal-btn logout-modal-btn-cancel"
          >
            <span>Cancel</span>
          </button>

          <div className="logout-shift-actions-group">
            <button
              type="button"
              onClick={onReconcileFirst}
              className="logout-modal-btn logout-modal-btn-reconcile"
            >
              <span>Reconcile Drawer</span>
            </button>

            <button
              type="button"
              onClick={onConfirmCloseAndLogout}
              className="logout-modal-btn logout-modal-btn-close-shift"
            >
              <span>Close Shift &amp; Logout</span>
              <ArrowRightIcon size={14} className="logout-btn-arrow-icon" />
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
