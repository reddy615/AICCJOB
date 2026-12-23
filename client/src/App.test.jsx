import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from './App';

const auth = vi.hoisted(() => ({
  user: null,
  loading: false,
  login: vi.fn(),
  signup: vi.fn(),
  logout: vi.fn()
}));

vi.mock('./context/AuthContext', () => ({
  useAuth: () => auth
}));

vi.mock('./pages/dashboard/DashboardPage', () => ({
  default: () => <h1>Protected dashboard</h1>
}));

afterEach(() => {
  cleanup();
  auth.user = null;
  auth.loading = false;
});

describe('application routes', () => {
  it('redirects unauthenticated visitors away from the protected dashboard', async () => {
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <App />
      </MemoryRouter>
    );

    expect(await screen.findByRole(
      'heading',
      { name: 'Sign in' },
      { timeout: 5000 }
    )).toBeTruthy();
  }, 15000);

  it('redirects an authenticated user from login to the dashboard', async () => {
    auth.user = { _id: 'user-1', name: 'Riley', email: 'riley@example.com', role: 'fan' };
    render(
      <MemoryRouter initialEntries={['/login']}>
        <App />
      </MemoryRouter>
    );

    expect(await screen.findByRole(
      'heading',
      { name: 'Protected dashboard' },
      { timeout: 5000 }
    )).toBeTruthy();
  }, 15000);
});
