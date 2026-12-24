# Spec 002: Reusable Agent Roles & Prompt Presets

- **Status:** Approved
- **Issue:** #46
- **Area:** `agent` | `ui` | `backend`
- **Depends on:** None (soft synergy with Spec 006 / #48 skill-based role presets)
- **Blocks:** Spec 003 / #49 (`Any` orchestrator v0)

## 1. Problem & Goal

Anycode already has quick prompt snippets (`anycode/features/agents/agentTemplatesStore.ts`, stored in `localStorage`), but it has no concept of reusable **Agent Roles** that bundle instructions, default agent/model/reasoning settings, and optional avatar metadata.

In a spec-driven workflow, both humans and the future `Any` orchestrator need repeatable roles (for example: `Spec Drafter`, `Implementer`, `Pre-PR Reviewer`) so agents start with consistent boundaries instead of ad-hoc prompts.

## 2. Non-Goals

- Full multi-agent autonomous orchestration (`Any` is covered in Spec 003).
- Cloud sync or team-shared role registries in v1.
- Breaking or removing existing quick prompt templates in `agentTemplatesStore.ts`.

## 3. Design & Contracts

- **UX / Behavior:**
  - Introduce a **Roles** section in agent settings / new-session launcher alongside existing quick prompt templates.
  - Built-in default roles (editable/duplicable, not silently overwritten):
    - `Spec Drafter` — reads relevant modules and drafts `docs/specs/NNN-slug.md` without editing code.
    - `Implementer` — executes strictly against an approved spec/Issue and runs verification checks.
    - `Pre-PR Reviewer` — clean-context diff review against spec/Issue, edge cases, perf, and public English.
  - Selecting a role when launching or starting a session applies its system instruction preset (using its `promptMode`: `append` to base/global instructions or `override` them, matching `vipmax/aera`'s `crates/aera-agent-chat/src/roles.rs` model) and optional default `agent_id`, `model`, and `reasoning` settings.
  - Keep existing prompt templates for one-click follow-up messages inside an active chat.
- **Data Model / Interfaces:**
  ```ts
  export type AgentPromptMode = 'append' | 'override';

  export interface AgentRole {
    id: string;
    name: string;
    description?: string;
    instructions: string;
    promptMode: AgentPromptMode;
    defaultAgentId?: string;
    defaultModel?: string;
    defaultReasoning?: string;
    avatar?: string;
    isBuiltIn?: boolean;
  }
  ```
- **Persistence:**
  - Store user-defined roles via a dedicated store (mirroring `agentTemplatesStore.ts` pattern) with a backend-persisted option considered later if multi-device/VPS sync is required.
- **Files / Packages Touched:**
  - `anycode/features/agents/agentRolesStore.ts` (new)
  - `anycode/features/agents/agentTemplatesStore.ts` (keep compatible; link UI cleanly)
  - `anycode/types.ts` (`AgentRole` interface)
  - `anycode/components/SettingsPanel.tsx` / `anycode/components/agent/` (role editor & picker)
  - `anycode/hooks/useAgents.ts` (apply role preset on session start)

## 4. Performance & Footprint

Negligible impact: small JSON list loaded once on startup and applied only when creating a session. No changes to editor rendering or WebSocket streaming hot paths.

## 5. Acceptance Criteria

- [ ] Users can create, edit, duplicate, reorder, and delete custom roles, including `append` vs `override` prompt mode.
- [ ] Built-in SDD roles (`Spec Drafter`, `Implementer`, `Pre-PR Reviewer`) are available out of the box and can be reset to defaults.
- [ ] Launching a session with a role applies its instruction preset and default model/reasoning options cleanly without breaking manual overrides.
- [ ] Existing prompt templates continue working unchanged.
- [ ] Unit tests cover store persistence, validation, and built-in role resets.

## 6. Verification Plan

- [ ] `pnpm test` (including new `agentRolesStore.test.ts`)
- [ ] `cd anycode && pnpm build`
- [ ] Manual browser check / `pnpm test:demo`: create a custom role, reload, launch a session with it, verify existing templates still work.

## 7. X Launch Notes (Optional)

Reusable agent roles (`Spec Drafter`, `Implementer`, `Pre-PR Reviewer`) built straight into Anycode — 1-click spec-driven loops with any ACP agent.
