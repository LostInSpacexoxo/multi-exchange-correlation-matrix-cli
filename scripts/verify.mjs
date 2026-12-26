import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'matrix-package-'))
const run = (file, args, cwd = dir) => execFileSync(file, args, { cwd, encoding: 'utf8' })
const { name, devDependencies } = JSON.parse(readFileSync('package.json', 'utf8'))
try {
  const [pack] = JSON.parse(
    run('npm', ['pack', '--json', '--silent', '--pack-destination', dir], process.cwd()),
  )
  run('tar', ['-xzf', pack.filename])
  const root = join(dir, 'package')
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(
    (entry) => !entry.isDirectory(),
  )
  assert.equal(files.length, pack.files.length)
  const forbidden = [
    /\/(?:workspace|home|Users|root|tmp|private|var\/folders)\b/i,
    /[A-Z]:[\\/](?:Users|Documents)/i,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-)[\w-]{16,}|AKIA[A-Z0-9]{16}/,
    /(?:secret|passphrase|password|api[_-]?key|token|private[_-]?key)\s*["']?\s*[:=]\s*['"][^'"]{6,}['"]/i,
    /https?:\/\/[^/\s]+:[^/\s]+@/,
  ]
  for (const entry of files) {
    assert.ok(entry.isFile())
    const path = join(entry.parentPath, entry.name)
    const source = readFileSync(path, 'utf8')
    for (const pattern of forbidden)
      assert.ok(!pattern.test(source), `Sensitive content in ${entry.name}`)
  }
  console.log(`Scanned ${files.length} packed files`)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  run('npm', [
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    join(dir, pack.filename),
    `typescript@${devDependencies.typescript}`,
  ])
  assert.match(run(join(dir, 'node_modules', '.bin', name), ['--help']), /cancel-owned/)
  run(process.execPath, [
    '--input-type=module',
    '-e',
    `import * as m from '${name}'; for (const k of ['fetchMarkets','statistics','matrix','rollingMatrix','scan','planHedge','executePlan','cancelOwned']) if(typeof m[k]!=='function') throw Error(k)`,
  ])
  writeFileSync(
    join(dir, 'check.ts'),
    `import {type Venue,type Candle,fetchCandles, matrix,scan,planHedge,executePlan,fetchInstrument} from '${name}'
const venue:Venue='kraken'
const BTC:Candle[]=await fetchCandles(venue,'BTC')
const beta:number|null=matrix({BTC},'1h')[0].beta
const signals=scan({BTC},'1h')
const market={asset:'BTC',price:100,rules:await fetchInstrument(venue,'BTC',100)}
await executePlan(planHedge(venue,{...market,asset:'ETH'},market,'buy',beta??1,25))
`,
  )
  run(join(dir, 'node_modules', '.bin', 'tsc'), [
    '--strict',
    '--noEmit',
    '--module',
    'NodeNext',
    '--target',
    'ES2023',
    'check.ts',
  ])
  console.log('Isolated tarball install, CLI, ESM and strict types passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
