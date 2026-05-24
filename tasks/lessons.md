# Lessons (Self-Improvement Log)

Per global CLAUDE.md §3: after any user correction, capture the pattern here so future-me doesn't repeat the mistake.

## 2026-05-24 — Plan documents must embed the orchestrate prompt per step

**Correction**: User said "from now on every time you orchestrate a plan, add the orchestrate custom prompt to the each step of the plan."

**Rule**: When `/ecc:plan-orchestrate` is run against a plan document in this repo, also patch the plan document itself so each step contains a fenced `**Orchestrate command**:` block with the exact `/orchestrate custom "..." "..."` line. The plan becomes the durable execution record — paste-ready, self-contained, surviving sessions.

**Where to add**: at the bottom of each step section, before the next `---` separator.

**Format**:
````markdown
**Orchestrate command**:
```bash
/orchestrate custom "<agents>" "<task description>"
```
````

**Applies to**: any new plan in `docs/plans/`, any update to an existing plan, and any plan handed to plan-orchestrate.
