import fs from "fs";
import os from "os";
import path from "path";
import { parseArgs } from "util";

import { Chalk } from "chalk";
import WebSocket from "ws";
import {
  TUI,
  ProcessTerminal,
  Text,
  Markdown,
  Editor,
  Loader,
  Spacer,
  CombinedAutocompleteProvider,
  type MarkdownTheme,
  type EditorTheme,
  type SelectListTheme,
} from "@mariozechner/pi-tui";

const chalk = new Chalk({ level: 3 });

// --- Themes ---

const selectListTheme: SelectListTheme = {
  selectedPrefix: (s) => chalk.blue(s),
  selectedText: (s) => chalk.bold(s),
  description: (s) => chalk.dim(s),
  scrollInfo: (s) => chalk.dim(s),
  noMatch: (s) => chalk.dim(s),
};

const markdownTheme: MarkdownTheme = {
  heading: (s) => chalk.bold.cyan(s),
  link: (s) => chalk.blue(s),
  linkUrl: (s) => chalk.dim(s),
  code: (s) => chalk.yellow(s),
  codeBlock: (s) => chalk.green(s),
  codeBlockBorder: (s) => chalk.dim(s),
  quote: (s) => chalk.italic(s),
  quoteBorder: (s) => chalk.dim(s),
  hr: (s) => chalk.dim(s),
  listBullet: (s) => chalk.cyan(s),
  bold: (s) => chalk.bold(s),
  italic: (s) => chalk.italic(s),
  strikethrough: (s) => chalk.strikethrough(s),
  underline: (s) => chalk.underline(s),
};

const editorTheme: EditorTheme = {
  borderColor: (s) => chalk.dim(s),
  selectList: selectListTheme,
};

// --- Config ---

interface TuiConfig {
  host?: string;
  port?: number;
  key?: string;
  group?: string;
}

function loadConfigFile(): TuiConfig {
  const configDir =
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  const configPath = path.join(configDir, "nanoclaw", "tui.json");
  try {
    return JSON.parse(fs.readFileSync(configPath, "utf-8"));
  } catch {
    return {};
  }
}

const fileConfig = loadConfigFile();

const { values } = parseArgs({
  options: {
    host: { type: "string" },
    port: { type: "string" },
    key: { type: "string" },
    group: { type: "string" },
  },
  strict: true,
});

const host =
  values.host || process.env.NANOCLAW_API_HOST || fileConfig.host || "localhost";
const port =
  values.port ||
  process.env.NANOCLAW_API_PORT ||
  (fileConfig.port ? String(fileConfig.port) : "8080");
const key =
  values.key || process.env.NANOCLAW_API_KEY || fileConfig.key || "";
const group =
  values.group || process.env.NANOCLAW_API_GROUP || fileConfig.group || "main";

if (!key) {
  const configDir =
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  console.error(
    `API key required. Add it to ${path.join(configDir, "nanoclaw", "tui.json")} or pass --key`,
  );
  process.exit(1);
}

// --- TUI setup ---

const terminal = new ProcessTerminal();
const tui = new TUI(terminal);

const header = new Text(
  chalk.bold("NanoClaw") +
    chalk.dim(` | ${host}:${port} | group: ${group} | connecting...`),
  1,
  0,
);
tui.addChild(header);
tui.addChild(new Spacer(1));

const editor = new Editor(tui, editorTheme);
editor.setAutocompleteProvider(
  new CombinedAutocompleteProvider(
    [
      { name: "clear", description: "Clear conversation context" },
      { name: "quit", description: "Close connection and exit" },
      { name: "exit", description: "Close connection and exit" },
    ],
    process.cwd(),
  ),
);
tui.addChild(editor);
tui.setFocus(editor);

let loader: Loader | null = null;
let streamingMd: Markdown | null = null;
let streamingText = '';

function addUserMessage(text: string) {
  const children = tui.children;
  const md = new Markdown(text, 1, 0, markdownTheme, {
    color: (s) => chalk.white(s),
    bold: true,
  });
  children.splice(children.length - 1, 0, md);
  children.splice(children.length - 1, 0, new Spacer(1));
  tui.requestRender();
}

function addAgentMessage(text: string) {
  const children = tui.children;
  const md = new Markdown(text, 1, 0, markdownTheme);
  children.splice(children.length - 1, 0, md);
  children.splice(children.length - 1, 0, new Spacer(1));
  tui.requestRender();
}

