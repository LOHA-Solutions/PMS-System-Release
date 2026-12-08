import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = realpathSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..'),
);
const app = path.join(repo, 'landingpage');
const dist = path.join(app, 'dist');

function fail(message) {
  throw new Error(message);
}

function inside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== '..' &&
      !path.isAbsolute(relative))
  );
}

function git(...args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
}

function cleanCheckout() {
  if (git('status', '--porcelain', '--untracked-files=normal')) {
    fail(
      'The hosting checkout has uncommitted changes. Preserve and review them before deployment; see the runbook.',
    );
  }
}

function npm(...args) {
  const binary = process.env.LANDINGPAGE_NPM_BIN || 'npm';
  const isScript = /\.[cm]?js$/i.test(binary);
  const capture = args[0] === '--version';
  return execFileSync(
    isScript ? process.execPath : binary,
    isScript ? [binary, ...args] : args,
    {
      cwd: app,
      encoding: 'utf8',
      stdio: capture ? 'pipe' : 'inherit',
    },
  )?.trim();
}

function artifactFiles(directory, prefix = '') {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relative = path.join(prefix, entry.name);
    if (entry.name === '.vite') continue;
    if (entry.isSymbolicLink()) fail('Build output contains a symbolic link.');
    if (
      /^(?:\.git|\.env(?:\..*)?|node_modules|backend)$/.test(entry.name) ||
      /\.(?:pem|key|dump|sql)$/i.test(entry.name)
    ) {
      fail('Build output contains a forbidden deployment file.');
    }
    if (entry.isDirectory())
      files.push(...artifactFiles(path.join(directory, entry.name), relative));
    else if (entry.isFile()) files.push(relative);
    else fail('Build output contains a non-regular file.');
  }
  return files;
}

function safeDestination(root, relative) {
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    let status;
    try {
      status = lstatSync(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (status?.isSymbolicLink()) {
      fail(
        'A deployment destination is a symbolic link; refusing to follow it.',
      );
    }
  }
  return current;
}

function publishLast(root, relative, content) {
  const destination = safeDestination(root, relative);
  const temporary = path.join(root, `.loha-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode: 0o644 });
    renameSync(temporary, destination);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

function main() {
  if (process.argv.slice(2).some((argument) => argument !== '--check'))
    fail('Supported option: --check');
  if (realpathSync(git('rev-parse', '--show-toplevel')) !== repo)
    fail('The script must run from its own Git checkout.');
  if (git('branch', '--show-current') !== 'main')
    fail('Vietnix must check out branch main.');
  git(
    'ls-files',
    '--error-unmatch',
    '.cpanel.yml',
    'scripts/deploy-landingpage.sh',
    'scripts/deploy-landingpage.mjs',
  );
  cleanCheckout();

  const configuredRoot = process.env.LANDINGPAGE_DOCUMENT_ROOT;
  if (!configuredRoot || !path.isAbsolute(configuredRoot))
    fail(
      'Set LANDINGPAGE_DOCUMENT_ROOT to the verified absolute Document Root.',
    );
  const root = realpathSync(configuredRoot);
  const home = realpathSync(homedir());
  if (
    root === home ||
    !inside(home, root) ||
    inside(repo, root) ||
    inside(root, repo)
  ) {
    fail(
      'Document Root must be inside this hosting account and separate from the source checkout.',
    );
  }
  if (!lstatSync(root).isDirectory())
    fail('Document Root must be an existing directory.');
  accessSync(root, constants.W_OK);
  const configuration = process.env.LANDINGPAGE_DEPLOY_CONFIG;
  if (configuration && inside(repo, realpathSync(configuration)))
    fail('Hosting configuration must live outside the checkout.');

  const manifest = JSON.parse(
    readFileSync(path.join(app, 'package.json'), 'utf8'),
  );
  const required = /^>=(\d+)\.(\d+)\.(\d+)$/.exec(manifest.engines.node);
  if (!required)
    fail('Review the Node.js engine requirement before deployment.');
  const actual = process.versions.node.split('.').map(Number);
  const minimum = required.slice(1).map(Number);
  const different = actual.findIndex(
    (value, index) => value !== minimum[index],
  );
  if (different !== -1 && actual[different] < minimum[different])
    fail(`Node.js ${manifest.engines.node} is required.`);
  const expectedNpm = manifest.packageManager?.match(/^npm@(.+)$/)?.[1];
  if (!expectedNpm || npm('--version') !== expectedNpm)
    fail(`Use the pinned package manager: ${manifest.packageManager}.`);

  const revision = git('rev-parse', 'HEAD');
  if (process.argv.includes('--check')) {
    console.log(
      `Preflight passed for main at ${revision}; no build or website writes performed.`,
    );
    return;
  }

  npm('ci', '--ignore-scripts', '--no-audit', '--no-fund');
  npm('audit', '--package-lock-only', '--audit-level=high');
  npm('run', 'format:check');
  npm('run', 'lint');
  npm('run', 'build');
  cleanCheckout();
  if (git('rev-parse', 'HEAD') !== revision)
    fail('The checkout changed during the build.');

  const files = artifactFiles(dist);
  if (!files.includes('index.html') || !files.includes('.htaccess'))
    fail('Build output must contain index.html and .htaccess.');
  for (const relative of files) safeDestination(root, relative);
  const rules = path.join(root, '.htaccess');
  if (
    existsSync(rules) &&
    !readFileSync(rules, 'utf8').startsWith('# LOHA landingpage SPA\n')
  ) {
    fail(
      'Document Root has an unmanaged .htaccess. Review and merge its rules before deployment.',
    );
  }

  // Preserve hosting files and old hashed assets; publish the new entrypoint last.
  for (const relative of files) {
    if (relative === 'index.html' || relative === '.htaccess') continue;
    const destination = safeDestination(root, relative);
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(path.join(dist, relative), destination);
  }
  if (!existsSync(rules))
    publishLast(root, '.htaccess', readFileSync(path.join(dist, '.htaccess')));
  publishLast(root, 'index.html', readFileSync(path.join(dist, 'index.html')));
  console.log(
    `Deployed landingpage source ${revision}. Verify the domain and deep links before marking the release complete.`,
  );
}

try {
  main();
} catch (error) {
  console.error(`Landingpage deployment stopped: ${error.message}`);
  process.exitCode = 1;
}
