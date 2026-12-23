import { describe, expect, it, vi } from 'vitest';
import {
  canSendChatText,
  createChatService,
  getChatSubmissionError,
  mergeChatMessages
} from './chatService';

describe('chat client service', () => {
  it('loads cursor-paginated history for the requested match', async () => {
    const client = {
      get: vi.fn().mockResolvedValue({ data: { messages: [], pagination: {} } }),
      post: vi.fn()
    };
    const service = createChatService(client);
    const response = await service.getHistory('demo', { limit: 25, before: 'cursor_1' });

    expect(response.messages).toEqual([]);
    expect(client.get).toHaveBeenCalledWith(
      '/api/matches/demo/chat?limit=25&before=cursor_1'
    );
  });

  it('submits only trimmed message text', async () => {
    const client = {
      get: vi.fn(),
      post: vi.fn().mockResolvedValue({ data: { message: { messageId: 'msg-1' } } })
    };
    const service = createChatService(client);
    const controller = new AbortController();
    await expect(service.sendMessage('demo', '  Hello  ', {
      signal: controller.signal
    })).resolves.toEqual({
      messageId: 'msg-1'
    });
    expect(client.post).toHaveBeenCalledWith(
      '/api/matches/demo/chat',
      { text: 'Hello' },
      { signal: controller.signal }
    );
  });

  it('deduplicates socket echoes and keeps messages chronological', () => {
    const early = { messageId: 'early', createdAt: '2026-01-01T00:00:00Z' };
    const late = { messageId: 'late', createdAt: '2026-01-01T00:00:02Z' };
    const merged = mergeChatMessages([late], [early, { ...late, text: 'updated echo' }]);

    expect(merged.map(({ messageId }) => messageId)).toEqual(['early', 'late']);
    expect(merged[1].text).toBe('updated echo');
  });

  it('validates empty and overlong message text and maps moderation service errors', () => {
    expect(canSendChatText(' \t ')).toBe(false);
    expect(canSendChatText('x'.repeat(501))).toBe(false);
    expect(canSendChatText('hello')).toBe(true);
    expect(getChatSubmissionError({ response: { status: 422 } })).toMatch(/moderation/i);
    expect(getChatSubmissionError({ response: { status: 429 } })).toMatch(/too many/i);
    expect(getChatSubmissionError({ response: { status: 503 } })).toMatch(/unavailable/i);
  });
});
