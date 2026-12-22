# Anycode Spec Index

This directory holds concise 1-page specs drafted from [`_template.md`](_template.md) for features, architecture changes, and major workflow/performance work.

GitHub Issues is the single source of truth for open tasks and priorities. Small bugs and self-contained polish tasks live directly in **GitHub Issues** (no spec file needed).

## Dependency Graph

```mermaid
flowchart LR
  I39["#39 fix(acp): reliable Stop/Cancel (P0)"] --> S003["Spec 003: Any (anygirl) Orchestrator v0 (P1, #49)"]
  I39 --> I55["#55 Double-Esc cancel in chat (P2)"]
  S002["Spec 002: Agent Roles & Presets (P1, #46)"] --> S003
  S006["Spec 006: Agent Skills, Glossary & 2-Axis Review (P1, #48)"] -.-> S002
  S006 -.-> S003
  I41["#41 Projects panel status polish (P1)"] -.-> S004["Spec 004: ACP v1 Elicitation (P2, #47)"]
  S001["Spec 001: aera Idea Intake (Implemented, #40)"]
  S005["Spec 005: Merge Conflict Resolver (P2, #23)"]
  S007["Spec 007: Agent Monitoring Panel (P1, #51)"] --> S008["Spec 008: Mobile Web / PWA Mode (P3, #52)"]
  I41 -.-> S007
  S004 -.-> S007
  S009["Spec 009: Branch Compare Review (P2, #53)"]
  I5["#5 Match Case (Aa) toggle (P1)"] -.-> S010["Spec 010: Global Search & Replace (P2, #54)"]
```

- Solid arrows (`-->`) are hard prerequisites; dashed arrows (`-.->`) are soft synergies/integrations.
- `Spec 002`, `Spec 005`, `Spec 006`, `Spec 007`, `Spec 009`, `Spec 010`, `#39`, `#5`, and `#11` can proceed independently in parallel.

## Specs

| Spec | Title | Status | Priority | Issue | Depends on | Notes |
|---|---|---|---|---|---|---|
| [`001`](001-aera-idea-intake.md) | Regular idea intake from `vipmax/aera` | Implemented | P1 | [#40](https://github.com/anycode-ade/anycode/issues/40) | — | Log & rules in [`docs/aera-intake.md`](../aera-intake.md); cursor `8768641` |
| [`002`](002-agent-roles-and-presets.md) | Reusable agent roles & prompt presets | Approved | P1 | [#46](https://github.com/anycode-ade/anycode/issues/46) | soft: Spec `006` (`#48`) | Extends `agentTemplatesStore.ts`; includes `append` / `override` prompt mode |
| [`003`](003-any-orchestrator-v0.md) | Any (`anygirl`) orchestrator v0 | Approved | P1 | [#49](https://github.com/anycode-ade/anycode/issues/49) | `#39`, Spec `002` (`#46`); soft: Spec `006` | Curated built-in Any avatars + Anya persona preset + worker orchestration + `draft_wait` |
| [`004`](004-acp-v1-elicitation.md) | ACP v1 elicitation prompts & wizard UI | Approved | P2 | [#47](https://github.com/anycode-ade/anycode/issues/47) | soft: `#41` | Adapted from `vipmax/aera`; not yet in `acp.rs` |
| [`005`](005-merge-conflict-resolver.md) | Basic inline merge conflict resolver | Approved | P2 | [#23](https://github.com/anycode-ade/anycode/issues/23) | — | Virtualized inline conflict actions in `anycode-editor` |
| [`006`](006-agent-skills-and-glossary.md) | Curated agent skills, `GLOSSARY.md` & 2-axis review | Approved | P1 | [#48](https://github.com/anycode-ade/anycode/issues/48) | — | From `mattpocock/skills`; upgrades Pre-PR review & ticket/spec slicing |
| [`007`](007-agent-monitoring-panel.md) | Agent Monitoring Panel & tab attention indicators | Approved | P1 | [#51](https://github.com/anycode-ade/anycode/issues/51) | soft: `#41`, `#42`, Spec `004` | Compact dockable ACP monitor + `ToolbarTab`/`Agent` header indicators + quiet title/favicon badge |
| [`008`](008-mobile-pwa-mode.md) | Mobile Web / PWA mode | Approved | P3 | [#52](https://github.com/anycode-ade/anycode/issues/52) | Spec `007` (`#51`) | Responsive lazy-loaded PWA for ACP sessions & diff review over existing `--token` (independent of `Any`) |
| [`009`](009-branch-compare-review.md) | Read-only Branch Compare (`base...HEAD`) in Changes & Multibuffer | Approved | P2 | [#53](https://github.com/anycode-ade/anycode/issues/53) | — | Compare full branch diff against `main`/base branch in `ChangesPanel` + `MultibufferPanel` |
| [`010`](010-global-search-and-replace.md) | Global Search & Replace across project files | Approved | P2 | [#54](https://github.com/anycode-ade/anycode/issues/54) | soft: `#5` | Per-file & bulk Replace in `Search.tsx` with open-buffer (`file2code`) synchronization |

## Verified Existing Items (Do Not Re-Spec)

- **Tool output blob offloading:** Already implemented via SQLite zstd-compressed `tool_outputs` in `anycode-backend/src/acp_db.rs`, `onGetToolOutput`, and `toolOutputCache`.
- **Single-line (`1->1`) inline word diff:** Already implemented and tested in `anycode-editor/core/src/wordDiff.ts`, `diff.ts`, `renderer/LineRenderer.ts`, `renderer/DiffRenderer.ts`, `renderer/tokenSpans.ts`, and `anycode-editor/core/tests/wordDiff.test.ts`. Issue [#16](https://github.com/anycode-ade/anycode/issues/16) is closed.
- **Panels & agent building blocks:** `ProjectsPanel`, `HistoryPanel`, `ChangesPanel`, `AcpQueue`, checkpoints (`acp_history.rs`), editor/multibuffer/terminal quoting (`selectionQuoteStore.ts`), quick prompt templates (`agentTemplatesStore.ts`), agent launch project picker (`AcpEmptyPane.tsx`), Mermaid rendering with zoom (`MermaidBlock.tsx`), and profiles already exist.
- **Remote daemon / SSH & worktrees:** Active separately on `origin/anycode-remote`.

## Open GitHub Issues (24 Open — `#40` closes with PR `#50`)

- **P0:** `#39` `fix(acp): stop/cancel button does not actually stop the running agent` (migrated from deleted `docs/bugs.md`)
- **P1:** `#5` (Match Case `Aa` toggle), `#11` (stale terminal UI after restart), `#40` (Spec 001 — closes on merge), `#41` (Projects panel status polish), `#42` (Session UX: rename, search, `Cmd+N`, elapsed timers), `#46` (Spec 002), `#48` (Spec 006), `#49` (Spec 003), `#51` (Spec 007)
- **P2:** `#17` (`Option+Arrow` in terminal), `#19` (added files in Changes — re-verify), `#22` (auto-close terminal on exit), `#23` (Spec 005), `#43` (inline quoting in Markdown Preview & Global Search), `#44` (inline URI/markdown images & gallery viewer), `#45` (focus restore, `Cmd+Backspace`, UI scale settings), `#47` (Spec 004), `#53` (Spec 009), `#54` (Spec 010), `#55` (Double-Esc cancel in chat), `#56` (model/config popover search & scroll), `#57` (`SettingsPanel` search filter)
- **P3:** `#52` (Spec 008)
