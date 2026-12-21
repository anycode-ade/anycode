# Spec 005: Basic Inline Merge Conflict Resolver

- **Status:** Approved
- **Issue:** #23
- **Area:** `editor` | `multibuffer` | `ui`
- **Depends on:** None (independent editor track)
- **Blocks:** None

## 1. Problem & Goal

Anycode highlights git merge conflicts in its diff/editor view, but users still have to manually delete `<<<<<<<`, `=======`, and `>>>>>>>` markers to resolve them.

The goal is lightweight, VS Code-style inline conflict resolution actions (`Accept Current`, `Accept Incoming`, `Accept Both`, `Compare` optional later) rendered directly above conflict blocks in `anycode-editor`.

## 2. Non-Goals

- Full 3-way merge editor window (`base` / `ours` / `theirs` panes) in v1.
- Automatic AI conflict resolution inside this spec.
- Rewriting non-conflict diff rendering logic.

## 3. Design & Contracts

- **UX / Behavior:**
  - Parse standard git conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`, and handle optional diff3 `|||||||`).
  - Render compact non-editable action bar above each conflict block:
    - `Accept Current` — keeps `ours` section and removes markers + `theirs`.
    - `Accept Incoming` — keeps `theirs` section and removes markers + `ours`.
    - `Accept Both` — keeps `ours` followed by `theirs` (preserving line endings) and removes markers.
  - Each resolve action is a single undoable edit in the editor history so `Cmd+Z` / `Ctrl+Z` restores the full conflict block cleanly.
  - Works smoothly with virtualized rendering (only visible conflict blocks render action widgets).
- **Files / Packages Touched:**
  - `anycode-editor/core/src/` (conflict parser helper + edit action)
  - `anycode-editor/core/src/renderer/` (virtualized inline action header rendering)
  - `anycode-editor/core/tests/*.test.ts` (parser & edit transformation tests)
  - `anycode/features/editor/` (optional styling / theme tokens)

## 4. Performance & Footprint

- Incremental / line-range conflict parsing on visible viewport or on edit only — avoid full-file rescan on every frame.
- Zero DOM churn when no conflict markers exist in the open buffer.

## 5. Acceptance Criteria

- [ ] Standard conflict blocks (and files with multiple conflicts) are parsed accurately, including EOF without trailing newline and `\r\n` line endings.
- [ ] `Accept Current`, `Accept Incoming`, and `Accept Both` produce exact expected text and remove all conflict markers.
- [ ] Each action is undoable in one step (`Undo` restores original markers and both sides).
- [ ] Malformed/unclosed markers are ignored safely without crashing or corrupting buffer text.
- [ ] Unit tests cover parser edge cases and resolution edits.

## 6. Verification Plan

- [ ] `cd anycode-editor/core && pnpm test -- --run`
- [ ] `pnpm test`
- [ ] `cd anycode && pnpm build`
- [ ] Manual browser check / `pnpm test:demo` on a file with 2+ conflicts, including undo/redo.

## 7. X Launch Notes (Optional)

N/A (expected table-stakes editor polish, mention in release notes).
