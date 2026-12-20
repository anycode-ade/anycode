# Contributing to Anycode

Thank you for contributing to Anycode. This guide outlines our workflow, repository rules, and review process.

## Language

Anycode is an international project. All public content — code, comments, specs, Issues, Pull Requests, commit messages, and documentation — must be in **English**.

## Branching & Merging

- **No direct commits to `main`.** All changes, including small fixes and documentation updates, must go through a Pull Request.
- Create a descriptive branch from `main`:
  - `feat/<slug>` — new features
  - `fix/<slug>` — bug fixes
  - `perf/<slug>` — performance improvements
  - `refactor/<slug>` — code refactoring
  - `docs/<slug>` — documentation and specs
  - `chore/<slug>` — build, CI, or dependency maintenance
  - `agent/<issue-id>-<slug>` — agent-authored branches
- **Merge strategy:** Pull Requests are merged using **Squash and merge** only.
- **Commit & PR title format:** Follow [Conventional Commits](https://www.conventionalcommits.org/):
  - Examples: `feat(editor): add word-level inline diff`, `fix(acp): handle session reconnect`, `perf(multibuffer): reduce header layout thrash`, `docs(workflow): add spec template`

## Issues & Spec-Driven Workflow

- Track task status and priorities on the **GitHub Project Board / Issues**.
- **Features, architecture changes, and major performance work** start with a concise 1-page spec in `docs/specs/NNN-slug.md` (copy from [`docs/specs/_template.md`](docs/specs/_template.md)). Get maintainer sign-off on the spec before writing implementation code.
- **Small bugs and minor tasks** can go directly through a GitHub Issue with clear reproduction steps and acceptance criteria.

## Verification Before Opening a PR

Run the checks relevant to your changes locally before opening a Pull Request:

```bash
# Workspace unit tests (includes anycode-editor/core tests)
pnpm test

# Core editor tests only (matches CI)
cd anycode-editor/core && pnpm test -- --run

# Frontend production build
cd anycode && pnpm build

# Demo E2E tests (for UI / editor / demo changes)
pnpm test:demo

# Rust backend tests and formatting on touched files
cd anycode-backend && cargo test
rustfmt --edition 2024 --check <touched .rs files>
```

## Review Process

1. Keep PRs small, focused on a single spec or Issue, and free of unrelated edits.
2. Fill out the Pull Request template completely, including verification commands run.
3. For agent-assisted PRs, complete an independent Pre-PR review pass against the spec/Issue before requesting maintainer review.
4. A maintainer reviews and approves before **Squash and merge** into `main`.

See [`AGENTS.md`](AGENTS.md) for codebase architecture and AI agent instructions.
