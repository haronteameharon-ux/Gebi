const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const lockfile = path.join(root, 'package-lock.json');
const marker = path.join(root, 'node_modules', '.gebi-browser-install.json');
const expoCli = path.join(root, 'node_modules', 'expo', 'bin', 'cli');
let child;
let stopping;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = signal;
    if (child) child.kill(signal);
  });
}
process.on('exit', () => {
  if (child) child.kill(stopping || 'SIGTERM');
});

function run(arguments_, environment = process.env) {
  return new Promise((resolve, reject) => {
    const running = spawn(process.execPath, arguments_, {
      cwd: root, env: environment, stdio: 'inherit',
    });
    child = running;
    running.once('error', reject);
    running.once('close', (code, signal) => {
      if (child === running) child = undefined;
      resolve({ code, signal });
    });
  });
}

function hasExpoCli() {
  try { return fs.statSync(expoCli).isFile(); } catch { return false; }
}

async function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    throw new Error('Gebi requires Node.js 22.13 or newer. Update Node.js, then run npm run browser again.');
  }
  if (!fs.existsSync(lockfile)) {
    throw new Error('Gebi needs package-lock.json beside package.json. Restore the lockfile, then run npm run browser again.');
  }
  const fingerprint = createHash('sha256')
    .update(`node:${major}\0`).update(fs.readFileSync(lockfile)).digest('hex');
  let installed;
  try { installed = JSON.parse(fs.readFileSync(marker, 'utf8')); } catch { /* First run or stale marker. */ }

  if (installed?.fingerprint !== fingerprint || !hasExpoCli()) {
    const npmCli = process.env.npm_execpath;
    if (!npmCli) throw new Error('Start Gebi with npm run browser so it can install dependencies with npm.');
    console.log('\nInstalling Gebi dependencies. The first launch can take a few minutes.');
    const progress = setInterval(() => console.log('Dependency installation is still running…'), 20000);
    progress.unref();
    let result;
    try {
      result = await run([npmCli, 'ci', '--no-audit', '--no-fund'], {
        ...process.env, npm_config_progress: 'true',
      });
    } finally { clearInterval(progress); }
    if (stopping) return;
    if (result.code !== 0) {
      process.exitCode = result.code || 1;
      console.error('Dependency installation did not finish. Run npm run browser again to retry.');
      return;
    }
    if (!hasExpoCli()) throw new Error('Installation finished, but the Expo CLI is missing. Run npm run browser again to retry.');
    fs.writeFileSync(marker, JSON.stringify({ fingerprint, nodeMajor: major }) + '\n');
    console.log('Dependencies installed. Later launches will reuse them.');
  } else {
    console.log('Dependencies are ready; skipping installation.');
  }

  if (stopping) return;
  console.log('Starting Gebi in the browser. Keep this terminal running.');
  const result = await run([path.join(root, 'scripts', 'dev.cjs'), ...process.argv.slice(2)]);
  if (!stopping) process.exitCode = result.code ?? 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => {
  if (stopping) process.exitCode = stopping === 'SIGINT' ? 130 : 143;
});
