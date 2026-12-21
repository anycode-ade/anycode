# Spec 006: Curated Agent Skills, Glossary & Two-Axis Pre-PR Review

- **Status:** Approved
- **Issue:** #48
- **Area:** `workflow` | `docs` | `agent`
- **Depends on:** None (parallel workflow track)
- **Blocks:** Enhances Spec 002 / #46 (reusable skill-based role presets) and Spec 003 / #49 (Any's planning/review discipline)

## 1. Problem & Goal

Our merged workflow (`AGENTS.md`, `CONTRIBUTING.md`, `docs/specs/_template.md`) defines *what* the spec-driven process expects, but agents still rely on ad-hoc prompting for recurring engineering steps (scoping specs, slicing tickets with dependencies, diagnosing hard bugs, running pre-PR reviews, and keeping shared terminology tight).

Inspired by [`mattpocock/skills`](https://github.com/mattpocock/skills/), the goal is to adopt a small, composable set of engineering skills tailored to Anycode, add a shared `GLOSSARY.md`, and upgrade our Pre-PR Reviewer from a single pass to a parallel two-axis review (`Standards` + `Spec`).

## 2. Non-Goals

- Installing heavy process frameworks (BMAD, Spec-Kit, GSD) that take control away from human maintainers.
- Importing every skill in `mattpocock/skills` at once (only adopt high-signal skills; keep optional ones parked).
- Duplicating or contradicting existing rules in `AGENTS.md` (skills must point to `AGENTS.md` and `docs/specs/` as the source of truth).

## 3. Design & Contracts

- **Core Skill Set (Phase 1 — Adopt & Adapt for Anycode):**
  - *Planning & Slicing:* `to-spec`, `to-tickets` (native blocking links / dependency graph), `grill-with-docs`.
  - *Execution & Debugging:* `implement-spec` (works ready frontier across subagents), `diagnosing-bugs` (red feedback loop → minimise → hypothesise → instrument → fix → regression test), `tdd`.
  - *Review & Shipping:* `code-review` (two parallel subagents: **Standards** vs **Spec** so neither pollutes the other), `pr` (minimal visual summary, before/after evidence, one-way vs two-way door merge risk).
  - *Shared Knowledge & Improvement:* `domain-modeling` (`GLOSSARY.md` + short ADRs), `retro` (post-session environment improvements), `writing-for-agents`, `to-questionnaire` (async alignment with `vipmax`), `improve-codebase-architecture` (periodic survey).
- **Parked Optional Skills (Phase 2 — Adopt Only When Needed):**
  - `prototype`, `wayfinder`, `handoff`, `research`, `wizard`, `teach`, `ask-matt`, `wait-what`.
- **Shared Ubiquitous Language (`GLOSSARY.md`):**
  - Define canonical Anycode terms so humans and agents stop mixing concepts:
    - `multibuffer`, `ghost row`, `word diff`, `checkpoint`, `turn diff`
    - `agent template` (quick follow-up snippet) vs `agent role` (reusable preset with instructions/model)
    - `Any` (orchestrator session) vs `worker session` (dispatched child ACP session)
    - `elicitation` vs `permission request`
    - `aera-intake` cursor & human approval gate
- **Upgraded Pre-PR Review Contract (`AGENTS.md`):**
  - Split the single reviewer step into two independent clean-context passes:
    1. **Standards pass:** repo conventions, `rustfmt`/lints, perf/DOM churn, public English, leftover edits.
    2. **Spec pass:** strict alignment with the linked Issue/spec Acceptance Criteria and Non-Goals, edge cases, regression tests.
- **Files / Packages Touched:**
  - `docs/specs/006-agent-skills-and-glossary.md` (this spec)
  - `GLOSSARY.md` (new concise domain glossary at repo root)
  - `AGENTS.md` (reference `GLOSSARY.md` and two-axis Pre-PR review)
  - Curated skills directory or `setup-matt-pocock-skills` config (decide at implementation: plugin/pinned `skills-lock.json` vs local editable copies under `.agents/skills/` or repo convention)

## 4. Performance & Footprint

Zero runtime impact on Anycode binaries or frontend bundle. Reduces agent token waste and rework by keeping terminology concise and catching misalignment before code is written.

## 5. Acceptance Criteria

- [ ] `GLOSSARY.md` exists at repo root covering core Anycode & SDD domain terms in crisp English.
- [ ] Phase 1 skill set is installed/adapted using one consistent mechanism (no duplicate installation across agents) and configured for GitHub Issues, Anycode labels (`P0`/`P1`/`P2`/`spec`/`aera-intake`), and `docs/specs/`.
- [ ] `AGENTS.md` documents the two-axis (`Standards` + `Spec`) Pre-PR review loop and links `GLOSSARY.md`.
- [ ] At least one real task (`#39` or an approved spec) is dry-run with `diagnosing-bugs` or `code-review` to confirm skills fit Anycode without friction.

## 6. Verification Plan

- [ ] Validate all internal links in `AGENTS.md`, `GLOSSARY.md`, and skill files.
- [ ] Confirm installed skills load cleanly without duplicate triggers.
- [ ] Run Pre-PR two-axis review on the PR implementing this spec.

## 7. X Launch Notes (Optional)

How we wired composable engineering skills (`to-spec`, `to-tickets`, 2-axis `code-review`, `diagnosing-bugs`) + a shared `GLOSSARY.md` into Anycode's spec-driven loop.
