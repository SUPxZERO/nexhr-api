#!/usr/bin/env node
/**
 * NEXHR Anti-Mess File Bloat Guard (Boy-Scout <= 600 Lines Gate).
 *
 * Usage:
 *   node scripts/check-file-bloat.mjs [--max-lines 600] [--paths dir1,dir2] [--json]
 *
 * Exit codes:
 *   0  all scanned `.ts` / `.tsx` files are <= max-lines
 *   1  one or more files exceed max-lines
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const DEFAULT_MAX_LINES = 600;
const DEFAULT_PATHS = [
  'src/core/registry',
  'src/modules/approvals',
  'src/common/decorators/action.decorator.ts',
  'src/common/constants/permissions.catalog.ts',
];
const IGNORE_DIRS = new Set([
  'node_modules',
  'dist',
  '.next',
  'coverage',
  'generated',
]);

let maxLines = DEFAULT_MAX_LINES;
let customPaths = null;
let jsonMode = false;

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--max-lines' && args[i + 1]) {
    maxLines = Number.parseInt(args[++i], 10);
  } else if (arg.startsWith('--max-lines=')) {
    maxLines = Number.parseInt(arg.slice('--max-lines='.length), 10);
  } else if (arg === '--paths' && args[i + 1]) {
    customPaths = args[++i]
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
  } else if (arg.startsWith('--paths=')) {
    customPaths = arg
      .slice('--paths='.length)
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
  } else if (arg === '--json') {
    jsonMode = true;
  } else if (arg === '--help' || arg === '-h') {
    console.log(
      'Usage: node scripts/check-file-bloat.mjs [--max-lines 600] [--paths a,b] [--json]',
    );
    process.exit(0);
  }
}

if (!Number.isFinite(maxLines) || maxLines < 50) {
  console.error(`Invalid --max-lines value: ${maxLines}`);
  process.exit(1);
}

function collectFiles(targetPath, results) {
  const abs = resolve(ROOT, targetPath);
  if (!existsSync(abs)) {
    if (customPaths !== null) {
      console.error(`Target path does not exist: ${targetPath}`);
      process.exit(1);
    }
    return;
  }
  const st = statSync(abs);
  if (st.isFile()) {
    if (/\.(ts|tsx)$/.test(abs) && !abs.endsWith('.d.ts')) {
      results.push(abs);
    }
    return;
  }
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const child = join(abs, entry.name);
    if (entry.isDirectory()) {
      collectFiles(child, results);
    } else if (
      entry.isFile() &&
      /\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts')
    ) {
      results.push(child);
    }
  }
}

const targetPaths = customPaths ?? DEFAULT_PATHS;
const files = [];
for (const p of targetPaths) {
  collectFiles(p, files);
}

const uniqueFiles = [...new Set(files)].sort((a, b) => a.localeCompare(b));
const report = uniqueFiles.map((absPath) => {
  const content = readFileSync(absPath, 'utf8');
  const lines = content.length === 0 ? 0 : content.split(/\r?\n/).length;
  const relPath = relative(ROOT, absPath).replace(/\\/g, '/');
  return { file: relPath, lines, ok: lines <= maxLines };
});

const violations = report.filter((entry) => !entry.ok);

if (jsonMode) {
  console.log(
    JSON.stringify(
      {
        maxLines,
        totalFiles: report.length,
        violations: violations.length,
        files: report,
      },
      null,
      2,
    ),
  );
  process.exit(violations.length > 0 ? 1 : 0);
}

for (const entry of report) {
  const status = entry.ok ? 'OK  ' : 'FAIL';
  console.log(
    `  [${status}] ${String(entry.lines).padStart(4, ' ')} lines  ${entry.file}`,
  );
}

if (violations.length > 0) {
  console.error(
    `\nFile bloat gate FAILED: ${violations.length} file(s) exceed ${maxLines} lines.`,
  );
  process.exit(1);
}

console.log(
  `\nFile bloat gate PASSED (${report.length} file(s) checked, all <= ${maxLines} lines).`,
);
process.exit(0);