function showLoader() {
  if (loader) return;
  loader = new Loader(
    tui,
    (s) => chalk.cyan(s),
    (s) => chalk.dim(s),
    "Working...",
  );
  const children = tui.children;
  children.splice(children.length - 1, 0, loader);
  tui.requestRender();
}

function hideLoader() {
  if (!loader) return;
  tui.removeChild(loader);
  loader = null;
  tui.requestRender();
}

function finalizeStream() {
  if (!streamingMd) return;
  if (!streamingText.trim()) {
    tui.removeChild(streamingMd);
  } else {
    const children = tui.children;
    const mdIndex = children.indexOf(streamingMd);
    if (mdIndex !== -1) {
      children.splice(mdIndex + 1, 0, new Spacer(1));
    }
  }
  streamingMd = null;
  streamingText = '';
  tui.requestRender();
}

function clearMessages() {
  const children = tui.children;
  // Keep header (0), spacer (1), and editor (last)
  children.splice(2, children.length - 3);
  tui.requestRender();
}

// --- WebSocket ---

const url = `ws://${host}:${port}/ws?group=${encodeURIComponent(group)}`;
const ws = new WebSocket(url, {
  headers: { Authorization: `Bearer ${key}` },
});

ws.on("open", () => {
  header.setText(
    chalk.bold("NanoClaw") +
      chalk.dim(` | ${host}:${port} | group: ${group}`) +
      chalk.green(" connected"),
  );
  tui.requestRender();
});

ws.on("message", (data) => {
  const msg = JSON.parse(data.toString());

  if (msg.type === "history") {
    clearMessages();
    for (const entry of msg.messages) {
      if (entry.role === "assistant") {
        addAgentMessage(entry.text);
      } else {
        addUserMessage(entry.text);
      }
    }
    if (msg.agentActive) {
      editor.disableSubmit = true;
      showLoader();
    }
    return;
  }

  if (msg.type === "typing") {
    if (msg.isTyping) {
      editor.disableSubmit = true;
      showLoader();
    } else {
      finalizeStream();
      hideLoader();
      editor.disableSubmit = false;
    }
    return;
  }

  if (msg.type === "delta") {
    if (!streamingMd) {
      hideLoader();
      streamingMd = new Markdown("", 1, 0, markdownTheme);
      const children = tui.children;
      children.splice(children.length - 1, 0, streamingMd);
    }
    streamingText += msg.text;
    streamingMd.setText(streamingText);
    tui.requestRender();
    return;
  }

  if (msg.type === "message") {
    hideLoader();
    editor.disableSubmit = false;
    if (streamingMd) {
      streamingMd.setText(msg.text);
      const children = tui.children;
      const mdIndex = children.indexOf(streamingMd);
      if (mdIndex !== -1) {
        children.splice(mdIndex + 1, 0, new Spacer(1));
      }
      streamingMd = null;
      streamingText = "";
      tui.requestRender();
    } else {
      addAgentMessage(msg.text);
    }
  }
});

ws.on("close", (code, reason) => {
  finalizeStream();
  tui.stop();
  console.log(`Disconnected (${code}: ${reason.toString() || "closed"})`);
  process.exit(0);
});

ws.on("error", (err) => {
  tui.stop();
  console.error(`Connection error: ${err.message}`);
  process.exit(1);
});

// --- Commands ---

const localCommands: Record<string, () => void> = {
  quit: () => ws.close(1000, "user exit"),
  exit: () => ws.close(1000, "user exit"),
};

const serverCommands: Record<string, () => void> = {
  clear: () => {
    clearMessages();
    addAgentMessage("Context cleared.");
  },
};

function sendCommand(name: string): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "command", command: name }));
  }
}

// --- Editor submit ---

editor.onSubmit = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return;

  const cmdMatch = trimmed.match(/^\/(\S+)$/);
  if (cmdMatch) {
    const name = cmdMatch[1].toLowerCase();

    if (localCommands[name]) {
      localCommands[name]();
      return;
    }

    if (serverCommands[name]) {
      serverCommands[name]();
      sendCommand(name);
      return;
    }

    addAgentMessage(`Unknown command: /${name}`);
    return;
  }

  addUserMessage(trimmed);

  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "message", text: trimmed }));
  }
};

// --- Start ---

tui.start();
