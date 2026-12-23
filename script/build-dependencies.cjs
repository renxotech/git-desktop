// The local builder's installer must work before any npm packages exist.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync, spawnSync } = require('node:child_process')

const receiptName = '.desktop-dependency-install.json'
const trees = ['node_modules', 'app/node_modules']
const inputs = [
  'package.json',
  'package-lock.json',
  'app/package.json',
  'app/package-lock.json',
  '.npmrc',
  'app/.npmrc',
  'app/.prebuild-installrc',
  '.nvmrc',
  '.node-version',
  'script/build-dependencies.cjs',
  'script/post-install.ts',
  'script/npm.ts',
  'script/dist-info.ts',
  'script/checked-run.mjs',
  'script/type-check.mjs',
  'script/tsconfig.json',
  'script/tsconfig.bootstrap.json',
  'app/package-info.ts',
]

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

function fingerprint(root, npmVersion, env = process.env) {
  // Include working-tree contents, not just committed versions. Ignore build
  // products in vendor/ according to Git's normal ignore rules.
  const vendor = execFileSync(
    'git',
    [
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      'vendor',
    ],
    { cwd: root, encoding: 'utf8' }
  )
    .split('\0')
    .filter(Boolean)
  const files = [...new Set([...inputs, ...vendor])].sort()
  const contents = files.map(file => {
    const absolute = path.join(root, file)
    return [
      file,
      fs.existsSync(absolute) ? hash(fs.readFileSync(absolute)) : null,
    ]
  })
  return hash(
    JSON.stringify({
      contents,
      node: process.version,
      npm: npmVersion,
      platform: process.platform,
      arch: process.arch,
      target: env.TARGET_ARCH ?? env.npm_config_arch ?? process.arch,
      // These overrides can change native artifacts even with identical locks.
      native: [
        env.npm_config_arch,
        env.npm_config_cpu,
        env.npm_config_platform,
        env.npm_config_target,
        env.npm_config_runtime,
      ],
      skipPlaywright: env.DESKTOP_SKIP_PLAYWRIGHT_INSTALL,
    })
  )
}

function assertLocalTrees(root) {
  const normalize = value =>
    process.platform === 'win32' ? value.toLowerCase() : value
  for (const relative of ['.', 'app', ...trees]) {
    const absolute = path.resolve(root, relative)
    let stat
    try {
      stat = fs.lstatSync(absolute)
    } catch (error) {
      if (error.code === 'ENOENT' && trees.includes(relative)) {
        continue
      }
      throw error
    }
    if (
      !stat.isDirectory() ||
      normalize(fs.realpathSync(absolute)) !== normalize(absolute)
    ) {
      throw new Error(
        `Refusing to install into shared or linked dependencies: ${absolute}. ` +
          'Prepare the owning checkout, then use -SkipDependencyCheck if appropriate.'
      )
    }
  }
}

function receiptPaths(root) {
  return trees.map(tree => path.join(root, tree, receiptName))
}

function installedFingerprint(root, sourceFingerprint) {
  // npm's hidden lockfiles reflect changes to either installed dependency tree.
  const installed = trees.map(tree =>
    hash(fs.readFileSync(path.join(root, tree, '.package-lock.json')))
  )
  return hash(JSON.stringify([sourceFingerprint, ...installed]))
}

function matchesReceipt(root, sourceFingerprint) {
  try {
    const expected = installedFingerprint(root, sourceFingerprint)
    return receiptPaths(root).every(file => {
      const receipt = JSON.parse(fs.readFileSync(file, 'utf8'))
      return receipt.schema === 1 && receipt.fingerprint === expected
    })
  } catch {
    return false
  }
}

function assertInstallNpmVersion(version) {
  const match = /^(\d+)\.(\d+)\./.exec(version)
  const major = match && Number(match[1])
  const minor = match && Number(match[2])
  if ((major !== 11 || minor < 17) && major !== 12) {
    throw new Error(
      `Automatic dependency installation requires npm 11.17+ (11.x) or npm 12.x; found ${version}. ` +
        'Use a compatible Node/npm toolchain, or -SkipDependencyCheck with an existing prepared installation.'
    )
  }
}

function assertInstallScriptPolicy(root) {
  // Check both locked trees before npm ci replaces either installation. npm
  // 12 also checks trusted package identities at install time; this early
  // check catches changes even in the app's separately installed lockfile.
  for (const project of ['.', 'app']) {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, project, 'package.json'), 'utf8')
    )
    const lock = JSON.parse(
      fs.readFileSync(path.join(root, project, 'package-lock.json'), 'utf8')
    )
    const policy = manifest.allowScripts ?? {}
    for (const [location, entry] of Object.entries(lock.packages)) {
      if (!location || !entry.hasInstallScript || entry.inBundle) {
        continue
      }
      const name = entry.name ?? location.split('node_modules/').pop()
      const local = entry.resolved?.startsWith('file:')
      const key = local ? entry.resolved : `${name}@${entry.version}`
      if (
        policy[key] !== true &&
        policy[key] !== false &&
        (local || policy[name] !== false)
      ) {
        throw new Error(
          `Unreviewed dependency install script in ${project}/package-lock.json: ${key}. ` +
            'Review the hook and update package.json allowScripts before rebuilding.'
        )
      }
    }
  }
}

