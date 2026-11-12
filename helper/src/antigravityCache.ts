// Cache unmerged candidates per database. The reader still reconciles aliases
// across every file on each scan, including when only one database changes.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import type { UsageCandidate } from './t3/usage/antigravityUsageReader.ts';

async function signature(file: string, fallbackMs: number): Promise<string | null> {
  try {
    if ((await stat(file)).mtimeMs !== fallbackMs) return null;
    const parts: unknown[] = [];
    for (const suffix of ['', '-wal', '-journal']) {
      try {
        const s = await stat(file + suffix, { bigint: true });
        parts.push([suffix, String(s.dev), String(s.ino), String(s.size), String(s.mtimeNs), String(s.ctimeNs)]);
      } catch (error) {
        if (suffix === '' || (error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
        parts.push([suffix, null]);
      }
    }
    return JSON.stringify(parts);
  } catch {
    return null;
  }
}

function validCandidates(value: unknown): value is UsageCandidate[] {
  if (!Array.isArray(value)) return false;
  return value.every((candidate: UsageCandidate) => {
    if (!candidate || !Array.isArray(candidate.keys) || !candidate.keys.every((key) => typeof key === 'string') || ![0, 1, 2].includes(candidate.timestampQuality)) return false;
    const record = candidate.record;
    if (!record || record.provider !== 'antigravity' || typeof record.model !== 'string' || typeof record.sessionId !== 'string' || !Number.isFinite(record.timestampMs) || record.speed !== 'standard') return false;
    if (record.dedupeKey !== null && typeof record.dedupeKey !== 'string') return false;
    if (record.reportedCostUsd !== null && !Number.isFinite(record.reportedCostUsd)) return false;
    return record.totals && ['uncachedInputTokens', 'cachedInputTokens', 'cacheCreationTokens', 'outputTokens', 'reasoningTokens'].every((key) => Number.isFinite((record.totals as unknown as Record<string, number>)[key]));
  });
}

export async function readCachedAntigravityFile(
  file: string,
  fallbackMs: number,
  cacheDir: string,
  read: (file: string, fallbackMs: number) => Promise<UsageCandidate[]>,
): Promise<UsageCandidate[]> {
  const before = await signature(file, fallbackMs);
  if (before === null) return read(file, fallbackMs);
  const cacheFile = path.join(cacheDir, `antigravity-${createHash('sha256').update(file).digest('hex')}.json`);
  try {
    const cache = JSON.parse(await readFile(cacheFile, 'utf8'));
    if (cache.version === 1 && cache.fallbackMs === fallbackMs && cache.signature === before && validCandidates(cache.candidates) && await signature(file, fallbackMs) === before) return cache.candidates;
  } catch {
    // A missing or malformed cache requires a fresh read.
  }
  const candidates = await read(file, fallbackMs);
  if (await signature(file, fallbackMs) === before) {
    const temp = cacheFile + '.' + randomUUID() + '.tmp';
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(temp, JSON.stringify({ version: 1, fallbackMs, signature: before, candidates }), { mode: 0o600 });
      await rename(temp, cacheFile);
    } catch {
      await unlink(temp).catch(() => {});
    }
  }
  return candidates;
}
