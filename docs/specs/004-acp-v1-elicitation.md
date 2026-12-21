# Spec 004: ACP v1 Elicitation Prompts & Wizard UI

- **Status:** Approved
- **Issue:** #47
- **Area:** `acp` | `backend` | `agent` | `ui`
- **Depends on:** None (soft integration with `#41` for pending-input badge in `ProjectsPanel`)
- **Blocks:** None

## 1. Problem & Goal

`anycode-backend/src/acp.rs` currently handles `request_permission` and `tool_call` events, but has no support for ACP v1 **elicitation** requests (structured input prompts, multi-step clarifications, or choices requested by an agent mid-turn). Adapted from `vipmax/aera`.

Adding elicitation lets ACP agents ask crisp, structured questions directly inside the chat UI instead of falling back to ambiguous free-form text or blocking indefinitely.

## 2. Non-Goals

- Replacing existing `request_permission` cards (tool approval remains separate).
- Supporting arbitrary HTML/JS widgets from agents (strict schema-driven controls only).
- Custom backend plugins outside the ACP v1 elicitation contract.

## 3. Design & Contracts

- **Protocol / API:**
  - Verify exact elicitation types exposed by the pinned `agent-client-protocol` (`2.2.0`) / `agent-client-protocol-schema` (`1.9.1`) crates in `anycode-backend/Cargo.toml`.
  - Forward server -> client elicitation requests over existing `acp:*` Socket.IO namespace with a unique request ID and structured schema/fields.
  - Add client -> server response event (e.g., `acp:elicitation_response`) supporting `submit`, `cancel`, and `dismiss` outcomes.
  - Handle timeout / disconnect / agent cancel (`acp:cancel` / `acp:stop`) so pending requests never leak or hang the session.
- **UX / Behavior:**
  - Render inline structured card inside `anycode-agent` (single-field inputs, selects, checkboxes, multi-step wizard when schema specifies steps).
  - Support keyboard submit/cancel and clear pending indicator on the session row (`ProjectsPanel` approval/input pill).
  - Gracefully fall back if an agent sends unsupported schema fields (read-only notice + cancel/skip action).
  - Persist resolved/cancelled state in session history so reloading does not resurrect answered prompts.
- **Files / Packages Touched:**
  - `anycode-backend/src/acp.rs` (request handling, cancellation cleanup)
  - `anycode-backend/src/handlers/acp_handler.rs` & `connection_handler.rs` (Socket.IO wiring)
  - `anycode-agent/src/types/protocol.ts` (TypeScript types)
  - `anycode-agent/src/components/` (elicitation card / wizard UI)
  - `anycode/hooks/useAgents.ts` (state & response emit)
  - `anycode/demoSocket.ts` (optional mock elicitation event for demo mode)

## 4. Performance & Footprint

Event-driven only; zero overhead when no elicitation request is active. No extra heavy form libraries — use lightweight React controlled inputs styled with `acp-*` classes.

## 5. Acceptance Criteria

- [ ] Backend accepts ACP v1 elicitation requests, forwards them cleanly to the frontend, and returns structured user responses.
- [ ] Cancelling the turn or disconnecting resolves pending elicitation waiters without deadlocking.
- [ ] UI renders text/select/boolean/multi-step prompts clearly in dark and light themes and reflects answered state after reload.
- [ ] Backend unit tests cover submit, cancel, and disconnect cleanup paths.

## 6. Verification Plan

- [ ] `cd anycode-backend && cargo test` (and `rustfmt --edition 2024 --check` on touched `.rs` files)
- [ ] `pnpm test`
- [ ] `cd anycode && pnpm build`
- [ ] Manual or mock-agent verification of single-step, multi-step, and cancelled elicitation flows.

## 7. X Launch Notes (Optional)

Structured ACP v1 elicitation cards in Anycode — agents ask crisp choices instead of dumping walls of follow-up questions.
