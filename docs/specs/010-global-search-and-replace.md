# Spec 010: Global Search & Replace Across Project Files

- **Status:** Approved
- **Issue:** #54
- **Area:** `ui` | `backend` | `editor`
- **Depends on:** None (soft synergy with `#5` Match Case `Aa` toggle)
- **Blocks:** None

## 1. Problem & Goal

Anycode's global search (`Search.tsx`, `useSearch.ts`, `anycode-backend/src/search.rs`, `search_handler.rs`) supports streaming search matches across project files (`search:start` / `search:cancel`), but has no replace capability. Routine multi-file string, config, and documentation updates currently require external tools or spending agent tokens.

Adapted from `vipmax/aera` (`src/global_search.rs`), this spec adds **Global Search & Replace** directly to the `Search` panel with safe synchronization against open in-memory editor buffers.

## 2. Non-Goals

- Semantic / AST-aware refactoring (handled by LSP rename or ACP agents).
- Regex capture-group templating (`$1`, `$2`) or multiline regex replace in v1 (literal text replacement first; regex mode can be a clean follow-up).
- Cross-project replacement across multiple workspace roots in a single click (scoped to the active search project).
- Full workspace-wide transactional undo stack across closed files on disk (git checkout/revert covers closed files; open editor buffers preserve per-buffer undo).

## 3. Design & Contracts

- **UX / Behavior:**
  - Add a collapsible **Replace** input row directly below the search input in `Search.tsx` (toggled via chevron button or `Cmd/Ctrl+Shift+H`).
  - Show a concise inline preview on matched lines (`old` → `new`) when Replace mode is open and the replacement field is active.
  - Provide two explicit actions:
    - **Replace in File** (per-file action button on hover/header) — replaces all matches in that file immediately.
    - **Replace All** — replaces matches across all matched files in the current project; displays a lightweight inline confirmation when more than 1 file will be modified (e.g., *"Replace 42 matches across 9 files?"*).
  - Respect active search options (e.g., `match_case` once `#5` lands), existing ignore rules (`is_search_ignored_dir` / `is_ignored_path`), and binary/oversized file guards.
  - After replacement completes, refresh search results and report summary (`Replaced N matches in M files` + any skipped/errored files).
- **Open Buffer Synchronization (Critical Correctness Invariant):**
  - On the backend, `AppState.file2code` holds live in-memory `Code` buffers for currently open files.
  - For each target file during `search:replace`:
    - If the file is open in `file2code`, apply edits through the in-memory `Code` buffer (computing exact text edits so connected editors receive `watcher:edits` / synced buffer state cleanly and never lose unsaved edits or desync line offsets), then persist if clean (or mark dirty consistently with Anycode's editor save model).
    - If the file is not open in `file2code`, perform an atomic UTF-8 file write (temp file + rename, preserving permissions) and let the filesystem watcher update git/changes state.
    - Skip binary/non-UTF-8 files and report them in `skipped_files` rather than corrupting them.
- **Protocol / API:**
  - Add Socket.IO event `search:replace` in `anycode-backend/src/handlers/search_handler.rs` (registered in `connection_handler.rs`):
    ```ts
    interface SearchReplaceRequest {
      project_id?: string;
      pattern: string;
      replacement: string;
      paths?: string[]; // optional subset (e.g. single-file replace); omit for all matched project files
      match_case?: boolean; // aligns with #5
    }

    interface SearchReplaceResponse {
      success: boolean;
      replaced_matches: number;
      replaced_files: number;
      skipped_files?: { path: string; reason: string }[];
      error?: string;
    }
    ```
  - Enforce workspace root boundary checks (`canonicalize` / path containment) on every target path so `search:replace` can never modify files outside the selected project root.
- **Files / Packages Touched:**
  - `anycode-backend/src/search.rs` (literal match & replace helper with UTF-8 / binary / ignore guards)
  - `anycode-backend/src/handlers/search_handler.rs` & `anycode-backend/src/handlers/connection_handler.rs` (`handle_search_replace` + `file2code` sync + path containment check)
  - `anycode/hooks/useSearch.ts` (emit `search:replace`, handle summary & refresh)
  - `anycode/components/Search.tsx` & `Search.css` (Replace input toggle, inline match preview, per-file replace & confirmed Replace All)
  - `anycode/demoSocket.ts` (in-memory `search:replace` mock for demo mode)

## 4. Performance & Footprint

- Bulk file replacement runs off the Tokio async executor via `spawn_blocking` (bounded concurrency) without holding `AppState.file2code` mutex across disk I/O.
- Frontend search result list stays virtualized; inline replacement previews compute only for currently visible rows.

## 5. Acceptance Criteria

- [ ] Users can toggle Replace mode in `Search.tsx` (`Cmd/Ctrl+Shift+H` or chevron) and preview replacements on visible matches.
- [ ] Per-file replace and confirmed multi-file Replace All accurately update target files and refresh the search results list.
- [ ] Replacing text in a file currently open in the editor updates the open buffer cleanly without desyncing cursor/editor state or corrupting unsaved work.
- [ ] Binary files, ignored paths, and paths outside the project root are safely skipped/rejected.
- [ ] Backend and frontend unit tests cover literal replacement, empty replacement (deletion), open-buffer synchronization, path-traversal rejection, and binary file skipping.

## 6. Verification Plan

- [ ] `cd anycode-backend && cargo test` (including new `search` and `search_handler` replace tests)
- [ ] `rustfmt --edition 2024 --check` on touched `.rs` files
- [ ] `pnpm test`
- [ ] `cd anycode && pnpm build`
- [ ] `pnpm test:demo` / manual browser check: search a string appearing in both an open file and a closed file, run Replace in File and Replace All, verify editor buffer sync and `ChangesPanel` diff.

## 7. X Launch Notes (Optional)

Fast, project-wide Search & Replace right inside Anycode — with live open-buffer sync and zero wasted agent tokens for routine edits.
