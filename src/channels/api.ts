import crypto from 'crypto';
import http from 'http';
import { URL } from 'url';

import { WebSocketServer, WebSocket } from 'ws';

import { API_DEFAULT_GROUP, API_KEY } from '../config.js';
import { logger } from '../logger.js';
import { Channel, NewMessage, OnInboundMessage, OnChatMetadata, RegisteredGroup } from '../types.js';

export interface ApiChannelOpts {
  onMessage: OnInboundMessage;
  onChatMetadata: OnChatMetadata;
  registeredGroups: () => Record<string, RegisteredGroup>;
  registerGroup: (jid: string, group: RegisteredGroup) => void;
  onBotResponse: (jid: string, text: string, timestamp: string) => void;
  getChatHistory: (jid: string, limit: number) => NewMessage[];
  isGroupActive: (jid: string) => boolean;
  onCommand: (jid: string, command: string) => void;
}

type ClientMessage =
  | { type: 'message'; text: string }
  | { type: 'command'; command: string };

export class ApiChannel implements Channel {
  name = 'api';

  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private connections = new Map<string, WebSocket>();
  private connected = false;
  private port: number;
  private opts: ApiChannelOpts;

  constructor(port: number, opts: ApiChannelOpts) {
    this.port = port;
    this.opts = opts;
  }

  async connect(): Promise<void> {
    this.server = http.createServer((req, res) => {
      if (req.url === '/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    this.wss = new WebSocketServer({
      server: this.server,
      path: '/ws',
      verifyClient: ({ req }, cb) => {
        const auth = req.headers['authorization'];
        if (!auth || !auth.startsWith('Bearer ')) {
          cb(false, 401, 'Unauthorized');
          return;
        }
        const token = auth.slice(7);
        const tokenBuf = Buffer.from(token);
        const keyBuf = Buffer.from(API_KEY);
        if (tokenBuf.length !== keyBuf.length || !crypto.timingSafeEqual(tokenBuf, keyBuf)) {
          cb(false, 401, 'Unauthorized');
          return;
        }
        cb(true);
      },
    });

    this.wss.on('connection', (ws, req) => {
      const url = new URL(req.url || '/', `http://${req.headers.host}`);
      const group = url.searchParams.get('group') || API_DEFAULT_GROUP;
      const jid = `api:${group}`;

      // Send history before registering connection to prevent race with live messages
      const history = this.opts.getChatHistory(jid, 50);
      const historyMessages = history.map((m) => ({
        role: m.is_bot_message ? 'assistant' : 'user',
        text: m.content,
        timestamp: m.timestamp,
      }));
      const agentActive = this.opts.isGroupActive(jid);
      ws.send(JSON.stringify({ type: 'history', messages: historyMessages, agentActive }));

      // Replace existing connection for this JID
      const existing = this.connections.get(jid);
      if (existing && existing.readyState === WebSocket.OPEN) {
        existing.close(1000, 'replaced');
      }
      this.connections.set(jid, ws);

      this.opts.onChatMetadata(jid, new Date().toISOString(), `API (${group})`, 'api', false);

      logger.info({ jid }, 'API client connected');

      ws.on('message', (data) => {
        try {
          const parsed = JSON.parse(data.toString()) as ClientMessage;

          if (parsed.type === 'command') {
            this.opts.onCommand(jid, parsed.command);
            return;
          }

          if (parsed.type !== 'message' || !parsed.text) return;

          const msg = {
            id: crypto.randomUUID(),
            chat_jid: jid,
            sender: 'api-user',
            sender_name: 'API User',
            content: parsed.text,
            timestamp: new Date().toISOString(),
            is_from_me: false,
            is_bot_message: false,
          };
          this.opts.onMessage(jid, msg);
        } catch {
          logger.warn({ jid }, 'Invalid message from API client');
        }
      });

      ws.on('close', () => {
        if (this.connections.get(jid) === ws) {
          this.connections.delete(jid);
        }
        logger.info({ jid }, 'API client disconnected');
      });
    });

    return new Promise<void>((resolve, reject) => {
      this.server!.listen(this.port, () => {
        this.connected = true;
        logger.info({ port: this.port }, 'API channel listening');
        this.autoRegisterDefaultGroup();
        resolve();
      });
      this.server!.on('error', reject);
    });
  }

  async sendMessage(jid: string, text: string): Promise<void> {
    const timestamp = new Date().toISOString();
    this.opts.onBotResponse(jid, text, timestamp);
    const ws = this.connections.get(jid);
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'message', text, timestamp }));
  }

  async sendDelta(jid: string, text: string): Promise<void> {
    const ws = this.connections.get(jid);
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'delta', text }));
  }

  isConnected(): boolean {
    return this.connected;
  }

  ownsJid(jid: string): boolean {
    return jid.startsWith('api:');
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    for (const ws of this.connections.values()) {
      ws.close(1000, 'shutdown');
    }
    this.connections.clear();
    this.wss?.close();
    await new Promise<void>((resolve) => {
      if (this.server) {
        this.server.close(() => resolve());
      } else {
        resolve();
      }
    });
  }

  async setTyping(jid: string, isTyping: boolean): Promise<void> {
    const ws = this.connections.get(jid);
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'typing', isTyping }));
  }

  private autoRegisterDefaultGroup(): void {
    const jid = `api:${API_DEFAULT_GROUP}`;
    const groups = this.opts.registeredGroups();

    // Check if this folder is already claimed by another JID
    const folderTaken = Object.entries(groups).some(
      ([existingJid, g]) => g.folder === API_DEFAULT_GROUP && existingJid !== jid,
    );
    if (folderTaken || groups[jid]) return;

    this.opts.registerGroup(jid, {
      name: `API (${API_DEFAULT_GROUP})`,
      folder: API_DEFAULT_GROUP,
      trigger: '',
      added_at: new Date().toISOString(),
      requiresTrigger: false,
    });
  }
}
