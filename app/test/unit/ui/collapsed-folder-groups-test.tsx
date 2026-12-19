import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as Path from 'path'
import { Repository } from '../../../src/models/repository'
import { folderGroupKey } from '../../../src/ui/repositories-list/folder-groups'
import {
  restoreExpandedFolderGroups,
  rememberSelectedExpandedFolderGroup,
  retainExpandedFolderGroups,
} from '../../../src/ui/repositories-list/folder-group-expansion'
import { getStringArray, setStringArray } from '../../../src/lib/local-storage'

const storageKey = 'last-selected-expanded-repository-folder-group'
const legacyKey = 'collapsed-repository-folder-groups'
const first = Path.resolve('first-folder')
const second = Path.resolve('second-folder')
const folders = [first, second]
const firstKey = folderGroupKey(first)
const secondKey = folderGroupKey(second)
const firstRepo = new Repository(
  Path.join(first, 'first-project'),
  1,
  null,
  false
)
const secondRepo = new Repository(
  Path.join(second, 'second-project'),
  2,
  null,
  false
)

describe('folder group expansion across launches', () => {
  it('starts collapsed even with legacy collapse settings and a selected repository', t => {
    const previous = getStringArray(storageKey)
    const legacy = getStringArray(legacyKey)
    t.after(() => {
      setStringArray(storageKey, previous)
      setStringArray(legacyKey, legacy)
    })
    setStringArray(storageKey, [])
    setStringArray(legacyKey, ['1:folder:' + secondKey])
    assert.deepEqual([...restoreExpandedFolderGroups(folders, firstRepo)], [])
  })

  it('restores only the explicitly expanded selected folder, never other expanded groups', t => {
    const previous = getStringArray(storageKey)
    t.after(() => setStringArray(storageKey, previous))
    rememberSelectedExpandedFolderGroup(
      folders,
      firstRepo,
      new Set([firstKey, secondKey])
    )
    assert.deepEqual(getStringArray(storageKey), ['1', firstKey])
    assert.deepEqual(
      [...restoreExpandedFolderGroups(folders, firstRepo)],
      [firstKey]
    )
    assert.deepEqual([...restoreExpandedFolderGroups(folders, secondRepo)], [])
    assert.deepEqual([...restoreExpandedFolderGroups(folders, null)], [])
    assert.deepEqual([...restoreExpandedFolderGroups([second], firstRepo)], [])
    const otherInSameFolder = new Repository(
      Path.join(first, 'other'),
      3,
      null,
      false
    )
    assert.deepEqual(
      [...restoreExpandedFolderGroups(folders, otherInSameFolder)],
      []
    )
  })

  it('updates the saved exception when selection changes, and clears it on collapse', t => {
    const previous = getStringArray(storageKey)
    t.after(() => setStringArray(storageKey, previous))
    const expanded = new Set([firstKey, secondKey])
    rememberSelectedExpandedFolderGroup(folders, firstRepo, expanded)
    rememberSelectedExpandedFolderGroup(folders, secondRepo, expanded)
    assert.deepEqual(
      [...restoreExpandedFolderGroups(folders, secondRepo)],
      [secondKey]
    )
    rememberSelectedExpandedFolderGroup(
      folders,
      secondRepo,
      new Set([firstKey])
    )
    assert.deepEqual(getStringArray(storageKey), [])
    assert.deepEqual([...restoreExpandedFolderGroups(folders, secondRepo)], [])
  })

  it('forgets a removed folder even when re-added and collapses new folders', t => {
    const previous = getStringArray(storageKey)
    t.after(() => setStringArray(storageKey, previous))
    const expanded = new Set([firstKey, secondKey])
    const retained = retainExpandedFolderGroups([second], expanded)
    rememberSelectedExpandedFolderGroup([second], firstRepo, retained)
    assert.deepEqual([...retained], [secondKey])
    assert.deepEqual(
      [...retainExpandedFolderGroups(folders, retained)],
      [secondKey]
    )
    assert.deepEqual([...restoreExpandedFolderGroups(folders, firstRepo)], [])
  })
})
