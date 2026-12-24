# AGENTS.md

This file provides guidance for AI coding agents and contributors working on Anycode.

## Project Overview

Anycode is a web-first Agentic Development Environment (ADE) with a Rust backend and React frontend, focused on performance, lightweight footprint, stability, and human-agent collaboration. It provides a custom Tree-Sitter editor with multibuffer diff support, file management, terminal emulation, LSP integration, and AI agent integration via the Agent Client Protocol (ACP).

## Repository Structure

```text
anycode/
├── anycode/                  # Main React + Vite frontend app (web + Tauri desktop + demo mode)
├── anycode-agent/            # Standalone React ACP agent chat UI package (slot architecture)
├── anycode-editor/
│   ├── core/                 # Core editor engine (TypeScript, web-tree-sitter, vscode-textbuffer)
│   ├── react/                # React wrapper for anycode-editor
│   └── example/              # Standalone editor example (excluded from pnpm workspace)
├── anycode-backend/          # Rust backend (Axum, Tokio, Socket.IO, PTY, LSP, ACP)
├── docs/
│   └── specs/                # Feature & architecture specifications (NNN-slug.md)
└── themes/                   # Editor & UI themes
```

## Tech Stack

### Frontend
- React 19, TypeScript, Vite, pnpm workspaces
- `web-tree-sitter` (WASM) + `vscode-textbuffer` for custom virtualized editor (`anycode-editor/core`)
- `dockview` for multi-panel layout
- `socket.io-client` for WebSocket communication
- `wterm` (`@wterm/dom`, `@wterm/ghostty`) for terminal emulation
- `vitest` (unit tests) and `@playwright/test` (demo E2E tests)
- Tauri v3 alpha for optional native desktop wrapper

### Backend
- Rust with Axum web framework and Tokio async runtime
- `socketioxide` for real-time bidirectional Socket.IO communication
- `notify` for file system watching
- LSP client and ACP client implementations

## Development Workflow (Spec-Driven)

### 1. Public Language Policy
Anycode is an international project. All public artifacts — code, comments, specs, Issues, PR descriptions, commit messages, documentation, and X post drafts — **must be written in English**.

### 2. Git, Branches, and Merging
- **Never commit or push directly to `main`**, even for one-line fixes or documentation updates.
- Every change goes through a dedicated branch and Pull Request:
  - `feat/<slug>` — new features
  - `fix/<slug>` — bug fixes
  - `perf/<slug>` — performance improvements
  - `refactor/<slug>` — structural refactoring without behavior change
  - `docs/<slug>` — documentation and specifications
  - `chore/<slug>` — tooling, CI, dependencies
  - `agent/<issue-id>-<slug>` — autonomous/worktree agent tasks
- Use isolated `git worktree` checkouts for parallel or background agent work.
- Follow **Conventional Commits** (`type(scope): summary`), where `scope` is typically `editor`, `multibuffer`, `agent`, `ui`, `backend`, `acp`, `lsp`, `terminal`, `desktop`, `docs`, or `ci`.
- Pull Requests are merged via **Squash and merge** only. Keep PRs focused on one logical increment.

### 3. Board and Specifications
- **GitHub Issues / Project Board** is the source of truth for task status, assignees, and priority (interact via `gh` CLI when available; issues are labeled by `P0`–`P3` and `area:*`).
- **Features, architecture, and major perf changes** start with a concise 1-page spec in `docs/specs/NNN-slug.md` based on `docs/specs/_template.md`.
  - Agents draft specs from human requirements after inspecting the codebase.
  - A human maintainer approves the spec before implementation begins.
- **Small bugs and maintenance tasks** do not need a separate spec — use a clear GitHub Issue with reproduction steps and acceptance criteria.
- **Task status / roadmap summaries:** When asked what tasks exist or what to work on next, combine `docs/specs/README.md` (Product Tracks & Dependency Graph) with live `gh issue list --state open`. Group tasks by **Product Track**, highlight **dependency/blocker chains** (what unblocks what, plus active assignees/PRs), and recommend 2–3 concrete next picks with clear rationale instead of dumping a flat list of issue numbers.

### 4. Verification Loop (Required Before Review)
Before requesting review or opening a PR, run the checks relevant to the touched packages and fix failures from real logs:

```bash
# Root Vitest suite (includes workspace and anycode-editor/core tests)
pnpm test

# Core editor library tests only (matches CI)
cd anycode-editor/core && pnpm test -- --run

# Frontend production build (also copies assets to anycode-backend/dist)
cd anycode && pnpm build

# Demo Playwright tests (when touching UI, editor rendering, or demo mode)
pnpm test:demo

# Backend tests (check formatting on touched Rust files only — avoid repo-wide formatting diffs)
cd anycode-backend && cargo test
rustfmt --edition 2024 --check <touched .rs files>
```

Do not treat a task as complete based on reasoning alone; report the exact commands run and their results.

### 5. Pre-PR Reviewer Subagent (Required Before Opening PR)
Before submitting a PR for human review, run an independent reviewer subagent with a clean context on `git diff main...HEAD`. The reviewer checks:
1. Alignment with the approved spec or Issue (no unrequested scope creep).
2. Correctness, edge cases, concurrency/async races, and error handling.
3. Performance and footprint (especially virtual rendering, DOM churn, scroll perf, WebSocket/ACP traffic).
4. Test coverage and verification results.
5. Clarity and correctness of public English in docs, comments, and PR text.

Resolve all blocking findings and re-verify before handing the PR to human maintainers for final approval.

### 6. Build in Public (X Drafts)
For significant user-facing features or measurable performance wins, include a short English X post draft in the PR description (concise hook, real numbers or short demo scenario, and web demo link when relevant). Human maintainers review and publish.

