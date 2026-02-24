import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { parseArgs } from 'util';

import WebSocket from 'ws';

interface TuiConfig {
  host?: string;
  port?: number;
  key?: string;
  group?: string;
}

function loadConfigFile(): TuiConfig {
  const configDir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const configPath = path.join(configDir, 'nanoclaw', 'tui.json');
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  } catch {
    return {};
  }
}

const fileConfig = loadConfigFile();

const { values } = parseArgs({
  options: {
    host: { type: 'string' },
    port: { type: 'string' },
    key: { type: 'string' },
    group: { type: 'string' },
  },
  strict: true,
});

// Priority: CLI flags > env vars > config file > defaults
const host = values.host || process.env.NANOCLAW_API_HOST || fileConfig.host || 'localhost';
const port = values.port || process.env.NANOCLAW_API_PORT || (fileConfig.port ? String(fileConfig.port) : '8080');
const key = values.key || process.env.NANOCLAW_API_KEY || fileConfig.key || '';
const group = values.group || process.env.NANOCLAW_API_GROUP || fileConfig.group || 'main';

if (!key) {
  const configDir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  console.error(`API key required. Add it to ${path.join(configDir, 'nanoclaw', 'tui.json')} or pass --key`);
  process.exit(1);
}

const url = `ws://${host}:${port}/ws?group=${encodeURIComponent(group)}`;

const ws = new WebSocket(url, {
  headers: { Authorization: `Bearer ${key}` },
});

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: '> ',
});

let typingIndicator = false;

ws.on('open', () => {
  console.log(`Connected to ${host}:${port} (group: ${group})`);
  rl.prompt();
});

ws.on('message', (data) => {
  const msg = JSON.parse(data.toString());

  if (msg.type === 'typing') {
    if (msg.isTyping && !typingIndicator) {
      typingIndicator = true;
      process.stdout.write('\r... typing');
    } else if (!msg.isTyping && typingIndicator) {
      typingIndicator = false;
      process.stdout.write('\r          \r');
    }
    return;
  }

  if (msg.type === 'message') {
    if (typingIndicator) {
      typingIndicator = false;
      process.stdout.write('\r          \r');
    }
    const ts = new Date(msg.timestamp).toLocaleTimeString();
    console.log(`\n[${ts}] ${msg.text}`);
    rl.prompt();
  }
});

ws.on('close', (code, reason) => {
  console.log(`\nDisconnected (${code}: ${reason.toString() || 'closed'})`);
  process.exit(0);
});

ws.on('error', (err) => {
  console.error(`Connection error: ${err.message}`);
  process.exit(1);
});

rl.on('line', (line) => {
  const text = line.trim();
  if (!text) {
    rl.prompt();
    return;
  }
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'message', text }));
  }
  rl.prompt();
});

rl.on('close', () => {
  ws.close(1000, 'user exit');
  process.exit(0);
});
