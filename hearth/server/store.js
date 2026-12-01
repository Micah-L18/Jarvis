// Everything Hearth remembers lives as JSON files in one folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const newId = (prefix) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
const ID_RE = /^[a-z]+_[0-9a-f]{16}$/;

export const DEFAULT_SETTINGS = {
  ollamaUrl: 'http://127.0.0.1:11434',
  defaultModel: '',
  models: {}, // per-model name, description and visibility in the menu
  numCtx: 8192,
  temperature: null,
  userName: '',
  customInstructions: '',
  memoryEnabled: true,
  artifactsEnabled: true,
  artifactsAllowCdn: false,
  theme: 'auto',
};

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`hearth: could not read ${file}: ${err.message}`);
    return fallback;
  }
}

function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, file);
}

export class Store {
  constructor(dir) {
    this.dir = path.resolve(dir || path.join(os.homedir(), '.hearth'));
    this.chatDir = path.join(this.dir, 'chats');
    this.projectDir = path.join(this.dir, 'projects');
    fs.mkdirSync(this.chatDir, { recursive: true });
    fs.mkdirSync(this.projectDir, { recursive: true });

    this.settings = { ...DEFAULT_SETTINGS, ...readJson(this.file('settings'), {}) };
    this.schedules = readJson(this.file('schedules'), []);
    this.plugins = readJson(this.file('plugins'), []);
    this.memory = readJson(this.file('memory'), []);
    this.chats = new Map();
    this.projects = new Map();
    for (const [dir, map] of [[this.chatDir, this.chats], [this.projectDir, this.projects]]) {
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.json')) continue;
        const item = readJson(path.join(dir, name), null);
        if (item && ID_RE.test(item.id || '')) map.set(item.id, item);
      }
    }
  }

  file(name) {
    return path.join(this.dir, `${name}.json`);
  }

  // ---- settings
  saveSettings(patch) {
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (key in patch) this.settings[key] = patch[key];
    }
    writeJson(this.file('settings'), this.settings);
    return this.settings;
  }

  // ---- chats
  createChat({ projectId = null, model = null, title = 'New chat', scheduleId = null } = {}) {
    const now = Date.now();
    const chat = { id: newId('chat'), title, projectId, model, scheduleId, unread: false, createdAt: now, updatedAt: now, messages: [] };
    this.chats.set(chat.id, chat);
    this.saveChat(chat);
    return chat;
  }

  saveChat(chat, { touch = true } = {}) {
    if (touch) chat.updatedAt = Date.now();
    writeJson(path.join(this.chatDir, `${chat.id}.json`), chat);
  }

  deleteChat(id) {
    if (!this.chats.delete(id)) return false;
    fs.rmSync(path.join(this.chatDir, `${id}.json`), { force: true });
    return true;
  }

  chatSummaries() {
    return [...this.chats.values()]
      .map((c) => ({ id: c.id, title: c.title, projectId: c.projectId, scheduleId: c.scheduleId, unread: !!c.unread, updatedAt: c.updatedAt, count: c.messages.length }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  // ---- projects
  createProject({ name, description = '', instructions = '' }) {
    const project = { id: newId('proj'), name: String(name || 'Untitled project').slice(0, 120), description, instructions, files: [], createdAt: Date.now() };
    this.projects.set(project.id, project);
    this.saveProject(project);
    return project;
  }

  saveProject(project) {
    writeJson(path.join(this.projectDir, `${project.id}.json`), project);
  }

  deleteProject(id) {
    if (!this.projects.delete(id)) return false;
    fs.rmSync(path.join(this.projectDir, `${id}.json`), { force: true });
    for (const chat of this.chats.values()) {
      if (chat.projectId === id) {
        chat.projectId = null;
        this.saveChat(chat, { touch: false });
      }
    }
    for (const s of this.schedules) if (s.projectId === id) s.projectId = null;
    this.saveSchedules();
    return true;
  }

  projectSummaries() {
    return [...this.projects.values()]
      .map((p) => ({ ...p, files: p.files.map(({ text, ...meta }) => meta) }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  // ---- the small lists
  saveSchedules() {
    writeJson(this.file('schedules'), this.schedules);
  }
  savePlugins() {
    writeJson(this.file('plugins'), this.plugins);
  }
  saveMemory() {
    writeJson(this.file('memory'), this.memory);
  }

  addMemory(text) {
    const clean = String(text || '').trim().slice(0, 500);
    if (!clean) return null;
    const existing = this.memory.find((m) => m.text.toLowerCase() === clean.toLowerCase());
    if (existing) return existing;
    const item = { id: newId('mem'), text: clean, createdAt: Date.now() };
    this.memory.push(item);
    this.saveMemory();
    return item;
  }
}
