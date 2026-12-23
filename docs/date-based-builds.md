# Date-based local builds

Run `build.cmd -NoLaunch` from Command Prompt or `./build.cmd -NoLaunch` from
PowerShell on Windows, or
`bash script/build-local.sh --no-launch` from Ubuntu WSL. These local build
entry points create versions such as `v2026.11.10_01`. Low-level npm
compile/build commands remain available without automatic tagging.
The Windows wrapper prefers PowerShell 7 when `pwsh.exe` is on PATH, otherwise
uses Windows PowerShell 5.1. Both hosts use the same build and SHA-256 logic.

Before compiling, `build.cmd` synchronizes dependencies with `npm ci` when either
dependency tree is missing or its successful-install fingerprint no longer
matches. The fingerprint includes both manifests and lockfiles, project npm
configuration, installation scripts, vendored package sources, Node/npm versions
and the platform and architecture. A successful installation writes local receipts
inside both `node_modules` directories; a missing receipt (including the first
build after a manual install), failed installation or changed installed lockfile
requires a fresh install. Unchanged dependencies are reused. This is a cache
check, not an exhaustive integrity audit of every installed file. It never
selects newer dependency versions or rewrites lockfiles deliberately.

Automatic synchronization supports npm 11.17+ (11.x) and npm 12.x. Both
package manifests explicitly approve reviewed, locked registry versions and
local vendor sources that need install scripts, while retaining the Koffi
denial. The builder checks both lockfiles for unreviewed scripts before
replacing either installation, and enables npm 12's strict script policy for
both installs. Review and update the relevant `allowScripts` entries when a
dependency with an install hook is added or upgraded. The builder never
disables npm 12's approval policy to make an install succeed.

Use `build.cmd -InstallDependencies` (WSL: `--install-dependencies`) to force a
fresh installation, or `-SkipDependencyCheck` (WSL: `--skip-dependency-check`)
to use manually managed dependencies without automatic synchronization. These
options cannot be combined and do not apply to `-LaunchOnly`. Submodule assets
must still be initialized separately (`git submodule update --init`); automatic
npm installs skip the root postinstall's submodule update to preserve local
submodule work. A per-checkout file lock prevents simultaneous local builds
from replacing each other's dependencies. Do not run manual npm installs or
other build commands concurrently with a local build.

Automatic installation refuses shared or linked dependency directories. Prepare
the owning checkout and use the skip option only when its dependencies match
this checkout. The skip option does not bypass the Electron and notification
prerequisite checks.

The installed notification dependency must also match this checkout's vendor
sources and its last successful native/TypeScript build. With automatic checks
enabled, a failed notification verification triggers a reinstall, even if the
fingerprint matches. To repair only the notification dependency, close active
builds and run `npm run repair:notifications` in the dependency-owning checkout.
The explicit repair copies only this vendor package's build inputs and runs its
existing install lifecycle; it does not reinstall the dependency graph or edit
lockfiles. Linked dependency trees and obsolete installed source files are
refused rather than overwritten; the latter require the normal fresh
dependency installation. Worktrees sharing dependencies must coordinate with
their owning checkout before repair.

The addon uses N-API 4, so the scoped repair can use host Node headers rather
than Electron-specific headers. It records the actual native target architecture
and hashes the emitted JavaScript, declarations and native binary after a
successful build. A failed or interrupted repair leaves the dependency
unverified. Toolchain/header downloads may be needed on a new machine; normal
node-gyp header-cache options remain available.

Production bundles are compiled by esbuild. The Windows local build stages
its resources under `out/local-build/` and packages them using the already
installed Electron runtime. Forge uses its own packaging entry points.

Renderer bundle analysis is off by default. Use `build.cmd -AnalyzeBundle -NoLaunch`
(WSL: `bash script/build-local.sh --analyze-bundle --no-launch`) to generate the
optional `renderer.report.html`. Low-level production commands accept
`DESKTOP_BUNDLE_ANALYZE=true`; only a trimmed, case-insensitive `true` enables
analysis. Unset, null, empty, false and invalid values disable it. The build
entry point restores the prior environment after success or failure. Report
generation still uses the existing staging/report location and packaging filter.

The local build entry point prints elapsed seconds for dependency preparation,
compilation and resource preparation (including Sass/license checks), package
copy/promotion, version
finalization and default-output housekeeping. Failed stages print `failed`
and preserve the existing failure result. Housekeeping remains best effort:
its warnings can accompany a completed timing line. Explicit output builds
skip default-output housekeeping; launch-only runs have no build timings.
These durations exclude prerequisite checks, launch and optional tests, and
are wall-clock stage durations.

