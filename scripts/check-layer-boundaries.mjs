import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const MODULES_DIR = join(ROOT, 'src', 'modules');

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
  return null;
}

function checkImportLines(filePath, forbidden) {
  const content = readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);
  const violations = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

    // Check import/export/require statements and explicit forbidden type/token references
    const isImportLine =
      /^(import|export)\b/.test(trimmed) ||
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

const files = walkTsFiles(MODULES_DIR);
const allViolations = [];

for (const file of files) {
  const rel = relative(ROOT, file).replace(/\\/g, '/');
  const layer = getLayer(rel);
  if (!layer) continue;

  const forbidden = layer === 'layer2' ? LAYER_2_FORBIDDEN : LAYER_3_FORBIDDEN;
  const hits = checkImportLines(file, forbidden);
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

console.log(`Layer boundary check passed (${files.length} module files scanned).`);
process.exit(0);
