import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { scan } from '../src/scan.ts'
import { readOpenCodeCached } from '../src/openCodeCache.ts'
import { readOpenCodeUsage } from '../src/t3/usage/opencodeUsageReader.ts'

test('reuses unchanged OpenCode databases and invalidates the cache when usage changes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'usagemeter-open-cache-'))
  try {
    const root = join(home, 'opencode')
    const cacheDir = join(home, 'cache')
    await mkdir(root)
    const db = new DatabaseSync(join(root, 'opencode.db'))
    db.exec('PRAGMA journal_mode=WAL')
    db.exec('CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)')
    const insert = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
    const now = Date.now()
    const msg = (input) => JSON.stringify({ role: 'assistant', modelID: 'test-model', tokens: { input, output: 1 } })
    insert.run('one', 'session', now, msg(10))
    const options = { nowMs: now, timeZone: 'UTC', rates: new Map(), cacheDir, env: { HOME: home, OPENCODE_DATA_DIR: root } }
    const first = await scan(options)
    assert.equal(first.ranges['90d'].total.tokens, 11)
    const names = await readdir(cacheDir).catch(() => [])
    assert.ok(names.some((name) => name.startsWith('opencode-')), 'expected an OpenCode cache')
    const cacheFile = join(cacheDir, names.find((name) => name.startsWith('opencode-')))
    const before = await stat(cacheFile, { bigint: true })
    const second = await scan(options)
    assert.equal(second.ranges['90d'].total.tokens, 11)
    assert.equal((await stat(cacheFile, { bigint: true })).mtimeNs, before.mtimeNs)
    insert.run('two', 'session', now, msg(20))
    const third = await scan(options)
    assert.equal(third.ranges['90d'].total.tokens, 32)
    await writeFile(cacheFile, '{broken')
    assert.equal((await scan(options)).ranges['90d'].total.tokens, 32)
    await mkdir(join(root, 'storage', 'message'), { recursive: true })
    await writeFile(join(root, 'storage', 'message', 'legacy.json'), JSON.stringify({ role: 'assistant', modelID: 'test-model', time: { created: now }, tokens: { input: 4, output: 1 } }))
    assert.equal((await scan(options)).ranges['90d'].total.tokens, 37)
    db.close()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('a wider time window does not reuse a narrower OpenCode snapshot', async () => {
  const home = await mkdtemp(join(tmpdir(), 'usagemeter-open-cutoff-'))
  try {
    const root = join(home, 'opencode')
    await mkdir(root)
    const db = new DatabaseSync(join(root, 'opencode.db'))
    db.exec('CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)')
    const insert = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
    const msg = JSON.stringify({ role: 'assistant', modelID: 'model', tokens: { input: 1 } })
    insert.run('old', 's', 1000, msg)
    insert.run('new', 's', 2000, msg)
    const count = (result) => result.files.flatMap((file) => file.records).length
    assert.equal(count(await readOpenCodeCached(root, 1500, join(home, 'cache'))), 1)
    assert.equal(count(await readOpenCodeCached(root, 500, join(home, 'cache'))), 2)
    db.close()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('a later cutoff reuses cached rows and selects the surviving duplicate', async () => {
  const home = await mkdtemp(join(tmpdir(), 'usagemeter-open-advance-'))
  try {
    const root = join(home, 'opencode'), cacheDir = join(home, 'cache')
    await mkdir(root)
    const db1 = new DatabaseSync(join(root, 'opencode.db'))
    const db2 = new DatabaseSync(join(root, 'opencode-copy.db'))
    for (const db of [db1, db2]) db.exec('CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)')
    const msg = (input) => JSON.stringify({ role: 'assistant', modelID: 'model', tokens: { input } })
    db1.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('same', 's', 1000, msg(1))
    db1.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('mismatched', 's', 1000, JSON.stringify({role:'assistant', modelID:'model', time:{created:2000}, tokens:{input:5}}))
    db2.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('same', 's', 2000, msg(2))
    const first = await readOpenCodeCached(root, 500, cacheDir)
    assert.deepEqual(first.files.flatMap(f => f.records).map(r => r.totals.uncachedInputTokens), [1, 5])
    const cacheFile = join(cacheDir, (await readdir(cacheDir)).find(n => n.startsWith('opencode-')))
    const stamp = (await stat(cacheFile, { bigint: true })).mtimeNs
    const later = await readOpenCodeCached(root, 1500, cacheDir)
    assert.deepEqual(later.files.flatMap(f => f.records).map(r => r.totals.uncachedInputTokens), [2])
    assert.equal((await stat(cacheFile, { bigint: true })).mtimeNs, stamp, 'advancing cutoff does not reread the databases')
    db1.close(); db2.close()
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('cached OpenCode matches the direct reader across dates, tables and database changes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'usagemeter-open-differential-'))
  try {
    const root = join(home, 'opencode'), cacheDir = join(home, 'cache')
    await mkdir(root)
    const dbs = ['opencode.db', 'opencode-copy.db'].map(name => new DatabaseSync(join(root, name)))
    for (const [source, db] of dbs.entries()) {
      db.exec('PRAGMA journal_mode=WAL; CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT); CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, data TEXT)')
      for (const table of ['message', 'session_message']) {
        const insert = db.prepare(table === 'message' ? 'INSERT INTO message VALUES (?, ?, ?, ?)' : 'INSERT INTO session_message VALUES (?, ?, ?, ?, ?)')
        for (let i = 0; i < 60; i++) {
          const created = 1000 + i * 23 + source * 7
          const data = JSON.stringify({role: i % 17 ? 'assistant' : 'user', modelID:'model', time:{created:created + (i%3===0 ? 37 : 0)}, tokens:{input:i%9, output:i%4, cache:{read:i%5}}})
          const args = [`id-${i}`, `session-${i%4}`, created, data]
          insert.run(...(table === 'message' ? args : [args[0], args[1], i%11 ? 'assistant' : 'user', args[2], args[3]]))
        }
      }
    }
    const comparable = result => result.files.map(({path, records}) => ({path, records}))
    for (const cutoff of [500, 1200, 1700, 900, 2000, 1300]) {
      assert.deepEqual(comparable(await readOpenCodeCached(root, cutoff, cacheDir)), comparable(await readOpenCodeUsage(root, cutoff)), `cutoff ${cutoff}`)
    }
    dbs[1].prepare('DELETE FROM message WHERE id = ?').run('id-20')
    dbs[0].prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('new-id', 'new-session', 2200, JSON.stringify({modelID:'model', tokens:{input:99}}))
    assert.deepEqual(comparable(await readOpenCodeCached(root, 1500, cacheDir)), comparable(await readOpenCodeUsage(root, 1500)))
    const concurrentCache = join(home, 'concurrent-cache')
    const cutoffs = [500, 1300, 1900, 1700]
    const results = await Promise.all(cutoffs.map(cutoff => readOpenCodeCached(root, cutoff, concurrentCache)))
    for (const [i, cutoff] of cutoffs.entries()) {
      assert.deepEqual(comparable(results[i]), comparable(await readOpenCodeUsage(root, cutoff)), `concurrent cutoff ${cutoff}`)
    }
    for (const db of dbs) db.close()
  } finally { await rm(home, { recursive:true, force:true }) }
})

test('advancing a cutoff handles tables without a creation-time column', async () => {
  const home = await mkdtemp(join(tmpdir(), 'usagemeter-open-no-date-'))
  try {
    const root = join(home, 'opencode'), cacheDir = join(home, 'cache')
    await mkdir(root)
    const db = new DatabaseSync(join(root, 'opencode.db'))
    db.exec('CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT)')
    const insert = db.prepare('INSERT INTO message VALUES (?, ?, ?)')
    for (const timestamp of [1000, 2000]) insert.run(`id-${timestamp}`, 's', JSON.stringify({modelID:'model', time:{created:timestamp}, tokens:{input:1}}))
    await readOpenCodeCached(root, 500, cacheDir)
    const cached = await readOpenCodeCached(root, 1500, cacheDir)
    const direct = await readOpenCodeUsage(root, 1500)
    assert.deepEqual(cached.files.map(f => f.records), direct.files.map(f => f.records))
    db.close()
  } finally { await rm(home, { recursive:true, force:true }) }
})
