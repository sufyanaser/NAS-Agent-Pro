// Single Source of Version Truth validator for NAS Agent Pro.
// Canonical version lives in root package.json. Verifies parity across UI, integration manifests,
// CHANGELOG.md, build metadata, optional staged VERSION.json, and optional release Git tag.
//
// Usage:
//   node scripts/check-version-sync.mjs [--tag vX.Y.Z] [--stage <dir>] [--require-build-info] [--allow-prerelease]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULT_SEMVER_RE = /^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/;
const EXTENDED_PRERELEASE_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function printUsage() {
  console.log([
    'Usage: node scripts/check-version-sync.mjs [options]',
    '',
    'Options:',
    '  --tag <vX.Y.Z>        Verify Git tag matches v<rootVersion>',
    '  --stage <dir>         Verify <dir>/VERSION.json matches rootVersion and HEAD commit',
    '  --require-build-info  Fail if dist/build-info.json is missing or mismatches rootVersion',
    '  --allow-prerelease    Allow any valid SemVer 2.0 pre-release tag (default allows X.Y.Z and X.Y.Z-(alpha|beta|rc).N)',
    '  -h, --help            Show this help message',
  ].join('\n'));
}

function parseArgs(argv) {
  const opts = {
    tag: undefined,
    stage: undefined,
    requireBuildInfo: false,
    allowPrerelease: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--require-build-info') {
      opts.requireBuildInfo = true;
    } else if (arg === '--allow-prerelease') {
      opts.allowPrerelease = true;
    } else if (arg === '--tag') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('Missing value for --tag');
      opts.tag = value;
      i += 1;
    } else if (arg.startsWith('--tag=')) {
      const value = arg.slice('--tag='.length);
      if (!value) throw new Error('Missing value for --tag');
      opts.tag = value;
    } else if (arg === '--stage') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('Missing value for --stage');
      opts.stage = value;
      i += 1;
    } else if (arg.startsWith('--stage=')) {
      const value = arg.slice('--stage='.length);
      if (!value) throw new Error('Missing value for --stage');
      opts.stage = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function readJsonFile(filePath) {
  const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function getGitHead() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function extractTopChangelogVersion(markdown) {
  const lines = markdown.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('## ')) continue;
    const heading = line.slice(3).trim();
    if (/^\[?unreleased\]?(?:\s|$|—|–|-)/i.test(heading)) continue;
    const match = /^\[?([^\s\]—–-]+)\]?/.exec(heading);
    return {
      version: match ? match[1] : null,
      heading: line,
    };
  }
  return { version: null, heading: '(no ## heading found)' };
}