## Development Commands

```bash
# Workspace install
pnpm install

# Frontend dev & build
pnpm --filter anycode dev          # Dev server (localhost:5173)
pnpm dev:demo                      # Browser demo mode (no backend required)
pnpm build                         # Production build -> anycode-backend/dist

# Tests
pnpm test                          # Root vitest suite
cd anycode-editor/core && pnpm test -- --run
pnpm test:demo                     # Playwright demo E2E tests

# Backend
cd anycode-backend && cargo run
cd anycode-backend && cargo build --release
cd anycode-backend && cargo test

# Desktop (Tauri)
pnpm tauri:dev
pnpm tauri:build
```

Common shortcuts are also defined in `justfile` (`just --list`).

## Key Files

### Frontend (`anycode/`)
- `App.tsx` — Main React component and application state
- `types.ts` — Shared frontend TypeScript interfaces
- `agents.ts` — AI agent configuration
- `workspace.ts` — Multi-root workspace helpers
- `demoSocket.ts` — In-browser mock socket for demo mode
- `components/`, `features/`, `hooks/` — Editor, agent, terminal, feature modules, and React hooks

### Agent UI Package (`anycode-agent/src/`)
- Standalone React ACP session UI using slot-based Inversion of Control (`AgentSession`, custom code/diff/terminal/avatar slots).

### Core Editor (`anycode-editor/core/src/`)
- `editor.ts` — Main editor class
- `multibuffer.ts` — Multibuffer document and multi-file diff coordination
- `renderer/` — Virtualized DOM rendering engine (`Renderer.ts`, `LineRenderer.ts`, `DiffRenderer.ts`, `StickyHeaderRenderer.ts`)
- `code.ts` — Text model and code manipulation
- `actions.ts` — Editor actions and commands
- `diff.ts` — Line diffing and focused diff mode
- `langs/` — Tree-Sitter language configurations

### Backend (`anycode-backend/src/`)
- `main.rs` / `lib.rs` — CLI bootstrap (`main.rs`) and Axum + Socket.IO server setup (`lib.rs`)
- `app_state.rs` — Shared state (`Arc<AppState>`)
- `config.rs` / `anycode-backend/config.toml` — Language, file type, and LSP server configuration
- `workspace.rs` — Workspace management
- `acp.rs`, `acp_db.rs`, `acp_fs.rs`, `acp_registry.rs`, `acp_terminal.rs` — ACP client, persistence, registry, and terminal integration
- `lsp.rs` — LSP process lifecycle
- `terminal.rs` — PTY management
- `git.rs`, `diff.rs`, `search.rs` — Git status/diff and workspace search
- `handlers/` — Socket.IO event registration (`connection_handler.rs`) and handlers (`acp_handler.rs`, `auth_handler.rs`, `git_handler.rs`, `io_handler.rs`, `lsp_handler.rs`, `search_handler.rs`, `terminal_handler.rs`, `watch_handler.rs`, `workspace_handler.rs`, etc.)

## Architecture Notes

### Communication
All frontend-backend communication uses Socket.IO WebSockets with colon-separated event namespaces (REST is not used for workspace operations):
- File I/O: `file:open`, `file:save`, `file:create`, `file:delete`
- LSP: `lsp:completion`, `lsp:definition`, `lsp:hover`, `lsp:references`
- Terminal: `terminal:start`, `terminal:input`, `terminal:resize`
- ACP: `acp:start`, `acp:stop`, `acp:prompt`, `acp:message` (server -> client)

### Editor Architecture
The editor uses virtualized rendering for speed and low memory overhead:
1. `vscode-textbuffer` stores document text.
2. `web-tree-sitter` incrementally parses code into an AST.
3. Only visible lines (plus a small buffer) are rendered into the DOM.
4. Preserve low DOM churn and smooth scrolling on large files and multibuffers.

## Code Style

### TypeScript / React
- Functional components with hooks
- TypeScript strict mode
- Keep components and editor hot paths allocation-light

### Rust
- Standard formatting (`rustfmt --edition 2024` on touched files; avoid unrelated repo-wide formatting diffs)
- Error handling with `anyhow`
- Async/await with Tokio; avoid holding mutexes across blocking I/O

## Common Tasks

### Adding a new Socket.IO event
1. Define the handler in the appropriate `anycode-backend/src/handlers/*.rs` file.
2. Register the `socket.on(...)` listener in `setup_socket` inside `anycode-backend/src/handlers/connection_handler.rs`.
3. Add matching emit/listener wiring on the frontend (and mock handling in `anycode/demoSocket.ts` if applicable to demo mode).

### Adding LSP support for a new language
1. Add the language server command and file extension mapping in `anycode-backend/config.toml` (loaded by `anycode-backend/src/config.rs` and used by `anycode-backend/src/lsp.rs`).
2. Add the Tree-Sitter language config in `anycode-editor/core/src/langs/`.
3. Verify the extension-to-language mapping on both frontend and backend.

### Adding a new AI agent
1. Add agent configuration in `anycode/agents.ts` (and backend registry if applicable).
2. Verify ACP compatibility in `anycode-backend/src/acp.rs`.

## Important Considerations

- The editor is custom-built (not Monaco/CodeMirror) — changes require understanding Tree-Sitter incremental parsing and virtual rendering.
- Keep Anycode lightweight and fast; avoid introducing heavy dependencies or performance regressions in editor rendering, scrolling, or startup.
- In production, the Rust backend serves the built frontend from `anycode-backend/dist/`.
- LSP processes are spawned per project root and language, and reused across files within that project.
