import 'fake-indexeddb/auto'
import 'global-jsdom/register'
import { mock } from 'node:test'

// These constants are defined by esbuild for Desktop bundles. Tests run unbundled.
//
// The import attribute is required: jsdom runs synchronous XMLHttpRequests in
// a worker thread that inherits our `--import`s and rejects the import without
// it, leaving the request to hang until jsdom's sync XHR timeout.
const { default: packageInfo } = await import('../package.json', {
  with: { type: 'json' },
})

Object.assign(globalThis, {
  __DEV__: false,
  // Existing optional-feature suites explicitly exercise an AI-enabled build.
  // ai-build-policy-test covers the default-disabled production policy.
  __AI_BUILD_FLAGS__: {
    copilot: true,
    commitMessages: true,
    assistedCommits: true,
    conflictResolution: true,
    appHandoff: true,
    providerSettings: true,
    accountInfo: true,
    agentMerge: false,
  },
  __TEST__: true,
  __DEV_SECRETS__: false,
  __APP_NAME__: packageInfo.productName,
  __APP_VERSION__: packageInfo.version,
  __RELEASE_CHANNEL__: 'development',
  __UPDATES_URL__: '',
  __CHANGELOG_URL__:
    'https://central.github.com/deployments/desktop/desktop/changelog.json',
  __SHA__: 'test',
  __DARWIN__: process.platform === 'darwin',
  __WIN32__: process.platform === 'win32',
  __LINUX__: process.platform === 'linux',
  log: {
    error: () => {},
    warn: () => {},
    info: () => {},
    debug: () => {},
  },

  // The following types are part of the WebWorker support in Node.js and are a
  // common source of hangs in tests due to libraries creating them but not
  // properly cleaning them up. See for example
  // https://github.com/facebook/react/issues/20756, and
  // https://github.com/dexie/Dexie.js/pull/1577.
  //
  // We've upgraded Dexie already but react-dom is a bigger beast and we don't
  // need any of them to run our tests so we just delete them here. In fact,
  // this is exactly what the react-16-node-hanging-test-fix patch does, see
  // https://www.npmjs.com/package/react-16-node-hanging-test-fix?activeTab=code
  MessageChannel: undefined,
  MessagePort: undefined,
  BroadcastChannel: undefined,
})

mock.module('electron', {
  namedExports: {
    shell: {
      openExternal: async () => {},
      // Consumed through `app-shell`'s `openPath`, which binds this eagerly at
      // import time, so it has to exist here for tests to be able to mock it.
      openPath: async () => '',
    },
    ipcRenderer: {
      invoke: mock.fn(async () => {}),
      on: mock.fn(x => {}),
    },
  },
})
