# Anycode Spec Index & Full Backlog

This directory holds concise 1-page specs drafted from [`_template.md`](_template.md) for features, architecture changes, and major workflow/performance work.

Small bugs and self-contained polish tasks live directly in **GitHub Issues** (no spec file needed).

## Dependency Graph

```mermaid
flowchart LR
  I39["#39 fix(acp): reliable Stop/Cancel (P0)"] --> S003["Spec 003: Any (anygirl) Orchestrator v0 (P1, #49)"]
  S002["Spec 002: Agent Roles & Presets (P1, #46)"] --> S003
  WT["Worktree creation/targeting UI (P1)"] -.-> S003
  S006["Spec 006: Agent Skills, Glossary & 2-Axis Review (P1, #48)"] -.-> S002
  S006 -.-> S003
  I41["#41 Projects panel status polish (P1)"] -.-> S004["Spec 004: ACP v1 Elicitation (P2, #47)"]
  S001["Spec 001: aera Idea Intake (P1, #40)"]
  S005["Spec 005: Merge Conflict Resolver (P2, #23)"]
  CI["CI & Engineering Guardrails (P1)"]
  S007["Spec 007: Agent Monitoring Panel (P1, #51)"] --> S008["Spec 008: Mobile Web / PWA Mode (P3, #52)"]
  S004 -.-> S007
```

- Solid arrows (`-->`) are hard prerequisites; dashed arrows (`-.->`) are soft synergies/integrations.
- `Spec 001`, `Spec 002`, `Spec 005`, `Spec 006`, `Spec 007`, `#39`, `#5`, and `#11` can proceed independently in parallel.

## Specs (Approved)