Local packaging runs the staged bundled Git executable with `--version` before
promoting the package. Default-output housekeeping retains the previous
successful build for rollback and skips older packages used by running Git
Desktop processes. If a process's executable path cannot be inspected, older
packages are preserved. Close the older app and open the latest build after
building; recursive deletion of a running package can otherwise remove its Git
resources even when Windows keeps the app executable locked.

The date uses the Windows machine's local calendar. The counter starts at 01
each day and increments above the highest matching local tag across all
branches. It grows to 100 after 99. Tags are not fetched automatically; fetch
the team's tags before building if you need a shared sequence across machines.

A clean build displays the exact label in About. Electron's package version
uses `2026.11.10-build.1`, and Windows executable versions use
`2026.11.10.1`. Source package files are not rewritten or committed.

After packaging succeeds, the builder writes `build-info.json` beside
`dist/<version>/GitDesktop-win32-x64/GitDesktop.exe`, including the label, source commit,
dirty flag and executable SHA256, and creates a local annotated tag on the
source commit. Existing tags are never moved; concurrent tag collisions fail.
Tags are not pushed. Build failures do not create tags. `-Tests` runs the
optional unit suite after packaging/tagging, so a test failure can leave an
existing build tag; the tag records packaging, not test acceptance.

Uncommitted changes to build inputs require `build.cmd -AllowDirty` (WSL: `--allow-dirty`).
These previews show `v2026.11.10_01-dirty` and never create a release tag.
Unresolved conflicts are always rejected. The builder rejects changes to HEAD,
tracked diffs or untracked build inputs detected during packaging. Ignored files and
submodule contents are outside this source-state check; dependencies and static
assets must be prepared before building; the local wrapper prepares npm
dependencies automatically unless explicitly skipped. Avoid editing source during
a build.
Default output folders use the generated label, for example
`dist/v2026.11.11_01/GitDesktop-win32-x64/GitDesktop.exe` (or a `-dirty` label).
An older running build can stay open while a new version builds. A running app
using the selected output must be closed before that output can be replaced.
`-OutputDirectory dist/my-preview` retains an explicit output override.

After packaging and version finalization succeed, default outputs receive a
`.desktop-build-output.json` ownership receipt. The builder then attempts to
remove strictly older version folders with matching ownership and build receipts
from this checkout's `dist`. The immediately previous successful build, running
builds, current/equal/newer versions, legacy folders, explicit outputs and
unmarked folders are preserved. Linked folders or contents
are preserved. Locked files or other cleanup failures warn and leave the new
build successful. Explicitly reusing a formerly automatic folder removes its
cleanup ownership receipt. Existing custom output folders are not migrated or
deleted automatically.
Rebuilding an owned output revokes its completion marker before compilation;
the marker returns only after successful version finalization. A failed rebuild
is therefore excluded from automatic launch selection and cleanup.
If the default version path already exists without a completed ownership receipt
(including an interrupted build), the builder stops rather than replacing it.
Preserve that folder and choose an explicit output override to continue.

`-LaunchOnly` and `launch-github-desktop.cmd` select the highest completed default
version (latest build time breaks equal-version ties), with the legacy
`dist/GitDesktop-win32-x64/GitDesktop.exe` as a fallback. Use
`-LaunchOnly -OutputDirectory dist/my-preview` to select a custom output.
Launch-only runs do not allocate versions or clean older outputs.

Validate version/tag, output and dependency behavior without compiling the app:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File script/build-version-test.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File script/build-output-test.ps1
node --test script/build-dependencies-test.cjs
```

The validation uses a disposable local repository and does not modify this
checkout's tags or index.

Documentation-only edits do not block a tagged build or mark its source dirty.
This exclusion is limited to Markdown files under `docs/`, plus the exact prose
paths `AGENTS.md`, `README.md`, `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`,
`SECURITY.md`, `Codex-ToDo.md`, `TODO.md`, `.github/CONTRIBUTING.md`, and
`.github/copilot-instructions.md`. They are excluded consistently from the
initial dirty gate and the final source-state fingerprint. Markdown elsewhere,
non-Markdown files under `docs/`, source, assets, dependencies, configuration
and build tooling still count as build inputs. Staged, unstaged and untracked
changes count; moves check both the old and new paths. Conflicts in any path
still block builds. This rule applies only to local build identity; upstream
sync continues to require an entirely clean checkout, including documentation.
