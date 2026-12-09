#!/usr/bin/env node
// Publish one static build to the studio's games host. No dependencies: needs `ssh` and `tar` on PATH
// (both ship with Windows 10+, macOS and Linux); uses `rsync` instead of tar when it is available.
//
//   node deploy.mjs <game name> <build dir> [release tag] [--allow-dirty] [--no-build-json]
//
// The build's version comes from <build dir>/build.json (written by the engine's buildinfo Vite plugin:
// { id, round, commit, dirty, builtAt }, id = <round>-<short hash>). The release is named after that id.
//   - build.json present but malformed: refused.
//   - build made with uncommitted changes (dirty): refused, unless --allow-dirty.
//   - no build.json: refused when the repo's package.json declares a "round" (the game has adopted
//     build versions, so a build without one is a mistake), unless --no-build-json. A game that has
//     not adopted them yet still publishes, with a warning, under the short git hash as before.
//
// Where to publish comes from the environment, or from ~/.lsp-games.env (KEY=VALUE lines):
//   LSP_HOST     deploy@<host>            required
//   LSP_SSH_KEY  path to the private key  optional (otherwise ssh picks its default)
//   KEEP         releases to keep         optional, default 5
//
// The build lands in /srv/games/<name>/releases/<tag>/, then the `current` symlink is switched
// atomically and old releases are pruned. The game has to exist on the host already.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const [name, src, tagArg] = argv.filter((a) => !a.startsWith('--'));
if (!name || !src) fail('usage: node deploy.mjs <game name> <build dir> [release tag] [--allow-dirty] [--no-build-json]');
for (const f of flags) if (f !== '--allow-dirty' && f !== '--no-build-json') fail(`unknown option: ${f}`);

const env = { ...readEnvFile(join(homedir(), '.lsp-games.env')), ...process.env };
const host = env.LSP_HOST;
if (!host) fail('LSP_HOST is not set (environment or ~/.lsp-games.env): LSP_HOST=deploy@<host>');
const keep = Number(env.KEEP ?? 5);
const dir = resolve(src);
const build = readBuildJson(dir);
if (build === null) {
  const round = packageRound(process.cwd());
  if (round !== null && !flags.has('--no-build-json'))
    fail(`no build.json in ${dir}, but package.json declares round "${round}". Add buildInfo() from the engine's tools/buildinfo to the Vite plugins and rebuild (or pass --no-build-json)`);
  console.warn('deploy: warning: no build.json in the build; publishing under the git hash. This game has not adopted build versions yet.');
} else if (build.dirty && !flags.has('--allow-dirty')) {
  fail(`this build (${build.id}) was made with uncommitted changes. Commit and rebuild, or pass --allow-dirty to publish it anyway`);
}
const tag = tagArg ?? build?.id ?? gitHead() ?? new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');

if (!/^[a-z0-9-]+$/.test(name)) fail(`bad game name: ${name}`);
if (!/^[A-Za-z0-9._-]+$/.test(tag)) fail(`bad release tag: ${tag}`);
if (!/^[A-Za-z0-9._-]+@[A-Za-z0-9._:-]+$/.test(host)) fail(`bad LSP_HOST: expected user@host`);
if (!existsSync(join(dir, 'index.html')) || statSync(join(dir, 'index.html')).size === 0) fail(`no index.html in ${dir}`);
if (!Number.isInteger(keep) || keep < 1) fail(`bad KEEP: ${env.KEEP}`);

const root = `/srv/games/${name}`;
const sshArgs = ['-o', 'BatchMode=yes'];
if (env.LSP_SSH_KEY) sshArgs.push('-i', env.LSP_SSH_KEY.replace(/^~(?=[\\/])/, homedir()), '-o', 'IdentitiesOnly=yes');

if (remote(`test -d ${root}/releases`).status !== 0) fail(`${name} is not set up on the host yet`);
// what is live right now (to say afterwards whether this is a new round or another build of the same one)
const liveBefore = remote(`basename "$(readlink ${root}/current 2>/dev/null)" 2>/dev/null || true`).stdout.trim();

if (has('rsync')) {
  const prev = remote(`readlink -f ${root}/current 2>/dev/null || true`).stdout.trim();
  must(remote(`mkdir -p ${root}/releases/${tag}`), 'mkdir');
  const args = ['-a', '--delete', '--checksum', ...(prev ? [`--link-dest=${prev}`] : []), '-e', ['ssh', ...sshArgs].join(' '), `${dir}/`, `${host}:${root}/releases/${tag}/`];
  must(spawnSync('rsync', args, { stdio: 'inherit' }), 'rsync');
} else {
  const part = `${root}/releases/${tag}.part`;
  const unpack = `rm -rf ${part} && mkdir -p ${part} && tar -xzf - -C ${part} && rm -rf ${root}/releases/${tag} && mv ${part} ${root}/releases/${tag}`;
  await pipe(['tar', ['-C', dir, '-czf', '-', '.']], ['ssh', [...sshArgs, host, unpack]]);
}

