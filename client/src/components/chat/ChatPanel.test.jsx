import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatPanel from './ChatPanel';

const chatApi = vi.hoisted(() => ({
  getHistory: vi.fn(),
  sendMessage: vi.fn()
}));

vi.mock('../../services/chatService', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    chatService: chatApi
  };
});

function message(messageId, text, second = 0) {
  return {
    messageId,
    matchId: 'demo',
    senderName: 'Test Fan',
    text,
    moderationStatus: 'approved',
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString()
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

beforeEach(() => {
  chatApi.getHistory.mockResolvedValue({
    messages: [],
    pagination: { limit: 50, hasMore: false, nextCursor: null }
  });
  chatApi.sendMessage.mockResolvedValue(message('message-1', 'Hello fans'));
});

afterEach(cleanup);

describe('ChatPanel', () => {
  it('loads and renders chronological chat history', async () => {
    chatApi.getHistory.mockResolvedValueOnce({
      messages: [message('old', 'Earlier'), message('new', 'Latest', 1)],
      pagination: { limit: 50, hasMore: true, nextCursor: 'cursor' }
    });
    render(<ChatPanel matchId="demo" />);

    expect(screen.getByText('Loading chat…')).toBeTruthy();
    await screen.findByText('Earlier');
    expect(screen.getByText('Latest')).toBeTruthy();
    expect(chatApi.getHistory).toHaveBeenCalledWith('demo');
    expect(screen.getAllByText('Test Fan')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Load older messages' })).toBeTruthy();
  });

  it('sends valid text and deduplicates the sender echo by message ID', async () => {
    const { rerender } = render(<ChatPanel matchId="demo" />);
    await screen.findByText('No messages yet');
    fireEvent.change(screen.getByLabelText('Write a chat message'), {
      target: { value: '  Hello fans  ' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await screen.findByText('Hello fans');
    expect(chatApi.sendMessage).toHaveBeenCalledWith(
      'demo',
      '  Hello fans  ',
      { signal: expect.any(AbortSignal) }
    );
    expect(screen.getByRole('status').textContent).toBe('Message sent.');

    rerender(<ChatPanel matchId="demo" incomingMessages={[
      message('message-1', 'Hello fans'),
      message('message-1', 'Hello fans')
    ]} />);
    await waitFor(() => {
      expect(screen.getAllByText('Hello fans')).toHaveLength(1);
    });
  });

  it('displays incoming messages and ignores messages from another match', async () => {
    render(<ChatPanel matchId="demo" incomingMessages={[
      message('live-message', 'Live update'),
      message('plain-text', '<img src=x>'),
      { ...message('unrelated', 'Do not show'), matchId: 'different' }
    ]} />);

    await screen.findByText('Live update');
    expect(await screen.findByText('<img src=x>')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText('Do not show')).toBeNull();
    expect(screen.getAllByText('Live update')).toHaveLength(1);
  });

  it('loads older history using the cursor and keeps messages chronological', async () => {
    chatApi.getHistory
      .mockResolvedValueOnce({
        messages: [message('latest', 'Latest', 2)],
        pagination: { limit: 1, hasMore: true, nextCursor: 'older-cursor' }
      })
      .mockResolvedValueOnce({
        messages: [message('older', 'Older', 1)],
        pagination: { limit: 1, hasMore: false, nextCursor: null }
      });
    render(<ChatPanel matchId="demo" />);
    await screen.findByText('Latest');
    fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }));

    await screen.findByText('Older');
    expect(chatApi.getHistory).toHaveBeenNthCalledWith(
      2,
      'demo',
      { before: 'older-cursor' }
    );
    const content = screen.getByLabelText('Chat messages').textContent;
    expect(content.indexOf('Older')).toBeLessThan(content.indexOf('Latest'));
  });

  it('discards a delayed history page after switching matches', async () => {
    const delayedPage = deferred();
    chatApi.getHistory
      .mockResolvedValueOnce({
        messages: [message('demo-latest', 'Demo latest', 2)],
        pagination: { limit: 1, hasMore: true, nextCursor: 'demo-cursor' }
      })
      .mockReturnValueOnce(delayedPage.promise)
      .mockResolvedValueOnce({
        messages: [{
          ...message('other-latest', 'Other match latest', 2),
          matchId: 'other-match'
        }],
        pagination: { limit: 50, hasMore: false, nextCursor: null }
      });
    const { rerender } = render(<ChatPanel matchId="demo" />);
    await screen.findByText('Demo latest');
    fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }));
    await waitFor(() => expect(chatApi.getHistory).toHaveBeenCalledTimes(2));

    rerender(<ChatPanel matchId="other-match" />);
    await screen.findByText('Other match latest');
    delayedPage.resolve({
      messages: [message('demo-older', 'Old demo message', 1)],
      pagination: { limit: 1, hasMore: false, nextCursor: null }
    });
    await waitFor(() => {
      expect(screen.queryByText('Old demo message')).toBeNull();
    });
  });

  it('does not display a pending submission response after switching matches', async () => {
    const delayedSubmission = deferred();
    chatApi.sendMessage.mockReturnValueOnce(delayedSubmission.promise);
    const { rerender } = render(<ChatPanel matchId="demo" />);
    await screen.findByText('No messages yet');
    fireEvent.change(screen.getByLabelText('Write a chat message'), {
      target: { value: 'Message for demo' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(chatApi.sendMessage).toHaveBeenCalled());

    rerender(<ChatPanel matchId="other-match" />);
    await screen.findByText('No messages yet');
    delayedSubmission.resolve(message('late-demo', 'Delayed demo reply'));
    await waitFor(() => {
      expect(screen.queryByText('Delayed demo reply')).toBeNull();
    });
  });

  it('reports history loading failures', async () => {
    chatApi.getHistory.mockRejectedValueOnce(new Error('history unavailable'));
    render(<ChatPanel matchId="demo" />);
    expect((await screen.findByRole('alert')).textContent)
      .toContain('Unable to load chat history. Please try again.');
  });

  it.each([
    [422, 'Your message was blocked by chat moderation. Please rephrase it.'],
    [429, 'You have sent too many messages. Please wait before trying again.'],
    [503, 'Chat moderation is temporarily unavailable. Your message was not sent.']
  ])('shows the appropriate error for HTTP %s', async (status, errorText) => {
    chatApi.sendMessage.mockRejectedValueOnce({ response: { status } });
    render(<ChatPanel matchId="demo" />);
    await screen.findByText('No messages yet');
    fireEvent.change(screen.getByLabelText('Write a chat message'), {
      target: { value: 'A message' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect((await screen.findByRole('alert')).textContent).toBe(errorText);
  });

  it('prevents empty and whitespace-only submissions', async () => {
    render(<ChatPanel matchId="demo" />);
    await screen.findByText('No messages yet');
    const input = screen.getByLabelText('Write a chat message');
    const button = screen.getByRole('button', { name: 'Send message' });
    expect(button.disabled).toBe(true);

    fireEvent.change(input, { target: { value: '    ' } });
    expect(button.disabled).toBe(true);
    expect(chatApi.sendMessage).not.toHaveBeenCalled();
  });
});
