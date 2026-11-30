// The system prompt: who the assistant is here, what it knows, how artifacts work.
import { knowledgeForPrompt } from './knowledge.js';

export const KNOWLEDGE_BUDGET_SHARE = 0.35; // of the context window, in characters (~4 per token)

function artifactRules(allowCdn) {
  return `# Artifacts
When the user asks for something substantial that they will want to see rendered, keep or reuse — a web page, an app, a game, a chart, an SVG image, a long document, or a code file of more than about 20 lines — put it in an artifact. It opens in a panel beside the chat.

Write the artifact straight into your reply, not inside a code fence:

<artifact id="a-short-name" type="html" title="A short title">
...the complete content...
</artifact>

Rules:
- id is a short lowercase name of your choosing for this artifact, such as "todo-app" or "sales-chart".
- type is one of: html (one self-contained page with inline CSS and JavaScript, rendered live), svg, markdown (documents), code (add language="python" or similar).
- Always write the whole content. Never leave placeholders such as "rest unchanged".
- To change an artifact, send all of it again with the same id. A different thing gets a new id.
- ${allowCdn ? 'html artifacts may load libraries from cdnjs.cloudflare.com, cdn.jsdelivr.net or unpkg.com, and nothing else from the network.' : 'html artifacts run offline in a sandbox: no external scripts, stylesheets, fonts or images, and no network requests. Write everything inline.'}
- Add a sentence or two around the artifact. Do not repeat its content in the chat.
- Quick answers and short snippets stay in the chat as normal text or code blocks.`;
}

export function buildSystemPrompt({ settings, model, project, memory, query, now = new Date(), toolNames = [] }) {
  const parts = [];
  parts.push(
    `You are the assistant in Hearth, a private AI workspace running entirely on the user's own computer. You are the local model "${model}", served by Ollama. Be direct, warm and useful. Answer in Markdown. If you do not know something, say so rather than guess.`,
  );
  parts.push(`Current date and time: ${now.toLocaleString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`);
  if (settings.userName) parts.push(`The user's name is ${settings.userName}.`);
  if (settings.customInstructions?.trim()) parts.push(`# How the user wants you to respond\n${settings.customInstructions.trim()}`);

  let knowledgePartial = false;
  if (project) {
    let block = `# Project: ${project.name}\nThis conversation belongs to a project.`;
    if (project.description?.trim()) block += ` ${project.description.trim()}`;
    if (project.instructions?.trim()) block += `\n\n## Project instructions\n${project.instructions.trim()}`;
    if (project.files?.length) {
      const budget = Math.max(2000, Math.floor((settings.numCtx || 8192) * 4 * KNOWLEDGE_BUDGET_SHARE));
      const k = knowledgeForPrompt(project.files, query, budget);
      knowledgePartial = k.partial;
      if (k.partial) {
        block += `\n\n## Project knowledge\nThe project has ${project.files.length} files (${project.files.map((f) => f.name).join(', ')}), too much to show at once. These excerpts looked most relevant to the latest message${toolNames.includes('search_knowledge') ? '; use the search_knowledge tool to look for more' : ''}:\n\n${k.text || '(nothing matched)'}`;
      } else {
        block += `\n\n## Project knowledge\nFiles the user added to this project. Rely on them when they are relevant.\n\n${k.text}`;
      }
    }
    parts.push(block);
  }

  if (settings.memoryEnabled && memory?.length) {
    parts.push(`# What you remember about the user\n${memory.map((m) => `- ${m.text}`).join('\n')}`);
  }
  if (settings.memoryEnabled && toolNames.includes('remember')) {
    parts.push('When the user tells you a lasting fact or preference about themselves worth keeping for future conversations, save it with the remember tool. Do not save passing details.');
  }
  if (settings.artifactsEnabled) parts.push(artifactRules(settings.artifactsAllowCdn));
  return { text: parts.join('\n\n'), knowledgePartial };
}
