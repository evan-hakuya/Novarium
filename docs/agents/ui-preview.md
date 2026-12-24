# Design preview gate

A design preview is a throwaway page that shows a proposed UI next to the current one. It is not 整理预览 or 刮削预览 (GLOSSARY). A change to how the owner-facing UI looks or behaves is agreed on a preview before any code is written. A round in a preview takes a minute; a round after deploy takes a whole PR cycle.

## When the gate applies

- **Applies:** new or changed layout, copy, colour, component, control or interaction; moving something; adding or removing a visible element. The owner's wording does not matter ("调整一下", "优化", "感觉不对" all count).
- **Skips:** bug fixes that restore the intended look (misalignment, overflow, blank space), and small changes the owner has spelled out down to the exact element and text (e.g. "swap these two buttons", "rename X to Y"); the owner asked for those to be done directly. Say in one line that you are skipping the preview and why.
- When unsure, preview.

## Steps

1. **Inspect.** Read the component and the data it renders (API types, server route) so the preview shows real states, not guesses. Done when you can list every state the screen has (empty, unconfigured, loading, error, long text).
2. **Preview.** Build the harness below. Done when the owner can open one URL and see, per state, the current screen next to the proposal.
   - **Owner unsure what they want** (vague request, "我也不确定"): show 2–3 distinct options side by side, not one guess. Name each option by what differs.
   - Show light and dark, desktop and 390 px phone. Look at the screenshots yourself before sending.
   - Mark changes on the proposal: green outline for new, amber for changed, none for kept.
3. **Iterate.** Each round of feedback changes the preview only. Record each decision in `.scratch/design/<slug>/meta.json` (`versions[]` with the feedback that caused each version, and `decisions[]`), so the work survives a context compaction or a reboot and step 4 can copy the decisions into the issue. Done when the owner says OK to a specific version.
4. **Implement.** Open the issue with the approved decisions, then follow `workflow.md`. A visible deviation from the approved preview goes back to step 3.
5. **Verify.** Before opening the PR, screenshot the real page in the same states and viewports: write `apps/web/e2e/shots/<slug>.shots.ts`, run `SHOTS_DIR="$(git rev-parse --show-toplevel)/.scratch/design/<slug>/verify" pnpm --filter @novarium/web shots` (its own test server; `pnpm e2e` does not run it), then move the spec to `/tmp/novarium-tickets/trash/` and compare with the approved preview. Report every difference: promised changes present, nothing else moved. Put the screenshots in the PR evidence.
6. **Clean up.** Move the preview files to `.scratch/design/<slug>/` and stop the preview server.

## Harness

`apps/web/preview/` is git-ignored. Put `<slug>.html` and `<slug>.tsx` there and run `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=macbook-pro npx vite --port 5179 --strictPort --host 127.0.0.1` in `apps/web`. Give the owner `http://macbook-pro:5179/preview/<slug>.html`: Tailscale runs inside Surge on this Mac, and Surge sends `macbook-pro` to `127.0.0.1`. Binding to the loopback address keeps the server off the LAN. `Blocked request` means the server was started without the allowed-hosts variable. Use `http://127.0.0.1:5179` for screenshots. Vite serves any HTML file, so no config change is needed, and the page uses the real `@/` components.

- **Styles:** Tailwind skips git-ignored files, so classes used only in `preview/` are not generated and the layout falls apart. Import `./preview.css` instead of `@/index.css`, containing `@import "../src/index.css";` and `@source "./";`.

- **Current screen:** render the real component. Seed its queries so it needs no backend:

  ```tsx
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(aiStatusQueryKey, status);
  <QueryClientProvider client={client}><AiSettingsCard /></QueryClientProvider>
  ```

- **Proposal:** a copy of the component in the preview file, edited, taking the state as props. Reuse `components/ui/*`; never restyle by hand what a house component already does.
- **Options:** one proposal component per option, rendered side by side, or behind a `Segmented` switcher when they are wide.
- **Theme:** a `Segmented` bound to `useTheme` (`lib/theme.ts`) in a sticky top bar. `useTheme` ignores the URL: have the page read `?theme=dark|light` and pass it to `setTheme` once, for screenshots.
- **Typecheck:** `pnpm typecheck` does not cover `preview/`. Add `preview/tsconfig.json` with `{ "extends": "../tsconfig.app.json", "include": ["."] }` and run `npx tsc --noEmit -p preview` in `apps/web`.
- **Screenshots:** a script in `apps/web/preview/` (so `@playwright/test` resolves) using its `chromium`, moved away with the preview. Radix tooltips close on scroll: scroll, then hover, then take a full-page shot.