const switchTo = [
  'set -e',
  `cd ${root}`,
  `chmod -R a+rX releases/${tag}`,
  `ln -sfn releases/${tag} current.tmp`,
  'mv -T current.tmp current',
  'cur=$(readlink -f current)',
  `ls -1dt releases/*/ | sed 's#/$##' | tail -n +${keep + 1} | while read -r d; do [ "$(readlink -f "$d")" = "$cur" ] || rm -rf -- "$d"; done`,
  'echo "published: $(readlink current)"',
].join('\n');
must(remote(switchTo, 'inherit'), 'switch');

if (build !== null) {
  const before = /^([A-Za-z0-9.]+)-/.exec(liveBefore)?.[1] ?? null;
  console.log(`version: ${build.id}${build.dirty ? '  (DIRTY: built with uncommitted changes)' : ''}`);
  if (liveBefore === tag) console.log(`round ${build.round}: the same build was already live`);
  else if (before === build.round) console.log(`round ${build.round}: another build of the same round (was ${liveBefore})`);
  else console.log(`round ${build.round}: NEW ROUND (was ${liveBefore || 'nothing'}). Record round "${build.round}" wherever this game's playtests are tracked`);
}

function remote(cmd, stdout = 'pipe') {
  return spawnSync('ssh', [...sshArgs, host, cmd], { encoding: 'utf8', stdio: ['ignore', stdout, 'inherit'] });
}
function must(r, what) {
  if (r.error || r.status !== 0) fail(`${what} failed${r.error ? `: ${r.error.message}` : ''}`);
}
function has(bin) {
  const r = spawnSync(bin, ['--version'], { stdio: 'ignore' });
  return !r.error && r.status === 0;
}
/** <build dir>/build.json, checked. null = there is none */
function readBuildJson(dir) {
  const file = join(dir, 'build.json');
  if (!existsSync(file)) return null;
  let j;
  try {
    j = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    fail(`build.json is not valid JSON: ${e.message}`);
  }
  const ok = (v) => typeof v === 'string' && v !== '';
  if (j === null || typeof j !== 'object') fail('build.json is not an object');
  if (!ok(j.round) || !/^[A-Za-z0-9][A-Za-z0-9.]*$/.test(j.round)) fail('build.json: round is missing or malformed');
  if (!ok(j.commit)) fail('build.json: commit is missing');
  if (typeof j.dirty !== 'boolean') fail('build.json: dirty is missing');
  if (j.id !== `${j.round}-${j.commit}${j.dirty ? '-dirty' : ''}`) fail(`build.json: id "${j.id}" does not match round, commit and dirty`);
  if (!ok(j.builtAt) || Number.isNaN(Date.parse(j.builtAt))) fail('build.json: builtAt is not a time');
  return j;
}
/** the "round" of the nearest package.json at or above `from` that declares one; null if none does */
function packageRound(from) {
  let d = resolve(from);
  for (let i = 0; i < 12; i++) {
    const file = join(d, 'package.json');
    if (existsSync(file)) {
      try {
        const round = JSON.parse(readFileSync(file, 'utf8')).round;
        if (typeof round === 'string' && round !== '') return round;
      } catch {
        // an unreadable package.json counts as not declaring one
      }
    }
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}
function gitHead() {
  const r = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}
function readEnvFile(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}
function pipe([a, aArgs], [b, bArgs]) {
  return new Promise((done) => {
    const from = spawn(a, aArgs, { stdio: ['ignore', 'pipe', 'inherit'] });
    const to = spawn(b, bArgs, { stdio: ['pipe', 'inherit', 'inherit'] });
    from.stdout.pipe(to.stdin);
    let codes = 0, bad = null;
    const end = (what) => (code) => { if (code !== 0) bad ??= `${what} exited with ${code}`; if (++codes === 2) bad ? fail(bad) : done(); };
    from.on('error', (e) => fail(`${a}: ${e.message}`));
    to.on('error', (e) => fail(`${b}: ${e.message}`));
    from.on('close', end(a));
    to.on('close', end(b));
  });
}
function fail(msg) {
  console.error(`deploy: ${msg}`);
  process.exit(1);
}
