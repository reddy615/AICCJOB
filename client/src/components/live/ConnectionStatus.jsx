const STATUS_LABELS = {
  connecting: 'Connecting',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  disconnected: 'Disconnected',
  error: 'Connection error'
};

const STATUS_STYLES = {
  connecting: 'bg-amber-400',
  connected: 'bg-lime',
  reconnecting: 'bg-amber-400',
  disconnected: 'bg-white/35',
  error: 'bg-rose-400'
};

export default function ConnectionStatus({ status }) {
  const label = STATUS_LABELS[status] || STATUS_LABELS.disconnected;
  const indicator = STATUS_STYLES[status] || STATUS_STYLES.disconnected;

  return (
    <span
      role="status"
      aria-live="polite"
      className="inline-flex items-center gap-2 rounded-full border border-line bg-ink/60 px-3 py-1.5 text-xs font-semibold text-white/80"
    >
      <span className={`h-2 w-2 rounded-full ${indicator}`} aria-hidden="true" />
      {label}
    </span>
  );
}
