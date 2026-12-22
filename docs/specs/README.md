# Anycode Spec Index & Product Tracks

This directory holds concise 1-page specs drafted from [`_template.md`](_template.md) for features, architecture changes, and major workflow/performance work.

**GitHub Issues** is the single source of truth for open tasks, assignees, and live status (tagged by `P0`–`P3` and `area:*`). Small bugs and self-contained polish tasks live directly in GitHub Issues without a spec file.

## Product Tracks

| Track | `area:*` Labels | What It Owns | Key Specs & Dependency Chains |
|---|---|---|---|
| **1. Orchestration & `Any`** | `area:agent` | Reliable agent control, reusable roles/presets, and the `Any` (`anygirl`) multi-agent orchestrator | `#39` (P0) + `Spec 002` (`#46`) → `Spec 003` (`#49`); `#39` → `#55` |
| **2. Agent Monitoring & Session UX** | `area:agent`, `area:ui` | Seeing which parallel agents need attention, session navigation, ACP v1 elicitation, and mobile access | `Spec 007` (`#51`) → `Spec 008` (`#52`); `Spec 004` (`#47`); `#41` / `#42` synergies |
| **3. Editor, Diff & Search** | `area:editor` | Tree-Sitter editor, multibuffer branch review, merge conflicts, and project-wide search & replace | `Spec 009` (`#53`), `Spec 010` (`#54`, soft: `#5`), `Spec 005` (`#23`) |
| **4. Terminal & Core UI** | `area:terminal`, `area:ui` | PTY lifecycle/recovery, macOS terminal keys, focus/scale ergonomics, and Settings UX | Tracked directly in GitHub Issues (`area:terminal` / `area:ui`) |
| **5. Engineering Workflow & SDLC** | `area:workflow` | Spec-driven discipline, `aera` idea intake, curated agent skills, `GLOSSARY.md`, and 2-axis Pre-PR review | `Spec 001` (`#40`, Implemented), `Spec 006` (`#48`) |

## Dependency Graph

```mermaid
flowchart LR
  subgraph T1["1. Orchestration & Any"]
    I39["#39 Stop/Cancel fix (P0)"] --> S003["Spec 003: Any Orchestrator v0 (P1, #49)"]
    I39 --> I55["#55 Double-Esc cancel (P2)"]
    S002["Spec 002: Agent Roles (P1, #46)"] --> S003
  end

  subgraph T2["2. Agent Monitoring & Session UX"]
    I41["#41 ProjectsPanel polish (P1)"] -.-> S004["Spec 004: ACP Elicitation (P2, #47)"]
    I41 -.-> S007["Spec 007: Monitoring Panel (P1, #51)"]
    S004 -.-> S007
    S007 --> S008["Spec 008: Mobile PWA (P3, #52)"]
  end

  subgraph T3["3. Editor, Diff & Search"]
    S009["Spec 009: Branch Compare (P2, #53)"]
    I5["#5 Match Case toggle (P1)"] -.-> S010["Spec 010: Search & Replace (P2, #54)"]
    S005["Spec 005: Merge Conflicts (P2, #23)"]
  end

  subgraph T5["5. Workflow & SDLC"]
    S001["Spec 001: aera Intake (Implemented, #40)"]
    S006["Spec 006: Skills & Glossary (P1, #48)"]
  end

  S006 -.-> S002
  S006 -.-> S003
```

- Solid arrows (`-->`) are hard prerequisites; dashed arrows (`-.->`) are soft synergies.
- **Unblocked high-leverage starting points (P0/P1):** `#39` (unblocks `Any` and `#55`), `Spec 002` (`#46`, second prerequisite for `Any`), `Spec 007` (`#51`, unblocks Mobile PWA), and `Spec 006` (`#48`, upgrades review/skills across all tracks).

## Specs

