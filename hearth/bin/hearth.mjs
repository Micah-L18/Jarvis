#!/usr/bin/env node
import { start } from '../server/index.js';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args.includes('--help') || args.includes('-h')) {
  console.log(`hearth — a local AI workspace for Ollama

  hearth [--port 4747] [--data ~/.hearth] [--ollama http://127.0.0.1:11434]

Environment: HEARTH_PORT, HEARTH_DATA, OLLAMA_HOST`);
  process.exit(0);
}

const app = await start({
  port: Number(flag('--port') || process.env.HEARTH_PORT || 4747),
  dataDir: flag('--data') || process.env.HEARTH_DATA,
  ollamaUrl: flag('--ollama'),
});
console.log(`Hearth is running at ${app.url}`);
console.log(`Data: ${app.store.dir}`);

const stop = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
