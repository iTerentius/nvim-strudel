#!/usr/bin/env node
// Builds the optional Ableton Link add-on (native/link). Never fails the
// build: without it the server runs as before, only without Link.
//   node scripts/build-link.mjs           fetch the Link SDK if needed, build
//   STRUDEL_NO_LINK=1                      skip
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LINK_TAG = 'Link-4.1.1';
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'link');
const vendor = join(dir, 'vendor', 'link');

const skip = (why) => {
  console.warn(`[link] Ableton Link not built: ${why}. The server works without it; :StrudelLink will say it is unavailable.`);
  process.exit(0);
};

if (process.env.STRUDEL_NO_LINK) skip('STRUDEL_NO_LINK is set');

const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: 'inherit', ...opts }).status === 0;

if (!existsSync(join(vendor, 'include', 'ableton', 'Link.hpp')) ||
    !existsSync(join(vendor, 'modules', 'asio-standalone', 'asio', 'include', 'asio.hpp'))) {
  console.log(`[link] fetching Ableton Link SDK ${LINK_TAG}…`);
  if (!run('git', ['clone', '-q', '--depth', '1', '--branch', LINK_TAG, '--recurse-submodules',
    '--shallow-submodules', 'https://github.com/Ableton/link.git', vendor])) {
    skip('could not fetch the Link SDK (git and network needed)');
  }
}

// node-gyp ships inside npm; fall back to npx.
const candidates = [
  process.env.npm_execpath && join(dirname(process.env.npm_execpath), '..', 'node_modules', 'node-gyp', 'bin', 'node-gyp.js'),
  join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'node_modules', 'node-gyp', 'bin', 'node-gyp.js'),
].filter(Boolean);
const gyp = candidates.find((p) => existsSync(p));
const ok = gyp
  ? run(process.execPath, [gyp, 'rebuild'], { cwd: dir })
  : run('npx', ['--yes', 'node-gyp', 'rebuild'], { cwd: dir, shell: process.platform === 'win32' });
if (!ok) skip('compiling failed (a C++17 compiler, make and python are needed)');
console.log('[link] Ableton Link add-on built');
