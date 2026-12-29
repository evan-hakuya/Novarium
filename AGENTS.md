## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for `evan-hakuya/Novarium` (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Grilling

Append each decision to `.scratch/grill-<topic>.md` at the repo root the moment the owner confirms it (round and question, e.g. `R2-Q3`, the decision, the owner's words). After a context compaction, read every `.scratch/grill-*.md` before asking the next question. `.scratch/` is git-ignored and survives a reboot; `git clean -x` deletes it. When grilling ends, move each decision where it belongs (ADR, `GLOSSARY.md` or issue).

### Book source debugging

Debug and accept Legado book sources against the local reader container. Verify on a phone only when the owner asks. See `docs/agents/book-source-debugging.md`.

### Scraping

DaoSearch is the first scraping source (ADR 0006). Endpoints, costs, fields and terms are in `docs/agents/daosearch.md`; the keyless sources 阅评说 and 推书君 (ADR 0009) are in `docs/agents/scrape-sources.md`.

### AI review

AI review uses Workers AI `clef-2` and `clairic` (ADR 0007). Request formats, prices, quota and test results are in `docs/agents/workers-ai.md`. Finding character names and aliases uses the same service (ADR 0017).

### Import samples

Before and after changing a chapter rule, run the sample eval and compare with its baseline. See `docs/agents/import-samples.md`.

### Design critique

Rounds of `/impeccable critique`: screenshots, assessment templates and snapshots are in `docs/agents/critique.md`.

### UI changes

Before writing code that changes how the UI looks or behaves, get the owner's OK on a design preview of real components. Gate, harness and verify step: `docs/agents/ui-preview.md`.

## Workflow

Every change goes branch → Conventional Commit → PR → review → squash merge → deploy; `main` only receives squash merges, which keeps its commits Verified. A review subagent checks each PR against `CODING_STANDARDS.md`; the agent then merges and deploys its own PRs. Follow the steps in `docs/agents/workflow.md` for any code or doc change.
