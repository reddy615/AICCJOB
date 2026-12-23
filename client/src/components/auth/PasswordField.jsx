import { Eye, EyeOff } from 'lucide-react';

export default function PasswordField({ label, value, onChange, autoComplete = 'current-password', error }) {
  const inputId = label.toLowerCase().replaceAll(' ', '-');
  return (
    <div>
      <label htmlFor={inputId} className="mb-2 block text-sm font-semibold text-white/90">{label}</label>
      <div className="relative">
        <input
          id={inputId}
          name={inputId}
          type={value.visible ? 'text' : 'password'}
          value={value.password}
          onChange={(event) => onChange({ ...value, password: event.target.value })}
          autoComplete={autoComplete}
          className="w-full rounded-xl border border-line bg-ink/70 px-4 py-3.5 pr-12 text-sm text-white placeholder:text-muted/60 transition focus:border-lime"
          placeholder="At least 8 characters"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${inputId}-error` : undefined}
        />
        <button
          type="button"
          onClick={() => onChange({ ...value, visible: !value.visible })}
          className="absolute inset-y-0 right-0 grid w-12 place-items-center text-muted hover:text-white"
          aria-label={value.visible ? 'Hide password' : 'Show password'}
        >
          {value.visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
      {error && <p id={`${inputId}-error`} className="mt-1.5 text-xs text-rose-300">{error}</p>}
    </div>
  );
}
