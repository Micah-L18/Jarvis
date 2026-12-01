# Hearth

A private AI workspace that runs entirely on your own computer. Hearth is a web app in front of [Ollama](https://ollama.com): you chat with a local model, and get the things you expect from a hosted assistant — artifacts, projects, schedules, plugins and memory — with nothing leaving your machine.

![A chat on the left, a working web page the model wrote on the right](docs/artifact.png)

## Run it

You need [Node.js](https://nodejs.org) 20 or newer and [Ollama](https://ollama.com). There is nothing to install for Hearth itself — it has no dependencies.

Start Hearth:

```bash
npm start
```

Then open <http://127.0.0.1:4747>. If you have no models yet, Settings → Models offers a short list to download with one click.

### Choosing a model

The menu under the chat box lists your models by the names and descriptions you give them, so you can pick "Quick" for a one-liner and "Deep" for a hard problem instead of remembering tags like `qwen3:14b`.

![The model menu, listing three named local models](docs/models.png)

In Settings → Models you can:

- **Name and describe** each model. Unnamed models get a description from their size: Quick (under 5B parameters), Balanced, or Deep (20B and up).
- **Hide** a model from the menu without deleting it, and choose the **default**.
- **Download** a suggested model, or any other from the [Ollama library](https://ollama.com/library) by name, with progress shown. Cancelling keeps what was downloaded so far.
- **Delete** a model from the computer.

Each chat remembers its own model, and you can switch mid-conversation.

### `ollama run claude`

Ollama can only run open-weight models — Claude itself cannot be downloaded. What you can do is give a local model any name you like, with a sensible system prompt and context size baked in:

```bash
npm run alias -- qwen3 claude
```

```bash
ollama run claude
```

That creates a local model called `claude` on top of `qwen3` (pulling `qwen3` first if needed). It shows up in Hearth's model menu like any other. (If all you want is a friendlier name inside Hearth, rename the model in Settings instead — this command is for the terminal.) It is still qwen3 underneath, and says so if you ask it. Use any base model and any name: `npm run alias -- llama3.1 jarvis --ctx 16384`.

## What it does

| | |
|---|---|
| **Chat** | Streaming replies in Markdown, a collapsible view of the model's thinking, stop and try-again, file and image attachments (images need a vision model), and a model menu per chat. |
| **Artifacts** | Ask for a web page, app, game, chart, SVG, document or code file and it opens in a panel beside the chat: live preview, source, version history, copy and download. Ask for a change and you get a new version. |
| **Projects** | A project has its own instructions and knowledge files. Every chat in it starts with them. Small knowledge goes to the model whole; large knowledge is searched and the best excerpts are sent with each message. |
| **Schedules** | Save a prompt to run every day, on weekdays, weekly, hourly, or on any cron timetable. Each run appears as a new unread chat. |
| **Plugins** | Add any [MCP](https://modelcontextprotocol.io) server and the model can use its tools. Each tool asks before it runs until you choose "Always allow", and can be switched off. |
| **Memory** | The assistant can save lasting facts about you and use them in later chats. You can read, add and delete them in Settings. |

### Adding a plugin

Plugins → Add plugin, then give the command that starts the MCP server, for example:

```
npx -y @modelcontextprotocol/server-filesystem /path/to/a/folder
```

or paste a `{ "mcpServers": { … } }` config from another MCP app. A plugin is a program running on your computer with your permissions, so only add ones you trust. Plugins need a model that supports tools (the model list in Settings shows which do).

## Good to know

- **Model quality is the limit.** Hearth gives a local model the same workspace features, not the same intelligence. Small models write simpler artifacts and are less reliable with tools; a larger model (and a machine that can run it) makes a big difference.
- **Context size.** Hearth asks Ollama for an 8192-token context by default. Raise it in Settings for long chats, big artifacts or lots of project knowledge — it costs memory. Only the newest version of each artifact is sent back to the model, to save room.
- **Schedules run while Hearth is running.** One that was missed while Hearth was closed runs once at the next start. Scheduled runs are unattended, so they can only use plugin tools set to "Always allow".
- **Files are text.** Attachments and project knowledge accept text, code, Markdown, CSV and JSON. PDFs and Office documents are not read yet.
- **Plugins are stdio MCP servers.** Remote (HTTP) MCP servers are not supported yet.

## Privacy and safety

- Hearth listens on `127.0.0.1` only and refuses requests from any other site, so a web page you visit cannot reach it.
- Artifacts run in a sandboxed frame with no network access and no access to Hearth or your chats. An optional setting lets web-page artifacts load libraries from cdnjs, jsDelivr and unpkg.
- Everything is stored as JSON files in `~/.hearth` (chats, projects, schedules, plugins, memory, settings). Delete that folder to start over; copy it to back up.
- The only network traffic is to your Ollama server, plus whatever the plugins you add do.

## Options

```
npm start -- --port 4747 --data ~/.hearth --ollama http://127.0.0.1:11434
```

`HEARTH_PORT` and `HEARTH_DATA` work too. The Ollama address can also be changed in Settings (the `--ollama` flag wins when given).

## Development

```bash
npm test
```

The tests run against a scripted stand-in for Ollama and a tiny MCP server, so they need neither.

```
bin/hearth.mjs        start-up
server/index.js       HTTP API, static files, the sandboxed artifact pages
server/agent.js       one conversation turn: stream, run tools, repeat
server/ollama.js      Ollama client
server/models.js      how models are named in the menu, and the download suggestions
server/prompt.js      system prompt (projects, memory, artifact rules)
server/knowledge.js   project knowledge: chunking and keyword search
server/scheduler.js   schedules; server/cron.js parses the timetable
server/plugins.js     plugin processes and tool permissions; server/mcp.js is the MCP client
server/store.js       JSON files on disk
shared/artifacts.js   artifact parsing, used by server and browser
public/               the web UI (plain JavaScript modules, no build step)
scripts/alias.mjs     name a local model
```