| Spec | Title | Status | Priority | Issue | Depends on | Notes |
|---|---|---|---|---|---|---|
| [`001`](001-aera-idea-intake.md) | Regular idea intake from `vipmax/aera` | Approved | P1 | [#40](https://github.com/anycode-ade/anycode/issues/40) | — | Parallel workflow track; **human approval gate**; cursor `97a9b52` |
| [`002`](002-agent-roles-and-presets.md) | Reusable agent roles & prompt presets | Approved | P1 | [#46](https://github.com/anycode-ade/anycode/issues/46) | soft: Spec `006` (`#48`) | Extends `agentTemplatesStore.ts`; foundation for SDD & Any |
| [`003`](003-any-orchestrator-v0.md) | Any (`anygirl`) orchestrator v0 | Approved | P1 | [#49](https://github.com/anycode-ade/anycode/issues/49) | `#39`, Spec `002` (`#46`); soft: Spec `006`, Worktree UI | Curated built-in Any avatars + Anya persona preset + worker orchestration |
| [`004`](004-acp-v1-elicitation.md) | ACP v1 elicitation prompts & wizard UI | Approved | P2 | [#47](https://github.com/anycode-ade/anycode/issues/47) | soft: `#41` | Adapted from `vipmax/aera`; not yet in `acp.rs` |
| [`005`](005-merge-conflict-resolver.md) | Basic inline merge conflict resolver | Approved | P2 | [#23](https://github.com/anycode-ade/anycode/issues/23) | — | Virtualized inline conflict actions in `anycode-editor` |
| [`006`](006-agent-skills-and-glossary.md) | Curated agent skills, `GLOSSARY.md` & 2-axis review | Approved | P1 | [#48](https://github.com/anycode-ade/anycode/issues/48) | — | From `mattpocock/skills`; upgrades Pre-PR review & ticket/spec slicing |
| [`007`](007-agent-monitoring-panel.md) | Agent Monitoring Panel & tab attention indicators | Approved | P1 | [#51](https://github.com/anycode-ade/anycode/issues/51) | soft: `#41`, `#42`, Spec `004` | Compact dockable ACP monitor + `hasUnread`/`needsAttention` on `ToolbarTab`; no Peek in v1 |
| [`008`](008-mobile-pwa-mode.md) | Mobile Web / PWA mode | Approved | P3 | [#52](https://github.com/anycode-ade/anycode/issues/52) | Spec `007` (`#51`) | Responsive lazy-loaded PWA for ACP sessions & diff review over existing `--token` (independent of `Any`) |

## Verified Existing Items (Do Not Re-Spec)

- **Tool output blob offloading:** Already implemented via SQLite zstd-compressed `tool_outputs` in `anycode-backend/src/acp_db.rs`, `onGetToolOutput`, and `toolOutputCache`.
- **Single-line (`1->1`) inline word diff:** Already implemented and tested in `anycode-editor/core/src/wordDiff.ts`, `diff.ts`, `renderer/LineRenderer.ts`, `renderer/DiffRenderer.ts`, `renderer/tokenSpans.ts`, and `anycode-editor/core/tests/wordDiff.test.ts`. Issue [#16](https://github.com/anycode-ade/anycode/issues/16) is closed (open a focused follow-up only if multi-line `N->M` hunk pairing is needed).
- **Panels & agent building blocks:** `ProjectsPanel`, `HistoryPanel`, `ChangesPanel`, `AcpQueue`, checkpoints (`acp_history.rs`), editor/multibuffer quoting (`selectionQuoteStore.ts`), quick prompt templates (`agentTemplatesStore.ts`), and profiles already exist.
- **Remote daemon / SSH mode:** Active separately on `origin/anycode-remote`.

## Open GitHub Issues (20 Open — No Spec Needed Unless Marked)

- **P0:** `#39` `fix(acp): stop/cancel button does not actually stop the running agent` (migrated from deleted `docs/bugs.md`)
- **P1:** `#5` (Match Case `Aa` toggle), `#11` (stale terminal UI after restart), `#40` (Spec 001), `#41` (Projects panel status polish), `#42` (Session UX: rename, search, `Cmd+N`, elapsed timers), `#46` (Spec 002), `#48` (Spec 006), `#49` (Spec 003), `#51` (Spec 007)
- **P2:** `#17` (`Option+Arrow` in terminal), `#18` (panel context menu — re-verify after `e2fffe1`), `#19` (added files in Changes — re-verify), `#22` (auto-close terminal on exit), `#23` (Spec 005), `#43` (inline quoting in Markdown Preview & Global Search), `#44` (inline URI/markdown images & gallery viewer), `#45` (focus restore, `Cmd+Backspace`, UI scale settings), `#47` (Spec 004)
- **P3:** `#52` (Spec 008)

## Additional Backlog Candidates (Captured — Promote to Issues on Approval)

### A. CI, Guardrails & Developer Ergonomics (from repo & `aera/AGENTS.md` audit)
- **P1 — PR CI Guardrails:** run root `pnpm test` (`vitest run`), run `pnpm test:demo` on PRs touching UI/editor, check `rustfmt --edition 2024 --check` on touched `.rs` files, validate Conventional Commit PR title, and evaluate a `tsc --noEmit` typecheck script (currently `build` runs `vite build` only).
- **P2 — `justfile` SDLC recipes:** `just verify` (targeted checks), `just worktree <slug>`, and `just aera-intake` (after Spec 001 approval).
- **P2 — Incremental Rust lint hardening:** tighten selected Clippy lints (`unwrap_used`, `dbg_macro`, `todo`, `missing_debug_implementations`) incrementally without unrelated churn.
- **P2 — Test isolation audit:** verify unit/integration tests never read or mutate real user DB/profile directories on disk (always temp dirs or in-memory SQLite).

### B. Additional `vipmax/aera`-derived Product Items (not yet covered by `#41`–`#45`)
- **P1 — Git worktree creation & targeting UI:** add backend worktree helpers in `anycode-backend/src/git.rs` (currently only branch operations and `has_worktree_changes` exist) and expose worktree create/switch/target-session UI (soft synergy with `Spec 003` Any workflows).
- **P2 — Multibuffer thoughts & avatar context menu with timestamps:** complement `#42` (elapsed timers, rename, search, `Cmd+N`).
- **P2 — Split diff view toggle (`unified` vs `split`):** add optional split diff mode in `anycode-editor` / multibuffer.
- **P2 — Config/model popover search & scrolling:** improve usability when agents expose long model/config lists.
- **P2 — Smooth scroll toggle:** user setting for eased/120fps scrolling behavior.
- **P2 — Agent launch project picker:** choose target local/remote project or worktree directly when starting a new agent session.
- **P2 — Multi-line (`N->M`) word diff pairing (optional follow-up to closed `#16`):** only if real-world diffs show painful multi-line modified hunks.

### C. `Any` & Agentic SDLC Dogfooding (v1+ — Parked After `Spec 003` v0)
- **Any multi-expression portrait set & subtle state rings** (`idle`, `planning`, `waiting`, `review ready`, `error`).
- **In-app worker dependency graph / task board** (visualize parent `Any` session, child workers, and `Depends on` / `Blocks` state).
- **Spec & acceptance criteria side-by-side with multibuffer diff** (dogfooding SDD directly inside Anycode).
- **Scheduled / overnight autonomous loop (Stage 2)** with strict daily task, iteration, and token caps (explicitly deferred until Stage 1 manual loop consistently yields clean PRs).

### D. Optional Extra Skills (`mattpocock/skills` Phase 2 — Parked)
- `prototype`, `wayfinder`, `handoff`, `research`, `wizard`, `teach`, `ask-matt`, `wait-what` (adopt individually only when a real need arises).
