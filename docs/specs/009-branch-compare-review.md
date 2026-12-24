# Spec 009: Read-Only Branch Compare (`base...HEAD`) in Changes & Multibuffer Review

- **Status:** Approved
- **Issue:** #53
- **Area:** `git` | `multibuffer` | `ui` | `backend`
- **Depends on:** None
- **Blocks:** None

## 1. Problem & Goal

Today, `ChangesPanel.tsx` and `MultibufferPanel.tsx` only inspect uncommitted working-tree changes relative to `HEAD` (`git:status` / `git:file-original`), while `HistoryPanel.tsx` inspects one commit at a time (`git:history-files` / `git:history-file`). Developers and maintainers reviewing a feature or agent branch before opening a PR cannot compare the full branch diff against a base branch (such as `main...HEAD`) inside Anycode's multibuffer diff viewer.

Adapted from `vipmax/aera` (`a78a213`), this spec adds a **read-only Branch Compare mode** (`base...HEAD`) directly into `ChangesPanel` and `MultibufferPanel`.

## 2. Non-Goals

- Editing files, staging/unstaging hunks, or reverting files while viewing a `base...HEAD` branch diff (Branch Compare is strictly read-only).
- Arbitrary two-ref comparison (`refA...refB`) or cross-repo diffs in v1 (always compares selected local/remote base branch against `HEAD`).
- Replacing the existing Working Tree mode in `ChangesPanel` or changing `git:checkout` branch switching behavior.
- Adding side-by-side Split Diff rendering (uses the existing unified/inline multibuffer diff modes).

## 3. Design & Contracts

- **UX / Behavior:**
  - Add a compact compare-target selector in `ChangesPanel` header alongside the existing current-branch switcher (`Working Tree` default vs `Compare: <base branch>`, defaulting to `main` / `master` when selected).
  - In **Working Tree** mode (default): behavior is 100% unchanged (stage, unstage, revert, commit, editable multibuffer review).
  - In **Branch Compare (`base...HEAD`)** mode:
    - Displays a clear read-only mode banner (`Comparing <base>...HEAD · Read-only`) with a one-click button to return to `Working Tree`.
    - Lists all files changed between `merge-base(<base>, HEAD)` and `HEAD` with status badges (`added`, `modified`, `deleted`, `renamed`) and `+/-` line stats.
    - Commit box, stage/unstage, and revert actions are hidden/disabled to prevent accidental mutations.
    - Clicking a file or **Review** opens the diff inside `MultibufferPanel` in read-only mode, comparing each file's `merge-base` content against its `HEAD` content (`FileSource` git revisions).
  - Switching branches or projects resets or refreshes Branch Compare cleanly; if the selected base ref no longer exists or has no common ancestor, display a clear inline error state.
- **Protocol / API:**
  - Add two Socket.IO events in `anycode-backend/src/handlers/git_handler.rs` (registered in `connection_handler.rs`):
    - `git:branch-diff-files` — request `{ project_id?: string, base_ref: string }`, ack `{ success, base_ref, merge_base, head, files: [{ path, old_path?, status, added, removed }], error? }`.
    - `git:branch-diff-file` — request `{ project_id?: string, base_ref: string, path: string, old_path?: string }`, ack `{ success, original_content, modified_content, binary?, error? }` (reads blobs at `merge-base` and `HEAD` without touching the working tree).
  - Validate `base_ref` strictly via git rev-parse / ref validation (never pass unchecked strings starting with `-` to git CLI or allow path traversal).
- **Files / Packages Touched:**
  - `anycode-backend/src/git.rs` (add `merge-base` resolution, three-dot diff file list + stats, and blob pair reader)
  - `anycode-backend/src/handlers/git_handler.rs` & `anycode-backend/src/handlers/connection_handler.rs` (register `git:branch-diff-files` and `git:branch-diff-file`)
  - `anycode/hooks/useGit.ts` (manage compare base state, fetch branch diff files/contents, clear on project switch)
  - `anycode/components/ChangesPanel.tsx` & `ChangesPanel.css` (compare selector, read-only banner, disable mutation controls in compare mode)
  - `anycode/features/editor/MultibufferPanel.tsx` & `EditorPanel.tsx` (enforce read-only guard when opening branch-compare files)
  - `anycode/demoSocket.ts` (mock handlers for demo mode)

## 4. Performance & Footprint

- Compute `merge-base` and file list once per selection (or on `HEAD` ref change) without polling; file contents are fetched lazily for visible/opened review files, matching existing `MultibufferPanel` virtualized rendering.
- Guard large/binary files using existing size/binary checks so huge generated artifacts cannot freeze the editor.

## 5. Acceptance Criteria

- [ ] Users can switch `ChangesPanel` between `Working Tree` (default) and `Compare: <base branch>` (`base...HEAD`).
- [ ] Opening Review or an individual file in Branch Compare mode renders the full `merge-base..HEAD` diff inside `MultibufferPanel` as read-only (no edits, staging, or reverts permitted).
- [ ] Switching back to `Working Tree` or changing projects restores normal editable diff and staging controls without stale state.
- [ ] Invalid refs, detached `HEAD`, or unrelated histories fail gracefully with an actionable error message.
- [ ] Backend tests cover `merge-base` resolution, added/modified/deleted/renamed files, and ref-injection rejection.

## 6. Verification Plan

- [ ] `cd anycode-backend && cargo test` (including new branch-compare tests in `git.rs` / `git_handler`)
- [ ] `rustfmt --edition 2024 --check` on touched `.rs` files
- [ ] `pnpm test`
- [ ] `cd anycode && pnpm build`
- [ ] `pnpm test:demo` / manual browser check: switch to a feature branch with commits ahead of `main`, select `Compare: main`, open Multibuffer Review, verify read-only diff and clean switch back to `Working Tree`.

## 7. X Launch Notes (Optional)

Review an entire agent branch (`main...HEAD`) inside Anycode's virtualized multibuffer diff viewer before opening a PR — no tab-switching to GitHub required.
