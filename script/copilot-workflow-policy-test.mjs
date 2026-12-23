import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const exactGate = [
  'if [ "$ENABLE_AI" = true ] &&',
  '   [ "$ENABLE_COPILOT" = true ] &&',
  '   [ "$ENABLE_WORKFLOW" = true ]; then',
  '  echo "enabled=true" >> "$GITHUB_OUTPUT"',
  'fi',
].join('\n')

/** @param {string} name */
function readWorkflow(name) {
  return readFileSync(
    new URL(`../.github/workflows/${name}.yml`, import.meta.url),
    'utf8'
  ).replace(/\r\n/g, '\n')
}

/** @param {string} workflow @param {string} featureFlag */
function checkGate(workflow, featureFlag) {
  assert.match(workflow, /^        shell: bash$/m)
  assert.ok(workflow.includes('ENABLE_AI: ${{ vars.DESKTOP_ENABLE_AI }}'))
  assert.ok(
    workflow.includes('ENABLE_COPILOT: ${{ vars.DESKTOP_ENABLE_COPILOT }}')
  )
  assert.ok(workflow.includes(`ENABLE_WORKFLOW: \${{ vars.${featureFlag} }}`))
  const script = workflow.match(/        run: \|\n((?:          .*\n)+)/)?.[1]
  assert.ok(script)
  const gate = script.replace(/^          /gm, '').trimEnd()
  assert.equal(gate, exactGate)
  return gate
}

describe('Copilot workflow opt-ins', () => {
  const setup = readWorkflow('copilot-setup-steps')
  const regression = readWorkflow('regression-verification')
  const jobs = regression.split(/^jobs:\n/m)[1].split(/^  (?=[\w-]+:\n)/m)

  it('gates every setup step after the exact opt-in check', () => {
    const steps = setup
      .split(/^    steps:\n/m)[1]
      .split(/^      - /m)
      .slice(1)
    assert.ok(steps.length > 1)
    assert.match(steps[0], /^name: Check exact Copilot opt-ins\n/)
    assert.match(steps[0], /^        id: copilot-opt-in$/m)
    checkGate(steps[0], 'DESKTOP_AI_COPILOT_SETUP')
    for (const step of steps.slice(1)) {
      assert.match(
        step,
        /^        if: \$\{\{ steps\.copilot-opt-in\.outputs\.enabled == 'true' \}\}$/m
      )
    }
  })

  it('makes all regression jobs depend on the exact opt-in check', () => {
    assert.equal(jobs.length, 5)
    const [, gate, plan, verify, report] = jobs
    assert.match(gate, /^copilot-opt-in:\n/)
    assert.match(gate, /^    permissions: \{\}$/m)
    assert.match(
      gate,
      /^      enabled: \$\{\{ steps\.flags\.outputs\.enabled \}\}$/m
    )
    assert.match(gate, /^      - id: flags$/m)
    checkGate(gate, 'DESKTOP_AI_REGRESSION_VERIFICATION')
    assert.match(plan, /^plan:\n/)
    assert.match(plan, /^    needs: copilot-opt-in$/m)
    assert.match(
      plan,
      /^    if: \$\{\{ needs\.copilot-opt-in\.outputs\.enabled == 'true' \}\}$/m
    )
    assert.match(verify, /^verify:\n/)
    assert.match(verify, /^    needs: plan$/m)
    assert.match(
      verify,
      /^    if: >-\n      needs\.plan\.outputs\.action == 'verify' && inputs\.dry_run != true$/m
    )
    assert.match(report, /^report:\n/)
    assert.match(report, /^    needs: \[plan, verify\]$/m)
    assert.match(
      report,
      /^    if: >-\n      always\(\) && needs\.plan\.result == 'success' && /m
    )
  })

  it(
    'rejects missing, false and non-exact opt-ins in Bash',
    { skip: process.platform === 'win32' },
    () => {
      const flags = {
        ENABLE_AI: 'true',
        ENABLE_COPILOT: 'true',
        ENABLE_WORKFLOW: 'true',
      }
      for (const gate of [
        checkGate(setup, 'DESKTOP_AI_COPILOT_SETUP'),
        checkGate(jobs[1], 'DESKTOP_AI_REGRESSION_VERIFICATION'),
      ]) {
        /** @param {Record<string, string | undefined>} env */
        const run = env =>
          execFileSync('bash', ['-e', '-c', gate], {
            encoding: 'utf8',
            env: { ...env, GITHUB_OUTPUT: '/dev/stdout' },
          })
        assert.equal(run(flags), 'enabled=true\n')
        for (const flag of Object.keys(flags)) {
          for (const value of [
            undefined,
            '',
            'false',
            'TRUE',
            'True',
            '1',
            'true ',
          ]) {
            assert.equal(run({ ...flags, [flag]: value }), '')
          }
        }
      }
    }
  )
})
