/**
 * NEXHR Idempotent Day-1 Seed Entrypoint (Decisions D7, D8, D9)
 * Run via: pnpm exec tsx prisma/seed.ts  OR  pnpm prisma db seed
 * Always executes over DIRECT_URL (migration/seed role).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { seedJlV1 } from './seed-jl-v1';

function loadDotEnvIfNeeded(): void {
  const envPath = resolve(__dirname, '../.env');
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadDotEnvIfNeeded();

const prisma = new PrismaClient({
  datasources: {
    db: {
      url: process.env.DIRECT_URL || process.env.DATABASE_URL,
    },
  },
  transactionOptions: {
    maxWait: 15_000,
    timeout: 60_000,
  },
});

async function main(): Promise<void> {
  await seedJlV1(prisma);
  console.log('[seed] JL-SEED-V1 seed completed successfully.');
}

main()
  .catch((err) => {
    console.error('[seed] Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
