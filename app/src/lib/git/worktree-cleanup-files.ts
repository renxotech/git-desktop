import { promises } from 'fs'
import * as Path from 'path'

/** Use physical filesystem entries throughout cleanup, including ASAR files. */
export const cleanupFs: typeof promises = process.versions.electron
  ? require('original-fs').promises
  : promises

export interface ICleanupEntry {
  readonly path: string
  readonly kind: 'directory' | 'file' | 'link'
  readonly identity: string
  readonly linkCount?: number
  readonly target?: string
}

type CleanupStat = Awaited<ReturnType<typeof cleanupFs.lstat>>

function stableIdentity(stat: CleanupStat) {
  const object = `${stat.dev}:${stat.ino}:${stat.mode}:`
  // Directory times change when a now-absent temporary file was added/removed.
  // Exact child inventory detects new contents; identity detects replacement.
  return stat.isDirectory() && !stat.isSymbolicLink()
    ? object
    : `${object}${stat.size}:${stat.mtimeMs}`
}

function identity(stat: CleanupStat) {
  const stable = stableIdentity(stat)
  return stat.isDirectory() && !stat.isSymbolicLink()
    ? stable
    : `${stable}:${stat.ctimeMs}`
}

/** Reject link ancestors; optionally permit absent uninitialized directories. */
export async function verifyOrdinaryDirectory(
  path: string,
  allowMissing = false
): Promise<void> {
  const absolute = Path.resolve(path)
  const parent = Path.dirname(absolute)
  if (parent !== absolute) {
    await verifyOrdinaryDirectory(parent, allowMissing)
  }
  let stat: Awaited<ReturnType<typeof cleanupFs.lstat>>
  try {
    stat = await cleanupFs.lstat(absolute)
  } catch (error) {
    if (
      allowMissing === true &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return
    }
    throw error
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Cleanup requires an ordinary directory: ${absolute}`)
  }
  if (Path.resolve(await cleanupFs.realpath(absolute)) !== absolute) {
    throw new Error(`Cannot verify the cleanup directory: ${absolute}`)
  }
}

/** Inventory entries without following directory links or preserved metadata. */
export async function inventoryCleanupFiles(
  root: string,
  preserved: ReadonlyArray<string> = []
): Promise<ReadonlyArray<ICleanupEntry>> {
  await verifyOrdinaryDirectory(root)
  const entries: ICleanupEntry[] = []
  const visit = async (path: string): Promise<void> => {
    const stat = await cleanupFs.lstat(path)
    const kind = stat.isSymbolicLink()
      ? 'link'
      : stat.isDirectory()
      ? 'directory'
      : stat.isFile()
      ? 'file'
      : null
    if (kind === null) {
      throw new Error(`Unsupported filesystem entry prevents cleanup: ${path}`)
    }
    entries.push({
      path: Path.relative(root, path),
      kind,
      identity: identity(stat),
      ...(kind === 'file' ? { linkCount: stat.nlink } : {}),
      ...(kind === 'link' ? { target: await cleanupFs.readlink(path) } : {}),
    })
    if (kind === 'directory' && !preserved.includes(path)) {
      await verifyOrdinaryDirectory(path)
      const names = (await cleanupFs.readdir(path)).sort()
      for (const name of names) {
        await visit(Path.join(path, name))
      }
    }
  }
  await visit(root)
  return entries
}

/** Delete only checked entries, using unlink/rmdir, never recursive removal. */
export async function removeCleanupFiles(
  root: string,
  entries: ReadonlyArray<ICleanupEntry>,
  preserved: ReadonlyArray<string>,
  disposableFirst: ReadonlyArray<string> = []
): Promise<void> {
  const priority = new Set(
    disposableFirst.map(path => Path.relative(root, Path.resolve(root, path)))
  )
  const isPriority = (entry: ICleanupEntry) => {
    let path = entry.path
    while (path && path !== '.') {
      if (priority.has(path)) {
        return true
      }
      path = Path.dirname(path)
    }
    return false
  }
  // Keep tracked files and the worktree's Git pointer intact if removing
  // ignored dependencies or other disposable output fails.
  const reversed = [...entries]
    .reverse()
    .filter(entry => !preserved.includes(Path.resolve(root, entry.path)))
  const ordered = [
    ...reversed.filter(isPriority),
    ...reversed.filter(entry => !isPriority(entry)),
  ]

  const hardLinks = new Map<
    string,
    { remaining: ICleanupEntry[]; expected: string; count: number }
  >()
  for (const entry of [...ordered].reverse()) {
    if (entry.kind !== 'file' || (entry.linkCount ?? 0) <= 1) {
      continue
    }
    const group = hardLinks.get(entry.identity)
    if (group !== undefined) {
      group.remaining.push(entry)
    } else {
      hardLinks.set(entry.identity, {
        remaining: [entry],
        expected: entry.identity,
        count: entry.linkCount ?? 0,
      })
    }
  }
  for (const entry of ordered) {
    const path = Path.resolve(root, entry.path)
    await verifyOrdinaryDirectory(Path.dirname(path))
    const stat = await cleanupFs.lstat(path)
    if (entry.kind === 'directory') {
      // Child removals change directory times and size; its object identity must
      // still match and rmdir independently refuses any newly added contents.
      const objectIdentity = `${stat.dev}:${stat.ino}:${stat.mode}:`
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        !entry.identity.startsWith(objectIdentity)
      ) {
        throw new Error(`The cleanup directory changed: ${path}`)
      }
      await cleanupFs.rmdir(path)
    } else {
      const group = hardLinks.get(entry.identity)
      if (
        identity(stat) !== (group?.expected ?? entry.identity) ||
        (entry.kind === 'file' &&
          (!stat.isFile() || stat.nlink !== (group?.count ?? entry.linkCount)))
      ) {
        throw new Error(`The cleanup file or link changed: ${path}`)
      }
      // unlink removes a Windows junction/symlink entry, never its target.
      await cleanupFs.unlink(path)
      if (group !== undefined) {
        group.remaining.pop()
        const next = group.remaining[group.remaining.length - 1]
        if (next !== undefined) {
          // Removing a hard link can change ctime for every remaining name
          // (for example, pnpm's package files). Accept only the metadata
          // transition caused by our own unlink, not arbitrary later changes.
          const nextPath = Path.resolve(root, next.path)
          await verifyOrdinaryDirectory(Path.dirname(nextPath))
          const after = await cleanupFs.lstat(nextPath)
          if (
            !after.isFile() ||
            stableIdentity(after) !== stableIdentity(stat) ||
            after.nlink !== stat.nlink - 1
          ) {
            throw new Error(`The cleanup file or link changed: ${nextPath}`)
          }
          group.expected = identity(after)
          group.count = after.nlink
        }
      }
    }
  }
}
