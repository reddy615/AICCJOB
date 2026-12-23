import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import AuthShell from '../../components/auth/AuthShell';
import PasswordField from '../../components/auth/PasswordField';
import { useAuth } from '../../context/AuthContext';
import { getApiError } from '../../services/api';

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState({ password: '', visible: false });
  const [error, setError] = useState('');
  const [emailError, setEmailError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [busy, setBusy] = useState(false);
  const submissionLock = useRef(false);

  async function handleSubmit(event) {
    event.preventDefault();
    if (submissionLock.current || busy) return;
    setError('');
    setEmailError('');
    setPasswordError('');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setEmailError('Enter a valid email address.');
      return;
    }
    if (!password.password) {
      setPasswordError('Enter your password.');
      return;
    }
    if (new TextEncoder().encode(password.password).length > 72) {
      setPasswordError('Enter a password of no more than 72 bytes.');
      return;
    }
    submissionLock.current = true;
    setBusy(true);
    try {
      await login({ email: email.trim(), password: password.password });
      navigate('/dashboard', { replace: true });
    } catch (requestError) {
      setError(getApiError(requestError));
    } finally {
      submissionLock.current = false;
      setBusy(false);
    }
  }

  return (
    <AuthShell eyebrow="WELCOME BACK" title="Sign in" description="Pick up where your passion for cricket left off.">
      <form className="space-y-5" onSubmit={handleSubmit} noValidate>
        {error && <div role="alert" className="rounded-xl border border-rose-400/30 bg-rose-400/10 px-4 py-3 text-sm text-rose-200">{error}</div>}
        <div>
          <label htmlFor="email" className="mb-2 block text-sm font-semibold text-white/90">Email address</label>
          <input
            id="email"
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setEmailError('');
            }}
            autoComplete="email"
            placeholder="you@example.com"
            aria-invalid={Boolean(emailError)}
            aria-describedby={emailError ? 'email-error' : undefined}
            className="w-full rounded-xl border border-line bg-ink/70 px-4 py-3.5 text-sm text-white placeholder:text-muted/60 focus:border-lime"
          />
          {emailError && <p id="email-error" role="alert" className="mt-1.5 text-xs text-rose-300">{emailError}</p>}
        </div>
        <PasswordField
          label="Password"
          value={password}
          onChange={(value) => {
            setPassword(value);
            setPasswordError('');
          }}
          error={passwordError}
        />
        <button disabled={busy} className="flex w-full items-center justify-center gap-2 rounded-xl bg-lime px-5 py-3.5 text-sm font-extrabold text-ink transition hover:bg-lime/90 disabled:cursor-not-allowed disabled:opacity-60">
          {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-ink/30 border-t-ink" />}
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <p className="pt-1 text-center text-sm text-muted">
          New to Krikbuzz? <Link to="/signup" className="font-bold text-lime hover:text-lime/80">Create an account</Link>
        </p>
      </form>
    </AuthShell>
  );
}
