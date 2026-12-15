import * as React from 'react'
import { getWorktreeAlias, setWorktreeAlias } from '../../lib/worktree-alias'
import { isWorktreePinned, setWorktreePinned } from '../../lib/worktree-pin'
import { Dispatcher } from '../dispatcher'
import * as octicons from '../octicons/octicons.generated'
import { Repository } from '../../models/repository'
import { ToolbarDropdown, DropdownState } from './dropdown'
import { FoldoutType, IConstrainedValue } from '../../lib/app-state'
import { WorktreeEntry, getWorktreeDisplayName } from '../../models/worktree'
import { WorktreeList } from '../worktrees/worktree-list'
import { showContextualMenu, IMenuItem } from '../../lib/menu-item'
import { generateWorktreeContextMenuItems } from '../worktrees/worktree-list-item-context-menu'
import { PopupType } from '../../models/popup'
import { Resizable } from '../resizable'
import { getUnmergedBranchTargets } from '../../lib/git/unmerged-branches'
import { sortWorktreesByCommitDate } from '../../lib/worktree-dropdown'
import { hasWorktreeChanges } from '../../lib/git/worktree'
import pLimit from 'p-limit'

const limitWorktreeStatus = pLimit(4)

interface IWorktreeDropdownProps {
  readonly getFolderActions: (path: string) => ReadonlyArray<IMenuItem>
  readonly dispatcher: Dispatcher
  readonly repository: Repository
  readonly worktrees: ReadonlyArray<WorktreeEntry>
  readonly isOpen: boolean
  readonly onDropDownStateChanged: (state: DropdownState) => void
  readonly enableFocusTrap: boolean
  readonly worktreeDropdownWidth: IConstrainedValue
  readonly disabled?: boolean
}

interface IWorktreeDropdownState {
  readonly filterText: string
  readonly dirtyWorktrees?: {
    readonly repositoryPath: string
    readonly paths: ReadonlySet<string>
  }
  readonly branchCommitDates?: {
    readonly path: string
    readonly dates: ReadonlyMap<string, number>
  }
}

export class WorktreeDropdown extends React.Component<
  IWorktreeDropdownProps,
  IWorktreeDropdownState
