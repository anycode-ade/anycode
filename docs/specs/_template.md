# Spec NNN: <Short Feature or Change Title>

- **Status:** Draft | Approved | In Progress | Implemented
- **Issue:** #<issue-number>
- **Area:** `editor` | `multibuffer` | `agent` | `ui` | `backend` | `acp` | `lsp` | `terminal` | `desktop`

## 1. Problem & Goal

Describe the user or engineering problem in 2–4 sentences and the exact outcome this change achieves.

## 2. Non-Goals

Explicitly list what is out of scope to prevent scope creep.

- Non-goal 1
- Non-goal 2

## 3. Design & Contracts

Define concrete behavior before writing code:

- **UX / Behavior:** User-visible flow, states, shortcuts, and edge cases.
- **Protocol / API:** Socket.IO events, ACP messages, or TypeScript/Rust interfaces (if applicable).
- **Files / Packages Touched:** Expected modules to modify or add.

## 4. Performance & Footprint

Note any expected impact on editor rendering, scroll FPS, memory usage, bundle size, or startup time — and how regressions will be avoided.

## 5. Acceptance Criteria

Checkable conditions for "done":

- [ ] Criterion 1
- [ ] Criterion 2
- [ ] Criterion 3

## 6. Verification Plan

Exact automated and manual checks required before opening a PR:

- [ ] `pnpm test` (or `cd anycode-editor/core && pnpm test -- --run` for core-only changes)
- [ ] `cd anycode && pnpm build`
- [ ] `cd anycode-backend && cargo test` (and `rustfmt --edition 2024 --check` on touched Rust files)
- [ ] `pnpm test:demo` / manual browser or perf check (describe specific scenario)

## 7. X Launch Notes (Optional)

If this change is user-facing or has a measurable performance win, note the key angle for a short English X post (demo clip idea, before/after metrics, or web demo hook).
