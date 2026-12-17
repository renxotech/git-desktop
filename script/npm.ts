import { getDistArchitecture } from './dist-info'

/**
 * Invoke the current npm CLI through Node, avoiding Windows .cmd launchers.
 */
export function getNpmCommand(
  args: ReadonlyArray<string>,
  npmCliPath: string | undefined = process.env.npm_execpath
) {
  if (npmCliPath === undefined || npmCliPath.length === 0) {
    throw new Error('Cannot find the npm CLI. Run this command through npm.')
  }

  return { executable: process.execPath, args: [npmCliPath, ...args] }
}

export interface IPostInstallOptions {
  readonly installElectron: boolean
  readonly updateSubmodules: boolean
  readonly installPlaywrightFfmpeg: boolean
}

/** Read an environment flag that defaults to false unless explicitly enabled. */
export function isExplicitlyEnabled(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'true'
}

/** Determine which optional post-install steps should run for the environment. */
export function getPostInstallOptions(
  env: Readonly<Record<string, string | undefined>> = process.env
): IPostInstallOptions {
  return {
    installElectron: !isExplicitlyEnabled(env.DESKTOP_SKIP_ELECTRON_INSTALL),
    updateSubmodules: !isExplicitlyEnabled(env.DESKTOP_SKIP_SUBMODULE_UPDATE),
    installPlaywrightFfmpeg: !isExplicitlyEnabled(
      env.DESKTOP_SKIP_PLAYWRIGHT_INSTALL
    ),
  }
}

/** Preserve frozen installs and rebuild local packages for the target CPU. */
export function getAppInstallCommands(
  npmCommand: string | undefined = process.env.npm_command,
  arch: string = getDistArchitecture()
): ReadonlyArray<ReadonlyArray<string>> {
  const args = ['--prefix', 'app', '--cpu', arch, '--foreground-scripts']

  // Sync changed manifests without running scripts, then replace cached local
  // packages so source changes rebuild even when their versions haven't changed.
  return npmCommand === 'ci'
    ? [['ci', ...args]]
    : [
        ['install', ...args, '--package-lock-only', '--ignore-scripts'],
        ['ci', ...args],
      ]
}
