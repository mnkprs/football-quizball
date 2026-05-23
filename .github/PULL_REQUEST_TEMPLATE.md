## What

<!-- One-paragraph description of what you changed -->

## Why

<!-- One-paragraph rationale: what problem does this solve or what value does it deliver? -->

## Tests

- [ ] New behavior has a spec (see [TDD workflow](../docs/testing/tdd-workflow.md))
- [ ] If skipping a test, the "When to skip TDD" criteria in the workflow doc applies
- [ ] `npm run test:ci` passes locally (both `backend/` and `frontend/` if touched)
- [ ] Codecov patch coverage is ≥70% (or this PR is labeled `hotfix`)

## Manual checks

- [ ] Tested on iOS / Android device if mobile-facing
- [ ] Verified on staging if backend-facing

## Risk

<!-- One line: what could regress if this is wrong? -->