| Spec | Track | Title | Status | Priority | Issue | Depends on | Notes |
|---|---|---|---|---|---|---|---|
| [`001`](001-aera-idea-intake.md) | Workflow | Regular idea intake from `vipmax/aera` | Implemented | P1 | [#40](https://github.com/anycode-ade/anycode/issues/40) | — | Log & rules in [`docs/aera-intake.md`](../aera-intake.md); cursor `8768641` |
| [`002`](002-agent-roles-and-presets.md) | Orchestration | Reusable agent roles & prompt presets | Approved | P1 | [#46](https://github.com/anycode-ade/anycode/issues/46) | soft: Spec `006` (`#48`) | Extends `agentTemplatesStore.ts`; `append` / `override` prompt mode |
| [`003`](003-any-orchestrator-v0.md) | Orchestration | Any (`anygirl`) orchestrator v0 | Approved | P1 | [#49](https://github.com/anycode-ade/anycode/issues/49) | `#39`, Spec `002` (`#46`); soft: Spec `006` | Built-in Any avatars + Anya persona + worker orchestration + `draft_wait` |
| [`004`](004-acp-v1-elicitation.md) | Monitoring | ACP v1 elicitation prompts & wizard UI | Approved | P2 | [#47](https://github.com/anycode-ade/anycode/issues/47) | soft: `#41` | Adapted from `vipmax/aera`; not yet in `acp.rs` |
| [`005`](005-merge-conflict-resolver.md) | Editor | Basic inline merge conflict resolver | Approved | P2 | [#23](https://github.com/anycode-ade/anycode/issues/23) | — | Virtualized inline conflict actions in `anycode-editor` |
| [`006`](006-agent-skills-and-glossary.md) | Workflow | Curated agent skills, `GLOSSARY.md` & 2-axis review | Approved | P1 | [#48](https://github.com/anycode-ade/anycode/issues/48) | — | From `mattpocock/skills`; upgrades Pre-PR review & ticket/spec slicing |
| [`007`](007-agent-monitoring-panel.md) | Monitoring | Agent Monitoring Panel & tab attention indicators | Approved | P1 | [#51](https://github.com/anycode-ade/anycode/issues/51) | soft: `#41`, `#42`, Spec `004` | Compact dockable ACP monitor + `ToolbarTab`/`Agent` header indicators + quiet title/favicon badge |
| [`008`](008-mobile-pwa-mode.md) | Monitoring | Mobile Web / PWA mode | Approved | P3 | [#52](https://github.com/anycode-ade/anycode/issues/52) | Spec `007` (`#51`) | Lazy-loaded PWA for ACP sessions & read-only diffs over `--token` (independent of `Any`) |
| [`009`](009-branch-compare-review.md) | Editor | Read-only Branch Compare (`base...HEAD`) in Changes & Multibuffer | Approved | P2 | [#53](https://github.com/anycode-ade/anycode/issues/53) | — | Compare full branch diff against `main`/base branch in `ChangesPanel` + `MultibufferPanel` |
| [`010`](010-global-search-and-replace.md) | Editor | Global Search & Replace across project files | Approved | P2 | [#54](https://github.com/anycode-ade/anycode/issues/54) | soft: `#5` | Per-file & bulk Replace in `Search.tsx` with `AppState.file2code` open-buffer sync |

## Verified Existing Items (Do Not Re-Spec)

- **Tool output blob offloading:** Already implemented via SQLite zstd-compressed `tool_outputs` in `anycode-backend/src/acp_db.rs`, `onGetToolOutput`, and `toolOutputCache`.
- **Single-line (`1->1`) inline word diff:** Already implemented and tested in `anycode-editor/core/src/wordDiff.ts`, `diff.ts`, `renderer/LineRenderer.ts`, `renderer/DiffRenderer.ts`, `renderer/tokenSpans.ts`, and `anycode-editor/core/tests/wordDiff.test.ts`. Issue [#16](https://github.com/anycode-ade/anycode/issues/16) is closed.
- **Panels & agent building blocks:** `ProjectsPanel`, `HistoryPanel`, `ChangesPanel`, `AcpQueue`, checkpoints (`acp_history.rs`), editor/multibuffer/terminal quoting (`selectionQuoteStore.ts`), quick prompt templates (`agentTemplatesStore.ts`), agent launch project picker (`AcpEmptyPane.tsx`), Mermaid rendering with zoom (`MermaidBlock.tsx`), and profiles already exist.
- **Remote daemon / SSH & worktrees:** Active separately on `origin/anycode-remote`.

## Live Backlog (GitHub Issues)

Do not duplicate open GitHub Issues manually in this file. Query live open tasks directly via `gh`:

```sh
gh issue list --repo anycode-ade/anycode --state open --limit 100
```

Filter by track (`--label area:agent`, `area:editor`, `area:ui`, `area:terminal`, `area:workflow`) or priority (`--label P0`, `P1`, `P2`, `P3`).
