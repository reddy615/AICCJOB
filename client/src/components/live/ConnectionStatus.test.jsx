import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import ConnectionStatus from './ConnectionStatus';

afterEach(cleanup);

describe('ConnectionStatus', () => {
  it.each([
    ['connecting', 'Connecting'],
    ['connected', 'Connected'],
    ['reconnecting', 'Reconnecting'],
    ['disconnected', 'Disconnected'],
    ['error', 'Connection error']
  ])('announces %s as %s', (status, label) => {
    render(<ConnectionStatus status={status} />);
    expect(screen.getByRole('status').textContent).toContain(label);
  });
});
