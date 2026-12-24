# `vipmax/aera` Idea Intake Log

This document tracks regular, human-gated idea intake from [`vipmax/aera`](https://github.com/vipmax/aera) per [Spec 001](specs/001-aera-idea-intake.md) (`#40`).

## Current Cursor

- **Last reviewed commit:** `8768641` (`2026-12-21`)
- **History reviewed:** Full repository history (`b345bef` through `8768641` inclusive, 232 commits)

## Next Intake Command (Read-Only)

Run from the workspace to inspect commits added to `vipmax/aera` after the saved cursor:

```sh
gh api "repos/vipmax/aera/compare/8768641...HEAD" \
  --jq '{ahead_by, commits: [.commits[] | {sha: .sha[0:7], date: .commit.author.date[0:10], msg: (.commit.message | split("\n")[0])}]}'
```

*(Fallback if history is squashed/rebased: `gh api "repos/vipmax/aera/commits?per_page=50" --jq '.[] | "\(.sha[0:7]) \(.commit.author.date[0:10]) \(.commit.message | split("\n")[0])"'`.)*

## Filtering Rules & Human Approval Gate

Before proposing any candidate to maintainers:

1. **Keep only high-signal changes:** `feat`, `perf`, and substantive UX/correctness `fix` commits.
2. **Exclude automatically:**
   - Release version bumps, packaging/DMG/DEB/Windows-installer tweaks, and CI-only adjustments.
   - GPUI / native-desktop-only rendering or platform fixes (e.g., 120Hz trackpad scroll, shaping cache, overlay scrollbars, Linux CSD, ConPTY/PSReadLine hacks, native OS keyring for Antigravity).
   - Features already verified in Anycode (`ProjectsPanel`, `HistoryPanel`, `ChangesPanel`, `AcpQueue`, `acp_history.rs` checkpoints/Undo, `acp_db.rs` zstd tool blob offloading, `wordDiff.ts`, `MermaidBlock.tsx` with zoom, `AcpEmptyPane.tsx` project picker, chat `Cmd+F` search, editor/multibuffer/terminal inline quoting, profiles/registry).
   - Work already active on `origin/anycode-remote` (remote daemon/SSH tunneling, git worktree management).
   - Items already recorded as `Adopted` or `Rejected` below (unless new evidence warrants revisiting).
3. **Human approval gate (mandatory):** Present a concise ranked shortlist with codebase-verified facts, counter-arguments, and unknowns (per `.agents/skills/product-analysis/SKILL.md`). **Do not** create GitHub Issues, draft Specs, or advance the cursor until a human maintainer explicitly approves each item.

## Decision Log

| Date | `aera` Source | Idea | Verdict | Tracking / Reason |
|---|---|---|---|---|
| 2026-12-21 | `a8daffd` | Intra-line (`1->1`) word diff highlighting | Already in Anycode | Verified in `anycode-editor/core/src/wordDiff.ts`; [#16](https://github.com/anycode-ade/anycode/issues/16) closed |
| 2026-12-21 | `9e5bc35` | Tool output blob offloading (SQLite zstd) | Already in Anycode | Verified in `anycode-backend/src/acp_db.rs` & `toolOutputCache` |
| 2026-12-21 | `ab0b49e` | Agent launch project picker | Already in Anycode | Verified in `anycode/components/agent/AcpEmptyPane.tsx` |
| 2026-12-21 | `28a5b34` | Cached Mermaid diagram rendering & zoom | Already in Anycode | Verified in `anycode/features/markdown/MermaidBlock.tsx` |
| 2026-12-21 | `60bb948`, `9afc2f0`, `28d6e45`, `5783730` | `ProjectsPanel` status polish & unified context menu | Adopted (Issue) | [#41](https://github.com/anycode-ade/anycode/issues/41) (note: permission approval pill excluded; auto-approve kept) |
| 2026-12-21 | `9e5bc35`, `05060d3`, `02d9810` | Session UX polish (rename, search, `Cmd+N`, elapsed timers) | Adopted (Issue) | [#42](https://github.com/anycode-ade/anycode/issues/42) |
| 2026-12-21 | `cbf7515` | Inline quoting in Markdown Preview & Global Search | Adopted (Issue) | [#43](https://github.com/anycode-ade/anycode/issues/43) |
| 2026-12-21 | `05060d3`, `b1cdd4a` | Inline URI/markdown images & gallery viewer | Adopted (Issue) | [#44](https://github.com/anycode-ade/anycode/issues/44) |
| 2026-12-21 | `b36523c`, `518fab7`, `227ff50` | Focus restore on panel hide, `Cmd+Backspace` everywhere, UI scale | Adopted (Issue) | [#45](https://github.com/anycode-ade/anycode/issues/45) |
| 2026-12-21 | `94fd41a`, `7f89b4d` | Reusable Agent Roles & prompt presets (`Append` / `Override`) | Adopted (Spec) | [Spec 002](specs/002-agent-roles-and-presets.md) / [#46](https://github.com/anycode-ade/anycode/issues/46) |
| 2026-12-21 | `43be688` | ACP v1 elicitation prompts & wizard UI | Adopted (Spec) | [Spec 004](specs/004-acp-v1-elicitation.md) / [#47](https://github.com/anycode-ade/anycode/issues/47) |
| 2026-12-22 | `a78a213` | Read-only Branch Compare (`base...HEAD`) in Changes & Multibuffer | Adopted (Spec) | [Spec 009](specs/009-branch-compare-review.md) / [#53](https://github.com/anycode-ade/anycode/issues/53) |
| 2026-12-22 | `src/global_search.rs` | Global Search & Replace across project files | Adopted (Spec) | [Spec 010](specs/010-global-search-and-replace.md) / [#54](https://github.com/anycode-ade/anycode/issues/54) |
| 2026-12-22 | `5e03bb4` | Double-`Escape` shortcut to stop streaming turn | Adopted (Issue) | [#55](https://github.com/anycode-ade/anycode/issues/55) (depends on [#39](https://github.com/anycode-ade/anycode/issues/39)) |
| 2026-12-22 | `9b8bb47` | Scrolling & search filter in model/config selector popover | Adopted (Issue) | [#56](https://github.com/anycode-ade/anycode/issues/56) |
| 2026-12-22 | `src/settings_view.rs` | Search filter in `SettingsPanel` | Adopted (Issue) | [#57](https://github.com/anycode-ade/anycode/issues/57) |
| 2026-12-22 | `35ebd02` | Agent completion alerts (sound / OS bounce) | Folded (Silent UI) | Folded quiet `Agent` panel header highlight + unfocused `document.title`/favicon badge into [Spec 007](specs/007-agent-monitoring-panel.md) / [#51](https://github.com/anycode-ade/anycode/issues/51); sound rejected |
| 2026-12-22 | `a74056e` | Interactive ACP permission cards | Rejected | Maintainer decision: keep `request_permission` auto-approved in `acp.rs` |
| 2026-12-22 | `db09db0`, `677b7ec` | Per-turn Edited Files summary cards (`turn_diff`) | Rejected | Existing `ChangesPanel` + tool diffs + `acp_history.rs` Undo are sufficient; high watcher complexity |
| 2026-12-22 | `crates/aera-multibuffer` | Side-by-side Split Diff mode in `anycode-editor` | Rejected | High implementation/maintenance cost in custom virtualized DOM editor; unified diff works better beside agent panels |
| 2026-12-22 | `e3d2788`, `43b0978` | Terminal Block Mode (`aera-terminal`) | Rejected | Heavy parallel terminal engine with high OS-specific maintenance; Anycode uses `wterm`/`ghostty` and focuses on ACP + editor |
| 2026-12-22 | `45824d8`, `555d10d` | Settings YAML import/export & SQLite UI panel persistence | Rejected | Keep per-origin `localStorage` for now; revisit only if cross-client friction emerges |
| 2026-12-22 | `a78a213`, `aa08bd7`, `fa4f041` | Git worktree UI & remote SSH daemon | Skipped (Active Track) | Already under active development on `origin/anycode-remote` |
| 2026-12-22 | `f9f0b32`, `fa04dd8`, `237204d`, `8768641` | 120Hz smooth scroll, shaping cache, Linux CSD, GPUI queue styling | Rejected | GPUI / native-desktop-specific; not applicable to Anycode's web frontend |
