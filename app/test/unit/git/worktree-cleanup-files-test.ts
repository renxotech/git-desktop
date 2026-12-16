import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as Path from 'path'
import {
  cleanupFs as Fs,
  inventoryCleanupFiles,
  removeCleanupFiles,
} from '../../../src/lib/git/worktree-cleanup-files'
import { createTempDirectory } from '../../helpers/temp'

describe('worktree file cleanup', () => {
  for (const mutate of [false, true]) {
    it(`accounts for hard-link ctime changes${
      mutate ? ' but rejects a content change' : ''
    }`, async t => {
      const root = await Fs.realpath(await createTempDirectory(t))
      const a = Path.join(root, 'a')
      const b = Path.join(root, 'b')
      await Fs.writeFile(a, 'package')
      await Fs.writeFile(b, 'package')

      // Model NTFS/POSIX hard-link metadata on real directory entries, even
      // under test sandboxes that prohibit creating hard links.
      const originalLstat = Fs.lstat
      const originalUnlink = Fs.unlink
      const original = await originalLstat(a)
      let count = 2
      t.mock.method(Fs, 'lstat', async (path: string) => {
        const stat = await originalLstat(path)
        if (path === a || path === b) {
          Object.assign(stat, {
            ino: original.ino,
            nlink: count,
            mtimeMs: original.mtimeMs + (count === 1 && mutate ? 1000 : 0),
            ctimeMs: original.ctimeMs + (2 - count) * 1000,
          })
        }
        return stat
      })
      t.mock.method(Fs, 'unlink', async (path: string) => {
        await originalUnlink(path)
        if (path === a || path === b) {
          count--
        }
      })

      const entries = await inventoryCleanupFiles(root)
      if (mutate) {
        await assert.rejects(
          removeCleanupFiles(root, entries, []),
          /cleanup file or link changed/
        )
        assert.equal(await Fs.readFile(a, 'utf8'), 'package')
      } else {
        await removeCleanupFiles(root, entries, [])
        // The temp fixture's own cleanup expects its root to still exist.
        await Fs.mkdir(root)
        assert.deepEqual(await Fs.readdir(root), [])
      }
    })
  }

  it('removes real hard-linked dependency files without deleting their external store name', async t => {
    const fixture = await Fs.realpath(await createTempDirectory(t))
    const root = Path.join(fixture, 'worktree')
    const store = Path.join(fixture, 'store')
    await Fs.mkdir(root)
    await Fs.writeFile(store, 'shared package')
    try {
      await Fs.link(store, Path.join(root, 'a'))
      await Fs.link(store, Path.join(root, 'b'))
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        ['EPERM', 'ENOTSUP', 'EACCES'].includes(String(error.code))
      ) {
        t.skip(`Hard-link creation is unavailable: ${error.code}`)
        return
      }
      throw error
    }
    await removeCleanupFiles(root, await inventoryCleanupFiles(root), [])
    assert.deepEqual(await Fs.readdir(fixture), ['store'])
    assert.equal(await Fs.readFile(store, 'utf8'), 'shared package')
    assert.equal((await Fs.lstat(store)).nlink, 1)
  })

  it('keeps tracked files when ignored dependency cleanup fails', async t => {
    const root = await Fs.realpath(await createTempDirectory(t))
    const tracked = Path.join(root, 'tracked.txt')
    const pointer = Path.join(root, '.git')
    const dependencies = Path.join(root, 'node_modules')
    const dependency = Path.join(dependencies, 'package.js')
    await Fs.mkdir(dependencies)
    await Fs.writeFile(tracked, 'tracked')
    await Fs.writeFile(pointer, 'git pointer')
    await Fs.writeFile(dependency, 'package')
    const entries = await inventoryCleanupFiles(root)
    await Fs.writeFile(dependency, 'changed package')
    await assert.rejects(
      removeCleanupFiles(root, entries, [], ['node_modules/']),
      /cleanup file or link changed/
    )
    assert.equal(await Fs.readFile(tracked, 'utf8'), 'tracked')
    assert.equal(await Fs.readFile(pointer, 'utf8'), 'git pointer')
  })
})