function commitMatches(stageCommit, headCommit) {
  if (typeof stageCommit !== 'string' || !stageCommit.trim()) return false;
  if (!headCommit) return false;
  const cleanStage = stageCommit.trim().toLowerCase();
  const cleanHead = headCommit.trim().toLowerCase();
  if (cleanStage === cleanHead) return true;
  if (cleanStage.length >= 7 && /^[0-9a-f]+$/.test(cleanStage) && cleanHead.startsWith(cleanStage)) {
    return true;
  }
  return false;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    printUsage();
    process.exit(1);
  }

  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  const results = [];
  const record = (status, check, expected, actual) => {
    results.push({ status, check, expected, actual });
  };

  const semverRe = opts.allowPrerelease ? EXTENDED_PRERELEASE_RE : DEFAULT_SEMVER_RE;

  // 1. Canonical root package.json
  const rootPkgPath = join(root, 'package.json');
  let rootVersion = '';
  if (!existsSync(rootPkgPath)) {
    record('FAIL', 'package.json (canonical SemVer)', 'valid SemVer', 'file missing');
  } else {
    try {
      const pkg = readJsonFile(rootPkgPath);
      const version = typeof pkg.version === 'string' ? pkg.version.trim() : '';
      if (!version) {
        record('FAIL', 'package.json (canonical SemVer)', 'valid SemVer', 'missing version field');
      } else if (!semverRe.test(version)) {
        record(
          'FAIL',
          'package.json (canonical SemVer)',
          opts.allowPrerelease ? 'SemVer 2.0' : 'X.Y.Z[-(alpha|beta|rc).N]',
          `invalid: "${version}"`,
        );
      } else {
        rootVersion = version;
        record('PASS', 'package.json (canonical SemVer)', rootVersion, rootVersion);
      }
    } catch (err) {
      record('FAIL', 'package.json (canonical SemVer)', 'valid JSON', `parse error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const expectedVersion = rootVersion || '(unresolved)';

  // 2. ui/package.json
  const uiPkgPath = join(root, 'ui', 'package.json');
  if (!existsSync(uiPkgPath)) {
    record('FAIL', 'ui/package.json', expectedVersion, 'file missing');
  } else {
    try {
      const uiPkg = readJsonFile(uiPkgPath);
      const actual = typeof uiPkg.version === 'string' ? uiPkg.version : '(missing)';
      const pass = Boolean(rootVersion) && actual === rootVersion;
      record(pass ? 'PASS' : 'FAIL', 'ui/package.json', expectedVersion, actual);
    } catch (err) {
      record('FAIL', 'ui/package.json', expectedVersion, `parse error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // npm lockfiles must identify the same root package version.
  for (const relativePath of ['package-lock.json', 'ui/package-lock.json']) {
    try {
      const lock = readJsonFile(join(root, relativePath));
      const actual = lock.version;
      const packageVersion = lock.packages?.['']?.version;
      record(Boolean(rootVersion) && actual === rootVersion && packageVersion === rootVersion ? 'PASS' : 'FAIL',
        relativePath, expectedVersion, `top=${String(actual)}, root=${String(packageVersion)}`);
    } catch (err) {
      record('FAIL', relativePath, expectedVersion, err instanceof Error ? err.message : String(err));
    }
  }

  // 3. integrations/chatgpt/mcp-connector.json (if exists)
  const chatgptConnectorPath = join(root, 'integrations', 'chatgpt', 'mcp-connector.json');
  if (!existsSync(chatgptConnectorPath)) {
    record('SKIP', 'integrations/chatgpt/mcp-connector.json', expectedVersion, 'file not present');
  } else {
    try {
      const manifest = readJsonFile(chatgptConnectorPath);
      const actual = typeof manifest.version === 'string' ? manifest.version : '(missing)';
      const pass = Boolean(rootVersion) && actual === rootVersion;
      record(pass ? 'PASS' : 'FAIL', 'integrations/chatgpt/mcp-connector.json', expectedVersion, actual);
    } catch (err) {
      record('FAIL', 'integrations/chatgpt/mcp-connector.json', expectedVersion, `parse error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 4. integrations/claude/claude-connector.json (if exists)
  const claudeConnectorPath = join(root, 'integrations', 'claude', 'claude-connector.json');
  if (!existsSync(claudeConnectorPath)) {
    record('SKIP', 'integrations/claude/claude-connector.json', expectedVersion, 'file not present');
  } else {
    try {
      const manifest = readJsonFile(claudeConnectorPath);
      const actual = typeof manifest.version === 'string' ? manifest.version : '(missing)';
      const pass = Boolean(rootVersion) && actual === rootVersion;
      record(pass ? 'PASS' : 'FAIL', 'integrations/claude/claude-connector.json', expectedVersion, actual);
    } catch (err) {
      record('FAIL', 'integrations/claude/claude-connector.json', expectedVersion, `parse error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 5. integrations/chatgpt/plugin.json (if file and version field exist)
  const chatgptPluginPath = join(root, 'integrations', 'chatgpt', 'plugin.json');
  if (!existsSync(chatgptPluginPath)) {
    record('SKIP', 'integrations/chatgpt/plugin.json', expectedVersion, 'file not present');
  } else {
    try {
      const manifest = readJsonFile(chatgptPluginPath);
      if (typeof manifest.version === 'undefined') {
        record('SKIP', 'integrations/chatgpt/plugin.json', expectedVersion, 'no version field');
      } else {
        const actual = String(manifest.version);
        const pass = Boolean(rootVersion) && actual === rootVersion;
        record(pass ? 'PASS' : 'FAIL', 'integrations/chatgpt/plugin.json', expectedVersion, actual);
      }
    } catch (err) {
      record('FAIL', 'integrations/chatgpt/plugin.json', expectedVersion, `parse error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 6. CHANGELOG.md top version heading
  const changelogPath = join(root, 'CHANGELOG.md');
  if (!existsSync(changelogPath)) {
    record('FAIL', 'CHANGELOG.md (latest heading)', expectedVersion, 'file missing');
  } else {
    const content = readFileSync(changelogPath, 'utf8');
    const found = extractTopChangelogVersion(content);
    const pass = Boolean(rootVersion) && found.version === rootVersion;
    record(
      pass ? 'PASS' : 'FAIL',
      'CHANGELOG.md (latest heading)',
      expectedVersion,
      found.version ? `${found.version} (${found.heading})` : found.heading,
    );
  }

  // 7. dist/build-info.json (if present or --require-build-info)
  const buildInfoPath = join(root, 'dist', 'build-info.json');
  if (!existsSync(buildInfoPath)) {
    if (opts.requireBuildInfo) {
      record('FAIL', 'dist/build-info.json', expectedVersion, 'file missing (--require-build-info)');
    } else {
      record('SKIP', 'dist/build-info.json', expectedVersion, 'not built yet');
    }
  } else {
    try {
      const info = readJsonFile(buildInfoPath);
      const actual = typeof info.version === 'string' ? info.version : '(missing)';
      const pass = Boolean(rootVersion) && actual === rootVersion;
      const commitHint = typeof info.commit === 'string' && info.commit ? ` @ ${info.commit.slice(0, 7)}` : '';
      record(pass ? 'PASS' : 'FAIL', 'dist/build-info.json', expectedVersion, `${actual}${commitHint}`);
    } catch (err) {
      record('FAIL', 'dist/build-info.json', expectedVersion, `parse error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 8. --tag <vX.Y.Z>
  if (typeof opts.tag !== 'undefined') {
    const expectedTag = rootVersion ? `v${rootVersion}` : '(unresolved)';
    const pass = Boolean(rootVersion) && opts.tag === expectedTag;
    record(pass ? 'PASS' : 'FAIL', 'Git release tag (--tag)', expectedTag, opts.tag);
  }

  // 9. --stage <dir>
  if (typeof opts.stage !== 'undefined') {
    const stageDir = resolve(root, opts.stage);
    const versionFile = join(stageDir, 'VERSION.json');
    const rel = relative(root, versionFile).replaceAll('\\', '/');
    const displayPath = rel && !rel.startsWith('..') && !/^[A-Za-z]:\//.test(rel)
      ? rel
      : `${basename(stageDir)}/VERSION.json`;
    if (!existsSync(versionFile)) {
      record('FAIL', `Staged ${displayPath} (version)`, expectedVersion, 'file missing');
      record('FAIL', `Staged ${displayPath} (commit)`, 'HEAD', 'file missing');
    } else {
      try {
        const stageInfo = readJsonFile(versionFile);
        const actualVer = typeof stageInfo.version === 'string' ? stageInfo.version : '(missing)';
        const verPass = Boolean(rootVersion) && actualVer === rootVersion;
        record(verPass ? 'PASS' : 'FAIL', `Staged ${displayPath} (version)`, expectedVersion, actualVer);

        const head = getGitHead();
        const actualCommit = typeof stageInfo.commit === 'string' ? stageInfo.commit : '(missing)';
        if (!head) {
          record('FAIL', `Staged ${displayPath} (commit)`, 'HEAD', 'unable to resolve git HEAD');
        } else {
          const commitPass = commitMatches(actualCommit, head);
          record(
            commitPass ? 'PASS' : 'FAIL',
            `Staged ${displayPath} (commit)`,
            head.slice(0, 12),
            actualCommit.slice(0, 12),
          );
        }
      } catch (err) {
        record('FAIL', `Staged ${displayPath}`, expectedVersion, `parse error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // Print crisp summary table
  const colStatus = 6;
  const colCheck = Math.max(20, ...results.map((r) => r.check.length));
  const colExpected = Math.max(10, ...results.map((r) => r.expected.length));

  const pad = (text, width) => String(text).padEnd(width, ' ');
  console.log('NAS Agent Pro — Version Sync Verification');
  console.log(`Canonical version: ${expectedVersion} (package.json)`);
  console.log('');
  console.log(`${pad('STATUS', colStatus)}  ${pad('TARGET', colCheck)}  ${pad('EXPECTED', colExpected)}  ACTUAL / DETAIL`);
  console.log(`${'-'.repeat(colStatus)}  ${'-'.repeat(colCheck)}  ${'-'.repeat(colExpected)}  ${'-'.repeat(28)}`);
  for (const r of results) {
    console.log(`${pad(r.status, colStatus)}  ${pad(r.check, colCheck)}  ${pad(r.expected, colExpected)}  ${r.actual}`);
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  const skipped = results.filter((r) => r.status === 'SKIP').length;
  console.log('');
  console.log(`Summary: ${failed === 0 ? 'PASS' : 'FAIL'} (${passed} passed, ${failed} failed, ${skipped} skipped)`);

  process.exit(failed === 0 ? 0 : 1);
}

main();
