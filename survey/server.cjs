// Standalone survey, never bundled in the extension. Node 22.13+.
const { createServer } = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const form = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const reasons = new Set(['once', 'site', 'confusing', 'wrong', 'slow', 'privacy', 'alternative', 'other']);
const thanks = form.replace(/<main>[\s\S]*<\/main>/,
  '<main><p class="brand">Paste Typer</p><h1>Thanks for your feedback.</h1><p>You can close this tab.</p></main>');

function createSurvey(db, publicOrigin) {
  db.exec(`CREATE TABLE IF NOT EXISTS votes (
    day TEXT NOT NULL, reason TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, reason)
  )`);
  const vote = db.prepare(`INSERT INTO votes VALUES (date('now'), ?, 1)
    ON CONFLICT(day, reason) DO UPDATE SET count = count + 1`);

  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    // Same-origin POST needs its Origin header for the form check.
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const reject = status => res.writeHead(status).end('Could not record your answer. You may close this tab.');
    if (req.method === 'GET' && req.url === '/thanks') return res.end(thanks);
    if (req.url !== '/uninstall') return reject(404);
    if (req.method === 'GET') return res.end(form);
    if (req.method !== 'POST') return reject(405);
    if (req.headers.origin !== (publicOrigin || 'http://127.0.0.1:' + req.socket.localPort)) return reject(403);
    if (req.headers['content-type'] !== 'application/x-www-form-urlencoded') return reject(415);
    try {
      let body = '';
      for await (const chunk of req) {
        if (body.length + chunk.length > 64) return reject(413);
        body += chunk.toString();
      }
      if (!body.startsWith('reason=') || !reasons.has(body.slice(7))) return reject(400);
      vote.run(body.slice(7));
      res.writeHead(303, { Location: '/thanks' }).end();
    } catch {
      if (!res.headersSent) reject(500);
    }
  });
}

module.exports = { createSurvey };
if (require.main === module) {
  const db = new DatabaseSync(process.env.SURVEY_DB || path.join(__dirname, 'counts.sqlite'));
  if (process.argv.includes('--report')) {
    console.table(db.prepare('SELECT day, reason, count FROM votes ORDER BY day DESC, count DESC').all());
    db.close();
  } else {
    const port = Number(process.env.PORT || 8787);
    const origin = process.env.SURVEY_ORIGIN;
    createSurvey(db, origin).listen(port, '127.0.0.1', () => {
      console.log((origin || 'http://127.0.0.1:' + port) + '/uninstall');
    });
  }
}
