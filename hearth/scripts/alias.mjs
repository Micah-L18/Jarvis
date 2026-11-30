#!/usr/bin/env node
// Give a local Ollama model a name of your choosing, with a sensible system
// prompt and context size, so that `ollama run <name>` just works.
//
//   npm run alias -- <base-model> [name] [--ctx 8192]
//   npm run alias -- qwen3 claude
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const ctxAt = args.indexOf('--ctx');
const ctx = ctxAt >= 0 ? Number(args.splice(ctxAt, 2)[1]) : 8192;
const [base, name = 'hearth'] = args;

if (!base || !Number.isInteger(ctx) || ctx < 1024) {
  console.error('Usage: npm run alias -- <base-model> [name] [--ctx 8192]\nExample: npm run alias -- qwen3 claude');
  process.exit(1);
}
if (!/^[a-z0-9][a-z0-9._-]*(:[a-z0-9._-]+)?$/i.test(name)) {
  console.error(`"${name}" is not a valid model name. Use letters, digits, dots, dashes and underscores.`);
  process.exit(1);
}

const ollama = process.env.OLLAMA_BIN || 'ollama';
const run = (cmdArgs) => spawnSync(ollama, cmdArgs, { stdio: 'inherit' });

const probe = spawnSync(ollama, ['--version'], { encoding: 'utf8' });
if (probe.error) {
  console.error('Could not run "ollama". Install it from https://ollama.com and try again.');
  process.exit(1);
}

// Make sure the base model is here; pull it if not.
if (spawnSync(ollama, ['show', base], { stdio: 'ignore' }).status !== 0) {
  console.log(`Pulling ${base}…`);
  if (run(['pull', base]).status !== 0) process.exit(1);
}

const modelfile = `FROM ${base}
PARAMETER num_ctx ${ctx}
SYSTEM """You are a helpful, thoughtful assistant running entirely on the user's own computer through Ollama. Nothing in this conversation leaves this machine. Be direct and warm, think problems through carefully, format answers in Markdown, and say so plainly when you do not know something. Your underlying model is ${base}; the user runs you under the local name "${name}". If asked which model you are or who made you, answer truthfully: you are ${base}, running locally."""
`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-alias-'));
const file = path.join(dir, 'Modelfile');
fs.writeFileSync(file, modelfile);
const made = run(['create', name, '-f', file]);
fs.rmSync(dir, { recursive: true, force: true });
if (made.status !== 0) process.exit(made.status || 1);

console.log(`\nDone. Try it:\n\n  ollama run ${name}\n\nIn Hearth, pick "${name}" in the model menu (or set it as the default in Settings).`);
