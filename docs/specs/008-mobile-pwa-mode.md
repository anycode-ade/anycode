# Spec 008: Mobile Web / PWA Mode

- **Status:** Approved
- **Issue:** #52
- **Area:** `ui` | `agent`
- **Depends on:** Spec 007 / #51 (shared attention state derivation for the session list)
- **Blocks:** None

## 1. Problem & Goal

When long-running ACP agents are executing on a remote VPS or a developer's machine (reachable over a public HTTPS address or private VPN/Tailscale using Anycode's existing `--token` auth), users may want to check progress, read replies, review git diffs, and send follow-up prompts from a phone without needing separate native iOS/Android apps or a hosted Anycode cloud relay.

This spec adds a lightweight, lazy-loaded **Mobile Web / installable PWA mode** focused strictly on ACP agent sessions and read-only diff review—independent of `Any` (`Spec 003`), which will simply appear as a normal ACP session once implemented.

## 2. Non-Goals

- Building native Swift/Kotlin mobile apps or publishing to app stores.
- Running a hosted Anycode cloud relay, user accounts, or new authentication mechanisms (reuses existing `--token` auth in `auth_handler.rs`).
- Terminal streaming or multi-client terminal resizing on mobile in v1 (ACP sessions and diffs only).
- Full multi-pane Dockview code editing on phone screens.
- Coupling mobile UX to `Spec 003` (`Any` orchestrator) — mobile works with any ACP session.
- Migrating `localStorage` settings to backend files (note: per-device browser state remains in `localStorage` in v1).

## 3. Design & Contracts

- **UX / Behavior:**
  - **Responsive Mobile Shell (`< 768px` viewport):** Automatically mounts a touch-friendly single-column mobile shell instead of Dockview, while desktop (`>= 768px`) remains completely unchanged.
  - **Installable PWA:** Ship `manifest.webmanifest`, app icons, and mobile viewport meta tags (using `crossorigin="use-credentials"` on `<link rel="manifest">` so token-gated `static_handler.rs` serves it cleanly) so users can pin Anycode to their phone's home screen. Never cache workspace file contents or auth tokens in any service worker.
  - **3 Focused Mobile Views:**
    1. **Sessions List (Home):** Lists active ACP sessions across projects using Spec 007's attention sorting (`needs_attention` → `done_unread` → `working` → `idle`). `Any` (`Spec 003`), when present, appears naturally as one of the sessions.
    2. **Agent Chat + Compose:** Full `AgentSession` conversation view with a comfortable touch composer supporting multi-line text, pasting/attaching screenshots/photos, and native OS keyboard voice dictation.
    3. **Compact Diff Review:** Read-only unified diff view for the project's changed files so the user can inspect edits made by an agent before replying.
  - **Connectivity:** Works directly against any reachable `anycode-backend` URL (public VPS HTTPS or user's own VPN/Tailscale) with existing `--token` authentication and automatic Socket.IO reconnection after phone lock/wake.
- **Protocol / API:**
  - Zero new backend endpoints or Socket.IO namespaces required; reuses existing `acp:*`, `git:*`, `workspace:*`, and `auth_middleware`.
- **Files / Packages Touched:**
  - `anycode/public/manifest.webmanifest` & PWA icons / meta tags in `anycode/index.html`
  - `anycode/hooks/useViewportMode.ts` (new responsive breakpoint hook: `desktop` | `mobile`)
  - `anycode/components/mobile/MobileShell.tsx`, `MobileSessionsList.tsx`, `MobileDiffView.tsx`, `MobileShell.css` (new lazy-loaded chunk)
  - `anycode/App.tsx` & `anycode/components/WelcomeScreen.tsx` (conditionally lazy-load `MobileShell` on mobile viewports; disable `DynamicBackground` in both paths on mobile)

## 4. Performance & Footprint

- `MobileShell` is code-split via `React.lazy(...)` so desktop users pay zero initial bundle or parse overhead.
- `DynamicBackground` is disabled on mobile viewports to protect phone battery and scroll smoothness.
- Session list and message views reuse existing virtualized rendering where available.

## 5. Acceptance Criteria

- [ ] Opening Anycode on a phone viewport (`390x844`) renders `MobileShell` cleanly with zero horizontal overflow and `>= 44px` touch targets.
- [ ] Users can see active ACP sessions sorted by Spec 007 attention state, open any session chat, send follow-ups (including pasted/attached images), and inspect project diffs.
- [ ] Desktop (`>= 768px`) layout and initial bundle size remain unaffected (mobile shell stays in a separate lazy Vite chunk).
- [ ] PWA manifest/icons validate cleanly and Socket.IO reconnects gracefully after backgrounding the mobile browser tab.

## 6. Verification Plan

- [ ] `pnpm test`
- [ ] `cd anycode && pnpm build` (verify `MobileShell` is emitted as a separate lazy chunk)
- [ ] `pnpm test:demo` (add Playwright mobile viewport check at `390x844` verifying sessions list, chat, and diff view)
- [ ] Manual check on a phone against a running `anycode-backend --token ...`: verify auth, image attach, OS dictation, diff reading, and wake-from-sleep reconnect.

## 7. X Launch Notes (Optional)

Check your ACP coding agents and review diffs from your phone — zero cloud, zero accounts, just your own Anycode server URL and token as an installable PWA.
