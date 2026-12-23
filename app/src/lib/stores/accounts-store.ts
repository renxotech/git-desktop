import { IDataStore, ISecureStore } from './stores'
import { getKeyForAccount, getKeyForEndpoint } from '../auth'
import {
  Account,
  getAccountKey,
  IAccountIdentity,
  isDotComAccount,
} from '../../models/account'
import { fetchUser, EmailVisibility } from '../api'
import { fatalError } from '../fatal-error'
import { TypedBaseStore } from './base-store'
import { compare, compareDescending } from '../compare'
import { Disposable } from 'event-kit'
import { deleteToken } from '../api'
import { IOAuthToken, refreshOAuthToken } from '../oauth-token'
import {
  AccountCredential,
  deserializeAccountCredential,
} from '../account-credential'
import {
  CommitIdentityMode,
  ICommitIdentityEdit,
  ICommitIdentitySettings,
  isCommitIdentitySettings,
  isValidManagedCommitIdentity,
  refreshManagedCommitIdentities,
} from '../managed-commit-identity'
import {
  AccountRequiresSignInError,
  CredentialSessions,
  IAccountTokenExpiration,
  TokenRefreshEvent,
  refreshMargin,
} from '../credential-sessions'
import {
  getLegacyGHEEndpoints,
  getMigratedGHEEndpoint,
} from '../ghe-endpoint-migration'

// Ensure that GitHub.com accounts appear first followed by Enterprise
// accounts, sorted by the order in which they were added.
const sortAccounts = (accounts: ReadonlyArray<Account>) =>
  accounts
    .map((account, ix) => [account, ix] as const)
    .sort(
      ([xAccount, xIx], [yAccount, yIx]) =>
        compareDescending(
          isDotComAccount(xAccount),
          isDotComAccount(yAccount)
        ) || compare(xIx, yIx)
    )
    .map(([account]) => account)

/** The data-only interface for storage. */
interface IEmail {
  readonly email: string
  /**
   * Represents whether GitHub has confirmed the user has access to this
   * email address. New users require a verified email address before
   * they can sign into Git Desktop.
   */
  readonly verified: boolean
  /**
   * Flag for the user's preferred email address. Other email addresses
   * are provided for associating commit authors with the one GitHub account.
   */
  readonly primary: boolean

  /** The way in which the email is visible. */
  readonly visibility: EmailVisibility
}

function isKeyChainError(e: any) {
  const error = e as Error
  return (
    error.message &&
    error.message.startsWith(
      'The user name or passphrase you entered is not correct'
    )
  )
}

/** The data-only interface for storage. */
interface IAccount {
  readonly token: string
  readonly login: string
  readonly endpoint: string
  readonly emails: ReadonlyArray<IEmail>
  readonly avatarURL: string
  readonly id: number
  readonly name: string
  readonly plan?: string
}

/** The store for logged in accounts. */
export class AccountsStore extends TypedBaseStore<ReadonlyArray<Account>> {
  private dataStore: IDataStore
  private secureStore: ISecureStore

  private accounts: ReadonlyArray<Account> = []
  private readonly credentials: CredentialSessions
  private commitIdentitySettings: ICommitIdentitySettings

  /** A promise that will resolve when the accounts have been loaded. */
  private loadingPromise: Promise<void>

  /**
   * The endpoint and login of every account persisted when the store loaded,
   * including those whose credentials couldn't be read or were unusable.
   */
  private persistedIdentities: ReadonlyArray<IAccountIdentity> = []
  /** Keep persisted accounts recoverable when their keychain cannot be read. */
  private readonly unloadedAccounts = new Map<string, IAccount>()

