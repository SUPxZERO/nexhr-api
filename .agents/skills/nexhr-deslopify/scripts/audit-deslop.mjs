#!/usr/bin/env node
/**
 * NEXHR Deslopify — Zero-dependency deterministic audit script (Node >=22 ESM).
 *
 * Usage:
 *   node audit-deslop.mjs [--root <dir>] [--json] [--strict]
 *
 * Exit codes:
 *   0  default baseline mode (always 0 if execution succeeds)
 *   1  --strict mode when any P0 violation is detected
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

// ---------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
let rootDir = process.cwd();
let outputJson = false;
let strictMode = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--root' && args[i + 1]) {
    rootDir = path.resolve(args[++i]);
  } else if (arg.startsWith('--root=')) {
    rootDir = path.resolve(arg.slice('--root='.length));
  } else if (arg === '--json') {
    outputJson = true;
  } else if (arg === '--strict') {
    strictMode = true;
  } else if (arg === '--help' || arg === '-h') {
    console.log('Usage: node audit-deslop.mjs [--root <dir>] [--json] [--strict]');
    process.exit(0);
  }
}

const webSrcDir = path.join(rootDir, 'nexhr-web', 'src');
const apiSrcDir = path.join(rootDir, 'nexhr-api', 'src');
const apiModulesDir = path.join(apiSrcDir, 'modules');
const generatedApiDir = path.join(webSrcDir, 'lib', 'api', 'generated');

// ---------------------------------------------------------------------------
// File system helpers
// ---------------------------------------------------------------------------
const IGNORE_DIRS = new Set(['node_modules', '.next', 'dist', 'build', '.git', 'coverage']);

function walkFiles(dir, predicate = () => true, results = []) {
  if (!fs.existsSync(dir)) return results;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, results);
    } else if (entry.isFile() && predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

function toPosixRel(filePath) {
  return path.relative(rootDir, filePath).replaceAll(path.sep, '/');
}

function readLines(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  } catch {
    return [];
  }
}

function hasIgnoreComment(lines, lineIdx) {
  if (lineIdx > 0 && /deslop-ignore-next-line:\s*\S+/.test(lines[lineIdx - 1])) {
    return true;
  }
  if (/deslop-ignore-next-line:\s*\S+/.test(lines[lineIdx] || '')) {
    return true;
  }
  return false;
}

function isSourceFile(f) {
  return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(f);
}

function isTestFile(f) {
  return /\.(spec|test)\.(ts|tsx|js|jsx)$/.test(f) || f.includes(`${path.sep}__tests__${path.sep}`);
}

const findings = [];
function addFinding({ check, severity, file, line, rule, message, snippet }) {
  findings.push({
    check,
    severity, // 'P0' | 'P1' | 'P2'
    file: file ? toPosixRel(file) : '',
    line: line ?? 0,
    rule,
    message,
    snippet: (snippet || '').trim().slice(0, 140),
  });
}

// ---------------------------------------------------------------------------
// Pre-collect files
// ---------------------------------------------------------------------------
const webSourceFiles = walkFiles(webSrcDir, (f) => isSourceFile(f) && !f.includes(`${path.sep}lib${path.sep}api${path.sep}generated${path.sep}`));
const webUiConsumerFiles = walkFiles(
  webSrcDir,
  (f) =>
    isSourceFile(f) &&
    (f.includes(`${path.sep}components${path.sep}`) || f.includes(`${path.sep}app${path.sep}`)) &&
    !isTestFile(f),
);
const apiSourceFiles = walkFiles(apiSrcDir, (f) => isSourceFile(f) && !isTestFile(f));
const apiControllerFiles = walkFiles(apiModulesDir, (f) => f.endsWith('.controller.ts'));
const orvalFiles = walkFiles(
  generatedApiDir,
  (f) => f.endsWith('.ts') && !f.includes(`${path.sep}model${path.sep}`),
);

// ---------------------------------------------------------------------------
// Check 1: Raw color leakage in nexhr-web/src
// Allowlist: globals.css, print-pages.ts, map/geofences.ts, src/lib/map/pmtiles-config.ts (MapLibre style JSON), src/lib/contrast.ts (WCAG 2.1 luminance anchors)
// Also allows viewport themeColor metadata lines (including multi-line arrays) in src/app/layout.tsx.
// ---------------------------------------------------------------------------
const COLOR_ALLOWLIST = /(globals\.css|print-pages\.ts|map\/geofences\.ts|src\/lib\/map\/pmtiles-config\.ts|src\/lib\/contrast\.ts)$/;
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/g;
const FUNC_COLOR_RE = /\b(?:rgb|rgba|hsl|hsla)\s*\(/g;
const TW_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke|outline|shadow|accent|divide|placeholder)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|100|200|300|400|500|600|700|800|900|950)(?:\/\d{1,3})?\b/g;

for (const file of walkFiles(webSrcDir, (f) => /\.(ts|tsx|css|js|jsx)$/.test(f) && !isTestFile(f))) {
  const rel = toPosixRel(file);
  if (COLOR_ALLOWLIST.test(rel)) continue;
  if (rel.includes('/lib/api/generated/')) continue;

  const isRootLayout = /\/src\/app\/layout\.tsx$/.test(rel);
  let inLayoutThemeColorArray = false;
  const lines = readLines(file);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
    if (isRootLayout) {
      if (inLayoutThemeColorArray) {
        if (/\]/.test(line)) inLayoutThemeColorArray = false;
        return;
      }
      if (/\bthemeColor\s*:/.test(line)) {
        if (/\[/.test(line) && !/\]/.test(line)) inLayoutThemeColorArray = true;
        return;
      }
    }
    if (hasIgnoreComment(lines, idx)) return;

    // Ignore URL hashes like href="#section" or HTML entity/comment patterns by requiring color-like context
    const hexMatches = line.match(HEX_COLOR_RE);
    if (hexMatches) {
      // Filter obvious non-color hex like '#section' or TS private fields (doesn't match hex anyway)
      const likelyColors = hexMatches.filter((m) => [4, 5, 7, 9].includes(m.length));
      // Avoid flagging anchor href="#dead" / "#feed" false positives if preceded by href=
      const filtered = likelyColors.filter((m) => {
        const re = new RegExp(`href=["'\`]${m}`);
        return !re.test(line);
      });
      if (filtered.length > 0) {
        addFinding({
          check: 'check1_raw_color',
          severity: 'P1',
          file,
          line: idx + 1,
          rule: 'raw-hex-color',
          message: `Raw hex color (${filtered.join(', ')}) outside token allowlist`,
          snippet: line,
        });
      }
    }

    if (FUNC_COLOR_RE.test(line)) {
      FUNC_COLOR_RE.lastIndex = 0;
      addFinding({
        check: 'check1_raw_color',
        severity: 'P1',
        file,
        line: idx + 1,
        rule: 'raw-rgb-hsl-color',
        message: 'Raw rgb()/hsl() color function outside token allowlist',
        snippet: line,
      });
    }

    const twMatches = line.match(TW_PALETTE_RE);
    if (twMatches) {
      addFinding({
        check: 'check1_raw_color',
        severity: 'P1',
        file,
        line: idx + 1,
        rule: 'arbitrary-tailwind-palette',
        message: `Raw Tailwind palette class (${twMatches.slice(0, 3).join(', ')}) instead of semantic DESIGN.md token`,
        snippet: line,
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Check 2: Unstyled primitive bypass (<table, <select, <input, <textarea)
// Outside src/components/ui/ and src/components/workspace/
// ---------------------------------------------------------------------------
const RAW_PRIMITIVE_RE = /<(table|select|input|textarea)\b/g;

for (const file of webUiConsumerFiles) {
  const rel = toPosixRel(file);
  if (rel.includes('/src/components/ui/') || rel.includes('/src/components/workspace/')) continue;
  if (!/\.(tsx|jsx)$/.test(file)) continue;

  const lines = readLines(file);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('{/*') || trimmed.startsWith('*')) return;
    if (hasIgnoreComment(lines, idx)) return;

    let match;
    RAW_PRIMITIVE_RE.lastIndex = 0;
    while ((match = RAW_PRIMITIVE_RE.exec(line)) !== null) {
      const tag = match[1];
      addFinding({
        check: 'check2_primitive_bypass',
        severity: 'P1',
        file,
        line: idx + 1,
        rule: `raw-${tag}-element`,
        message: `Raw <${tag}> bypasses components/ui/ or components/workspace/ wrapper`,
        snippet: line,
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Check 3: Client-side data filtering / sorting in workspaces/panels/tabs
// Respects: // deslop-ignore-next-line: <reason>
// ---------------------------------------------------------------------------
const CLIENT_FILTER_RE = /\.(filter|sort)\s*\(|\.toLowerCase\s*\(\s*\)\s*\.includes\s*\(/g;
const WORKSPACE_FILE_RE = /(workspace|panel|tab|table|drawer|overview|list)/i;

for (const file of webUiConsumerFiles) {
  const rel = toPosixRel(file);
  if (rel.includes('/src/components/ui/')) continue;
  if (!WORKSPACE_FILE_RE.test(path.basename(file))) continue;

  const lines = readLines(file);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('{/*')) return;
    if (hasIgnoreComment(lines, idx)) return;

    const matches = line.match(CLIENT_FILTER_RE);
    if (matches) {
      addFinding({
        check: 'check3_client_filtering',
        severity: 'P1',
        file,
        line: idx + 1,
        rule: 'client-side-filter-sort',
        message: `Client-side data op (${matches[0].trim()}) — move to backend ListQueryDto or justify with // deslop-ignore-next-line: <reason>`,
        snippet: line,
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Check 4: Backend-to-Frontend Exposure Parity
// Parse @Controller + HTTP method decorators vs Orval hooks vs UI imports/usages
// ---------------------------------------------------------------------------
const apiRoutes = [];
for (const file of apiControllerFiles) {
  const lines = readLines(file);
  let controllerPrefix = '';
  let lastHttp = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ctrlMatch = line.match(/@Controller\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/);
    if (ctrlMatch) {
      controllerPrefix = (ctrlMatch[1] || '').replace(/^\/+|\/+$/g, '');
      continue;
    }

    const httpMatch = line.match(/@(Get|Post|Put|Patch|Delete)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/);
    if (httpMatch) {
      const subPath = (httpMatch[2] || '').replace(/^\/+|\/+$/g, '');
      const fullPath = '/' + [controllerPrefix, subPath].filter(Boolean).join('/');
      lastHttp = {
        method: httpMatch[1].toUpperCase(),
        path: fullPath,
        file: toPosixRel(file),
        line: i + 1,
        handler: '',
      };
      apiRoutes.push(lastHttp);
      continue;
    }

    if (lastHttp && !lastHttp.handler) {
      const methodMatch = line.match(/^\s*(?:async\s+)?([a-zA-Z0-9_]+)\s*\(/);
      if (methodMatch && !['if', 'for', 'while', 'switch', 'catch'].includes(methodMatch[1])) {
        lastHttp.handler = methodMatch[1];
        lastHttp = null;
      }
    }
  }
}

// Collect all Orval hooks (use*) and raw fetcher functions (*Controller*)
const orvalHooks = new Map(); // hookName -> { file, rawName }
for (const file of orvalFiles) {
  const content = fs.readFileSync(file, 'utf8');
  const hookRegex = /^export (?:function|const) (use[A-Z][A-Za-z0-9_]*)\b/gm;
  let m;
  while ((m = hookRegex.exec(content)) !== null) {
    const hookName = m[1];
    if (!orvalHooks.has(hookName)) {
      const rawName = hookName.replace(/^use/, '');
      const camelRaw = rawName.charAt(0).toLowerCase() + rawName.slice(1);
      orvalHooks.set(hookName, {
        file: toPosixRel(file),
        rawName: camelRaw,
      });
    }
  }
}

// Build combined text of all web non-generated source files for fast identifier lookup
const allWebNonGenText = webSourceFiles
  .map((f) => {
    try {
      return fs.readFileSync(f, 'utf8');
    } catch {
      return '';
    }
  })
  .join('\n');

// Transport-only hooks invoked internally by src/lib/api/mutator.ts rather than UI components.
const TRANSPORT_ONLY_HOOK_ALLOWLIST = new Set([
  'authControllerRefresh',
  'useAuthControllerRefresh',
  'authIamControllerRefresh',
  'useAuthIamControllerRefresh',
]);

const exposedHooks = [];
const unexposedHooks = [];

for (const [hookName, meta] of orvalHooks.entries()) {
  if (TRANSPORT_ONLY_HOOK_ALLOWLIST.has(hookName) || TRANSPORT_ONLY_HOOK_ALLOWLIST.has(meta.rawName)) {
    exposedHooks.push(hookName);
    continue;
  }
  const hookUsed = new RegExp(`\\b${hookName}\\b`).test(allWebNonGenText);
  const rawUsed = new RegExp(`\\b${meta.rawName}\\b`).test(allWebNonGenText);
  if (hookUsed || rawUsed) {
    exposedHooks.push(hookName);
  } else {
    unexposedHooks.push({ hookName, file: meta.file });
    // Skip health check from noisy P1
    const isHealth = /HealthController/i.test(hookName);
    addFinding({
      check: 'check4_api_exposure',
      severity: isHealth ? 'P2' : 'P1',
      file: path.join(rootDir, meta.file),
      line: 1,
      rule: 'unexposed-orval-hook',
      message: `Orval hook ${hookName} (and ${meta.rawName}) has no consumer in nexhr-web/src`,
      snippet: hookName,
    });
  }
}

// ---------------------------------------------------------------------------
// Check 5: Hardcoded policy / magic constant smells
// ---------------------------------------------------------------------------
const BAD_NIGHT_WINDOW_RE = /22:00\s*[-–—]\s*06:00|night.*06:00/i;
const HARDCODED_FX_RE = /\b(4050|4100)\b/;
const ANY_CAST_RE = /\bas\s+any\b|:\s*any\b/;
const CONSOLE_LOG_RE = /\bconsole\.log\s*\(/;
const TODO_FIXME_RE = /\b(TODO|FIXME)\b/;

for (const file of [...apiSourceFiles, ...webSourceFiles]) {
  const lines = readLines(file);
  lines.forEach((line, idx) => {
    if (hasIgnoreComment(lines, idx)) return;
    const trimmed = line.trim();

    if (BAD_NIGHT_WINDOW_RE.test(line)) {
      addFinding({
        check: 'check5_magic_constants',
        severity: 'P0',
        file,
        line: idx + 1,
        rule: 'forbidden-night-window',
        message: 'Forbidden 22:00-06:00 night window detected; Cambodian statutory window is 22:00-05:00',
        snippet: line,
      });
    }

    if (!trimmed.startsWith('//') && !trimmed.startsWith('*') && HARDCODED_FX_RE.test(line) && /(fx|rate|exchange|khr|usd|fallback)/i.test(line)) {
      addFinding({
        check: 'check5_magic_constants',
        severity: 'P0',
        file,
        line: idx + 1,
        rule: 'hardcoded-fx-fallback',
        message: 'Hardcoded FX fallback rate (4050/4100) detected; read rate from tenant/statutory metadata',
        snippet: line,
      });
    }

    if (!trimmed.startsWith('//') && !trimmed.startsWith('*') && ANY_CAST_RE.test(line)) {
      addFinding({
        check: 'check5_magic_constants',
        severity: 'P1',
        file,
        line: idx + 1,
        rule: 'any-cast',
        message: 'Unsafe `as any` or `: any` cast weakens TypeScript contract safety',
        snippet: line,
      });
    }

    if (!trimmed.startsWith('//') && !trimmed.startsWith('*') && CONSOLE_LOG_RE.test(line)) {
      addFinding({
        check: 'check5_magic_constants',
        severity: 'P2',
        file,
        line: idx + 1,
        rule: 'console-log',
        message: 'console.log left in non-test source code',
        snippet: line,
      });
    }

    if (TODO_FIXME_RE.test(line)) {
      addFinding({
        check: 'check5_magic_constants',
        severity: 'P2',
        file,
        line: idx + 1,
        rule: 'todo-fixme-stub',
        message: 'Unresolved TODO/FIXME stub',
        snippet: line,
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Check 6: AI UI & Prose Slop Tells
// ---------------------------------------------------------------------------
const UI_SDK_IMPORT_RE = /['"]@ui-sdk\//;
const ANIMATE_PULSE_RE = /\banimate-pulse\b/;
const BORDER_L4_RE = /\bborder-l-4\b/;
const CMD_K_DECORATIVE_RE = /(⌘K|Cmd\+K|Ctrl\+K)/;

for (const file of webSourceFiles) {
  const lines = readLines(file);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
    if (hasIgnoreComment(lines, idx)) return;

    if (UI_SDK_IMPORT_RE.test(line)) {
      addFinding({
        check: 'check6_ai_ui_slop',
        severity: 'P0',
        file,
        line: idx + 1,
        rule: 'forbidden-ui-sdk-import',
        message: 'Forbidden @ui-sdk/ import detected',
        snippet: line,
      });
    }

    if (ANIMATE_PULSE_RE.test(line) && !/skeleton|loading|placeholder/i.test(file + ' ' + line)) {
      addFinding({
        check: 'check6_ai_ui_slop',
        severity: 'P1',
        file,
        line: idx + 1,
        rule: 'non-skeleton-animate-pulse',
        message: 'animate-pulse on non-skeleton element (Tier-1 AI slop tell)',
        snippet: line,
      });
    }

    if (BORDER_L4_RE.test(line)) {
      addFinding({
        check: 'check6_ai_ui_slop',
        severity: 'P1',
        file,
        line: idx + 1,
        rule: 'single-side-accent-stripe',
        message: 'border-l-4 single-side accent stripe (Tier-1 AI slop tell)',
        snippet: line,
      });
    }

    if (CMD_K_DECORATIVE_RE.test(line) && !/(onClick|onKeyDown|keydown|command|omnibox)/i.test(line)) {
      addFinding({
        check: 'check6_ai_ui_slop',
        severity: 'P2',
        file,
        line: idx + 1,
        rule: 'potential-decorative-cmdk',
        message: 'Verify Cmd+K/Ctrl+K pill is wired to a real Omnibox handler (Tier-1 check)',
        snippet: line,
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Summary aggregation
// ---------------------------------------------------------------------------
const bySeverity = { P0: 0, P1: 0, P2: 0 };
const byCheck = {
  check1_raw_color: 0,
  check2_primitive_bypass: 0,
  check3_client_filtering: 0,
  check4_api_exposure: 0,
  check5_magic_constants: 0,
  check6_ai_ui_slop: 0,
};

for (const f of findings) {
  bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
  byCheck[f.check] = (byCheck[f.check] || 0) + 1;
}

const report = {
  meta: {
    tool: 'nexhr-deslopify/audit-deslop.mjs',
    root: rootDir,
    strict: strictMode,
    timestamp: new Date().toISOString(),
  },
  summary: {
    totalFindings: findings.length,
    bySeverity,
    byCheck,
    apiParity: {
      controllersScanned: apiControllerFiles.length,
      routesParsed: apiRoutes.length,
      orvalHooksTotal: orvalHooks.size,
      orvalHooksExposed: exposedHooks.length,
      orvalHooksUnexposed: unexposedHooks.length,
      exposurePercent:
        orvalHooks.size > 0 ? Number(((exposedHooks.length / orvalHooks.size) * 100).toFixed(1)) : 0,
    },
    gateStatus: bySeverity.P0 > 0 ? 'FAIL_P0' : bySeverity.P1 >= 3 ? 'FAIL_P1_THRESHOLD' : 'PASS',
  },
  unexposedHooks,
  findings,
};

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------
if (outputJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const s = report.summary;
  console.log('NEXHR Deslopify Audit Report');
  console.log('============================');
  console.log(`Root: ${rootDir}`);
  console.log(`Gate: ${s.gateStatus}  (P0: ${s.bySeverity.P0} | P1: ${s.bySeverity.P1} | P2: ${s.bySeverity.P2} | Total: ${s.totalFindings})`);
  console.log(
    `API Exposure: ${s.apiParity.orvalHooksExposed}/${s.apiParity.orvalHooksTotal} Orval hooks used (${s.apiParity.exposurePercent}%) across ${s.apiParity.controllersScanned} controllers / ${s.apiParity.routesParsed} routes`,
  );
  console.log('');
  console.log('Findings by check:');
  for (const [check, count] of Object.entries(s.byCheck)) {
    console.log(`  - ${check.padEnd(26)} ${count}`);
  }
  console.log('');
  const topFindings = findings.slice(0, 15);
  if (topFindings.length > 0) {
    console.log(`Sample findings (showing ${topFindings.length} of ${findings.length}; pass --json for full list):`);
    for (const f of topFindings) {
      console.log(`  [${f.severity}] ${f.file}:${f.line} (${f.rule}) — ${f.message}`);
    }
  } else {
    console.log('No findings detected.');
  }
}

if (strictMode && bySeverity.P0 > 0) {
  process.exit(1);
}
process.exit(0);
