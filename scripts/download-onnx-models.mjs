#!/usr/bin/env node
/**
 * NEXHR Offline ONNX Model Downloader
 *
 * Downloads pinned, quantized bilingual Khmer (`km`) + English (`en`) ONNX models
 * for 100% data-sovereign, zero-cloud-API local inference (`env.allowRemoteModels = false`).
 *
 * Default target: `Xenova/multilingual-e5-small` (384d, INT8 ~118 MB) -> `models/multilingual-e5-small`
 *
 * Usage:
 *   node scripts/download-onnx-models.mjs
 *   node scripts/download-onnx-models.mjs --dry-run
 *   node scripts/download-onnx-models.mjs --out /app/models/multilingual-e5-small
 *   node scripts/download-onnx-models.mjs --dtype=q8 --force
 *   node scripts/download-onnx-models.mjs --with-reranker
 */

import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const PINNED_E5_SMALL_REPO = 'Xenova/multilingual-e5-small';
export const PINNED_E5_SMALL_REVISION =
  '761b726dd34fb83930e26aab4e9ac3899aa1fa78';

export const PINNED_RERANKER_REPO = 'jinaai/jina-reranker-v2-base-multilingual';
export const PINNED_RERANKER_REVISION = 'main';

const E5_BASE_FILES = [
  { path: 'config.json', sha256: null },
  { path: 'quant_config.json', sha256: null },
  { path: 'special_tokens_map.json', sha256: null },
  { path: 'tokenizer_config.json', sha256: null },
  {
    path: 'tokenizer.json',
    sha256: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
  },
];

const E5_WEIGHT_VARIANTS = {
  int8: {
    path: 'onnx/model_int8.onnx',
    sha256: '4d24e2bc01a447951524466ef533e52944bf48509e6552810bcee1a2711cb02c',
  },
  q8: {
    path: 'onnx/model_quantized.onnx',
    sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
  },
  uint8: {
    path: 'onnx/model_uint8.onnx',
    sha256: 'ee13574a23e4384619a172d4c0c8c6b825528fde30258c56130d5e3efcc9c8f1',
  },
};

const RERANKER_FILES = [
  { path: 'config.json', sha256: null },
  { path: 'tokenizer.json', sha256: null },
  { path: 'tokenizer_config.json', sha256: null },
  { path: 'special_tokens_map.json', sha256: null },
  { path: 'onnx/model_quantized.onnx', sha256: null },
];

function parseCliArgs(argv) {
  const opts = {
    dryRun: false,
    force: false,
    withReranker: false,
    dtype: 'int8',
    outDir: resolve(process.cwd(), 'models', 'multilingual-e5-small'),
    rerankerOutDir: resolve(
      process.cwd(),
      'models',
      'jina-reranker-v2-base-multilingual',
    ),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--with-reranker') {
      opts.withReranker = true;
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outDir = resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--out=')) {
      opts.outDir = resolve(arg.slice('--out='.length));
    } else if (arg.startsWith('--dtype=')) {
      const val = arg.slice('--dtype='.length).trim().toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(E5_WEIGHT_VARIANTS, val)) {
        throw new Error(
          `Unsupported --dtype="${val}". Choose one of: ${Object.keys(E5_WEIGHT_VARIANTS).join(', ')}`,
        );
      }
      opts.dtype = val;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'NEXHR Offline ONNX Model Downloader',
          '',
          'Options:',
          '  --dry-run         Print manifest URLs & checksums without downloading',
          '  --out <dir>       Target directory (default: ./models/multilingual-e5-small)',
          '  --dtype=<type>    Weight variant: int8 (default), q8, uint8',
          '  --with-reranker   Also download optional jina-reranker-v2-base-multilingual ONNX',
          '  --force           Re-download even if existing files match checksum',
        ].join('\n'),
      );
      process.exit(0);
    }
  }
  return opts;
}

function buildHuggingFaceResolveUrl(repo, revision, filePath) {
  return `https://huggingface.co/${repo}/resolve/${revision}/${filePath}`;
}

async function computeFileSha256(filePath) {
  const hash = createHash('sha256');
  const { createReadStream } = await import('node:fs');
  await new Promise((resolvePromise, rejectPromise) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', resolvePromise);
    stream.on('error', rejectPromise);
  });
  return hash.digest('hex');
}

