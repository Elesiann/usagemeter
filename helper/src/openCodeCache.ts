// Cache unchanged SQLite-only OpenCode stores. Legacy JSON stores are always
// read normally because their files can change independently of the database.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { readOpenCodeUsage, type OpenCodeCacheRow, type OpenCodeUsageReadResult } from './t3/usage/opencodeUsageReader.ts';
import type { UsageRecord } from './t3/usage/usageTranscripts.ts';

async function signature(root: string): Promise<string | null> {
  try {
    try {
      await stat(path.join(root, 'storage', 'message'));
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    }
    const names = (await readdir(root)).filter((name) => /^opencode(?:-[a-zA-Z0-9_-]+)?\.db$/.test(name)).sort();
    if (!names.length) return null;
    const parts: unknown[] = [];
    for (const name of names) {
      for (const suffix of ['', '-wal', '-journal']) {
        try {
          const s = await stat(path.join(root, name + suffix), { bigint: true });
          parts.push([name + suffix, String(s.dev), String(s.ino), String(s.size), String(s.mtimeNs), String(s.ctimeNs)]);
        } catch (error) {
          if (suffix === '' || (error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
          parts.push([name + suffix, null]);
        }
      }
    }
    return JSON.stringify(parts);
  } catch {
    return null;
  }
}

function validResult(value: unknown, root: string): value is OpenCodeUsageReadResult {
  if (!value || typeof value !== 'object') return false;
  const result = value as OpenCodeUsageReadResult;
  if (result.error !== false || result.missing !== false || typeof result.cacheAdvanceSafe !== 'boolean' || !Array.isArray(result.files)) return false;
  const validRecord = (record: UsageRecord) => {
    if (!record || record.provider !== 'opencode' || typeof record.model !== 'string' || typeof record.sessionId !== 'string' || !Number.isFinite(record.timestampMs) || record.speed !== 'standard') return false;
    if (record.dedupeKey !== null && typeof record.dedupeKey !== 'string') return false;
    if (record.reportedCostUsd !== null && !Number.isFinite(record.reportedCostUsd)) return false;
    return record.totals && ['uncachedInputTokens', 'cachedInputTokens', 'cacheCreationTokens', 'outputTokens', 'reasoningTokens'].every((key) => Number.isFinite((record.totals as unknown as Record<string, number>)[key]));
  };
  return result.files.every((file) => {
    if (!file || typeof file.path !== 'string' || path.dirname(file.path) !== root || !Array.isArray(file.records) || !Array.isArray(file.cacheRows)) return false;
    return file.records.every(validRecord) && file.cacheRows.every((row: OpenCodeCacheRow) => row && (row.created === null || Number.isFinite(row.created)) && validRecord(row.record));
  });
}

/** Replay pre-deduplication rows when a rolling window moves forward. */
function advance(result: OpenCodeUsageReadResult, sinceMs: number): OpenCodeUsageReadResult {
  const seen = new Set<string>();
  const files = result.files.map((file) => {
    const records: UsageRecord[] = [];
    for (const { record, created } of file.cacheRows!) {
      if ((created !== null && created < sinceMs) || record.timestampMs < sinceMs) continue;
      if (record.dedupeKey !== null) {
        if (seen.has(record.dedupeKey)) continue;
        seen.add(record.dedupeKey);
      }
      records.push(record);
    }
    return { path: file.path, records };
  });
  return { files, missing: false, error: false };
}

/** Reuse unchanged databases; reconstruct deduplication as the cutoff advances. */
export async function readOpenCodeCached(root: string, sinceMs: number, cacheDir: string): Promise<OpenCodeUsageReadResult> {
  const before = await signature(root);
  if (before === null) return readOpenCodeUsage(root, sinceMs);
  const file = path.join(cacheDir, `opencode-${createHash('sha256').update(root).digest('hex')}.json`);
  try {
    const cache = JSON.parse(await readFile(file, 'utf8'));
    if (cache.version === 2 && Number.isFinite(cache.sinceMs) && cache.sinceMs <= sinceMs && cache.signature === before && validResult(cache.result, root) && await signature(root) === before) {
      if (cache.sinceMs === sinceMs) return cache.result;
      if (cache.result.cacheAdvanceSafe) return advance(cache.result, sinceMs);
    }
  } catch {
    // A missing or malformed cache is a normal cold read.
  }
  const result = await readOpenCodeUsage(root, sinceMs, true);
  if (!result.error && !result.missing && await signature(root) === before) {
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(temp, JSON.stringify({ version: 2, sinceMs, signature: before, result }), { mode: 0o600 });
      await rename(temp, file);
    } catch {
      await unlink(temp).catch(() => {});
    }
  }
  return result;
}
