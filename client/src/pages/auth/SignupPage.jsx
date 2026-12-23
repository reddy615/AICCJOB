import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import AuthShell from '../../components/auth/AuthShell';
import PasswordField from '../../components/auth/PasswordField';
import { useAuth } from '../../context/AuthContext';
import { getApiError } from '../../services/api';

const emptyPassword = { password: '', visible: false };

export default function SignupPage() {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState(emptyPassword);
  const [confirm, setConfirm] = useState(emptyPassword);
  const [error, setError] = useState('');
  const [nameError, setNameError] = useState('');
  const [emailError, setEmailError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [confirmError, setConfirmError] = useState('');
  const [busy, setBusy] = useState(false);
  const submissionLock = useRef(false);

  async function handleSubmit(event) {
    event.preventDefault();
    if (submissionLock.current || busy) return;
    setError('');
    setNameError('');
    setEmailError('');
    setPasswordError('');
    setConfirmError('');
    if (name.trim().length < 2 || name.trim().length > 80) {
      setNameError('Name must be between 2 and 80 characters.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setEmailError('Enter a valid email address.');
      return;
    }
    if (password.password.length < 8 || new TextEncoder().encode(password.password).length > 72) {
      setPasswordError('Password must be at least 8 characters and no more than 72 bytes.');
      return;
    }
    if (password.password !== confirm.password) {
      setConfirmError('Passwords do not match.');
      return;
    }

    submissionLock.current = true;
    setBusy(true);
    try {
      await signup({ name: name.trim(), email: email.trim(), password: password.password });
      navigate('/dashboard', { replace: true });
    } catch (requestError) {
      setError(getApiError(requestError));
    } finally {
      submissionLock.current = false;
      setBusy(false);
    }
  }

  return (
    <AuthShell eyebrow="JOIN THE COMMUNITY" title="Create your account" description="One account. A front-row seat to the game.">
      <form className="space-y-4" onSubmit={handleSubmit} noValidate>
        {error && <div role="alert" className="rounded-xl border border-rose-400/30 bg-rose-400/10 px-4 py-3 text-sm text-rose-200">{error}</div>}
        <div>
          <label htmlFor="full-name" className="mb-2 block text-sm font-semibold text-white/90">Full name</label>
          <input
            id="full-name"
            type="text"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setNameError('');
            }}
            autoComplete="name"
            maxLength={80}
            placeholder="Your name"
            aria-invalid={Boolean(nameError)}
            aria-describedby={nameError ? 'full-name-error' : undefined}
            className="w-full rounded-xl border border-line bg-ink/70 px-4 py-3 text-sm text-white placeholder:text-muted/60 focus:border-lime"
          />
          {nameError && <p id="full-name-error" role="alert" className="mt-1.5 text-xs text-rose-300">{nameError}</p>}
        </div>
        <div>
          <label htmlFor="signup-email" className="mb-2 block text-sm font-semibold text-white/90">Email address</label>
          <input
            id="signup-email"
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setEmailError('');
            }}
            autoComplete="email"
            placeholder="you@example.com"
            aria-invalid={Boolean(emailError)}
            aria-describedby={emailError ? 'signup-email-error' : undefined}
            className="w-full rounded-xl border border-line bg-ink/70 px-4 py-3 text-sm text-white placeholder:text-muted/60 focus:border-lime"
          />
          {emailError && <p id="signup-email-error" role="alert" className="mt-1.5 text-xs text-rose-300">{emailError}</p>}
        </div>
        <PasswordField
          label="Password"
          value={password}
          onChange={(value) => {
            setPassword(value);
            setPasswordError('');
          }}
          autoComplete="new-password"
          error={passwordError}
        />
        <PasswordField
          label="Confirm password"
          value={confirm}
          onChange={(value) => {
            setConfirm(value);
            setConfirmError('');
          }}
          autoComplete="new-password"
          error={confirmError}
        />
        <button disabled={busy} className="flex w-full items-center justify-center gap-2 rounded-xl bg-lime px-5 py-3.5 text-sm font-extrabold text-ink transition hover:bg-lime/90 disabled:cursor-not-allowed disabled:opacity-60">
          {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-ink/30 border-t-ink" />}
          {busy ? 'Creating account…' : 'Create account'}
        </button>
        <p className="pt-1 text-center text-sm text-muted">
          Already have an account? <Link to="/login" className="font-bold text-lime hover:text-lime/80">Sign in</Link>
        </p>
      </form>
    </AuthShell>
  );
}
