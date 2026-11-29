import React from 'react';
import './Pagination.css';

export interface PaginationProps {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: number[];
  itemLabel?: string;
  showPageNumbers?: boolean;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export const Pagination: React.FC<PaginationProps> = ({
  currentPage,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 20, 25, 50, 100],
  itemLabel = 'items',
  showPageNumbers = true,
  disabled = false,
  className = '',
  style,
}) => {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safeCurrentPage = Math.min(Math.max(1, currentPage), totalPages);

  const startRecord = totalItems === 0 ? 0 : (safeCurrentPage - 1) * pageSize + 1;
  const endRecord = totalItems === 0 ? 0 : Math.min(safeCurrentPage * pageSize, totalItems);

  // Generate page numbers with ellipses
  const getPageNumbers = (): (number | string)[] => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }

    if (safeCurrentPage <= 4) {
      return [1, 2, 3, 4, 5, '...', totalPages];
    }

    if (safeCurrentPage >= totalPages - 3) {
      return [1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
    }

    return [1, '...', safeCurrentPage - 1, safeCurrentPage, safeCurrentPage + 1, '...', totalPages];
  };

  const pages = getPageNumbers();

  return (
    <div className={`app-pagination-container ${className}`} style={style}>
      {/* Left: Summary text and Rows per page selector */}
      <div className="app-pagination-info-group">
        <span className="app-pagination-summary">
          Showing <strong>{startRecord}</strong>–<strong>{endRecord}</strong> of <strong>{totalItems}</strong> {itemLabel}
        </span>

        {onPageSizeChange && (
          <div className="app-pagination-size-selector">
            <span>Rows:</span>
            <select
              className="app-pagination-select"
              value={pageSize}
              disabled={disabled}
              onChange={(e) => {
                const newSize = Number(e.target.value);
                onPageSizeChange(newSize);
              }}
              aria-label="Select number of rows per page"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Right: Navigation Controls */}
      <div className="app-pagination-controls">
        {/* Jump to first page */}
        {totalPages > 3 && (
          <button
            type="button"
            className="app-pagination-btn nav-step"
            disabled={safeCurrentPage <= 1 || disabled}
            onClick={() => onPageChange(1)}
            title="First page"
            aria-label="First page"
          >
            « First
          </button>
        )}

        {/* Previous page */}
        <button
          type="button"
          className="app-pagination-btn nav-step"
          disabled={safeCurrentPage <= 1 || disabled}
          onClick={() => onPageChange(Math.max(1, safeCurrentPage - 1))}
          title="Previous page"
          aria-label="Previous page"
        >
          ‹ Prev
        </button>

        {/* Numeric page buttons */}
        {showPageNumbers &&
          pages.map((p, idx) => {
            if (p === '...') {
              return (
                <span key={`ellipsis-${idx}`} className="app-pagination-ellipsis">
                  •••
                </span>
              );
            }

            const pageNum = Number(p);
            const isActive = pageNum === safeCurrentPage;

            return (
              <button
                key={`page-${pageNum}`}
                type="button"
                className={`app-pagination-btn ${isActive ? 'active' : ''}`}
                disabled={disabled}
                onClick={() => onPageChange(pageNum)}
                aria-current={isActive ? 'page' : undefined}
                aria-label={`Page ${pageNum}`}
              >
                {pageNum}
              </button>
            );
          })}

        {/* Next page */}
        <button
          type="button"
          className="app-pagination-btn nav-step"
          disabled={safeCurrentPage >= totalPages || disabled}
          onClick={() => onPageChange(Math.min(totalPages, safeCurrentPage + 1))}
          title="Next page"
          aria-label="Next page"
        >
          Next ›
        </button>

        {/* Jump to last page */}
        {totalPages > 3 && (
          <button
            type="button"
            className="app-pagination-btn nav-step"
            disabled={safeCurrentPage >= totalPages || disabled}
            onClick={() => onPageChange(totalPages)}
            title="Last page"
            aria-label="Last page"
          >
            Last »
          </button>
        )}
      </div>
    </div>
  );
};