> {
  private detailsRequest = 0

  public constructor(props: IWorktreeDropdownProps) {
    super(props)
    this.state = {
      filterText: '',
    }
  }

  public componentDidMount() {
    if (this.props.isOpen) {
      this.loadWorktreeDetails()
    }
  }

  public componentDidUpdate(prevProps: IWorktreeDropdownProps) {
    if (
      this.props.isOpen &&
      (!prevProps.isOpen ||
        prevProps.repository.path !== this.props.repository.path ||
        prevProps.worktrees !== this.props.worktrees)
    ) {
      this.loadWorktreeDetails()
    } else if (!this.props.isOpen && prevProps.isOpen) {
      this.detailsRequest++
    }
  }

  public componentWillUnmount() {
    this.detailsRequest++
  }

  private loadWorktreeDetails() {
    const path = this.props.repository.path
    const request = ++this.detailsRequest
    const isCurrent = () => request === this.detailsRequest
    Promise.all(
      this.props.worktrees
        .filter(worktree => !worktree.isPrunable)
        .map(worktree =>
          limitWorktreeStatus(async () => {
            if (!isCurrent()) {
              return []
            }
            try {
              return (await hasWorktreeChanges(worktree.path))
                ? [worktree.path]
                : []
            } catch (error) {
              log.warn(
                `Failed to check worktree status at ${worktree.path}`,
                error
              )
              return []
            }
          })
        )
    ).then(results => {
      if (isCurrent()) {
        this.setState({
          dirtyWorktrees: {
            repositoryPath: path,
            paths: new Set(results.flat()),
          },
        })
      }
    })

    getUnmergedBranchTargets(path)
      .then(branches => {
        if (isCurrent()) {
          this.setState({
            branchCommitDates: {
              path,
              dates: new Map(
                branches.map(b => [
                  b.ref,
                  Date.parse(b.lastCommitDate ?? '') || 0,
                ])
              ),
            },
          })
        }
      })
      .catch(e => log.error('Failed to load worktree branch commit dates', e))
  }

  private onWorktreeClick = async (worktree: WorktreeEntry) => {
    if (this.props.disabled) {
      return
    }
    const { dispatcher, repository } = this.props

    dispatcher.closeFoldout(FoldoutType.Worktree)

    if (worktree.isPrunable) {
      dispatcher.requestDeleteWorktree(repository, worktree.path)
      return
    }

    await dispatcher.switchWorktree(repository, worktree)
  }

  private onWorktreeContextMenu = (
    worktree: WorktreeEntry,
    event: React.MouseEvent<HTMLDivElement>
  ) => {
    event.preventDefault()

    const items = generateWorktreeContextMenuItems({
      path: worktree.path,
      isPinned: isWorktreePinned(worktree.path),
      onTogglePin: this.onTogglePin,
      alias: getWorktreeAlias(worktree.path),
      onChangeAlias: this.onChangeAlias,
      onSandboxRule: worktree.branch ? this.onSandboxRule : undefined,
      onRemoveAlias: this.onRemoveAlias,
      folderActions: this.props.getFolderActions(worktree.path),
      isMainWorktree: worktree.type === 'main',
      isLocked: worktree.isLocked,
      onRenameWorktree: this.onRenameWorktree,
      onRemoveWorktree: this.onRemoveWorktree,
    })

    showContextualMenu(items)
  }

  private onAliasChanged = () => this.forceUpdate()
  private onTogglePin = (path: string) => {
    setWorktreePinned(path, !isWorktreePinned(path))
    this.forceUpdate()
  }
  private onSandboxRule = (path: string) => {
    this.props.dispatcher.closeFoldout(FoldoutType.Worktree)
    this.props.dispatcher.showPopup({
      type: PopupType.SandboxRule,
      repository: this.props.repository,
      worktreePath: path,
      onChanged: () =>
        this.props.dispatcher.refreshRepository(this.props.repository),
    })
  }
  private onChangeAlias = (path: string) => {
    this.props.dispatcher.closeFoldout(FoldoutType.Worktree)
    this.props.dispatcher.showPopup({
      type: PopupType.ChangeWorktreeAlias,
      worktreePath: path,
      onAliasChanged: this.onAliasChanged,
    })
  }
  private onRemoveAlias = (path: string) => {
    setWorktreeAlias(path, null)
    this.onAliasChanged()
  }
  private getWorktrees = () =>
    this.props.worktrees.map(w => ({
      ...w,
      alias: getWorktreeAlias(w.path),
      isPinned: isWorktreePinned(w.path),
      hasUncommittedChanges:
        this.state.dirtyWorktrees?.repositoryPath ===
          this.props.repository.path &&
        this.state.dirtyWorktrees.paths.has(w.path),
    }))
  private onRenameWorktree = (path: string) => {
    this.props.dispatcher.closeFoldout(FoldoutType.Worktree)
    this.props.dispatcher.showPopup({
      type: PopupType.RenameWorktree,
      repository: this.props.repository,
      worktreePath: path,
    })
  }

  private onRemoveWorktree = (path: string) => {
    this.props.dispatcher.closeFoldout(FoldoutType.Worktree)
    this.props.dispatcher.requestDeleteWorktree(this.props.repository, path)
  }

  private onCreateNewWorktree = () => {
    this.props.dispatcher.closeFoldout(FoldoutType.Worktree)
    this.props.dispatcher.showPopup({
      type: PopupType.AddWorktree,
      repository: this.props.repository,
    })
  }

  private onContextMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    if (this.props.disabled) {
      return
    }

    const currentWorktree = this.getCurrentWorktree()
    if (currentWorktree === null) {
      return
    }

    const isMain = currentWorktree.type === 'main'

    const items = generateWorktreeContextMenuItems({
      path: currentWorktree.path,
      isPinned: isWorktreePinned(currentWorktree.path),
      onTogglePin: this.onTogglePin,
      alias: getWorktreeAlias(currentWorktree.path),
      onSandboxRule: currentWorktree.branch ? this.onSandboxRule : undefined,
      onChangeAlias: this.onChangeAlias,
      onRemoveAlias: this.onRemoveAlias,
      folderActions: this.props.getFolderActions(currentWorktree.path),
      isMainWorktree: isMain,
      isLocked: currentWorktree.isLocked,
      onRemoveWorktree: isMain ? undefined : this.onRemoveWorktree,
    })

    const newWorktreeItem: IMenuItem = {
      label: __DARWIN__ ? 'New Worktree…' : 'New worktree…',
      action: this.onCreateNewWorktree,
    }

    showContextualMenu([newWorktreeItem, { type: 'separator' }, ...items])
  }

  private onFilterTextChanged = (text: string) => {
    this.setState({ filterText: text })
  }

  private renderWorktreeFoldout = (): JSX.Element | null => {
    if (this.props.disabled) {
      return null
    }
    const worktrees = this.getWorktrees()
    const { branchCommitDates } = this.state

    return (
      <WorktreeList
        worktrees={
          branchCommitDates?.path === this.props.repository.path
            ? sortWorktreesByCommitDate(worktrees, branchCommitDates.dates)
            : worktrees
        }
        currentWorktree={this.getCurrentWorktree()}
        onWorktreeClick={this.onWorktreeClick}
        filterText={this.state.filterText}
        onFilterTextChanged={this.onFilterTextChanged}
        canCreateNewWorktree={true}
        onCreateNewWorktree={this.onCreateNewWorktree}
        onWorktreeContextMenu={this.onWorktreeContextMenu}
      />
    )
  }

  private getCurrentWorktree(): WorktreeEntry | null {
    const repoPath = this.props.repository.path
    return this.getWorktrees().find(wt => wt.path === repoPath) ?? null
  }

  private onResize = (width: number) => {
    this.props.dispatcher.setWorktreeDropdownWidth(width)
  }

  private onReset = () => {
    this.props.dispatcher.resetWorktreeDropdownWidth()
  }

  public render() {
    const { isOpen, enableFocusTrap, disabled } = this.props
    const currentState: DropdownState = isOpen && !disabled ? 'open' : 'closed'
    const currentWorktree = this.getCurrentWorktree()
    const title = currentWorktree
      ? getWorktreeDisplayName(currentWorktree)
      : this.props.repository.name
    const description = __DARWIN__ ? 'Current Worktree' : 'Current worktree'

    const toolbarDropdown = (
      <ToolbarDropdown
        className="worktree-button"
        icon={octicons.fileDirectory}
        title={title}
        description={description}
        tooltip={isOpen ? undefined : `Current worktree is ${title}`}
        onDropdownStateChanged={this.props.onDropDownStateChanged}
        onContextMenu={this.onContextMenu}
        dropdownContentRenderer={this.renderWorktreeFoldout}
        dropdownState={currentState}
        disabled={this.props.disabled}
        showDisclosureArrow={true}
        enableFocusTrap={enableFocusTrap}
        foldoutStyleOverrides={{
          width: this.props.worktreeDropdownWidth.value,
          maxWidth: this.props.worktreeDropdownWidth.max,
          minWidth: 365,
        }}
      />
    )

    return (
      <Resizable
        width={this.props.worktreeDropdownWidth.value}
        onReset={this.onReset}
        onResize={this.onResize}
        maximumWidth={this.props.worktreeDropdownWidth.max}
        minimumWidth={this.props.worktreeDropdownWidth.min}
        description="Current worktree dropdown button"
      >
        {toolbarDropdown}
      </Resizable>
    )
  }
}
