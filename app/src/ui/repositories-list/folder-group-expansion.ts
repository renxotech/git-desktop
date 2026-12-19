import { getStringArray, setStringArray } from '../../lib/local-storage'
import { Repository } from '../../models/repository'
import { findFolderGroup, folderGroupKey } from './folder-groups'

const StorageKey = 'last-selected-expanded-repository-folder-group'

/** The only folder eligible for expansion across application restarts. */
function selectedFolderKey(
  folders: ReadonlyArray<string>,
  selected: Repository | null
) {
  const folder =
    selected === null ? undefined : findFolderGroup(selected.path, folders)
  return folder === undefined ? undefined : folderGroupKey(folder)
}

/** Start collapsed except for the saved, still-selected repository's folder. */
export function restoreExpandedFolderGroups(
  folders: ReadonlyArray<string>,
  selected: Repository | null
): ReadonlySet<string> {
  const saved = getStringArray(StorageKey)
  const key = selectedFolderKey(folders, selected)
  return selected !== null &&
    key !== undefined &&
    saved.length === 2 &&
    saved[0] === String(selected.id) &&
    saved[1] === key
    ? new Set([key])
    : new Set()
}

/** Persist only the selected repository's folder, if explicitly expanded. */
export function rememberSelectedExpandedFolderGroup(
  folders: ReadonlyArray<string>,
  selected: Repository | null,
  expanded: ReadonlySet<string>
) {
  const key = selectedFolderKey(folders, selected)
  const next =
    selected !== null && key !== undefined && expanded.has(key)
      ? [String(selected.id), key]
      : []
  const saved = getStringArray(StorageKey)
  if (
    saved.length !== next.length ||
    saved.some((value, index) => value !== next[index])
  ) {
    setStringArray(StorageKey, next)
  }
}

/** Removed groups lose their session expansion, even if later re-added. */
export function retainExpandedFolderGroups(
  folders: ReadonlyArray<string>,
  expanded: ReadonlySet<string>
): ReadonlySet<string> {
  const valid = new Set(folders.map(folderGroupKey))
  return new Set([...expanded].filter(key => valid.has(key)))
}