  public constructor(
    dataStore: IDataStore,
    secureStore: ISecureStore,
    renewToken = refreshOAuthToken,
    now = Date.now,
    revokeToken = deleteToken
  ) {
    super()

    this.dataStore = dataStore
    this.secureStore = secureStore
    const savedIdentities = dataStore.getItem('commit-identity-settings')
    const settings: unknown =
      savedIdentities == null
        ? { mode: 'git', identities: [] }
        : JSON.parse(savedIdentities)
    if (!isCommitIdentitySettings(settings)) {
      throw new Error('Unable to load managed commit identity settings.')
    }
    this.commitIdentitySettings = settings
    const identities = new Map(
      settings.identities
        .filter(
          identity => getMigratedGHEEndpoint(identity.endpoint) === undefined
        )
        .map(identity => [getAccountKey(identity), identity])
    )
    for (const identity of settings.identities) {
      const endpoint = getMigratedGHEEndpoint(identity.endpoint)
      if (endpoint === undefined) {
        continue
      }
      const migrated = { ...identity, endpoint }
      const key = getAccountKey(migrated)
      const existing = identities.get(key)
      identities.set(
        key,
        existing === undefined
          ? migrated
          : {
              ...existing,
              name: existing.nameOverridden ? existing.name : migrated.name,
              email: existing.emailOverridden ? existing.email : migrated.email,
              nameOverridden:
                existing.nameOverridden || migrated.nameOverridden,
              emailOverridden:
                existing.emailOverridden || migrated.emailOverridden,
            }
      )
    }
    if (
      settings.identities.some(
        identity => getMigratedGHEEndpoint(identity.endpoint) !== undefined
      )
    ) {
      this.commitIdentitySettings = {
        ...settings,
        identities: [...identities.values()],
      }
      this.saveCommitIdentitySettings()
    }
    this.credentials = new CredentialSessions(
      secureStore,
      {
        requireSignIn: this.requireSignIn,
        onTokenRenewed: this.onTokenRenewed,
        onSignedIn: this.onSignedIn,
        onTokenRefreshEvent: event => this.emitter.emit('token-refresh', event),
      },
      renewToken,
      now,
      revokeToken
    )
    this.loadingPromise = this.loadFromStore()
  }

  /**
   * Get the list of accounts in the cache.
   */
  /**
   * Get the endpoint and login of every account that was persisted when the
   * store loaded, whether or not its credentials could be loaded.
   *
   * Use this when only the identity matters, such as migrating repository
   * account assignments, so a locked keychain at launch doesn't lose them.
   */
  public async getPersistedIdentities(): Promise<
    ReadonlyArray<IAccountIdentity>
  > {
    await this.loadingPromise
    return this.persistedIdentities
  }

  public async getAll(): Promise<ReadonlyArray<Account>> {
    await this.loadingPromise

    return this.accounts.slice()
  }

  /** Current credential-free identities, including accounts which have signed out. */
  public getCommitIdentitySettings(): ICommitIdentitySettings {
    return this.commitIdentitySettings
  }

  /** Save only explicitly edited fields, preserving concurrent API profile refreshes. */
  public updateCommitIdentitySettings(
    mode: CommitIdentityMode,
    edits: ReadonlyArray<ICommitIdentityEdit>,
    manageExternalApplications = this.commitIdentitySettings
      .manageExternalApplications ?? false
  ): void {
    const identities = this.commitIdentitySettings.identities.map(identity => {
      const edit = edits.find(e => getAccountKey(e) === getAccountKey(identity))
      const updated = {
        ...identity,
        name: edit?.name ?? identity.name,
        email: edit?.email ?? identity.email,
        nameOverridden: edit?.name !== undefined || identity.nameOverridden,
        emailOverridden: edit?.email !== undefined || identity.emailOverridden,
      }
      if (
        (mode === 'desktop' || edit !== undefined) &&
        !isValidManagedCommitIdentity(updated)
      ) {
        throw new Error('Enter a valid commit name and email for each account.')
      }
      return updated
    })
    if (
      edits.some(
        e => !identities.some(i => getAccountKey(i) === getAccountKey(e))
      )
    ) {
      throw new Error('The account identity is no longer available.')
    }
    this.commitIdentitySettings = {
      mode,
      identities,
      manageExternalApplications,
    }
    this.saveCommitIdentitySettings()
  }

  /** Notify once per account when invalid credentials sign it out. */
  public onTokenInvalidated(callback: (account: Account) => void): Disposable {
    return this.emitter.on('token-invalidated', callback)
  }

  /** Subscribe to credential-free renewal events, excluding debug overrides. */
  public onTokenRefreshEvent(
    callback: (event: TokenRefreshEvent) => void
  ): Disposable {
    return this.emitter.on('token-refresh', callback)
  }

  /** Handle a rejected API token without leaving unhandled callback errors. */
  public handleTokenInvalidated = (endpoint: string, token: string): void => {
    void this.invalidateToken(endpoint, token).catch(error => {
      log.error('Unable to invalidate rejected GitHub credentials', error)
      this.emitError(error)
    })
  }

