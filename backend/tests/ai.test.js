// Node -> Python AI service error handling, against a tiny stub HTTP server (no database needed
// for these paths) and an unreachable port.
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

let server;
let port;
test.before(async () => {
  server = http.createServer((req, res) => {
    if (req.url.startsWith('/slow')) return; // never answers -> timeout
    if (req.url === '/predict') {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ detail: [{ loc: ['body', 'court'], msg: "Input should be 'Madras' or 'Madurai Bench'" }] }));
    }
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: 'Traceback (most recent call last): secret internals' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
test.after(() => {
  server.close();
  require('../config/db').pool.end();
});

function freshService(url, timeoutMs = 300) {
  const config = require('../config');
  config.ai.url = url;
  config.ai.timeoutMs = timeoutMs;
  return require('../services/aiService');
}

test('AI service unavailable -> 503 with a safe message', async () => {
  const ai = freshService('http://127.0.0.1:1');
  await assert.rejects(ai.health(), (e) => e.status === 503 && /not available/.test(e.message));
});

test('AI service timeout -> 504', async () => {
  const ai = freshService(`http://127.0.0.1:${port}/slow`, 200);
  await assert.rejects(ai.health(), (e) => e.status === 504);
});

test('Python validation error -> 422 with readable field message', async () => {
  const ai = freshService(`http://127.0.0.1:${port}`);
  await assert.rejects(ai.predict({ respondents: 'R-1 The Tahsildar, Attur', court: 'Bombay' }),
    (e) => e.status === 422 && e.message.startsWith('court:'));
});

test('Python internal error -> 502 without leaking internals', async () => {
  const ai = freshService(`http://127.0.0.1:${port}`);
  await assert.rejects(ai.evaluation(), (e) => e.status === 502 && !/Traceback/.test(e.message));
});

test('missing respondents rejected before calling Python', async () => {
  const ai = freshService('http://127.0.0.1:1');
  await assert.rejects(ai.predict({ prayer: 'x' }), (e) => e.status === 422);
});
