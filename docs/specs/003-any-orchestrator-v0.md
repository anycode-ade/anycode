# Spec 003: Any (anygirl) Orchestrator v0

- **Status:** Approved
- **Issue:** #49
- **Area:** `agent` | `ui` | `acp` | `backend`
- **Depends on:** #39 (reliable Stop/Cancel), Spec 002 / #46 (Agent Roles & Presets) (soft synergy: Spec 006 / #48, Git worktree UI)
- **Blocks:** None

## 1. Problem & Goal

Working with multiple parallel coding agents quickly turns into manual babysitting across tabs. Anycode's product direction adds **Any** (`anygirl`) — a calm, pragmatic engineering orchestrator sitting in a clean layer:

`Human <-> Any <-> ACP coding agents`

The user talks to Any and makes key decisions; Any breaks down tasks, dispatches ACP coding sessions (reusing Agent Roles from Spec 002), tracks progress, and brings diffs/results back for human review.

## 2. Non-Goals

- 24/7 unattended background pipelines or paid cloud execution loops in v0.
- Replacing `anycode-agent`'s slot-based architecture or locking users into a single LLM vendor (do not hardcode Any's image/persona inside `anycode-agent` core).
- Intrusive floating mascot overlays, heavy idle animations, or fake roleplay fluff — Any's persona is a calm, sharp, pragmatic woman engineer (consistent with the `ANYFUTURE` character direction).
- Full autonomous merging to `main`.

## 3. Design & Contracts

- **Visual & Persona (v0):**
  - **Visual:** Display a clean, canonical **Any (Anya)** face avatar in the chat header and assistant messages via the existing `anycode-agent` `Avatar` slot (`AcpAvatarProps`), sourced from approved Anycode brand assets (`anycode` app layer, not hardcoded into `anycode-agent`). Keep a subtle status indicator (idle / planning / waiting / review ready); multi-expression portraits and motion can follow in v1.
  - **Persona / System Prompt:** Ship a built-in role preset (via Spec 002) establishing her identity as **Any (Anya)** — a direct, observant, pragmatic woman engineer coordinating the user's coding agents. She communicates clearly in the user's language, keeps updates concise, pushes back constructively when a plan has gaps, and avoids sycophancy or noisy roleplay.
  - Users can switch Any's portrait among a **curated set of built-in avatar presets** (e.g., canonical Any portraits + a minimal neutral option if someone prefers plain UI) — no custom file upload/crop needed in v0. Persona can be edited via the role preset.
- **UX / Behavior:**
  - Any runs as a dedicated ACP session mode/panel using existing `anycode-agent` slots (`Avatar`, `CodeBlock`, `DiffBlock`, `TerminalView`).
  - Clear visual states: idle, planning/decomposing, waiting on worker agents, awaiting human approval/review, completed.
  - Worker handoff flow:
    1. User gives Any a goal or Issue/spec reference.
    2. Any proposes a short plan / task split and asks for confirmation before spawning work.
    3. Any starts or reuses one or more worker ACP sessions (optionally scoped to a role from Spec 002 and/or a git worktree).
    4. Any surfaces concise status updates and links directly to each worker's session and diff review.
    5. **Draft-safe worker reporting (`draft_wait`):** when a background worker finishes and delivers a report into an active session while the human is actively typing an unsent prompt draft, hold automatic insertion (or surface a non-blocking banner) instead of overwriting or prematurely submitting the draft.
  - Any never commits/merges to `main` or bypasses human sign-off.
- **Protocol / API:**
  - Build on existing Socket.IO namespaces (`acp:*`) and `AgentSession` props in `anycode-agent`.
  - Add minimal coordination metadata linking parent orchestrator session ID to child worker session IDs (`parent_session_id`, `role_id`, `worktree_path`).
  - Reuse existing `acp:stop` / `acp:cancel` semantics (depends on fixing `#39` first).
- **Files / Packages Touched:**
  - `anycode-agent/src/` (keep standalone; extend only slot-compatible props if needed)
  - `anycode/features/agents/` (orchestrator session wiring, avatar slot, worker status cards)
  - `anycode/hooks/useAgents.ts` (parent/child session linking)
  - `anycode-backend/src/acp.rs`, `anycode-backend/src/acp_db.rs`, `anycode-backend/src/handlers/acp_handler.rs` (optional persisted parent-child metadata)

## 4. Performance & Footprint

- Reuse existing virtualized message rendering, `toolOutputCache`, and lazy-loaded `tool_outputs` SQLite blobs.
- Keep worker status aggregation event-driven (no polling loops or extra high-frequency WebSocket broadcasts).

## 5. Acceptance Criteria

- [ ] Prerequisite `#39` (reliable Stop/Cancel) is fixed before v0 ships.
- [ ] User can open an `Any` orchestrator session featuring her canonical face avatar (via `Avatar` slot) and built-in Anya engineering persona preset (via Spec 002).
- [ ] Any can propose a task breakdown and spawn at least one tracked worker ACP session linked back to the parent session.
- [ ] Stopping/cancelling the orchestrator clearly indicates state of active child workers.
- [ ] Clicking a worker summary opens its session/diff directly in Anycode.
- [ ] User can choose among curated built-in Any avatar presets (no custom upload in v0); `anycode-agent` remains standalone via the `Avatar` slot.

## 6. Verification Plan

- [ ] `pnpm test`
- [ ] `cd anycode && pnpm build`
- [ ] `cd anycode-backend && cargo test` (and `rustfmt --edition 2024 --check` on touched `.rs` files)
- [ ] End-to-end demo/manual scenario: start Any session, decompose a task into 2 workers, inspect status & diff links, verify cancellation behavior.

## 7. X Launch Notes (Optional)

Meet Any — a calm, pragmatic orchestrator inside Anycode that coordinates ACP coding agents and brings diffs back for review instead of burying you in 10 agent tabs. (Short screen recording + live demo hook.)
