import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AskTheMatchPanel from './AskTheMatchPanel';

const aiApi = vi.hoisted(() => ({ ask: vi.fn() }));

vi.mock('../../services/matchAiService', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, matchAiService: aiApi };
});

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

beforeEach(() => {
  aiApi.ask.mockReset();
  aiApi.ask.mockResolvedValue({
    answer: 'The current score is 125/3.',
    source: 'match_data'
  });
});

afterEach(cleanup);

describe('AskTheMatchPanel', () => {
  it('prevents empty submissions and submits a question with its answer', async () => {
    render(<AskTheMatchPanel matchId="demo" />);
    const input = screen.getByLabelText('Ask a question about this match');
    const button = screen.getByRole('button', { name: 'Ask' });
    expect(button.disabled).toBe(true);

    fireEvent.change(input, { target: { value: 'What is the current score?' } });
    fireEvent.click(button);

    expect(await screen.findByText('The current score is 125/3.')).toBeTruthy();
    expect(screen.getByText('Calculated from persisted match data')).toBeTruthy();
    expect(aiApi.ask).toHaveBeenCalledWith(
      'demo',
      'What is the current score?',
      { signal: expect.any(AbortSignal) }
    );
  });

  it('shows loading state and prevents duplicate requests from repeated clicks', async () => {
    const response = deferred();
    aiApi.ask.mockReturnValueOnce(response.promise);
    render(<AskTheMatchPanel matchId="demo" />);
    fireEvent.change(screen.getByLabelText('Ask a question about this match'), {
      target: { value: 'What happened in the last over?' }
    });
    const button = screen.getByRole('button', { name: 'Ask' });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(screen.getByRole('button', { name: 'Thinking…' }).disabled).toBe(true);
    expect(aiApi.ask).toHaveBeenCalledTimes(1);
    response.resolve({ answer: 'Four runs were scored.' });
    await screen.findByText('Four runs were scored.');
  });

  it('labels interpretive answers as AI-generated and non-authoritative', async () => {
    aiApi.ask.mockResolvedValueOnce({
      answer: 'The available match context suggests the recent play is steady.',
      source: 'ai'
    });
    render(<AskTheMatchPanel matchId="demo" />);
    fireEvent.change(screen.getByLabelText('Ask a question about this match'), {
      target: { value: 'Describe the recent play.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    expect(await screen.findByText(
      'AI-generated interpretation · Not authoritative match data'
    )).toBeTruthy();
  });

  it('explains provider unavailability and allows example questions to populate input', async () => {
    aiApi.ask.mockRejectedValueOnce({ response: { status: 503 } });
    render(<AskTheMatchPanel matchId="demo" />);
    fireEvent.click(screen.getByRole('button', { name: 'Who is batting?' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    expect((await screen.findByRole('alert')).textContent)
      .toMatch(/temporarily unavailable/i);
    await waitFor(() => expect(aiApi.ask).toHaveBeenCalledTimes(1));
  });

  it('does not display a delayed answer after switching matches', async () => {
    const response = deferred();
    aiApi.ask.mockReturnValueOnce(response.promise);
    const { rerender } = render(<AskTheMatchPanel matchId="demo" />);
    fireEvent.change(screen.getByLabelText('Ask a question about this match'), {
      target: { value: 'What is the score?' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    rerender(<AskTheMatchPanel matchId="other-match" />);
    response.resolve({
      answer: 'Delayed score for demo',
      source: 'match_data'
    });

    await waitFor(() => {
      expect(screen.queryByText('Delayed score for demo')).toBeNull();
    });
  });
});
