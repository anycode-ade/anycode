# Spec 001: Regular Idea Intake from `vipmax/aera`

- **Status:** Implemented
- **Issue:** #40
- **Area:** `workflow` | `docs`
- **Depends on:** None (parallel workflow track)
- **Blocks:** None

## 1. Problem & Goal

`vipmax/aera` is our sibling desktop ADE (Rust/GPUI) that ships frequent UX, ACP, and workflow improvements. Without a lightweight intake process, good ideas get missed or re-discovered ad hoc, while GPUI-specific features or items already implemented in Anycode create noise.

The goal is a simple, repeatable intake loop that reviews new `vipmax/aera` commits from a saved cursor, filters candidates against Anycode's actual codebase and product vector (`stability`, `performance`, `web-first + VPS`, `ACP`, `Any` orchestrator), and hands a concise shortlist over to a human maintainer for explicit approval before anything enters the backlog or starts implementation.

## 2. Non-Goals

- Creating GitHub Issues, drafting Specs, or moving the cursor past unreviewed ideas without explicit human sign-off.
- Automatically porting code or opening implementation PRs from `aera` commits.
- Running a 24/7 polling daemon or paid CI agent loop in Phase 1.
- Mirroring GPUI/desktop-only features or duplicating work already active in `origin/anycode-remote`.

## 3. Design & Contracts

- **Cursor & Decision Log (`docs/aera-intake.md`):**
  - Tracks one baseline commit SHA and date (initial baseline `97a9b52`, advanced to `8768641` after full `b345bef` through `8768641` inclusive audit on `2026-12-22`).
  - Records a compact table of reviewed ideas with status: `Adopted (Issue/Spec #)`, `Later`, or `Rejected (reason)` so agents never re-propose rejected or already-shipped items.
- **Intake Workflow (Manual / On-Demand Cadence):**
  1. Fetch commits from `vipmax/aera` newer than the saved cursor via `gh api "repos/vipmax/aera/compare/<cursor>...HEAD"` (read-only; fallback `gh api 'repos/vipmax/aera/commits?per_page=50'` if history is rebased/squashed).
  2. Keep only `feat`, `perf`, and high-signal `fix` commits; drop release bumps, CI/packaging tweaks, and GPUI-specific rendering fixes.
  3. Cross-check each remaining candidate against Anycode's current `main` (and active feature branches like `origin/anycode-remote`) to avoid duplicates.
  4. **Human approval gate:** Present a short ranked shortlist (`Direct Issue` vs `Spec Needed` vs `Skip`, with brief rationale and affected Anycode modules) to a human maintainer (`andreisfedotov` or `vipmax`). No Issue is created, no Spec is drafted, and no implementation begins until the maintainer approves each item (approve / defer to `Later` / reject).
  5. Only for explicitly approved items: create English GitHub Issues labeled `aera-intake` (plus `P1`/`P2` and `spec` when applicable), record all decisions (`Adopted`, `Later`, `Rejected`) in `docs/aera-intake.md`, and advance the cursor SHA via a PR.
- **UX / Automation Hook (Optional):**
  - Add a documented intake prompt/checklist inside `docs/aera-intake.md` (and optionally a `just aera-intake` command that prints commits since the recorded cursor).
- **Files / Packages Touched:**
  - `docs/specs/001-aera-idea-intake.md` (this spec)
  - `docs/aera-intake.md` (cursor, filter rules, initial decision log, prompt/CLI snippet)
  - Optional: `justfile` (read-only helper recipe to list new `aera` commits)

## 4. Performance & Footprint

Zero runtime impact on Anycode frontend, editor, or backend. Uses only read-only GitHub API queries on demand.

## 5. Acceptance Criteria

- [x] `docs/specs/001-aera-idea-intake.md` is reviewed and approved by a maintainer.
- [x] `docs/aera-intake.md` exists with saved cursor (`8768641`, `2026-12-21`) and initial triage entries linked to `#16`, `#41`–`#47`, `#51`, and `#53`–`#57`.
- [x] Documented filtering rules explicitly exclude GPUI-only changes, already-implemented features (`ProjectsPanel`, `HistoryPanel`, `AcpQueue`, checkpoints, templates, profiles), and active `anycode-remote` work.
- [x] Intake workflow enforces a human approval gate: candidates are handed to a maintainer with rationale, and only explicitly approved items become Issues/Specs.
- [x] Running the documented `gh api` command reproducibly lists commits after the saved cursor for the next triage pass.

## 6. Verification Plan

- [x] Verify `docs/aera-intake.md` links match real GitHub Issue numbers and `vipmax/aera` commit SHAs.
- [x] Run the documented `gh api` command once against `vipmax/aera` and confirm it succeeds read-only.
- [x] Pre-PR review check for scope, clarity, and public English.

## 7. X Launch Notes (Optional)

N/A (internal workflow spec).
