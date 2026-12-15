import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeJsonAtomic } from '../src/json-file.js'

test('JSON writes replace the complete file and leave no temporary artifacts', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-json-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'nested', 'state.json')
  writeJsonAtomic(file, { first: true, secret: 'collector-cookie' })
  writeJsonAtomic(file, { second: '完整替换' })
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { second: '完整替换' })
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['state.json'])
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
})

test('a failed replacement does not leave a partial temporary JSON file', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-json-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'state.json')
  const circular = {}; circular.self = circular
  assert.throws(() => writeJsonAtomic(file, circular), TypeError)
  assert.deepEqual(fs.readdirSync(root), [])
})
