const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { test } = require('node:test')
const {
  ensureDependencies,
  fingerprint,
  assertInstallScriptPolicy,
} = require('./build-dependencies.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-deps-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '--quiet'], { cwd: root })
  const write = (name, value = 'fixture') => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, value)
  }
  write('.gitignore', 'node_modules/\nvendor/**/build/\n')
  write('package.json')
  write('package-lock.json')
  write('app/package.json')
  write('app/package-lock.json')
  write('vendor/native/src.c')
  let installs = 0
  const options = {
    npmVersion: '11.17.0',
    install: () => {
      installs++
      write('node_modules/.package-lock.json')
      write('app/node_modules/.package-lock.json')
      write('node_modules/electron.exe')
    },
    verify: () =>
      assert.ok(fs.existsSync(path.join(root, 'node_modules/electron.exe'))),
  }
  return {
    root,
    write,
    options,
    count: () => installs,
    ensure: overrides => ensureDependencies(root, { ...options, ...overrides }),
  }
}

test('installs missing dependencies once and skips an unchanged graph', t => {
  const f = fixture(t)
  assert.equal(f.ensure(), true)
  assert.equal(f.ensure(), false)
  f.write('app/src/main.ts')
  f.write('vendor/native/build/generated.node')
  assert.equal(f.ensure(), false)
  assert.equal(f.count(), 1)
  assert.equal(f.ensure({ force: true }), true)
  assert.equal(f.count(), 2)
})

test('refreshes both dependency trees after lock, manifest, npm policy or vendor changes', t => {
  const f = fixture(t)
  f.ensure()
  for (const name of [
    'package-lock.json',
    'app/package-lock.json',
    'app/package.json',
    'app/.npmrc',
    'vendor/native/src.c',
    'vendor/native/added.h',
  ]) {
    f.write(name, 'changed')
    assert.equal(f.ensure(), true, name)
    assert.equal(f.ensure(), false, name)
  }
  fs.unlinkSync(path.join(f.root, 'vendor/native/added.h'))
  assert.equal(f.ensure(), true)
  assert.equal(f.ensure({ npmVersion: '11.19.1' }), true)
  assert.equal(f.ensure({ npmVersion: '11.19.1' }), false)
  assert.notEqual(
    fingerprint(f.root, '12.0.0', { TARGET_ARCH: 'arm64' }),
    fingerprint(f.root, '12.0.0', { TARGET_ARCH: 'x64' })
  )
})

test('refuses incompatible npm versions before touching a working installation', t => {
  const f = fixture(t)
  f.ensure()
  for (const npmVersion of ['10.9.8', '11.16.0', '13.0.0']) {
    assert.throws(
      () => f.ensure({ npmVersion, force: true }),
      /requires npm 11\.17\+/
    )
    assert.equal(f.count(), 1)
  }
  assert.equal(f.ensure(), false)
  assert.equal(f.ensure({ npmVersion: '12.2.3' }), true)
  assert.equal(f.ensure({ npmVersion: '12.2.3' }), false)
})

test('checked-in policies cover both locked dependency trees and preserve the Koffi denial', () => {
  const root = path.resolve(__dirname, '..')
  assert.doesNotThrow(() => assertInstallScriptPolicy(root))
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app/package.json')))
  assert.equal(app.allowScripts.koffi, false)
})

test('unreviewed install hooks in either lockfile fail before replacing working dependencies', t => {
  const f = fixture(t)
  for (const project of ['', 'app/']) {
    f.write(
      `${project}package.json`,
      JSON.stringify({
        allowScripts: {
          'native-addon@1.0.0': true,
          'file:vendor/local': true,
          denied: false,
        },
      })
    )
    f.write(
      `${project}package-lock.json`,
      JSON.stringify({
        packages: {
          '': { hasInstallScript: true },
          'node_modules/native-addon': {
            version: '1.0.0',
            hasInstallScript: true,
          },
          'node_modules/local': {
            resolved: 'file:vendor/local',
            hasInstallScript: true,
          },
          'node_modules/denied': { version: '2.0.0', hasInstallScript: true },
        },
      })
    )
  }
  const options = {
    npmVersion: '12.2.3',
    preflight: () => assertInstallScriptPolicy(f.root),
  }
  assert.equal(f.ensure(options), true)
  for (const project of ['', 'app/']) {
    const lockPath = path.join(f.root, `${project}package-lock.json`)
    const original = fs.readFileSync(lockPath, 'utf8')
    const lock = JSON.parse(original)
    lock.packages['node_modules/native-addon'].version = '1.1.0'
    f.write(`${project}package-lock.json`, JSON.stringify(lock))
    assert.throws(
      () => f.ensure(options),
      /Unreviewed dependency install script.*native-addon@1\.1\.0/
    )
    assert.equal(f.count(), 1)
    f.write(`${project}package-lock.json`, original)
    assert.equal(f.ensure(options), false)
  }
})

test('recovers from missing receipts, changed installed locks and missing artifacts', t => {
  const f = fixture(t)
  f.ensure()
  fs.unlinkSync(
    path.join(f.root, 'app/node_modules/.desktop-dependency-install.json')
  )
  assert.equal(f.ensure(), true)
  f.write('app/node_modules/.package-lock.json', 'changed outside builder')
  assert.equal(f.ensure(), true)
  fs.unlinkSync(path.join(f.root, 'node_modules/electron.exe'))
  assert.equal(f.ensure(), true)
  assert.equal(f.ensure(), false)
})

test('failed installation or changing inputs never certify a dependency tree', t => {
  const f = fixture(t)
  f.ensure()
  assert.throws(
    () =>
      f.ensure({
        force: true,
        install: () => {
          throw new Error('failed install')
        },
      }),
    /failed install/
  )
  assert.equal(f.ensure(), true)
  assert.throws(
    () =>
      f.ensure({
        force: true,
        install: () => f.write('package-lock.json', 'changed during install'),
      }),
    /inputs changed/
  )
  assert.equal(f.ensure(), true)
  assert.throws(
    () =>
      f.ensure({
        force: true,
        verify: () => {
          throw new Error('invalid artifact')
        },
      }),
    /invalid artifact/
  )
  assert.equal(f.ensure(), true)
  assert.equal(f.ensure(), false)
})

test('refuses linked root or app dependency trees before installing or writing receipts', t => {
  for (const tree of ['node_modules', 'app/node_modules']) {
    const f = fixture(t)
    const target = path.join(f.root, 'other-checkout-dependencies')
    fs.mkdirSync(target)
    fs.writeFileSync(path.join(target, 'preserve'), 'untouched')
    try {
      fs.symlinkSync(
        target,
        path.join(f.root, tree),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
    } catch (error) {
      if (error.code === 'EPERM' || error.code === 'EACCES') {
        t.skip('Environment does not permit creating directory links')
        return
      }
      throw error
    }
    assert.throws(() => f.ensure(), /shared or linked dependencies/)
    assert.equal(f.count(), 0)
    assert.deepEqual(fs.readdirSync(target), ['preserve'])
  }
})

test('refuses a dependency path resolving into another checkout', t => {
  const f = fixture(t)
  const installed = path.join(f.root, 'app/node_modules')
  fs.mkdirSync(installed)
  const realpath = fs.realpathSync
  t.mock.method(fs, 'realpathSync', file =>
    file === installed ? path.join(f.root, 'other-checkout') : realpath(file)
  )
  assert.throws(() => f.ensure(), /shared or linked dependencies/)
  assert.equal(f.count(), 0)
})
