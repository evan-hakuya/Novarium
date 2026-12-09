# Design critique

How to run `/impeccable critique` on this repo. The skill's own `reference/critique.md` defines the method; this page holds what is specific to Novarium. `$D` below is the impeccable skill directory.

## When to run

Run a round after a batch of fixes lands. **Stop re-scoring** when the last round has no P0 or P1 and the last two totals differ by at most one point: the remaining movement is reviewer variance. Then switch to targeted `/impeccable polish` on named findings, or ask the owner for a real-device check.

## Run a round

1. **Screenshots.** `SHOTS_DIR=/tmp/novarium-tickets/critique<N> pnpm --filter @novarium/web shots` runs `apps/web/e2e/shots/critique.shots.ts` against its own test server: wide light, wide dark and phone 390, each in edit, search results, one hit, stale panel, stale while editing and history. Extend that spec when a round needs another state; it is type-checked with the e2e code, so a renamed control breaks `pnpm typecheck`, not the next round.
2. **Server for B.** Assessment B checks the live page on 8787: start it with `dev:bg`, or `wrangler dev --ip 0.0.0.0 --port 8787` in a long-lived terminal so it outlives the session.
3. **Assessments.** Dispatch A and B in parallel as subagents with `fork_turns: "none"`, using the templates below. They are isolated from each other and from earlier snapshots.
4. **Report.** Merge both into the chat report the skill describes, starting with `Method: dual-agent (A: <name> · B: <name>)`, in Chinese. Findings A tagged 「与决定冲突」 and detector hits listed under **Decided** go in a short separate list and do not count toward the score or the stop rule. Add "since last time" against the previous snapshot in `apps/web/.impeccable/critique/` (local and git-ignored): fixed, partly fixed, still open or unchecked for each old finding.
   - **Aging.** A finding still open in more than two consecutive rounds moves up one level (P3 → P2 …) once per finding (at most to P1) and is proposed for the next batch of issues.
5. **Snapshot.** `"$D/scripts/impeccable" critique-storage write <target file> <body.md> --meta <meta.json>`, then `critique-storage trend <target file> 5` for the trend line.

## Decided

Settled choices. Change a line here only when the owner reopens it. Add a line when the owner settles a recurring finding.

- The edit toggle reads 「编辑 / 退出编辑」, never 「完成」: 完成 reads as saved, and edits apply only on import or save (#268, #285).
- On phones the import step bar hides while editing; finishing editing returns focus to it (#264, #285).
- Search results open as a popover over the text at every width; on phones the detector flags it. Detector `text-occlusion` hits from the results popover and from the search `mark` highlight are false positives (#241, #273).
- An edited paragraph shows a 3px inset rule on its left edge. Detector `side-tab` hits on `[data-edited]` paragraphs are intended (#278).
- The wide edit toolbar keeps a fixed-height status line below the buttons, empty or not, so the sticky bar does not jump (#284).
- In the paragraph editor Enter saves on every device; splitting is Shift+Enter or the touch 「拆段」 button (#285).
- Removing a stale edit is 「放弃」; reverting a live edit from history is 「还原」 (#276, #282).
- The interface stays neutral; the cinnabar brand colour appears only in the logo (`PRODUCT.md`).
- On desktop the chapter row 「⋯」 shows on hover or keyboard focus; on touch it is always shown (#256, #298).
- Each paragraph in edit mode is its own Tab stop; the owner is a single sighted mouse or touch user, so no roving tabindex (#298).
- Edit mode keeps blank lines as a visible gap between paragraphs; without it paragraphs look cramped (owner, after #298).
- The first chapter's menu keeps 「取消分章（并入上一章）」: it merges into the preface, or just cancels when there is none (#298).

## Assessment A template

> Read-only design review of Novarium (`/Users/hakuya/Projects/Novarium`) for `/impeccable critique`, assessment A. Read `$D/reference/critique-rubric.md` and the Assessment A section of `$D/reference/critique.md`, then `PRODUCT.md`. Do not read earlier snapshots or run the detector. Read the **Decided** list in `docs/agents/critique.md`; tag any finding that argues against a listed decision 「与决定冲突」 and leave it out of the score. Target: `<files and states>`. Screenshots: `/tmp/novarium-tickets/critique<N>/` (rerun `pnpm --filter @novarium/web shots` with `SHOTS_DIR` set if a state is missing); look at them. Output in Chinese: findings F1… with P0–P3, location, problem and the suggested `/impeccable` command; Nielsen's 10 heuristics scored 0–4 with a total out of 40; design specificity; overall impression; strengths; persona red flags (first-time owner, long-form proofreader, phone owner, keyboard and screen-reader owner); minor issues; open questions. Never write a novel title. Leave the repo clean (`git status --short`).

## Assessment B template

> Read-only detector pass for `/impeccable critique`, assessment B, on Novarium (`/Users/hakuya/Projects/Novarium`). Read the Assessment B section of `$D/reference/critique.md`. Run `"$D/scripts/impeccable" detect --json` on `<files>`. Then run the in-page detector through `live-server` against `http://127.0.0.1:8787` at 1280 and 390 wide in `<states>`; keep your Playwright script in `/tmp/novarium-tickets/critique<N>/b-scratch/`. Log in with `OWNER_PASSWORD` from the repo's `.dev.vars` and never print it. Stop with `live-server stop --keep-inject`. Save screenshots and `b-report.json` to `/tmp/novarium-tickets/critique<N>/`. Output in Chinese: counts per state and viewport, each finding with rule, location and your verdict (real or false positive); hits covered by the **Decided** list in `docs/agents/critique.md` are known false positives. Never write a novel title. Leave the repo clean.
