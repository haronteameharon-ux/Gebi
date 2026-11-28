const { spawn } = require('node:child_process');

// Accept common preview-host arguments while keeping Expo's CLI contract.
const args = process.argv.slice(2);
const valueAfter = (flag) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};
const host = valueAfter('--host') || 'localhost';
const port = valueAfter('--port') || process.env.PORT || '8081';
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
  console.error('Choose a valid preview port (1–65535).');
  process.exit(1);
}
const expoHost = ['localhost', 'lan', 'tunnel'].includes(host)
  ? host
  : host === '0.0.0.0' ? 'lan' : 'localhost';
const child = spawn(process.execPath, [
  require.resolve('expo/bin/cli'), 'start', '--web',
  '--host', expoHost, '--port', port,
], {
  stdio: 'inherit',
  env: {
    ...process.env,
    // Local-only previews do not need network service discovery.
    ...(expoHost === 'localhost' ? { EXPO_UNSTABLE_BONJOUR: '0' } : {}),
  },
});

child.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code) => { process.exitCode = code ?? 1; });
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
