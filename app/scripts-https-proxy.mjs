// HTTPS front for the dev server, for testing on a phone over the LAN.
// A phone browser only gives a GPS position (and keeps the screen awake) to
// an https page. The app itself keeps running on plain http port 3300, so
// the PC and the MCP are untouched.
//
//   npm run phone      then open  https://<this PC's LAN address>:3443
//
// The certificate is self-signed: the phone warns once, choose "proceed".
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { networkInterfaces } from 'node:os';

const APP_PORT = 3300;
const PORT = 3443;
const DIR = new URL('./certificates/', import.meta.url);
const KEY = new URL('key.pem', DIR);
const CERT = new URL('cert.pem', DIR);

const lan = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);

if (!existsSync(KEY) || !existsSync(CERT)) {
  mkdirSync(DIR, { recursive: true });
  const names = ['DNS:localhost', 'IP:127.0.0.1', ...lan.map((a) => `IP:${a}`)].join(',');
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '825', '-keyout', 'key.pem', '-out', 'cert.pem', '-subj', '/CN=MotoNav dev', '-addext', `subjectAltName=${names}`],
    { cwd: DIR, stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
  );
  console.log('Made a self-signed certificate in certificates/');
}

const server = https.createServer({ key: readFileSync(KEY), cert: readFileSync(CERT) }, (req, res) => {
  const up = http.request({ host: '127.0.0.1', port: APP_PORT, path: req.url, method: req.method, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end('MotoNav is not running on port 3300. Start it with: npm run dev');
  });
  req.pipe(up);
});

// Live reload uses a websocket: pass it straight through.
server.on('upgrade', (req, socket, head) => {
  const up = net.connect(APP_PORT, '127.0.0.1', () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    up.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length) up.write(head);
    socket.pipe(up);
    up.pipe(socket);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
});

server.listen(PORT, '0.0.0.0', () => {
  for (const a of lan) console.log(`Phone:  https://${a}:${PORT}`);
});
