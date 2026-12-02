import { Account } from '../models/account'

const Disable = false

/**
 * Opt in new OAuth authorizations for beta and development features.
 * Other builds use Central's rollout; existing credentials keep renewing.
 */
export const enableShortLivedTokens = () => enableBetaFeatures()

/**
 * Enables the application to opt-in for preview features based on runtime
 * checks. This is backed by the GITHUB_DESKTOP_PREVIEW_FEATURES environment
 * variable, which is checked for non-development environments.
 */
function enableDevelopmentFeatures(): boolean {
  if (Disable) {
    return false
  }

  if (__DEV__) {
    return true
  }

  if (process.env.GITHUB_DESKTOP_PREVIEW_FEATURES === '1') {
    return true
  }

  return false
}

/** Should the app enable beta features? */
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
//@ts-ignore: this will be used again in the future
function enableBetaFeatures(): boolean {
  return enableDevelopmentFeatures() || __RELEASE_CHANNEL__ === 'beta'
}

/**
 * Should the app show menu items that are used for testing various parts of the
 * UI
 *
 * For our own testing purposes, this will likely remain enabled. But, sometimes
 * we may want to create a test release for a user to test a fix in which case
 * they should not need access to the test menu items.
 */
export const enableTestMenuItems = () =>
  enableDevelopmentFeatures() || __RELEASE_CHANNEL__ === 'test'

export function enableReadmeOverwriteWarning(): boolean {
  return enableBetaFeatures()
}

/** Should the app detect Windows Subsystem for Linux as a valid shell? */
export function enableWSLDetection(): boolean {
  return true
}

/**
 * Should we allow reporting unhandled rejections as if they were crashes?
 */
export function enableUnhandledRejectionReporting(): boolean {
  return enableBetaFeatures()
}

/**
 * Should we allow x64 apps running under ARM translation to auto-update to
 * ARM64 builds?
 */
export function enableUpdateFromEmulatedX64ToARM64(): boolean {
  if (__DARWIN__) {
    return true
  }

  return enableBetaFeatures()
}

/** Should we show previous tags as suggestions? */
export function enablePreviousTagSuggestions(): boolean {
  return enableBetaFeatures()
}

/** Should we show a pull-requests quick view? */
export function enablePullRequestQuickView(): boolean {
  return enableDevelopmentFeatures()
}

/** Should we support image previews for dds files? */
export function enableImagePreviewsForDDSFiles(): boolean {
  return enableBetaFeatures()
}

export const enableCustomIntegration = () => true

export const enableResizingToolbarButtons = () => true

export const enableCommitMessageGeneration = (account: Account) => {
  return (
    __AI_BUILD_FLAGS__.commitMessages &&
    (account.features ?? []).includes(
      'desktop_copilot_generate_commit_message'
    ) &&
    // IMPORTANT: Do not remove this feature flag without replacing its usages
    // with a check for the `isCopilotDesktopEnabled` property on the account.
    account.isCopilotDesktopEnabled
  )
}

export const enableCopilotSdkCommitMessageGeneration = (account: Account) => {
  // Enabled for all users in beta and development channels, and for users with
  // the feature flag enabled in production.
  return (
    __AI_BUILD_FLAGS__.copilot &&
    (enableBetaFeatures() ||
      (account.features ?? []).includes(
        'desktop_enable_copilot_sdk_commit_message_generation'
      ))
  )
}

/**
 * Should we offer the Copilot-assisted commit mode, where Copilot splits the
 * selected changes into commits and writes their messages?
 *
 * Enabled in beta and development builds, or through preview features.
 *
 * IMPORTANT: do not enable it in prod without checking the account's eligibility
 * via the remote feature flag `desktop_copilot_assisted_commits`
 */
export const enableCopilotAssistedCommit = (account?: Account) =>
  __AI_BUILD_FLAGS__.assistedCommits &&
  (enableBetaFeatures() ||
    (account?.features ?? []).includes('desktop_copilot_assisted_commits'))

/** Should we enable Copilot-powered merge conflict resolution? */
export const enableCopilotConflictResolution = () =>
  __AI_BUILD_FLAGS__.conflictResolution

/** Provider management is local and does not require GitHub or Copilot. */
export const enableAIProviderSettings = () =>
  __AI_BUILD_FLAGS__.providerSettings

/** Copilot account metadata is a separate, optional network capability. */
export const enableCopilotAccountInfo = () => __AI_BUILD_FLAGS__.accountInfo

export function enableAccessibleListToolTips(): boolean {
  return enableBetaFeatures()
}

export const enableHooksByDefault = enableBetaFeatures

export const enableFormattingPreferences = () => true

/** Should the app enable worktree support? */
export const enableWorktreeSupport = () => true

/** Should the app offer handoff to the GitHub Copilot app? */
export const enableCopilotAppHandoff = () =>
  __AI_BUILD_FLAGS__.appHandoff &&
  (__DARWIN__ || __WIN32__) &&
  enableBetaFeatures()

/** Should stats be sent to the new telemetry endpoint? */
export function enableNewStatsEndpoint(): boolean {
  return true
}
