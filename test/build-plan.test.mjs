import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPlan } from '../desktop/scripts/build-plan.mjs'

const plan = args => buildPlan({ version: '0.11.0', event: 'push', ref: 'refs/heads/main', run: '46', ...args })
const manual = { event: 'workflow_dispatch', mode: 'Beta Release' }
const all = ['windows-latest', 'macos-latest']

test('ordinary main pushes and PR checks only build Windows, PRs cannot publish', () => {
  assert.deepEqual(plan(), { kind: 'beta', beta: '46', full: false, os: ['windows-latest'] })
  for (const event of ['pull_request', 'workflow_dispatch']) {
    assert.deepEqual(plan({ event }), { kind: 'check', beta: '', full: false, os: ['windows-latest'] })
  }
})

test('manual Apple Silicon checks can switch arm64 images on rerun without publishing', () => {
  const check = { ...manual, mode: 'Apple Silicon', ref: 'refs/heads/integration/pult-031' }
  const expected = { kind: 'check', beta: '', full: false }
  assert.deepEqual(plan(check), { ...expected, os: ['macos-15'] })
  assert.deepEqual(plan({ ...check, attempt: '2' }), { ...expected, os: ['macos-latest'] })
  assert.deepEqual(plan({ ...manual, attempt: '2' }).os, all)
})

test('a Universal Mac fallback is a manual check and cannot change release runners', () => {
  const mode = 'Mac Universal'
  assert.deepEqual(plan({...manual,mode}),{kind:'check',beta:'',full:false,os:['macos-15-intel']})
  assert.deepEqual(plan({mode,event:'pull_request'}).os,['windows-latest'])
  assert.deepEqual(plan({mode,ref:'refs/tags/v0.11.0'}).os,all)
})

test('a final release line opts only a main push into one parallel beta release', () => {
  const message = 'Update the app\r\n\r\nPult-Release: all\r\n'
  assert.deepEqual(plan({ message }), plan(manual))
  assert.equal(plan({ message, previous: 'v0.11.0-beta.50' }).beta, '51')
  assert.equal(plan({ message: 'Mention Pult-Release: all' }).kind, 'beta')
  assert.equal(plan({ message: message + 'More text' }).kind, 'beta')
  assert.equal(plan({ message, ref: 'refs/heads/feature' }).kind, 'check')
  assert.equal(plan({ message, event: 'pull_request' }).kind, 'check')
  assert.equal(plan({ message, event: 'workflow_dispatch' }).kind, 'check')
  assert.equal(plan({ message, ref: 'refs/tags/v0.11.0' }).kind, 'release')
})

test('manual Beta Release, explicit beta tags and stable tags build all platforms', () => {
  assert.deepEqual(plan(manual), { kind: 'beta-release', beta: '46', full: true, os: all })
  assert.deepEqual(plan({ ref: 'refs/tags/v0.11.0-beta.53' }), { kind: 'beta-release', beta: '53', full: true, os: all })
  assert.deepEqual(plan({ ref: 'refs/tags/v0.11.0' }), { kind: 'release', beta: '', full: true, os: all })
})

test('checks release refs and keeps automatic numbers ahead of manual tags', () => {
  assert.throws(() => plan({ ...manual, ref: 'refs/heads/feature' }))
  for (const ref of ['v0.11.0-beta.0', 'v0.11.0-beta.03', 'v0.11.1', 'v0.11.0-rc.3']) {
    assert.throws(() => plan({ ref: 'refs/tags/' + ref }))
  }
  const previous = 'v0.11.0-beta.55'
  assert.equal(plan({ previous }).beta, '56')
  assert.throws(() => plan({ ref: 'refs/tags/v0.11.0-beta.52', previous }))
})

test('only a full main push can pin the macOS 15 release runner for a retry', () => {
  const message = 'Retry desktop build\r\n\r\nPult-macOS: macos-15\r\nPult-Release: all\r\n'
  assert.deepEqual(plan({ message }), { ...plan(manual), os: ['windows-latest','macos-15'] })
  assert.deepEqual(plan({ message: message.replace('15\r\n','15\r\n\r\n') }).os, ['windows-latest','macos-15'])
  assert.deepEqual(plan({ message: message.replace('macos-15','self-hosted') }).os, all)
  assert.deepEqual(plan({ message, event:'pull_request' }).os, ['windows-latest'])
  assert.deepEqual(plan({ message, ...manual }).os, all)
  assert.deepEqual(plan({ message:'Pult-macOS: macos-15' }).os, ['windows-latest'])
})

test('manual all-platform checks never select a release or allocate a beta version', () => {
  const mode = 'Test all platforms'
  for (const ref of ['refs/heads/main', 'refs/heads/fix/example']) {
    assert.deepEqual(plan({ ...manual, ref, mode }), { kind: 'check', beta: '', full: true, os: all })
  }
  assert.equal(plan({ mode }).full, false)
})

test('beta drafts build versioned packages only on manual dispatch from main', () => {
  const mode = 'Prepare beta draft'
  const draft = { ...manual, mode }
  assert.deepEqual(plan(draft), { kind: 'beta-draft', beta: '46', full: true, os: all })
  assert.equal(plan({ ...draft, previous: 'v0.11.0-beta.53' }).beta, '54')
  assert.throws(() => plan({ ...draft, ref: 'refs/heads/feature' }))
  assert.throws(() => plan({ ...draft, ref: 'refs/tags/v0.11.0' }))
  assert.equal(plan({ mode, event: 'pull_request' }).kind, 'check')
  assert.equal(plan({ mode }).kind, 'beta')
})