  /** Resolve token snapshots held by long-lived clients without changing identity. */
  public resolveToken = async (
    endpoint: string,
    token: string
  ): Promise<string> => {
    await this.loadingPromise
    return this.credentials.resolveToken(endpoint, token)
  }

  /** Get the current credential for an account before handing it to another consumer. */
  public async getAccountWithFreshToken(
    account: Account,
    minimumValidity = refreshMargin
  ): Promise<Account> {
    await this.loadingPromise
    const token = await this.credentials.getFreshToken(account, minimumValidity)
    const current = this.findAccount(account)
    if (current === undefined) {
      throw new AccountRequiresSignInError()
    }
    return this.credentials.inheritSession(current, current.withToken(token))
  }

  /**
   * Get the account's credential for `holder`, holding off renewal of that
   * token until the lease is released. See `CredentialSessions.leaseToken`.
   */
  public async leaseAccountToken(
    account: Account,
    holder: string
  ): Promise<{ readonly account: Account; readonly release: () => void }> {
    await this.loadingPromise
    const lease = await this.credentials.leaseToken(account, holder)
    const current = this.findAccount(account)
    if (current === undefined || current.id !== account.id) {
      lease.release()
      throw new AccountRequiresSignInError()
    }
    return {
      account: this.credentials.inheritSession(
        current,
        current.withToken(lease.token)
      ),
      release: lease.release,
    }
  }

  /** Whether an account owns a rotating credential pair. */
  public isRefreshable(account: Account): boolean {
    return this.credentials.isRefreshable(account)
  }

  /** Read test-dialog expiry metadata without acquiring or refreshing a token. */
  public async getTokenExpirationForTesting(
    account: Account
  ): Promise<IAccountTokenExpiration> {
    await this.loadingPromise
    return this.credentials.getTokenExpirationForTesting(account)
  }

  /** Apply or reset a session-only access-token expiry override for testing. */
  public async setTokenExpirationForTesting(
    account: Account,
    expiresAt: number | undefined
  ): Promise<IAccountTokenExpiration> {
    await this.loadingPromise
    return this.credentials.setTokenExpirationForTesting(account, expiresAt)
  }

  /**
   * Bind fresh access tokens and expiry metadata to the account's issuing session.
   *
   * Throws if the account snapshot is unknown or its session has retired.
   */
  public createTokenGetter(
    account: Account,
    minimumValidity = refreshMargin
  ): () => Promise<Pick<IOAuthToken, 'accessToken' | 'expiresAt'>> {
    return this.credentials.createTokenGetter(account, minimumValidity)
  }

  /** Ignore obsolete 401s; sign out when the current token is rejected. */
  public async invalidateToken(endpoint: string, token: string): Promise<void> {
    await this.loadingPromise
    await this.credentials.invalidateToken(endpoint, token)
  }

  /**
   * Revoke an unused credential, even if account lookup has not completed.
   *
   * Cleanup is bounded and failures are logged. Callers need not await it, but
   * must only pass credentials that have not been installed for an account.
   */
  public revokeUnusedToken(
    account: Pick<Account, 'endpoint' | 'token'>
  ): Promise<void> {
    return this.credentials.revokeUnusedToken(account)
  }

  /** Sign out an account whose credential can no longer be used. */
  private requireSignIn = async (account: Account): Promise<Account | null> => {
    const retired = this.retireAccount(account)
    if (retired === null) {
      return null
    }
    log.info(
      `[AccountsStore] signing out account ${retired.login} (${retired.name}) because its credentials can no longer be used`
    )
    this.emitter.emit(
      'token-invalidated',
      this.credentials.inheritSession(account, account.withToken(''))
    )
    await this.deleteStoredAccount(retired)
    return retired
  }

  private onTokenRenewed = (account: Account, accessToken: string) => {
    const key = getAccountKey(account)
    this.accounts = this.accounts.map(a =>
      getAccountKey(a) === key
        ? this.credentials.inheritSession(a, a.withToken(accessToken))
        : a
    )
    this.save()
  }

  /** Add the account, or replace an existing account with the same identity. */
  private onSignedIn = (account: Account) => {
    const key = getAccountKey(account)
    const existing = this.accounts.findIndex(a => getAccountKey(a) === key)
    this.accounts =
      existing === -1
        ? sortAccounts([...this.accounts, account])
        : this.accounts.map((a, i) => (i === existing ? account : a))
    this.save()
  }