function ensureDependencies(
  root,
  { npmVersion, install, verify, preflight = () => {}, force = false }
) {
  assertLocalTrees(root)
  const before = fingerprint(root, npmVersion)
  if (!force && matchesReceipt(root, before)) {
    try {
      verify()
      return false
    } catch {
      // Missing/corrupt native artifacts require a fresh install.
    }
  }

  assertInstallNpmVersion(npmVersion)
  preflight()
  // Invalidate both receipts before starting. Interrupted or failed installs
  // must never leave a successful receipt for a partially replaced tree.
  for (const file of receiptPaths(root)) {
    fs.rmSync(file, { force: true })
  }
  install()
  assertLocalTrees(root)
  if (fingerprint(root, npmVersion) !== before) {
    throw new Error(
      'Dependency inputs changed during installation. Rerun the build.'
    )
  }
  verify()
  const receipt = JSON.stringify({
    schema: 1,
    fingerprint: installedFingerprint(root, before),
  })
  for (const file of receiptPaths(root)) {
    fs.writeFileSync(file, receipt, { flag: 'wx' })
  }
  return true
}

function runNpm(root, args, capture = false, envOverrides = {}) {
  // All CLI arguments at the call sites are fixed literals; Windows needs a
  // shell to execute npm.cmd, including on a clean checkout.
  const windows = process.platform === 'win32'
  const overrides = {
    NODE_ENV: 'development',
    DESKTOP_SKIP_ELECTRON_INSTALL: 'false',
    // Submodules have a separate Git lifecycle. Never switch or reset them
    // implicitly while refreshing npm packages in a user's working tree.
    DESKTOP_SKIP_SUBMODULE_UPDATE: 'true',
    ...envOverrides,
  }
  // Windows treats environment variable names case-insensitively. Avoid
  // inheriting duplicate spellings that could override the enforced policy.
  const overridden = new Set(
    Object.keys(overrides).map(key => key.toLowerCase())
  )
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !overridden.has(key.toLowerCase())
    )
  )
  const result = spawnSync(
    windows ? `npm.cmd ${args.join(' ')}` : 'npm',
    windows ? [] : args,
    {
      cwd: root,
      shell: windows,
      encoding: 'utf8',
      stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
      env: {
        ...inherited,
        ...overrides,
      },
    }
  )
  if (result.error || result.status !== 0) {
    throw (
      result.error ??
      new Error(
        `npm ${args.join(' ')} failed (${result.status ?? result.signal})`
      )
    )
  }
  return capture ? result.stdout.trim() : undefined
}

if (require.main === module) {
  try {
    const root = path.resolve(__dirname, '..')
    const npmVersion = runNpm(root, ['--version'], true)
    const npm12 = npmVersion.startsWith('12.')
    const refreshed = ensureDependencies(root, {
      npmVersion,
      force: process.argv.includes('--force'),
      preflight: () => assertInstallScriptPolicy(root),
      install: () => {
        console.log('Synchronizing locked dependencies with npm ci...')
        runNpm(
          root,
          [
            'ci',
            '--include=dev',
            '--include=optional',
            '--ignore-scripts=false',
            '--install-links=true',
            '--dangerously-allow-all-scripts=false',
            ...(npm12 ? ['--strict-allow-scripts=true'] : []),
          ],
          false,
          {
            // Also enforce the policy in the root postinstall's nested
            // npm ci --prefix app invocation. Vendor packages must be copied
            // into node_modules, not built through links in their source tree.
            npm_config_install_links: 'true',
            npm_config_dangerously_allow_all_scripts: 'false',
            ...(npm12 ? { npm_config_strict_allow_scripts: 'true' } : {}),
          }
        )
      },
      verify: () => {
        if (
          !fs.existsSync(
            path.join(root, 'node_modules/electron/dist/electron.exe')
          )
        ) {
          throw new Error(
            'Electron executable is missing after dependency preparation.'
          )
        }
        require('./notification-dependency.cjs').check(root)
      },
    })
    console.log(
      refreshed
        ? 'Dependency synchronization completed.'
        : 'Installed dependencies match build inputs; skipping npm ci.'
    )
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = { fingerprint, ensureDependencies, assertInstallScriptPolicy }
