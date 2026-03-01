import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import WebSocket from 'ws';

vi.mock('../config.js', () => ({
  API_DEFAULT_GROUP: 'main',
  API_KEY: 'test-key-123',
}));

vi.mock('../logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { ApiChannel, ApiChannelOpts } from './api.js';

function createTestOpts(overrides?: Partial<ApiChannelOpts>): ApiChannelOpts {
  return {
    onMessage: vi.fn(),
    onChatMetadata: vi.fn(),
    registeredGroups: vi.fn(() => ({})),
    registerGroup: vi.fn(),
    onBotResponse: vi.fn(),
    getChatHistory: vi.fn(() => []),
    isGroupActive: vi.fn(() => false),
    ...overrides,
  };
}

function getPort(): number {
  return 10000 + Math.floor(Math.random() * 50000);
}

describe('ApiChannel', () => {
  let channel: ApiChannel;
  let port: number;

  afterEach(async () => {
    if (channel) {
      await channel.disconnect();
    }
  });

  describe('ownsJid', () => {
    it('owns api: prefixed JIDs', () => {
      const ch = new ApiChannel(0, createTestOpts());
      expect(ch.ownsJid('api:main')).toBe(true);
      expect(ch.ownsJid('api:test-group')).toBe(true);
    });

    it('does not own WhatsApp JIDs', () => {
      const ch = new ApiChannel(0, createTestOpts());
      expect(ch.ownsJid('12345@g.us')).toBe(false);
      expect(ch.ownsJid('12345@s.whatsapp.net')).toBe(false);
    });

    it('does not own arbitrary JIDs', () => {
      const ch = new ApiChannel(0, createTestOpts());
      expect(ch.ownsJid('random-string')).toBe(false);
      expect(ch.ownsJid('')).toBe(false);
    });
  });

  describe('auth', () => {
    beforeEach(async () => {
      port = getPort();
      channel = new ApiChannel(port, createTestOpts());
      await channel.connect();
    });

    it('rejects connection with no auth header', async () => {
      const ws = new WebSocket(`ws://localhost:${port}/ws`);
      const err = await new Promise<{ message: string }>((resolve) => {
        ws.on('error', resolve);
        ws.on('unexpected-response', (_req, res) => {
          resolve({ message: `${res.statusCode}` });
        });
      });
      expect(err.message).toContain('401');
    });

    it('rejects connection with wrong key', async () => {
      const ws = new WebSocket(`ws://localhost:${port}/ws`, {
        headers: { Authorization: 'Bearer wrong-key' },
      });
      const err = await new Promise<{ message: string }>((resolve) => {
        ws.on('error', resolve);
        ws.on('unexpected-response', (_req, res) => {
          resolve({ message: `${res.statusCode}` });
        });
      });
      expect(err.message).toContain('401');
    });

    it('accepts connection with correct key', async () => {
      const ws = new WebSocket(`ws://localhost:${port}/ws`, {
        headers: { Authorization: 'Bearer test-key-123' },
      });
      await new Promise<void>((resolve) => {
        ws.on('open', resolve);
      });
      expect(ws.readyState).toBe(WebSocket.OPEN);
      ws.close();
    });
  });

  describe('auto-registration', () => {
    it('registers default group when folder is available', async () => {
      port = getPort();
      const opts = createTestOpts({ registeredGroups: vi.fn(() => ({})) });
      channel = new ApiChannel(port, opts);
      await channel.connect();

      expect(opts.registerGroup).toHaveBeenCalledWith(
        'api:main',
        expect.objectContaining({
          folder: 'main',
          requiresTrigger: false,
        }),
      );
    });

    it('skips registration when folder is taken by another JID', async () => {
      port = getPort();
      const opts = createTestOpts({
        registeredGroups: vi.fn(() => ({
          'some-other@g.us': {
            name: 'Other Group',
            folder: 'main',
            trigger: '',
            added_at: '2024-01-01T00:00:00.000Z',
          },
        })),
      });
      channel = new ApiChannel(port, opts);
      await channel.connect();

      expect(opts.registerGroup).not.toHaveBeenCalled();
    });

    it('skips registration when JID already registered', async () => {
      port = getPort();
      const opts = createTestOpts({
        registeredGroups: vi.fn(() => ({
          'api:main': {
            name: 'API (main)',
            folder: 'main',
            trigger: '',
            added_at: '2024-01-01T00:00:00.000Z',
          },
        })),
      });
      channel = new ApiChannel(port, opts);
      await channel.connect();

      expect(opts.registerGroup).not.toHaveBeenCalled();
    });
  });

  describe('sendMessage', () => {
    it('delivers message to connected WebSocket', async () => {
      port = getPort();
      const opts = createTestOpts();
      channel = new ApiChannel(port, opts);
      await channel.connect();

      const ws = new WebSocket(`ws://localhost:${port}/ws?group=main`, {
        headers: { Authorization: 'Bearer test-key-123' },
      });
      await new Promise<void>((resolve) => ws.on('open', resolve));

      const received = new Promise<Record<string, unknown>>((resolve) => {
        ws.on('message', (data) => resolve(JSON.parse(data.toString())));
      });

      await channel.sendMessage('api:main', 'Hello from agent');

      const msg = await received;
      expect(msg.type).toBe('message');
      expect(msg.text).toBe('Hello from agent');
      expect(msg.timestamp).toBeDefined();
      ws.close();
    });

    it('does not throw when no client is connected', async () => {
      port = getPort();
      channel = new ApiChannel(port, createTestOpts());
      await channel.connect();

      await expect(channel.sendMessage('api:main', 'No one listening')).resolves.toBeUndefined();
    });
  });

  describe('health endpoint', () => {
    it('returns 200 on /health', async () => {
      port = getPort();
      channel = new ApiChannel(port, createTestOpts());
      await channel.connect();

      const res = await fetch(`http://localhost:${port}/health`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { status: string };
      expect(body.status).toBe('ok');
    });

    it('returns 404 on unknown paths', async () => {
      port = getPort();
      channel = new ApiChannel(port, createTestOpts());
      await channel.connect();

      const res = await fetch(`http://localhost:${port}/unknown`);
      expect(res.status).toBe(404);
    });
  });

  describe('connection lifecycle', () => {
    it('reports connected after connect', async () => {
      port = getPort();
      channel = new ApiChannel(port, createTestOpts());
      expect(channel.isConnected()).toBe(false);
      await channel.connect();
      expect(channel.isConnected()).toBe(true);
    });

    it('reports disconnected after disconnect', async () => {
      port = getPort();
      channel = new ApiChannel(port, createTestOpts());
      await channel.connect();
      await channel.disconnect();
      expect(channel.isConnected()).toBe(false);
    });

    it('replaces existing connection for same JID', async () => {
      port = getPort();
      const opts = createTestOpts();
      channel = new ApiChannel(port, opts);
      await channel.connect();

      const ws1 = new WebSocket(`ws://localhost:${port}/ws?group=main`, {
        headers: { Authorization: 'Bearer test-key-123' },
      });
      await new Promise<void>((resolve) => ws1.on('open', resolve));

      const ws1Closed = new Promise<void>((resolve) => ws1.on('close', resolve));

      const ws2 = new WebSocket(`ws://localhost:${port}/ws?group=main`, {
        headers: { Authorization: 'Bearer test-key-123' },
      });
      await new Promise<void>((resolve) => ws2.on('open', resolve));

      await ws1Closed;
      expect(ws1.readyState).toBe(WebSocket.CLOSED);
      expect(ws2.readyState).toBe(WebSocket.OPEN);
      ws2.close();
    });
  });

  describe('sendDelta', () => {
    it('delivers delta to connected WebSocket', async () => {
      port = getPort();
      const opts = createTestOpts();
      channel = new ApiChannel(port, opts);
      await channel.connect();

      const ws = new WebSocket(`ws://localhost:${port}/ws?group=main`, {
        headers: { Authorization: 'Bearer test-key-123' },
      });
      await new Promise<void>((resolve) => ws.on('open', resolve));

      const received = new Promise<Record<string, unknown>>((resolve) => {
        ws.on('message', (data) => resolve(JSON.parse(data.toString())));
      });

      await channel.sendDelta('api:main', 'Hello');

      const msg = await received;
      expect(msg.type).toBe('delta');
      expect(msg.text).toBe('Hello');
      expect(msg.timestamp).toBeUndefined();
      ws.close();
    });

    it('does not throw when no client is connected', async () => {
      port = getPort();
      channel = new ApiChannel(port, createTestOpts());
      await channel.connect();

      await expect(channel.sendDelta('api:main', 'No one listening')).resolves.toBeUndefined();
    });
  });

  describe('bot response persistence', () => {
    it('calls onBotResponse when sending a message', async () => {
      port = getPort();
      const opts = createTestOpts();
      channel = new ApiChannel(port, opts);
      await channel.connect();

      await channel.sendMessage('api:main', 'Hello from agent');

      expect(opts.onBotResponse).toHaveBeenCalledWith(
        'api:main',
        'Hello from agent',
        expect.any(String),
      );
    });

    it('calls onBotResponse even when no client is connected', async () => {
      port = getPort();
      const opts = createTestOpts();
      channel = new ApiChannel(port, opts);
      await channel.connect();

      await channel.sendMessage('api:main', 'No one listening');

      expect(opts.onBotResponse).toHaveBeenCalledWith(
        'api:main',
        'No one listening',
        expect.any(String),
      );
    });
  });

  describe('history on connect', () => {
    it('sends history message to new connection', async () => {
      port = getPort();
      const opts = createTestOpts({
        getChatHistory: vi.fn(() => [
          { id: '1', chat_jid: 'api:main', sender: 'api-user', sender_name: 'API User', content: 'hi', timestamp: '2024-01-01T00:00:01.000Z', is_bot_message: false },
          { id: '2', chat_jid: 'api:main', sender: 'Bot', sender_name: 'Bot', content: 'hello', timestamp: '2024-01-01T00:00:02.000Z', is_bot_message: true },
        ]),
        isGroupActive: vi.fn(() => false),
      });
      channel = new ApiChannel(port, opts);
      await channel.connect();

      const ws = new WebSocket(`ws://localhost:${port}/ws?group=main`, {
        headers: { Authorization: 'Bearer test-key-123' },
      });

      const received = new Promise<Record<string, unknown>>((resolve) => {
        ws.on('message', (data) => resolve(JSON.parse(data.toString())));
      });

      await new Promise<void>((resolve) => ws.on('open', resolve));

      const msg = await received;
      expect(msg.type).toBe('history');
      expect(msg.agentActive).toBe(false);
      const messages = msg.messages as Array<{ role: string; text: string }>;
      expect(messages).toHaveLength(2);
      expect(messages[0]).toEqual(expect.objectContaining({ role: 'user', text: 'hi' }));
      expect(messages[1]).toEqual(expect.objectContaining({ role: 'assistant', text: 'hello' }));
      ws.close();
    });

    it('sends agentActive true when group is active', async () => {
      port = getPort();
      const opts = createTestOpts({
        isGroupActive: vi.fn(() => true),
      });
      channel = new ApiChannel(port, opts);
      await channel.connect();

      const ws = new WebSocket(`ws://localhost:${port}/ws?group=main`, {
        headers: { Authorization: 'Bearer test-key-123' },
      });

      const received = new Promise<Record<string, unknown>>((resolve) => {
        ws.on('message', (data) => resolve(JSON.parse(data.toString())));
      });

      await new Promise<void>((resolve) => ws.on('open', resolve));

      const msg = await received;
      expect(msg.type).toBe('history');
      expect(msg.agentActive).toBe(true);
      ws.close();
    });
  });

  describe('inbound messages', () => {
    it('calls onMessage for valid client message', async () => {
      port = getPort();
      const opts = createTestOpts();
      channel = new ApiChannel(port, opts);
      await channel.connect();

      const ws = new WebSocket(`ws://localhost:${port}/ws?group=test`, {
        headers: { Authorization: 'Bearer test-key-123' },
      });
      await new Promise<void>((resolve) => ws.on('open', resolve));

      ws.send(JSON.stringify({ type: 'message', text: 'Hello agent' }));
      await new Promise((r) => setTimeout(r, 50));

      expect(opts.onMessage).toHaveBeenCalledWith(
        'api:test',
        expect.objectContaining({
          chat_jid: 'api:test',
          content: 'Hello agent',
          sender: 'api-user',
          is_bot_message: false,
        }),
      );
      ws.close();
    });
  });
});
