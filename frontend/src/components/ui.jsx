// Small shared UI pieces.
import { AlertTriangle, ChevronLeft, ChevronRight, Inbox, RefreshCw } from 'lucide-react';
import { STATUS_LABEL, fmtDate, hearingHint } from '../utils/format';

export function StatusBadge({ status }) {
  return <span className={`status-badge status-${(status || '').toLowerCase()}`}>{STATUS_LABEL[status] || status || '—'}</span>;
}

export function Loading({ label = 'Loading…' }) {
  return (
    <div className="skeleton-wrap" role="status" aria-live="polite">
      <span className="visually-hidden">{label}</span>
      <div className="skeleton-row w-60" aria-hidden="true" />
      <div className="skeleton-row" aria-hidden="true" />
      <div className="skeleton-row w-80" aria-hidden="true" />
      <div className="tiny text-muted mt-1" aria-hidden="true">{label}</div>
    </div>
  );
}

export function EmptyState({ message = 'Nothing to show.', children }) {
  return (
    <div className="state-box">
      <Inbox size={18} className="me-2" aria-hidden="true" />
      <span>{message}</span>
      {children}
    </div>
  );
}

export function ErrorAlert({ message, onRetry }) {
  if (!message) return null;
  return (
    <div className="alert alert-danger d-flex align-items-center gap-2 py-2 px-3 mb-2" role="alert">
      <AlertTriangle size={16} aria-hidden="true" />
      <span className="flex-grow-1">{message}</span>
      {onRetry && (
        <button type="button" className="btn btn-sm btn-outline-danger" onClick={onRetry}>
          <RefreshCw size={13} className="me-1" aria-hidden="true" />Retry
        </button>
      )}
    </div>
  );
}

export function Pagination({ page, pageSize, total, onChange }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  return (
    <nav className="pager" aria-label="Pagination">
      <span className="text-muted small">{from.toLocaleString()}–{to.toLocaleString()} of {total.toLocaleString()}</span>
      <div className="d-flex align-items-center gap-1">
        <button type="button" className="btn btn-sm btn-light border" disabled={page <= 1} onClick={() => onChange(page - 1)} aria-label="Previous page">
          <ChevronLeft size={14} />
        </button>
        <span className="small px-1">Page {page} of {pages.toLocaleString()}</span>
        <button type="button" className="btn btn-sm btn-light border" disabled={page >= pages} onClick={() => onChange(page + 1)} aria-label="Next page">
          <ChevronRight size={14} />
        </button>
      </div>
    </nav>
  );
}

export function HearingCell({ date, days, open = true }) {
  const hint = open ? hearingHint(days) : null;
  return (
    <span className="text-nowrap">
      {fmtDate(date)}
      {hint && <span className={`ms-1 small ${hint.cls}`}>({hint.text})</span>}
    </span>
  );
}

export function PageHeader({ title, subtitle, children }) {
  return (
    <div className="page-header">
      <div>
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {children && <div className="d-flex gap-2 flex-wrap">{children}</div>}
    </div>
  );
}

export function Field({ label, children }) {
  return (
    <div className="kv">
      <dt>{label}</dt>
      <dd>{children ?? '—'}</dd>
    </div>
  );
}
