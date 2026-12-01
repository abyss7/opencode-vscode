'use strict';

/**
 * Builds the release VSIX from a staging copy of the extension.
 *
 * The staging copy keeps the packaged file set identical to what `<root>` and
 * `.vscodeignore` describe, without the checkout's build artifacts.
 *
 * Usage: node scripts/package.js [--dev]
 *
 * `--dev` suffixes the version with the HEAD commit (and `.dirty` when the
 * working tree has uncommitted changes), so development builds can be
 * reinstalled alongside releases without version clashes.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const IGNORE_FILE = path.join(ROOT, '.vscodeignore');

function readExclusions() {
  return fs
    .readFileSync(IGNORE_FILE, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

function isExcluded(relative, patterns) {
  const name = path.basename(relative);
  return patterns.some((pattern) => {
    if (pattern.endsWith('/**')) {
      const directory = pattern.slice(0, -3);
      return relative === directory || relative.startsWith(`${directory}${path.sep}`);
    }
    if (pattern.startsWith('*')) return name.endsWith(pattern.slice(1));
    return relative === pattern || (!pattern.includes('/') && !pattern.includes('\\') && name === pattern);
  });
}

function copyTree(source, target, patterns) {
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    const relative = path.relative(ROOT, from);
    if (isExcluded(relative, patterns)) continue;
    if (entry.isDirectory()) {
      fs.mkdirSync(to, { recursive: true });
      copyTree(from, to, patterns);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

function gitOutput(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function devVersion(baseVersion) {
  const sha = gitOutput(['rev-parse', '--short', 'HEAD']);
  const dirty = gitOutput(['status', '--porcelain']).length > 0;
  return `${baseVersion}-dev.${sha}${dirty ? '.dirty' : ''}`;
}

function main() {
  const dev = process.argv.includes('--dev');
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-vsix-'));
  try {
    copyTree(ROOT, staging, readExclusions());
    const packageFile = path.join(staging, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
    let version = pkg.version;
    if (dev) {
      version = devVersion(version);
      pkg.version = version;
      fs.writeFileSync(packageFile, `${JSON.stringify(pkg, null, 2)}\n`);
    }
    const output = path.join(ROOT, `opencode-sessions-${version}.vsix`);
    fs.rmSync(output, { force: true });
    execFileSync('npx', ['--yes', '@vscode/vsce@3', 'package', '--out', output], {
      cwd: staging,
      stdio: 'inherit',
      env: process.env,
    });
    console.log(`Packaged ${path.relative(ROOT, output)}`);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

main();
