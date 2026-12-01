// A stand-in for Ollama's HTTP API, scripted per test.
import http from 'node:http';

/**
 * @param {(body: object, n: number) => Array<object>} script given a /api/chat request, the stream lines to answer with
 */
export async function fakeOllama(script, { capabilities = ['completion', 'tools'], models = ['fake:latest'] } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const send = (value, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.url === '/api/version') return send({ version: '0.0.0-fake' });
    if (req.url === '/api/tags') return send({ models: models.map((name) => ({ name, size: 1000, details: { parameter_size: name.startsWith('big') ? '30.5B' : name.startsWith('mid') ? '8.2B' : '1B', family: 'fake' } })) });
    if (req.url === '/api/show') return models.includes(body.model) ? send({ capabilities, model_info: { 'fake.context_length': 8192 } }) : send({ error: `model '${body.model}' not found` }, 404);
    if (req.url === '/api/pull') {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      if (body.model === 'missing:1b') return res.end(`${JSON.stringify({ error: 'pull model manifest: file does not exist' })}\n`);
      const lines = [{ status: 'pulling manifest' }, { status: 'pulling aaa', digest: 'sha256:aaa', total: 300 }, { status: 'pulling aaa', digest: 'sha256:aaa', total: 300, completed: 300 }, { status: 'pulling bbb', digest: 'sha256:bbb', total: 100, completed: 50 }, { status: 'pulling bbb', digest: 'sha256:bbb', total: 100, completed: 100 }, { status: 'success' }];
      for (const line of lines) res.write(`${JSON.stringify(line)}\n`);
      models.push(body.model);
      return res.end();
    }
    if (req.url === '/api/delete' && req.method === 'DELETE') {
      const i = models.indexOf(body.model);
      if (i < 0) return send({ error: 'model not found' }, 404);
      models.splice(i, 1);
      return send({});
    }
    if (req.url === '/api/chat') {
      requests.push(body);
      const lines = script(body, requests.length);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      for (const line of lines) {
        res.write(`${JSON.stringify(line)}\n`);
        await new Promise((r) => setTimeout(r, 2));
      }
      return res.end();
    }
    send({ error: 'not found' }, 404);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

export const say = (text) => [
  ...text.match(/[\s\S]{1,12}/g).map((content) => ({ message: { role: 'assistant', content }, done: false })),
  { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', eval_count: 10, eval_duration: 1e9, prompt_eval_count: 5 },
];
export const call = (name, args) => [
  { message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done: false },
  { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' },
];