  /** The installed account with the same identity (endpoint, login and id). */
  private findAccount(account: Account): Account | undefined {
    const key = getAccountKey(account)
    return this.accounts.find(
      a => getAccountKey(a) === key && a.id === account.id
    )
  }

  /**
   * Add the account, or refresh an existing endpoint and login identity.
   *
   * Returns a new signed-in snapshot. Previous snapshots retain their old session.
   */
  public async addAccount(
    account: Account,
    credential: IOAuthToken = { accessToken: account.token }
  ): Promise<Account | null> {
    await this.loadingPromise
    let authenticatedAccount: Account
    try {
      authenticatedAccount = await this.credentials.add(account, credential)
    } catch (e) {
      log.error('Unable to save GitHub credentials in secure storage.')

      if (__DARWIN__ && isKeyChainError(e)) {
        this.emitError(
          new Error(
            `Git Desktop was unable to store the account token in the keychain. Please check you have unlocked access to the 'login' keychain.`
          )
        )
      } else {
        this.emitError(
          new Error('Unable to save GitHub credentials in secure storage.')
        )
      }
      return null
    }

    return authenticatedAccount
  }

  /** Refresh all accounts by fetching their latest info from the API. */
  public async refresh(): Promise<void> {
    await this.loadingPromise
    await Promise.all(this.accounts.map(acc => this.tryUpdateAccount(acc)))
  }

  /**
   * Refresh profile data without resurrecting a removed account or replacing
   * credentials that rotated while the profile request was in flight.
   */
  private async tryUpdateAccount(account: Account): Promise<void> {
    const currentToken = this.credentials.trackToken(account)
    try {
      const fresh = await this.getAccountWithFreshToken(account)
      const updated = await updatedAccount(fresh)
      const token = currentToken()
      if (token !== null) {
        const key = getAccountKey(account)
        this.accounts = this.accounts.map(a =>
          getAccountKey(a) === key
            ? this.credentials.inheritSession(a, updated.withToken(token))
            : a
        )
        this.save()
      }
    } catch (e) {
      log.warn(`Error refreshing account '${account.login}'`, e)
    }
  }

  private retireAccount(account: Account): Account | null {
    const current = this.findAccount(account)
    if (current === undefined) {
      return null
    }
    this.credentials.retire(current)
    this.accounts = this.accounts.filter(a => a !== current)
    this.save()
    return current
  }

  private async deleteStoredAccount(account: Account): Promise<void> {
    try {
      await this.credentials.delete(account)
    } catch {
      log.error('Unable to remove GitHub credentials from secure storage.')
      this.emitError(
        new Error('Unable to remove GitHub credentials from secure storage.')
      )
    }
  }

  /**
   * Remove an account and return its credential snapshot for remote revocation.
   *
   * Capture and retire the current session without yielding so renewal cannot
   * publish a token between those steps. Return the snapshot even if deleting
   * secure storage fails, or null if this account is no longer installed.
   */
  public async removeAccount(account: Account): Promise<Account | null> {
    await this.loadingPromise
    const current = this.retireAccount(account)
    if (current !== null) {
      await this.deleteStoredAccount(current)
    }
    return current
  }

  /**
   * Migrate endpoints of `.ghe.com` accounts persisted in a legacy format
   * (using the `/api/v3` path or a trailing slash) to the canonical format.
   * See `getMigratedGHEEndpoint`.
   */
  private getMigratedGHEAccounts(
    accounts: ReadonlyArray<IAccount>
  ): ReadonlyArray<IAccount> | null {
    let migrated = false
    const migratedAccounts = accounts.map(account => {
      const endpoint = getMigratedGHEEndpoint(account.endpoint)

      if (endpoint === undefined) {
        return account
      }

      migrated = true
      return { ...account, endpoint }
    })

    return migrated ? migratedAccounts : null
  }

  /**
   * Get the complete stored credential for the given account from the secure store.
   *
   * For `.ghe.com` accounts whose credential can't be found we'll look for it
   * under the keys of the legacy endpoint formats (see
   * `getLegacyGHEEndpoints`) and, if found, move it to the key of the current
   * endpoint.
   */
  private async getStoredCredentialForAccount(
    account: Account
  ): Promise<string | null> {
    const key = getKeyForAccount(account)
    const token = await this.secureStore.getItem(key, account.login)

    if (token !== null) {
      return token
    }

    for (const legacyEndpoint of getLegacyGHEEndpoints(account.endpoint)) {
      const legacyKey = getKeyForEndpoint(legacyEndpoint)
      const legacyToken = await this.secureStore.getItem(
        legacyKey,
        account.login
      )

      if (!legacyToken) {
        continue
      }

      log.info(
        `Migrating credential for '${account.login}' from '${legacyKey}'`
      )

      try {
        await this.secureStore.setItem(key, account.login, legacyToken)
        await this.secureStore.deleteItem(legacyKey, account.login)
      } catch {
        // We'll try again next time the accounts are loaded, the legacy
        // token is only deleted once we've successfully stored it under the
        // new key.
        log.error(`Error migrating credential for '${account.login}'`)
      }

      return legacyToken
    }

    return token
  }

