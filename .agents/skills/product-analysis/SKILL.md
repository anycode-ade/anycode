---
name: product-analysis
description: >-
  Critical product analysis and spec-readiness review for Anycode. Use whenever
  evaluating external tools, competitor features, or new feature ideas, or
  before drafting any specification or ticket. Prevents cargo-culting,
  sycophancy, unverified assumptions, and premature spec files.
---

# Critical Product Analysis & Spec Review

Run this procedure before proposing, endorsing, or writing any specification or
ticket—especially when reviewing external products or adapting ideas to Anycode.

## Core Principles

1. **Codebase Before Opinions**
   - Inspect the real modules involved (`anycode/`, `anycode-agent/`,
     `anycode-editor/`, `anycode-backend/`) before claiming a gap exists or
     proposing a design.
   - Verify where source-of-truth state actually lives (e.g. `localStorage` vs
     SQLite vs in-memory `AppState`), what UI indicators already exist, and
     whether an existing Issue or Spec already covers the area.

2. **Steelman and Counter-Argue Every Idea**
   For each candidate feature, state explicitly:
   - **Real problem in Anycode:** What concrete friction exists *for Anycode's
     architecture* (not the source tool's constraints)?
   - **Strongest argument against:** Why might this be redundant, high-cost,
     wrong for Anycode's workflow, or solvable with a much smaller change?
   - **Facts vs Unknowns:** Separate verified code/user facts from unvalidated
     hypotheses about user behavior. If usage or preference is unknown, say
     *"we do not know this"* instead of guessing.

3. **Zero Sycophancy & Zero Mind-Reading**
   - Never ascribe opinions or conclusions to the user that they did not state.
     If the user points out a factual constraint (e.g. *"X currently allows Y"*),
     treat it as an input to the trade-off—not as a verdict to drop or keep a
     feature.
   - Do not flip positions immediately on pushback. Re-weigh the trade-off from
     first principles and name what evidence or decision is actually needed.

4. **Strict Triage — No Backlog Spam**
   - Do **not** create spec files or append unapproved "parking lot" items into
     `docs/specs/README.md` before the user agrees on the verdict.
   - Every evaluated idea must end in one of four explicit outcomes:
     1. **Drop** — does not fit Anycode or cost outweighs value.
     2. **Fold** — belongs as a small detail inside an existing Issue or Spec.
     3. **Issue only** — concrete small fix/polish for the GitHub Board (no spec).
     4. **Draft Spec** — approved direction for a genuine feature/architecture
        increment (`docs/specs/NNN-slug.md`).

## Step-by-Step Procedure

1. **Audit existing state in code and specs:**
   - Check `docs/specs/` and relevant frontend/backend files first.
   - List what already works, what is broken, and what is genuinely missing.
2. **Filter out source-product artifacts:**
   - Ask: *"Did the external tool build this only because it lacks something
     Anycode already has (e.g., ACP, Tree-Sitter editor, multibuffer diff,
     web-first UI)?"* If yes, flag it as a likely **Drop**.
3. **Walk the decision tree with the user (one decision at a time):**
   - Resolve high-leverage questions first (is the problem real? -> minimal
     shape -> architectural trade-offs -> tracking destination).
   - Provide a clear recommendation with trade-offs for each question, while
     explicitly marking unknowns.
4. **Execute only the approved outcome:**
   - Clean up any exploratory drafts that were rejected.
   - Write specs or prepare GitHub Issues only for items explicitly approved.
