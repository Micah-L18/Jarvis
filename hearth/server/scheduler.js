// Runs saved prompts on a timetable. Each run becomes its own chat, marked unread.
// Schedules only fire while Hearth is running; one that was missed while it was
// off runs once at the next start.
import { newId } from './store.js';
import { nextRun, parseCron } from './cron.js';

export class Scheduler {
  constructor({ store, agent, tickMs = 20_000 }) {
    this.store = store;
    this.agent = agent;
    this.tickMs = tickMs;
    this.queue = Promise.resolve();
    this.running = new Set();
  }

  start() {
    for (const s of this.store.schedules) {
      if (s.enabled && !s.nextRunAt) s.nextRunAt = this.next(s.cron);
    }
    this.store.saveSchedules();
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref();
    this.tick();
  }

  stop() {
    clearInterval(this.timer);
  }

  next(cron, from = new Date()) {
    try {
      return nextRun(cron, from)?.getTime() || null;
    } catch {
      return null;
    }
  }

  find(id) {
    return this.store.schedules.find((s) => s.id === id);
  }

  create(input) {
    if ('cron' in input) parseCron(input.cron); // refuse before anything is stored
    const s = { id: newId('sched'), name: 'Untitled schedule', prompt: '', cron: '0 9 * * *', projectId: null, model: null, enabled: true, lastRunAt: null, lastChatId: null, lastStatus: '', createdAt: Date.now() };
    this.store.schedules.push(s);
    return this.update(s.id, input);
  }

  update(id, input) {
    const s = this.find(id);
    if (!s) return null;
    if ('cron' in input) {
      parseCron(input.cron); // throws with a readable message when malformed
      s.cron = String(input.cron).trim();
    }
    if ('name' in input) s.name = String(input.name || 'Untitled schedule').slice(0, 120);
    if ('prompt' in input) s.prompt = String(input.prompt || '');
    if ('projectId' in input) s.projectId = input.projectId && this.store.projects.has(input.projectId) ? input.projectId : null;
    if ('model' in input) s.model = input.model || null;
    if ('enabled' in input) s.enabled = !!input.enabled;
    s.nextRunAt = s.enabled ? this.next(s.cron) : null;
    this.store.saveSchedules();
    return s;
  }

  remove(id) {
    const i = this.store.schedules.findIndex((s) => s.id === id);
    if (i < 0) return false;
    this.store.schedules.splice(i, 1);
    this.store.saveSchedules();
    return true;
  }

  tick(now = Date.now()) {
    let changed = false;
    for (const s of this.store.schedules) {
      if (!s.enabled || !s.nextRunAt || s.nextRunAt > now) continue;
      s.nextRunAt = this.next(s.cron, new Date(now));
      changed = true;
      this.runNow(s.id);
    }
    if (changed) this.store.saveSchedules();
  }

  /** Queue a run; runs go one at a time so they do not fight over the model. */
  runNow(id) {
    if (this.running.has(id)) return this.queue;
    this.running.add(id);
    this.queue = this.queue.then(() => this.execute(id)).catch((err) => console.warn(`hearth: schedule failed: ${err.message}`)).finally(() => this.running.delete(id));
    return this.queue;
  }

  async execute(id) {
    const s = this.find(id);
    if (!s || !s.prompt.trim()) return;
    const when = new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const chat = this.store.createChat({ projectId: s.projectId && this.store.projects.has(s.projectId) ? s.projectId : null, model: s.model, title: `${s.name} · ${when}`, scheduleId: s.id });
    chat.unread = true;
    chat.messages.push({ id: newId('msg'), role: 'user', content: s.prompt, scheduled: true, createdAt: Date.now() });
    this.store.saveChat(chat);
    await this.agent.start(chat, { interactive: false }).done;
    const last = chat.messages[chat.messages.length - 1];
    s.lastRunAt = Date.now();
    s.lastChatId = chat.id;
    s.lastStatus = last?.error ? `Failed: ${last.error}` : 'ok';
    this.store.saveSchedules();
  }
}
