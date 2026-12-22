# Spec 007: Agent Monitoring Panel & Tab Attention Indicators

- **Status:** Approved
- **Issue:** #51 (related: #41, #42, Spec 004 / #47)
- **Area:** `ui` | `agent`
- **Depends on:** None (soft synergy with `#41`, `#42`, Spec 004 / `#47`)
- **Blocks:** Spec 008 / #52 (Mobile Web / PWA session list reuses the same attention state derivation)

## 1. Problem & Goal

Today, Anycode already renders `isWorking` (`isProcessing`) and `isLoading` (`isStarting`) on agent tabs in `ToolbarTab.tsx`, and renders `isWorking` plus `hasUnread` (`unreadCount` + unread dot) on `AcpOpenedAgentCard.tsx` inside `ProjectsPanel` and `AcpEmptyPane`. However:
1. `ToolbarTab` and the `Agent` panel header tab in `Layout.tsx` do not indicate `hasUnread` (an agent finished while unfocused) or `needsAttention` (e.g., `authRequired`, `startError`, or future Spec 004 elicitation), and unfocused browser tabs give no quiet completion cue.
2. Users running multiple parallel ACP agents have no dedicated, compact side panel they can keep open beside the editor to see all active sessions across projects sorted by urgency.

This spec adds a compact, dockable **Agent Monitoring Panel**, completes the attention indicators on `ToolbarTab`, `Layout.tsx` (`Agent` panel header tab), and `AcpOpenedAgentCard`, and adds a quiet unfocused browser-tab badge (`document.title` + favicon).

## 2. Non-Goals

- Floating **Worker Peek** overlay over the editor in v1 (re-evaluate only if real multi-agent workflows demonstrate a need).
- Parent/child worker nesting (belongs to `Spec 003` once orchestrator child sessions exist).
- Terminal OSC 7501 parsing or tracking non-ACP CLI processes in terminals.
- Interactive ACP tool-approval UI (note: `anycode-backend/src/acp.rs` currently auto-approves `request_permission`; `needs_attention` uses real current states today and provides the slot for `Spec 004` Elicitation or future interactive approvals).
- Audio alerts, OS desktop notifications, or Tauri dock bounce (quiet visual indicators only).
- Replacing `ProjectsPanel` or changing `localStorage` persistence for `acpReadMessageCounts`.

## 3. Design & Contracts

- **Attention State Model (pure selector derived from existing `AcpSession` state):**
  Every open ACP session resolves to one canonical attention bucket, sorted strictly in this order:
  1. `needs_attention` — `Boolean(session.authRequired || session.startError)` (plus future elicitation / pending permission hook when added in `Spec 004`).
  2. `done_unread` — `!session.isProcessing && !session.isStarting && session.messages.length > (session.lastReadMessageCount ?? 0)`.
  3. `working` — `Boolean(session.isProcessing || session.isStarting)`.
  4. `idle` — inactive and already read.
- **UX / Behavior:**
  - **Dedicated Monitoring Panel (`monitor` / `agents` panel in `Layout.tsx`):**
    - Compact vertical list of all active ACP sessions across open workspace projects, grouped/sorted by attention state (`needs_attention` → `done_unread` → `working` → `idle`).
    - Each row shows agent avatar, session/agent name, project label, attention indicator, and unread count (or elapsed time once `#42` lands).
    - Clicking a row calls the existing `agentPanes.selectFromToolbar(agentId)` (and focuses the `agent` panel via `layout.requestPanelFocus('agent')` if unfocused) to switch to that session in the existing `agent` panel (no new floating overlay).
    - Quick row actions: mark read, stop/cancel (using `#39` semantics), close session.
  - **Tab, Panel Header & Browser-Tab Indicators:**
    - Extend `ToolbarTab` (`variant="agent"`) with `hasUnread?: boolean` and `needsAttention?: boolean` visual states alongside existing `isWorking` and `isLoading`.
    - Highlight the `Agent` panel header tab in `Layout.tsx` (dot/accent tint) whenever any open session has `needs_attention` or `done_unread`, so users notice updates even when another panel is active in the same Dockview group.
    - When `document.hidden` is true and at least one session is `needs_attention` or `done_unread`, show a quiet unfocused browser-tab cue via `document.title` prefix (e.g. `(2) Anycode`) and favicon dot, clearing automatically on focus/read (no audio or notification permissions required).
    - Mirror `needsAttention` visually on `AcpOpenedAgentCard`.
- **TypeScript Interface:**
  ```ts
  export type AgentAttentionState = 'needs_attention' | 'done_unread' | 'working' | 'idle';

  export interface AgentMonitorEntry {
    agentId: string;
    projectId?: string;
    attention: AgentAttentionState;
    unreadCount: number;
    isWorking: boolean;
    updatedAtMs?: number;
  }
  ```
- **Files / Packages Touched:**
  - `anycode/features/agents/agentMonitorSelectors.ts` (new pure attention state derivation & sorting + unit tests)
  - `anycode/components/agent/AgentMonitorPanel.tsx` & `AgentMonitorPanel.css` (new dockable panel)
  - `anycode/components/layout/Layout.tsx` & `anycode/hooks/useLayout.ts` (register monitoring panel `PanelId`)
  - `anycode/components/toolbar/Toolbar.tsx`, `ToolbarTab.tsx`, `Toolbar.css` (add `hasUnread` & `needsAttention` indicators)
  - `anycode/components/agent/AcpOpenedAgentCard.tsx` (add `needsAttention` visual state)
  - `anycode/App.tsx` (wire monitoring panel props & `selectFromToolbar`)

## 4. Performance & Footprint

- Pure memoized selectors derive monitor entries from existing `acpSessions` (`agentSessions` prop) state; zero extra polling intervals or WebSocket events.
- Keep idle/hidden panel rows static (avoid continuous CSS animations when a panel is hidden or an agent is not actively `working`).

## 5. Acceptance Criteria

- [ ] Users can open and dock the compact Agent Monitoring Panel alongside the editor/agent panels.
- [ ] Active ACP sessions sort reliably by `needs_attention` → `done_unread` → `working` → `idle`.
- [ ] Clicking a session in the monitoring panel activates/focuses it via existing `agentPanes.selectFromToolbar` without spawning floating overlays.
- [ ] `ToolbarTab` and the `Agent` panel header tab in `Layout.tsx` display distinct visual states for `working`, `done_unread` (`hasUnread`), and `needs_attention` (`authRequired` / `startError`).
- [ ] When the browser tab is unfocused and `needs_attention` / `done_unread` sessions exist, `document.title` and favicon show a quiet badge that clears once viewed (zero audio).
- [ ] Unit tests cover all `AgentAttentionState` transitions and tie-breaking.

## 6. Verification Plan

- [ ] `pnpm test` (including `agentMonitorSelectors.test.ts`)
- [ ] `cd anycode && pnpm build`
- [ ] `pnpm test:demo` (verify monitoring panel rendering, sorting, unread clearing, and tab indicators)
- [ ] Manual check with multiple concurrent ACP sessions across panels confirming crisp focus behavior and low idle CPU.

## 7. X Launch Notes (Optional)

Keep an eye on parallel ACP coding agents without tab-hunting: Anycode's compact Agent Monitoring Panel and tab attention badges surface who finished or needs you right beside your code.
