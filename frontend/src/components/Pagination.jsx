// src/components/Pagination.jsx
export default function Pagination({ page, count, pageSize = 20, onPageChange }) {
  const totalPages = Math.max(1, Math.ceil(count / pageSize));
  if (totalPages <= 1) return null;

  const currentPage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (currentPage - 1) * pageSize;
  const endIdx = Math.min(startIdx + pageSize, count);

  const goToPage = (p) => onPageChange(Math.min(Math.max(1, p), totalPages));

  return (
    <div className="pagination-bar">
      <span className="pagination-bar__summary">
        Showing {startIdx + 1}–{endIdx} of {count}
      </span>
      <div className="pagination-bar__controls">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => goToPage(currentPage - 1)}
          disabled={currentPage === 1}
        >
          <i className="bi bi-chevron-left"></i> Prev
        </button>
        <span className="pagination-bar__page">
          Page {currentPage} of {totalPages}
        </span>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => goToPage(currentPage + 1)}
          disabled={currentPage === totalPages}
        >
          Next <i className="bi bi-chevron-right"></i>
        </button>
      </div>
    </div>
  );
}