  /**
   * Load the users into memory from storage.
   */
  private async loadFromStore(): Promise<void> {
    const raw = this.dataStore.getItem('users')
    if (!raw || !raw.length) {
      return
    }

    const parsedAccounts: ReadonlyArray<IAccount> = JSON.parse(raw)
    const migratedAccounts = this.getMigratedGHEAccounts(parsedAccounts)
    const rawAccounts = migratedAccounts ?? parsedAccounts
    this.persistedIdentities = rawAccounts.map(({ endpoint, login }) => ({
      endpoint,
      login,
    }))

    // Duplicate accounts keep the last entry, like CredentialSessions.restore.
    const accountsByKey = new Map<string, Account>()
    let removedInvalidAccounts = false
    for (const account of rawAccounts) {
      const accountWithoutToken = new Account(
        account.login,
        account.endpoint,
        '',
        account.emails,
        account.avatarURL,
        account.id,
        account.name,
        account.plan
      )
      this.commitIdentitySettings = {
        ...this.commitIdentitySettings,
        identities: refreshManagedCommitIdentities(
          this.commitIdentitySettings.identities,
          [accountWithoutToken]
        ),
      }

      const key = getKeyForAccount(accountWithoutToken)
      let stored: string | null
      try {
        stored = await this.getStoredCredentialForAccount(accountWithoutToken)
      } catch (e) {
        log.error(`Error getting token for '${key}'. Skipping.`, e)

        this.unloadedAccounts.set(getAccountKey(account), account)
        this.emitError(e)
        continue
      }

      let credential: AccountCredential = null
      try {
        credential = deserializeAccountCredential(stored)
      } catch (e) {
        // The keychain was readable, but the credential is malformed. Do not
        // repeatedly restore it on startup as if the keychain were locked.
        this.emitError(e)
      }
      if (credential === null && stored !== null) {
        removedInvalidAccounts = true
        try {
          await this.secureStore.deleteItem(key, account.login)
        } catch {
          log.error('Unable to remove unusable GitHub credentials.')
          this.emitError(
            new Error('Unable to remove unusable GitHub credentials.')
          )
        }
        continue
      }
      const loaded = accountWithoutToken.withToken(
        credential?.accessToken ?? ''
      )
      const restored = this.credentials.restore(loaded, credential)
      accountsByKey.set(getAccountKey(restored), restored)
    }

    this.accounts = sortAccounts([...accountsByKey.values()])
    // If any account was migrated, make sure to persist the new value
    if (migratedAccounts !== null || removedInvalidAccounts) {
      this.save() // Save already emits an update
    } else {
      this.emitUpdate(this.accounts)
    }
  }

  private save() {
    this.commitIdentitySettings = {
      ...this.commitIdentitySettings,
      identities: refreshManagedCommitIdentities(
        this.commitIdentitySettings.identities,
        this.accounts
      ),
    }
    this.saveCommitIdentitySettings()
    for (const account of this.accounts) {
      this.unloadedAccounts.delete(getAccountKey(account))
    }
    const usersWithoutTokens = [
      ...this.accounts.map(account => account.withToken('')),
      ...Array.from(this.unloadedAccounts.values(), account => ({
        ...account,
        token: '',
      })),
    ]
    this.dataStore.setItem('users', JSON.stringify(usersWithoutTokens))

    this.emitUpdate(this.accounts)
  }

  private saveCommitIdentitySettings() {
    this.dataStore.setItem(
      'commit-identity-settings',
      JSON.stringify(this.commitIdentitySettings)
    )
  }
}

async function updatedAccount(account: Account): Promise<Account> {
  if (!account.token) {
    return fatalError(
      `Cannot update an account which doesn't have a token: ${account.login}`
    )
  }

  return fetchUser(account.endpoint, account.token)
}