async function downloadWithVerification({
  url,
  destPath,
  expectedSha256,
  force,
}) {
  if (!force && existsSync(destPath)) {
    const info = await stat(destPath);
    if (info.size > 0) {
      if (!expectedSha256) {
        console.log(`  [skip] ${destPath} (${info.size} bytes already present)`);
        return;
      }
      const existingHash = await computeFileSha256(destPath);
      if (existingHash === expectedSha256) {
        console.log(`  [ok]   ${destPath} (SHA-256 verified)`);
        return;
      }
      console.log(`  [warn] ${destPath} checksum mismatch; re-downloading...`);
    }
  }

  await mkdir(dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part`;

  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'nexhr-offline-onnx-downloader/1.0' },
  });
  if (!response.ok || !response.body) {
    throw new Error(
      `Failed to download ${url}: HTTP ${response.status} ${response.statusText}`,
    );
  }

  const hash = createHash('sha256');
  const webReadable = response.body;
  const nodeReadable = Readable.fromWeb(webReadable);
  let downloadedBytes = 0;

  const hashPassThrough = new Transform({
    transform(chunk, _encoding, callback) {
      downloadedBytes += chunk.length;
      hash.update(chunk);
      callback(null, chunk);
    },
  });

  try {
    await pipeline(nodeReadable, hashPassThrough, createWriteStream(partPath));
    const actualSha256 = hash.digest('hex');
    if (expectedSha256 && actualSha256 !== expectedSha256) {
      throw new Error(
        `SHA-256 mismatch for ${url}: expected ${expectedSha256}, got ${actualSha256}`,
      );
    }
    await rename(partPath, destPath);
    console.log(
      `  [done] ${destPath} (${(downloadedBytes / (1024 * 1024)).toFixed(2)} MB${expectedSha256 ? ', SHA-256 verified' : ''})`,
    );
  } catch (err) {
    await rm(partPath, { force: true }).catch(() => {});
    throw err;
  }
}

async function run() {
  const opts = parseCliArgs(process.argv.slice(2));
  const weightSpec = E5_WEIGHT_VARIANTS[opts.dtype];

  const downloads = [
    ...E5_BASE_FILES,
    weightSpec,
  ].map((entry) => ({
    repo: PINNED_E5_SMALL_REPO,
    url: buildHuggingFaceResolveUrl(
      PINNED_E5_SMALL_REPO,
      PINNED_E5_SMALL_REVISION,
      entry.path,
    ),
    destPath: join(opts.outDir, entry.path),
    expectedSha256: entry.sha256,
  }));

  if (opts.withReranker) {
    for (const entry of RERANKER_FILES) {
      downloads.push({
        repo: PINNED_RERANKER_REPO,
        url: buildHuggingFaceResolveUrl(
          PINNED_RERANKER_REPO,
          PINNED_RERANKER_REVISION,
          entry.path,
        ),
        destPath: join(opts.rerankerOutDir, entry.path),
        expectedSha256: entry.sha256,
      });
    }
  }

  console.log(
    `NEXHR Offline ONNX Model Manifest (${opts.dryRun ? 'DRY RUN' : 'DOWNLOAD'})`,
  );
  console.log(`  Embedding Model: ${PINNED_E5_SMALL_REPO}@${PINNED_E5_SMALL_REVISION}`);
  console.log(`  Variant:         ${opts.dtype} (${weightSpec.path})`);
  console.log(`  Output Dir:      ${opts.outDir}`);
  if (opts.withReranker) {
    console.log(`  Reranker Dir:    ${opts.rerankerOutDir}`);
  }

  if (opts.dryRun) {
    for (const item of downloads) {
      console.log(
        `  [plan] ${item.url}\n         -> ${item.destPath}${item.expectedSha256 ? `\n         sha256=${item.expectedSha256}` : ''}`,
      );
    }
    return;
  }

  for (const item of downloads) {
    await downloadWithVerification({
      url: item.url,
      destPath: item.destPath,
      expectedSha256: item.expectedSha256,
      force: opts.force,
    });
  }

  console.log('\nAll offline ONNX model assets are ready.');
  console.log(
    `Set ONNX_MODEL_PATH="${opts.outDir}" and OMP_NUM_THREADS=1 to enable local ONNX_E5_SMALL_INT8 inference.`,
  );
}

run().catch((err) => {
  console.error(`[download-onnx-models] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
