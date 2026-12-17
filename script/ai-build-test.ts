import assert from 'node:assert/strict'
import { it } from 'node:test'
import { build, BuildOptions } from 'esbuild'
import { join } from 'path'
import { runInNewContext } from 'vm'
import { getBundleOptions } from './bundle'

function getRendererFixtureOptions(
  environment: NodeJS.ProcessEnv,
  contents: string
): BuildOptions {
  const previous = process.env
  try {
    process.env = environment
    return {
      ...getBundleOptions()[1],
      entryPoints: undefined,
      stdin: { contents, resolveDir: join(__dirname, '../app') },
      format: 'cjs',
      minify: false,
      sourcemap: false,
      write: false,
    }
  } finally {
    process.env = previous
  }
}

for (const enabled of [false, true]) {
  it('bundles the requested AI feature flags when allowed by the master switch', async () => {
    const options = getRendererFixtureOptions(
      {
        ...process.env,
        DESKTOP_ENABLE_AI: String(enabled),
        DESKTOP_ENABLE_COPILOT: 'true',
        DESKTOP_AI_CONFLICT_RESOLUTION: 'true',
        DESKTOP_AI_PROVIDER_SETTINGS: 'true',
        DESKTOP_AI_ACCOUNT_INFO: 'true',
      },
      'export { enableCopilotConflictResolution, enableAIProviderSettings, enableCopilotAccountInfo } from "./src/lib/feature-flag.ts"'
    )
    const { outputFiles } = await build(options)
    assert.ok(outputFiles?.[0])
    const context: {
      module: { exports: Record<string, () => boolean> }
    } = { module: { exports: {} } }
    runInNewContext(outputFiles[0].text, context)
    assert.equal(
      context.module.exports.enableCopilotConflictResolution(),
      enabled
    )
    assert.equal(context.module.exports.enableAIProviderSettings(), enabled)
    assert.equal(context.module.exports.enableCopilotAccountInfo(), enabled)
  })
}

for (const aiEnabled of [false, true]) {
  it(`bundles a rejecting stub with Copilot off and AI ${
    aiEnabled ? 'on' : 'off'
  }`, async () => {
    const environment = { ...process.env }
    delete environment.DESKTOP_ENABLE_AI
    delete environment.DESKTOP_ENABLE_COPILOT
    if (aiEnabled) {
      environment.DESKTOP_ENABLE_AI = 'true'
      environment.DESKTOP_ENABLE_COPILOT = 'false'
      environment.DESKTOP_AI_PROVIDER_SETTINGS = 'true'
    }
    const options = getRendererFixtureOptions(
      environment,
      'import { CopilotClient } from "@github/copilot-sdk"; export const start = () => new CopilotClient()'
    )
    const { metafile, outputFiles } = await build(options)
    assert.ok(metafile)
    assert.ok(outputFiles?.[0])
    assert.ok(
      !Object.keys(metafile.inputs).some(input =>
        input.includes('node_modules/@github/copilot-sdk')
      )
    )
    const context: { module: { exports: { start?: () => unknown } } } = {
      module: { exports: {} },
    }
    runInNewContext(outputFiles[0].text, context)
    assert.ok(context.module.exports.start)
    assert.throws(context.module.exports.start, /disabled in this build/)
  })
}
