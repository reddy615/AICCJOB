import { AlertCircle, Inbox, LoaderCircle, RefreshCw } from 'lucide-react';

export function LoadingState({ label = 'Loading…', className = '' }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-center justify-center gap-2 rounded-xl border border-line bg-ink/40 px-4 py-6 text-sm text-muted ${className}`}
    >
      <LoaderCircle className="animate-spin text-lime motion-reduce:animate-none" size={17} aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({ title, message, className = '' }) {
  return (
    <div className={`rounded-xl border border-dashed border-line bg-ink/30 px-4 py-6 text-center ${className}`}>
      <Inbox className="mx-auto text-muted" size={20} aria-hidden="true" />
      <h3 className="mt-2 text-sm font-semibold text-white">{title}</h3>
      {message && <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-muted">{message}</p>}
    </div>
  );
}

export function ErrorState({ message, onRetry, className = '' }) {
  return (
    <div
      role="alert"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-300/20 bg-rose-300/[0.06] px-4 py-3 text-sm text-rose-200 ${className}`}
    >
      <span className="flex min-w-0 items-start gap-2">
        <AlertCircle className="mt-0.5 shrink-0" size={17} aria-hidden="true" />
        <span>{message}</span>
      </span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-rose-200/25 px-3 text-xs font-bold text-white transition hover:bg-white/5"
        >
          <RefreshCw size={14} aria-hidden="true" />
          Try again
        </button>
      )}
    </div>
  );
}
