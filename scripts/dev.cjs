const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const args = process.argv.slice(2);
const after = (key) => { const index = args.indexOf(key); return index < 0 ? undefined : args[index + 1]; };
const port = Number(after('--port') || process.env.PORT || 8081);
if (!Number.isInteger(port) || port < 1024 || port > 65533) {
  console.error('Choose a development port between 1024 and 65533.'); process.exit(1);
}
if (!require('node:fs').existsSync('package-lock.json')) {
  console.error('Open the Gebi source folder containing package.json and package-lock.json.'); process.exit(1);
}
const metroPort = port + 1;
const apiPort = port + 2;
const external = process.env.CODESPACE_NAME && process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
  ? 'https://' + process.env.CODESPACE_NAME + '-' + port + '.' + process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
  : 'http://localhost:' + port;
const children = [];
let stopping = false;
const spawnNode = (arguments_, environment) => {
  const child = spawn(process.execPath, arguments_, { stdio: 'inherit', env: environment });
  children.push(child);
  child.on('error', (error) => { console.error(error.message); shutdown(1); });
  child.on('exit', (code) => { if (!stopping) shutdown(code || 1); });
  return child;
};
// A single origin avoids private Codespaces port authentication and CORS trouble.
// All targets are fixed loopback ports; this is a development gateway, not an open proxy.
const gateway = http.createServer((request, response) => {
  const isApi = request.url.startsWith('/v1/') || request.url === '/health';
  const upstream = http.request({ hostname: '127.0.0.1', port: isApi ? apiPort : metroPort,
    path: request.url, method: request.method, headers: request.headers }, (incoming) => {
    response.writeHead(incoming.statusCode, incoming.headers); incoming.pipe(response);
  });
  upstream.on('error', () => {
    if (response.headersSent) { response.destroy(); return; }
    const headers = { 'Retry-After': '2', 'Cache-Control': 'no-store' };
    if (isApi) {
      response.writeHead(503, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: 'SERVICE_STARTING', message: 'Gebi is starting. Please try again shortly.' }));
    } else if ((request.method === 'GET' || request.method === 'HEAD') && (request.headers.accept || '').includes('text/html')) {
      response.writeHead(503, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="2"><title>Starting Gebi</title><style>body{font:18px/1.6 system-ui,sans-serif;background:#f6faf8;color:#183c30;max-width:36rem;margin:15vh auto;padding:1.5rem}h1{font-size:2rem}a{color:#126b4a}</style></head><body><h1>Starting Gebi</h1><p>The app will open automatically when it is ready. You can keep this page open.</p><a href="">Refresh now</a></body></html>`);
    } else {
      response.writeHead(503, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Gebi is starting. Please try again shortly.');
    }
  });
  request.on('aborted', () => upstream.destroy()); request.pipe(upstream);
});
gateway.on('upgrade', (request, socket, head) => {
  if (request.url.startsWith('/v1/')) { socket.destroy(); return; }
  const upstream = net.connect(metroPort, '127.0.0.1', () => {
    const headers = [request.method + ' ' + request.url + ' HTTP/' + request.httpVersion];
    for (let i = 0; i < request.rawHeaders.length; i += 2) headers.push(request.rawHeaders[i] + ': ' + request.rawHeaders[i + 1]);
    upstream.write(headers.join('\r\n') + '\r\n\r\n'); if (head.length) upstream.write(head);
    socket.pipe(upstream); upstream.pipe(socket);
  });
  upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy());
});
function shutdown(code = 0) {
  if (stopping) return; stopping = true;
  for (const child of children) child.kill('SIGTERM');
  gateway.close(); process.exitCode = code;
  const timeout = setTimeout(() => process.exit(code), 2500); timeout.unref();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => shutdown(0));
gateway.on('error', (error) => { console.error(error.message); shutdown(1); });
gateway.listen(port, after('--host') === '0.0.0.0' || process.env.CODESPACES === 'true' ? '0.0.0.0' : '127.0.0.1', () => {
  console.log('\nGebi browser: ' + external + '\nOpen port ' + port + ' in Codespaces. Keep this terminal running.\n');
  spawnNode(['--env-file-if-exists=server/.env', 'server/index.cjs'], {
    ...process.env, NODE_ENV: 'development', GEBI_SERVICE_MODE: 'messages', HOST: '127.0.0.1',
    PORT: String(apiPort), WEB_ORIGIN: external,
  });
  spawnNode([require.resolve('expo/bin/cli'), 'start', '--web', '--host', 'localhost', '--port', String(metroPort)], {
    ...process.env, NODE_ENV: 'development', EXPO_PUBLIC_API_URL: 'same-origin',
    EXPO_UNSTABLE_BONJOUR: '0', EXPO_PACKAGER_PROXY_URL: external,
  });
});
