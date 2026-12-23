import { describe, it } from 'node:test'
import assert from 'node:assert'
import { PullRequestStore } from '../../../src/lib/stores/pull-request-store'
import { RepositoriesStore } from '../../../src/lib/stores'
import { IPullRequest } from '../../../src/lib/databases'
import { API, IAPIPullRequest } from '../../../src/lib/api'
import { Account } from '../../../src/models/account'
import {
  TestPullRequestDatabase,
  TestRepositoriesDatabase,
} from '../../helpers/databases'
import { createMockAPI, createMockAPIRepository } from '../../helpers/mock-api'

describe('PullRequestStore', () => {
  describe('getAll', () => {
    it('clears cached pull requests referencing missing repositories', async t => {
      const repositoriesDb = new TestRepositoriesDatabase()
      const pullRequestDb = new TestPullRequestDatabase()
      await repositoriesDb.reset()
      await pullRequestDb.reset()
      t.after(async () => {
        await repositoriesDb.delete()
        await pullRequestDb.delete()
      })

      const repositoriesStore = new RepositoriesStore(repositoriesDb)
      const store = new PullRequestStore(pullRequestDb, repositoriesStore)
      const repository = await repositoriesStore.upsertGitHubRepository(
        'https://api.github.com',
        { ...createMockAPIRepository(), parent: undefined }
      )
      const missingRepoId = repository.dbID + 1000

      const pullRequest = (
        prNumber: number,
        headRepoId: number
      ): IPullRequest => ({
        number: prNumber,
        title: `PR ${prNumber}`,
        body: '',
        createdAt: '2025-01-01T00:00:00Z',
        updatedAt: '2025-01-01T00:00:00Z',
        head: { repoId: headRepoId, ref: 'feature', sha: 'abc' },
        base: { repoId: repository.dbID, ref: 'main', sha: 'def' },
        author: 'monalisa',
        draft: false,
      })

      await pullRequestDb.putPullRequests([
        pullRequest(1, repository.dbID),
        pullRequest(2, missingRepoId),
      ])
      await pullRequestDb.setLastUpdated(repository, new Date())

      assert.deepStrictEqual(await store.getAll(repository), [])
      assert.deepStrictEqual(
        await pullRequestDb.getAllPullRequestsInRepository(repository),
        []
      )
      assert.equal(await pullRequestDb.getLastUpdated(repository), null)
    })
  })

  for (const invalidateDuringFetch of [true, false]) {
    it(`reloads all open PRs when stale IDs are detected ${
      invalidateDuringFetch ? 'during' : 'after'
    } an incremental fetch`, async t => {
      const repositoriesDb = new TestRepositoriesDatabase()
      const pullRequestDb = new TestPullRequestDatabase()
      await repositoriesDb.reset()
      await pullRequestDb.reset()
      t.after(async () => {
        await repositoriesDb.delete()
        await pullRequestDb.delete()
      })

      const repositoriesStore = new RepositoriesStore(repositoriesDb)
      const store = new PullRequestStore(pullRequestDb, repositoriesStore)
      const apiRepo = { ...createMockAPIRepository(), parent: undefined }
      const repository = await repositoriesStore.upsertGitHubRepository(
        'https://api.github.com',
        apiRepo
      )
      const since = new Date('2025-01-01T00:00:00Z')
      await pullRequestDb.putPullRequests([
        {
          number: 99,
          title: 'Stale PR',
          body: '',
          createdAt: since.toISOString(),
          updatedAt: since.toISOString(),
          head: { repoId: repository.dbID + 1000, ref: 'feature', sha: 'abc' },
          base: { repoId: repository.dbID, ref: 'main', sha: 'def' },
          author: 'monalisa',
          draft: false,
        },
      ])
      await pullRequestDb.setLastUpdated(repository, since)

      const pullRequest = (
        prNumber: number,
        updatedAt: string
      ): IAPIPullRequest => ({
        number: prNumber,
        title: `PR ${prNumber}`,
        body: '',
        created_at: since.toISOString(),
        updated_at: updatedAt,
        head: { repo: apiRepo, ref: 'feature', sha: 'abc' },
        base: { repo: apiRepo, ref: 'main', sha: 'def' },
        user: apiRepo.owner,
        state: 'open',
      })
      const unchanged = pullRequest(1, '2024-12-31T00:00:00Z')
      const updated = pullRequest(2, '2025-01-02T00:00:00Z')
      let startFetch = () => {}
      let finishFetch = () => {}
      const fetchStarted = new Promise<void>(resolve => {
        startFetch = resolve
      })
      const fetchDone = new Promise<void>(resolve => {
        finishFetch = resolve
      })
      let fullFetches = 0
      t.mock.method(API, 'fromAccount', () =>
        createMockAPI({
          fetchUpdatedPullRequests: async () => {
            startFetch()
            await fetchDone
            return [updated]
          },
          fetchAllOpenPullRequests: async () => {
            fullFetches++
            return [updated, unchanged]
          },
        })
      )

      const refresh = store.refreshPullRequests(
        repository,
        new Account('monalisa', repository.endpoint, 'token', [], '', 1, '')
      )
      await fetchStarted
      try {
        if (invalidateDuringFetch) {
          assert.deepStrictEqual(await store.getAll(repository), [])
          assert.equal(await pullRequestDb.getLastUpdated(repository), null)
        }
      } finally {
        finishFetch()
        await refresh
      }

      assert.equal(fullFetches, 1)
      assert.deepStrictEqual(
        (await store.getAll(repository)).map(pr => pr.pullRequestNumber),
        [2, 1]
      )
      assert.equal(
        (await pullRequestDb.getLastUpdated(repository))?.getTime(),
        Date.parse(updated.updated_at)
      )
    })
  }
})
