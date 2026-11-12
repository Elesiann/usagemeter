import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { scan } from '../src/scan.ts'
import { readAntigravityUsage } from '../src/t3/usage/antigravityUsageReader.ts'

const varint = (n) => { const bytes=[]; do { let b=n%128; n=Math.floor(n/128); bytes.push(b|(n?128:0)) } while(n); return Buffer.from(bytes) }
const fieldBytes = (field, data) => Buffer.concat([varint(field*8+2), varint(data.length), data])
const fieldNumber = (field, value) => Buffer.concat([varint(field*8), varint(value)])
const metadata = (input, output, request) => {
  const usage = Buffer.concat([fieldNumber(2,input), fieldNumber(3,output), fieldBytes(11,Buffer.from(request))])
  const data = Buffer.concat([fieldBytes(19,Buffer.from('gemini-test')), fieldBytes(4,usage)])
  return fieldBytes(1,data)
}

test('caches Antigravity results and rechecks all databases after a WAL change', async () => {
  const home = await mkdtemp(join(tmpdir(), 'usagemeter-ag-cache-'))
  try {
    const root = join(home,'antigravity')
    const cacheDir = join(home,'cache')
    await mkdir(root)
    const firstDb = new DatabaseSync(join(root,'one.db'))
    const secondDb = new DatabaseSync(join(root,'two.db'))
    for (const db of [firstDb,secondDb]) {
      db.exec('PRAGMA journal_mode=WAL; CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)')
    }
    firstDb.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(1,metadata(10,5,'same-request'))
    secondDb.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(1,metadata(12,6,'same-request'))
    const options = {nowMs:Date.now(),timeZone:'UTC',rates:new Map(),cacheDir,env:{HOME:home,ANTIGRAVITY_DATA_DIR:root}}
    const cutoff = options.nowMs - 86400000
    const parallel = await Promise.all(Array.from({length:3}, () => readAntigravityUsage([root],cutoff,join(home,'concurrent-cache'))))
    const direct = await readAntigravityUsage([root],cutoff)
    for (const result of parallel) assert.deepEqual(result,direct)
    const first = await scan(options)
    assert.equal(first.ranges['90d'].total.tokens,18) // aliases merge across files, keeping maxima
    const cacheNames = (await readdir(cacheDir).catch(()=>[])).filter(name=>name.startsWith('antigravity-'))
    assert.equal(cacheNames.length,2,'expected one Antigravity cache per database')
    const cacheFile = join(cacheDir, 'antigravity-' + createHash('sha256').update(join(root,'one.db')).digest('hex') + '.json')
    const before = await stat(cacheFile,{bigint:true})
    assert.equal((await scan(options)).ranges['90d'].total.tokens,18)
    assert.equal((await stat(cacheFile,{bigint:true})).mtimeNs,before.mtimeNs)
    secondDb.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(2,metadata(20,3,'new-request'))
    assert.equal((await scan(options)).ranges['90d'].total.tokens,41)
    assert.equal((await stat(cacheFile,{bigint:true})).mtimeNs,before.mtimeNs, 'unchanged database remains cached')
    await writeFile(cacheFile,'{broken')
    assert.equal((await scan(options)).ranges['90d'].total.tokens,41)
    for (const cutoff of [options.nowMs - 86400000, options.nowMs + 86400000]) {
      assert.deepEqual(await readAntigravityUsage([root],cutoff,cacheDir), await readAntigravityUsage([root],cutoff))
    }
    secondDb.close()
    await rm(join(root,'two.db'))
    assert.equal((await scan(options)).ranges['90d'].total.tokens,15)
    assert.deepEqual(await readAntigravityUsage([root],options.nowMs - 86400000,cacheDir), await readAntigravityUsage([root],options.nowMs - 86400000))
    firstDb.close()
  } finally { await rm(home,{recursive:true,force:true}) }
})
