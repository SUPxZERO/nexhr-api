import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const MODULES_DIR = join(ROOT, 'src', 'modules');
const CORE_DIR = join(ROOT, 'src', 'core');

const LAYER_2_FORBIDDEN = [
  'PrismaService',
  'TenantPrismaService',
  '@prisma/client',
];

const LAYER_3_FORBIDDEN = [
  'PrismaService',
  'TenantPrismaService',
  'Prisma.TransactionClient',
  '@prisma/client',
  'data-access/prisma/',
  '/api/',
  'express',
  'fastify',
  'exceljs',
];

const CORE_RULE_ENGINE_FORBIDDEN = [
  'PrismaService',
  'TenantPrismaService',
  'Prisma.TransactionClient',
  '@prisma/client',
  'data-access/prisma/',
  '/api/',
  '/modules/',
  'express',
  'fastify',
  'exceljs',
];

const CORE_SHARED_FORBIDDEN = [
  'PrismaService',
  'TenantPrismaService',
  'Prisma.TransactionClient',
  '@prisma/client',
  'data-access/prisma/',
  '/api/',
  '/modules/',
  'express',
  'fastify',
];

const CORE_PRISMA_ADAPTER_FORBIDDEN = [
  '/api/',
  '/modules/',
  'express',
  'fastify',
];

const LAYER_RULES = {
  layer2: LAYER_2_FORBIDDEN,
  layer3: LAYER_3_FORBIDDEN,
  'core:rule-engine': CORE_RULE_ENGINE_FORBIDDEN,
  'core:shared': CORE_SHARED_FORBIDDEN,
  'core:prisma-adapter': CORE_PRISMA_ADAPTER_FORBIDDEN,
};

function walkTsFiles(dir) {
  const results = [];
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return results;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (full.endsWith('.ts') && !full.endsWith('.d.ts')) {
      results.push(full);
    }
  }
  return results;
}

function getLayer(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  if (/^src\/modules\/[^/]+\/api\//.test(normalized)) return 'layer2';
  if (/^src\/modules\/[^/]+\/services\//.test(normalized)) return 'layer3';
  if (/^src\/core\/rule-engine\//.test(normalized)) return 'core:rule-engine';
  if (
    /^src\/core\/prisma\//.test(normalized) ||
    /^src\/core\/knowledge-prep\/prisma-[^/]+\.ts$/.test(normalized)
  ) {
    return 'core:prisma-adapter';
  }
  if (/^src\/core\//.test(normalized)) return 'core:shared';
  return null;
}

function checkImportLines(filePath, forbidden, layer) {
  const content = readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);
  const violations = [];
  const isModuleSpec =
    !layer.startsWith('core:') &&
    (filePath.endsWith('.spec.ts') || filePath.endsWith('.test.ts'));

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

    // Check import/export/require/from statements and explicit forbidden type/token references
    const isImportLine =
      /^(import|export)\b/.test(trimmed) ||
      (!isModuleSpec && /\bfrom\s+['"`]/.test(trimmed)) ||
      trimmed.includes('require(') ||
      trimmed.includes('PrismaService') ||
      trimmed.includes('TenantPrismaService') ||
      trimmed.includes('Prisma.TransactionClient');

    if (!isImportLine) continue;

    for (const token of forbidden) {
      if (token === 'express' || token === 'fastify' || token === 'exceljs') {
        const pkgRe = new RegExp(`['"\`]${token}(?:['"\`/])`);
        if (pkgRe.test(line)) {
          violations.push({ line: i + 1, token, text: trimmed });
        }
      } else if (line.includes(token)) {
        violations.push({ line: i + 1, token, text: trimmed });
      }
    }
  }
  return violations;
}

const moduleFiles = walkTsFiles(MODULES_DIR);
const coreFiles = walkTsFiles(CORE_DIR);
const files = [...moduleFiles, ...coreFiles];
const allViolations = [];

for (const file of files) {
  const rel = relative(ROOT, file).replace(/\\/g, '/');
  const layer = getLayer(rel);
  if (!layer) continue;

  const forbidden = LAYER_RULES[layer];
  const hits = checkImportLines(file, forbidden, layer);
  for (const hit of hits) {
    allViolations.push({ file: rel, layer, ...hit });
  }
}

if (allViolations.length > 0) {
  console.error(
    `Layer boundary violations detected (${allViolations.length}):`,
  );
  for (const v of allViolations) {
    console.error(
      `  [${v.layer}] ${v.file}:${v.line} forbidden "${v.token}" -> ${v.text}`,
    );
  }
  process.exit(1);
}

console.log(
  `Layer boundary check passed (${moduleFiles.length} module files + ${coreFiles.length} core files = ${files.length} total scanned).`,
);
process.exit(0);
