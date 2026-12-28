# Progress (radys-s fork)

## 2026-11-12: Auto model

- What: an "Auto" model with its own Low/Medium/High level. Picking it never reaches a provider; the server replaces it in every command (`OrchestratorV2.dispatch`) with a concrete model chosen from live usage limits: Fable (high), Opus (medium) or Sonnet (low) on whichever Claude account has more room, then Codex, Grok and OpenCode when Claude is out.
- Why: Tomáš wanted one Auto entry in the model picker that routes across all his subscriptions, including Claude A vs B.
- How it shows up: a custom model `auto` (with an `effort` select of low/medium/high) on the Auto Claude instances in settings. No web change was needed; the picker already renders custom models and their options.
- Numbers: resolver 5/5 tests; shared and server typecheck clean (server took 22 min on the first, cold run, ~6 min warm).
- Worked: one wrapper around `dispatch` covers web, mobile, MCP and scheduled tasks. Stickiness keeps a thread on its model until it passes 90% used, so threads do not hop accounts on each message.
- Next: after the first message the composer shows the concrete model, not "Auto"; keeping Auto selected mid-thread needs a client change.

## 2026-11-13 — Auto gets its own icon in the model picker

- What: the `auto` model shows a Route icon in the theme's primary color (picker rows and the composer button) instead of the Claude logo, and drops the account badge, since Auto picks the account itself.
- Why: Tomáš could not tell Auto apart from the concrete Claude models at a glance.
- How: `ProviderInstanceIcon` takes an optional `modelSlug`; `ModelListRow` and `ProviderModelPicker` pass it. Lint rules ruled out Sparkles and raw palette colors.
- Deploy: web-only, so the new `apps/web/dist` was copied into `apps/server/dist/client`; no service restart. The web build took ~45 min on the hub (disk-bound).
- Next: keep "Auto" shown in the composer after the first message (needs the thread to remember the Auto selection).

## 2026-11-13 — Auto shows the model it routes to

- What: the `auto` entry keeps the logo of the provider it routes to (the Claude logo while Claude has room) with a small route badge, and its label names the model and account, e.g. "Auto · Opus 5.5 (B)", in the picker rows and on the composer button.
- Why: Tomáš wanted to see which Claude model Auto uses; the plain route icon hid it.
- How: `describeAutoRoute` (web) runs the server's `resolveAutoModelSelection` on the client's provider snapshots, at the composer's Auto level, on a minute clock. The server still decides per message (a thread may stay on its current model until 90% used).
- Tests: `autoRoute.test.ts` (2 tests: A/B pick per level, fallback to Grok). The test run alone took ~14 min on the hub.

## 2026-11-13: Auto routes by 5-hour use and weekly reset; Auto levels as picker rows; subscriptions overview

- What: Auto now picks between Claude accounts by the freer 5-hour window; when two accounts are within 10 points, it spends the one whose weekly quota resets first (unused quota is lost at reset). Antigravity's Claude models (Opus 4.6 Thinking, Sonnet 4.6) sit right after the Claude subscriptions in every level. `auto-low` / `auto-medium` / `auto-high` fix the level in the model slug, so the Auto tab in the picker lists one row per level, each naming its current route. Usage → Limits opens with a Subscriptions table: one row per account with every window's remaining % and reset.
- Why: Tomáš wants Auto to always use Claude A/B first and route by 5-hour room and weekly expiry, use the Antigravity subscription too, show its levels like other models, and see each subscription next to the pooled view.
- Numbers: autoModel tests 9/9 (3 new routing cases failed before the change, plus a level-slug test). Web typecheck clean in 47 s warm.
- What worked: the Limits page showed Claude and distinct A/B numbers once the hub was quiet. The missing Claude section and copied numbers came from limit probes timing out while the hub was overloaded (load 11, IO pressure ~90).
- Next: one combined web + server build, deployed with a stop/start of t3code.service, then settings switch the Auto tab to the three level rows.

## 2026-11-13: Agents commit each step with its origin

- What: `AGENTS.md` gets a Commits section. Agents commit and push each finished, checked step of medium size or larger, one idea per commit, with a body that says why and where the change came from (issue, PR, review finding, thread link, or the request). PRs merge with a merge commit so those steps stay in `main`. The PR template repeats the rule in one line. Outside the repo, `~/.agents/T3-CODE.md` and the `auto` and `swarm` skills got the same rule.
- Why: Tomáš wants to trace a problem back to the step and request that caused it. One big commit per task, or a squash merge, hides that.
- Numbers: docs only, 4 commits in PR #4. The fork runs no CI checks on PRs.
- Next: watch whether agents keep the cadence. If they do not, add the rule to the built-in orchestration instructions (`orchestrationInstructions.ts`, needs evals).

## 2026-11-13: Auto staggers Claude A/B 5-hour windows

- What: Auto now keeps sending work to the account whose 5-hour window is already running, until any of its windows reaches 90%, then moves to the other account. Within 10 points of 5-hour use, the sooner weekly reset wins. Past 90% everywhere, the account with the most left wins.
- Why: preferring the emptier account started both 5-hour windows at the same time, so both ran out together. Staggered windows let one refresh while the other is in use.
- Numbers: 11 routing tests (3 new), a mutation check (dropping the 90% rule fails 3 tests).
- Next: watch real routing on the hub for a day of use.

## 2026-11-13: Auto levels on every machine

- What: every Claude provider on a fork server lists Auto Low, Medium and High as built-in models, so Auto needs no settings. The model picker pins the three levels at the top of Favorites, from the first Claude instance that lists them, until the user stars an Auto level themselves.
- Why: Tomáš wants Auto in every thread, including threads that run on his PC's own T3 server, which has none of the hub's settings.
- Numbers: 1 new server test, 3 new picker tests; server and web typecheck clean (6 min and 62 s on the hub).
- Next: Tomáš builds the fork desktop app on his PC; Auto there routes only to the providers logged in on that PC.

## 2026-11-14: Auto routes to the Auto instances again; fork synced with upstream for hub2

- What: Auto prefers instances named "Auto…" (the ones launched with `auto-mode.md`) when accounts tie. The fork merged upstream main (653 commits, no conflicts) and runs on hub2 from `~/projects/t3code-auto`.
- Why: since every Claude provider lists the Auto levels (#6), the old "lists an Auto model" check matched every Claude instance. Plain `claudeAgent` shares account A's usage with `claudeAuto` and comes first in the registry, so Auto sent turns to it and the orchestrator never got the routing prompt. hub2 ran upstream nightly (DB schema 89); the fork stopped at 85, so it could not run there.
- Numbers: autoModel 12/12 (the same-account case failed before the fix), ClaudeProvider + ProviderRegistry 80/80, web Auto tests 7/7; typecheck of contracts, shared, server and web clean (21 s server on hub2). Fork build 59 s on hub2.
- Next: link hub and deploy the same branch there; rebuild the desktop app on the PC.

## 2026-11-14: Auto threads stop showing a false "Context handoff pending"

- What: the shared pending-handoff check (web and mobile) resolves an Auto selection the way the server does, keeping the thread's current model while it fits, before deciding a handoff is coming.
- Why: in the real hub2 UI, every Auto thread showed "Context handoff pending: Sonnet 5.5 (AB) → Auto Low (CL)" after each turn, while the server log showed the next message stay on `claudeAutoB` (sticky).
- Numbers: handoff + contextWindow tests 39/39 (the new case failed before); client-runtime, web and mobile typecheck clean. Deployed on hub2 as a web-only build (51 s), no restart.
- Next: link hub and run the same checks there; rebuild the PC desktop app.

## 2026-11-14: Threads routed by Auto stay on Auto

- What: the model Auto picks carries an `auto` option with its level. The server treats it as Auto on the next command (sticky while under 90%), and web and mobile show the thread's composer as "Auto Low · now Sonnet 5.5 (B)" instead of "Sonnet 5.5 Low".
- Why: Tomáš saw "Sonnet 5.5 Low" in a thread started on Auto Low. The server stored only the concrete model, so Auto showed only where a local draft remembered it, and clients without the fork's composer sent the concrete model, ending Auto for that thread.
- Numbers: autoModel 12/12, handoff + contextWindow 39/39 (a recursion the stamp caused was caught by the handoff test); shared, client-runtime, web, mobile and server typecheck clean. Checked in a clean incognito browser on a scratch copy of hub2's data: a thread started on Auto Low over the CLI shows Auto Low in the composer.
- Deploy: service now runs from `~/.t3/fork-current` (a symlink to the deploy checkout), so a new build goes into a fresh checkout and the restart flips the link.
- Next: hub (link it first) and a fork build of the PC desktop app; the stock app still shows the concrete model.

## 2026-11-14: Auto fails over to the next subscription the moment one hits its limit

- What: `AutoFailoverService` watches failed runs. When a run on an Auto thread fails with a usage limit (`usage_limit` class: Claude 429 / 5-hour / weekly, Codex `usageLimitExceeded`, Antigravity `RESOURCE_EXHAUSTED`) or no capacity (`UNAVAILABLE`, Claude 529), it benches that provider instance (`AutoCooldown`, until the reported reset, else 30 min; 5 min for no capacity) and sends the thread back through Auto with "Continue where you left off". Auto routing (`resolveAutoModelSelection`) skips benched instances, the sticky current one included. At most 6 failovers per thread per hour.
- Why: Auto routed only when a message was sent. A limit hit mid-work left the thread failed, and the upstream recovery worker resumed it on the same account hours later, at reset. Tomáš wants Auto to chain across all subscriptions as soon as one runs out. The PC's own DB showed 28 failed runs in two days, most of them limit errors (429, quota, capacity) that should have moved on.
- Numbers: autoModel 13/13 (new blocked case), AutoFailoverService 6/6; server typecheck clean.
- Limits: the bench is in memory, so a server restart forgets it (the usage report takes over). A failure whose session error differs from the run's error item has no error class and is not failed over.
- Next: build the PC desktop app from `tomas/pc-nightly`; deploy to hub/hub2.

## 2026-11-15: Auto failover review fixes, and a way back to the better model

- What: (1) Auto's sticky rule now gives way when a better candidate for the level has room again. Before, a thread that failed over to a weaker model (say Grok) stayed there for good while that account was under 90% used, even after Claude reset. (2) Failover follows the `autoResumeLimitedThreads` setting: off means the failed instance is still benched (the next message the user sends routes around it), but T3 sends nothing on its own. (3) Failover skips a provider's own subagent threads, which cannot receive messages.
- Why: review of `d25e0609c7` before it went on the PC. The failover sends turns by itself, so a mistake there spends every subscription. The one-way downgrade contradicted the Auto skill, which says a provider re-enters the chain when its window resets.
- Checked and left alone: the domain event stream starts at the latest sequence, so a server restart does not replay old failed runs into failovers. A failover and the upstream reset-resume cannot both fire: the resume needs the thread's latest run to be the failed one. The return to a better model needs that account under 90%, so a thread does not hop back onto an account about to run out.
- Numbers: autoModel 14/14, AutoFailoverService 7/7, server typecheck 0 errors.
- Cost: moving back up is one more provider handoff (a thread summary). It happens once per reset, on the next message.
- Next: build the PC desktop app from `tomas/pc-nightly` and install it.

## 2026-11-15: Resume works on every provider; limited hand-picked threads move to Auto

- What happened (PC, thread "Port Hub T3 App Improvements to PC"): Claude hit its 5-hour limit. The thread was not on Auto (it started on the Auto instance before Auto existed, with a plain Opus model), so no failover ran. The composer was switched to Grok and Resume pressed. Grok has no native resume, so each Resume failed at once with "Native resume is unavailable". The one "continue" that reached Grok ran a few tool calls, then hit Grok's free limit, which T3 cannot see in usage windows. Every later "continue" went to Grok again and failed. Result: about ten turns with no answer.
- Fix 1 (`ProviderTurnStartService`): Resume on a provider without native resume now starts an ordinary turn with "Continue where you left off." (plus the handoff context when the provider changed) instead of failing. Upstream's test "refuses unsupported resume" was rewritten to the new behavior.
- Fix 2 (`AutoFailoverService`): a thread not on Auto that hits a usage limit now fails over through Auto at the level its model implies (Fable/Sol/Astra high; Sonnet/Haiku/Flash/OpenCode/Luna low; else medium). Delegated threads not on Auto are left alone: their parent chose the model.
- Setup repo: `fallbackModelSelection` (Grok) is cleared by `apply-auto-settings.py`; the health check warns while it is set.
- Numbers: AutoFailoverService 8/8; ProviderTurnStartService 65/69, the same 4 failures as before the change (Windows-only git/startup tests); server typecheck 0 errors.

## 2026-11-18: Auto High runs Opus 5.5 at Extra High, not Fable

- What: `AUTO_CANDIDATES.high` now starts with `claude-opus-5-5` at the `xhigh` effort level ("Extra High", one step above High), and Fable 5.2 is gone from the high chain. The Antigravity Opus, Codex Sol/Astra/Luna, Grok and Gemini fallbacks keep their `high` effort. `impliedAutoLevel` (the failover path for hand-picked threads) no longer reads Fable as a high model, since Fable now only sits in the medium chain.
- Why: Tomáš's Claude accounts have no Fable access yet, so Auto High routed to a model that was never usable there and fell through to Opus at plain High. He asked for Auto High to mean Opus at a higher effort.
- Numbers: autoModel 14/14, AutoFailoverService 8/8, claudeModelOptions 7/7. Effort levels the catalog offers for Opus 5.5: low, medium, high, xhigh, max, ultracode, ultrathink; `max` is one step above `xhigh` if he wants the ceiling.
- Next: ship on the PC fork build, then hub and hub2.

## 2026-11-18: Fork synced onto upstream `373ec12be6`

- What: the 18 fork commits from `1f698f01d9..bd33ae897c` were rebased onto upstream main `373ec12be6` (300 upstream commits newer). #10 (Auto High on Opus at Extra High), merged to fork main during the sync, comes in through a normal merge. `origin/main` is recorded as an ancestor with an `-s ours` merge, as in the previous sync, so the PR merges without a force-push.
- Why: the fork was 300 commits behind upstream two days after the last sync.
- Conflicts: 3 sites in 2 files, all from upstream translating the whole app (#37893): `ProviderModelPicker.tsx` (fork's Auto trigger label vs upstream's `gt()` labels) and `UsageLimitsPooled.tsx` (imports moved to `usageLimitsCopy.ts`). Kept upstream's translated strings and the fork's Auto and pooled-view behavior.
- Adapted to upstream: reset advice (`suggestResetCredit`) moved from `usageLimits.ts` to `usageLimitsCopy.ts`, where upstream now keeps `formatDuration` and other client copy. The fork's pooled view, chart, reset advice and Subscriptions heading wrap their copy in `<T>`/`gt()` (upstream's `no-untranslated-copy` lint), and the web catalogs gained those 17 keys.
- Numbers: `vp run check:changed` all pass (typecheck 42 packages, 492 tests in 25 files, lint, knip, format, react compiler); `vp run i18n:check` pass; `UsageLimitsPooled.browser.test.tsx` 2/2.
- Real run (worktree `.t3`, seeded copy, never `~/.t3/userdata`): Auto High/Medium/Low pinned at the top of Favorites with their routes, Usage → Limits pooled view and reset advice render, one Claude Haiku turn answered. Production build (`apps/web vp run build`, `apps/server node scripts/cli.ts build`) boots on an empty data dir.
- Next: Tomáš switches hub2 and hub to the new build.

## 2026-11-18: Auto-routed Claude turns see their level in the system prompt

- What: when Auto routed a Claude turn, the system prompt ends with one line, `Auto level: <low|medium|high>`, taken from the `auto` option the router stamps on the selection. Hand-picked models get nothing new. The level is part of the compiled Claude selection, so a level change on a live session (say Auto Medium → Auto High, where only the effort moves on the same Opus 5.5) is no longer applied live: the next turn reopens the process with resume, as a thinking change already does. A level change while a background shell runs is refused the same way.
- Why: since #10, Auto High runs Opus 5.5 at Extra High. `~/.agents/auto-mode.md` told the orchestrator to read its level from its model name (Opus → medium), so every Auto High thread routed itself as medium and could not see the level Auto picked.
- Providers: Claude only. Only the Claude Auto instances (`claudeAuto`, `claudeAutoB`) carry `auto-mode.md`; Codex, Grok, OpenCode and Antigravity have no Auto orchestrator prompt to correct.
- Numbers: the new adapter test failed on base (live effort change, no reopen) and passes; ClaudeAdapterV2 + claudeModelOptions 475/475. Real run on the worktree's seeded `.t3`: one Auto Low thread over the CLI (Sonnet 5.5 at low, Auto's first Low candidate) quoted `Auto level: low` from its system prompt.
- `~/.agents`: `auto-mode.md` and the `auto` skill read the level from that line and fall back to the model name only without it.
- Next: deploy on hub2 and the PC; copy the `~/.agents` change into `radys-s/t3-setup-improvements` for hub.

## 2026-11-19: Auto ranks accounts by weekly pace

- What: among accounts with room, Auto now goes first to the one with the higher weekly pace: weekly % left divided by the hours until that weekly window resets, the burn rate that spends the quota exactly at its reset. Paces within 15% of each other tie, and then the old order decides (the further along 5-hour window, so windows still stagger, then the sooner weekly reset). An account without weekly data ranks after accounts that have it; a weekly window that reports no reset has not started, so it counts as a full window from now (a fresh week, about 0.6%/h). A one-model weekly window counts only for its model: the per-window check moved out of `exhaustedUsageWindow` into `usageWindowLimitsModel`, which Auto's pace reuses and which now reads Claude's `seven_day_<model>` windows the way the server's hub pool check already did, so a spent Fable-only allowance no longer blocks Opus on that account. Unchanged: Auto-aware instances first, the 90% guard, the sticky rule and the return to a better model.
- Why: Tomáš asked Auto to "focus mainly on the weekly limit, by how depleted it is". The weekly quota is the scarce one: what is left at the weekly reset is lost, and an account that runs dry early blocks a whole day. On 2026-11-19 07:15 CET Claude A had 32% left for 52.8 h (0.61%/h) and Claude B 60% for 149.8 h (0.40%/h), and the 5-hour stagger, not the weekly state, chose between them.
- Numbers: autoModel 17/17 (the 2026-11-19 example, the no-weekly-data case, the unstarted-window case and the one-model-window case failed on base), usageLimits 99/99 (the new Claude row failed on base), AutoFailoverService 8/8, handoff 17/17, codexUsageLimits 20/20, autoRoute 2/2 (it already failed on fork main: it still expected Fable for Auto High). `vp run check:changed`: format, lint, knip, typecheck (36 packages) and 120 tests in 4 files pass. Real run on the worktree's seeded `.t3` with the two Auto instances: Usage → Limits showed A at 27% weekly left for 2d 2h (0.54%/h) and B at 60% for 6d 3h (0.41%/h), and the picker named A for every level (Auto High · Opus 5.5 (A)). The old rule also picks A right now (A's 5-hour window 39% used, B's 1%), so this run shows the wiring, and the unit tests cover where the rules differ.
- `~/.agents`: the `auto` skill drops "Never move work between Claude A and Claude B because of limits" and says Auto picks the account by weekly pace.
- Next: backlog 2 (model-aware room) can build `hasRoom` on `usageWindowLimitsModel`; today a one-model window at 90% still marks the whole account as out of room. Deploy on Tomáš's word.

## 2026-11-19: Fork synced onto upstream `aced664ed9`

- What: the 28 fork commits since the last sync were cherry-picked onto upstream main `aced664ed9` (175 upstream commits newer, 699 files changed): the 20 commits of the 2026-11-18 sync (its 18 replayed fork commits, its i18n catalog commit and its progress entry; first parent of `373ec12be6..1eafff1cc9^2`), then #10, #12, #13 and #15. Fork main also holds the pre-sync originals of older fork commits (they come in through the second parents of #9 and #11); those were left out, so nothing is applied twice. The fork main that was replayed (`1a2d9afd88`) is recorded as an ancestor with an `-s ours` merge, as in the last two syncs, so the PR merges without a force-push. #14 (fork CI on GitHub-hosted runners), merged to fork main during the sync, comes in through a normal merge: it only changes `ci.yml` and `mobile-fingerprint-check.yml`, which upstream did not touch.
- Why: the fork was 175 commits behind upstream a day after the last sync.
- Conflicts: 2. `Orchestrator.ts` imports: upstream's `assistantCitations` import next to the fork's `autoModel` and `ProviderRegistry` imports; kept both. `docs/progress.md` on #10: took fork main's text as of #11, which had resolved the same conflict. The other 22 files both sides changed merged cleanly.
- Adapted to upstream: upstream's Resume fix (#38847) added `RESUME_PROMPT` to `ProviderTurnStartService.ts` with the same text as the fork's `MANUAL_RESUME_CONTINUE_TEXT`; the fork's Resume on providers without native resume now sends upstream's constant. The two paths never meet: the fork's forces `resume: false`. Nothing else needed changes: for each file, the lines the fork adds and removes are the same on the new base as on the old one, and apart from that swap `git diff origin/main HEAD` holds exactly upstream's changes. `OrchestratorV2Shape` did not change upstream, so Auto routing still wraps every command.
- Upstream change that touches Auto: a steer the agent never read is now sent again once its run ends (`requeueUnreadSteers`), on that run's model and without Auto routing. If the run failed on a usage limit, the steer waits for that account like any message queued before the failure, and failover still moves the thread: the queue holds runs for a limited instance, and the thread keeps the failed run as its latest. Before the sync such a steer was never sent.
- Numbers: `vp run check:changed` (56 files since upstream/main, #14 included) all pass: typecheck 42 packages, 986 tests in 27 files, lint, knip, format, react compiler. `vp run i18n:check` pass. Focused: autoModel 17/17, usageLimits 99/99, AutoFailoverService 8/8, ProviderTurnStartService 88/88; with the 3 Orchestrator test files, ClaudeAdapterV2 and ProviderRegistry, 809/809 in 9 files.
- Real run (worktree `.t3`, seeded from a read-only copy of the live database, settings with only the two Auto instances): Auto High · Opus 5.5 (B), Auto Medium · Opus 5.5 (B) and Auto Low · Sonnet 5.5 (B) pinned at the top of Favorites. Usage → Limits showed the Subscriptions table (A: 9% of the 5-hour window left, 21% weekly; B: 81% and 57%) and the pooled Claude view with its reset advice. B is the route because A's 5-hour window is past the 90% guard. One Claude Haiku 5.5 turn answered "OK".
- Review: one read-only review of the resolutions found no bugs. Taken: the `RESUME_PROMPT` swap. Checked and set aside: the claim that a re-sent steer starts on the limited account and stops failover (`usageLimitHoldsQueue` keeps it queued; upstream's "keeps queued user selections and pauses only the limited provider" test pins that).
- Next: Tomáš merges the PR, then switches hub2 and hub to the new build. Open, not part of the sync: queued messages and re-sent steers stay on the account that failed instead of following an Auto failover, and the fork's 17 Usage keys are still English in the 9 non-English web catalogs (since the 2026-11-18 sync).

## 2026-11-19: Auto room check counts only windows that limit the model

- What: `hasRoom` and `peakUsedPercent` in Auto routing (`autoModel.ts`) are now model-aware: they only consider active windows that limit the candidate model, determined via `usageWindowLimitsModel`, and ignore expired windows whose reset time has passed. Claude's extra-usage spend window (`monthly_spend`) limits no model when the account has plan windows (`usageWindowLimitsModel`, like Codex's credit cap), so it neither counts for room nor blocks the account at 100% (`exhaustedUsageWindow` was wrong there too). Unknown usage (no report, no window that limits the model, or no session window) no longer masquerades as 0% used: accounts with unknown usage rank after accounts with known room and before accounts past 90%, do not pull sticky threads back via `betterHasRoom`, and an account without a session window ranks after one with a known session.
- Why: Auto previously computed `peakUsedPercent` across all windows of an instance regardless of model, so a model-specific window (e.g. Claude's `seven_day_<model>` for Fable at 90%, or Antigravity's Gemini session pool at 90%, or Claude's extra-usage spend at 90%) marked the entire account full for all models including Opus. Furthermore, missing usage data read as 0% empty, making unprobed instances look fresh, win "most left" tie-breaks, and incorrectly steal sticky threads through `betterHasRoom`.
- Numbers: autoModel 24/24 tests pass (8 new tests failed on base covering model-specific windows, Antigravity pools, monthly spend, expired windows, unknown usage ranking, missing session window, sticky retention, and past-90% ordering). `vp run check:changed` passes clean: format, lint, knip 1/2 and 2/2, typecheck (36 packages), 26 tests in 2 files.
- What worked: real run on dev server seeded from read-only live data (`.t3/userdata`), where Auto Low cleanly dispatched and answered "Auto (low)\n\nOK" on Claude Sonnet 5.5.
- Review: own review plus a read-only review on the second Claude account. Fixed, each with a failing assertion first: `monthly_spend` counted again once plan windows passed 90%, and at 100% it blocked an account whose plan had room. Removed dead code: the contract requires `usedPercent`, and Grok's missing percentage is a real 0%, so "a window without `usedPercent`" cannot happen; the tests now use reachable unknown cases. Reverted an unrequested change that dropped expired weekly windows from the pace. Open: providers that never report a window for the model (OpenCode free models, no-usage providers) are always unknown, so a thread that fell back below them never returns through `betterHasRoom`; and an account whose windows have all reset reads as unknown until the next probe.
- Next: Tomáš merges the PR, then switches the hubs to the new build.

## 2026-11-19: Grok usage is unknown on unified-billing accounts, not 0%

- What: the Grok usage reader (`grokUsageResponseToLimits`, used by the Grok provider and the CLIProxyAPI usage source) no longer turns a missing `creditUsagePercent` into 0% when the billing response says `isUnifiedBillingUser: true`. Such an account now reports no window. Since #17, Auto reads that as unknown: it ranks after accounts with known room and before accounts past 90%, and it cannot pull a thread back through `betterHasRoom`. Usage → Limits shows "No limits reported." Unchanged: an account that gets a percentage keeps it, and a non-unified account still reads a missing percentage on a complete weekly or monthly period as 0% (upstream #17061).
- Why: Tomáš reported "grok doesn't work or shows wrong quota numbers". On his account `GET /v1/billing?format=credits`, the only billing call the Grok CLI makes, returns the weekly period (2026-11-15 → 11-22), `onDemandCap`, `onDemandUsed` and `prepaidBalance` at 0, and `isUnifiedBillingUser: true`, but no `creditUsagePercent`, even while Grok stops turns with "usage limit reached". T3 showed 0% used, so Auto treated Grok as wide open and kept sending it turns.
- Not used: `?format=subscription` gives `monthlyLimit.val` 0 and `used.val` 1922 for November. A zero limit gives no percentage (0 may mean "no cap" as well as "no allowance"), and it is a monthly figure, not the weekly window that refuses turns.
- Numbers: the new row in `GrokProvider.test.ts` failed on base (a 0% weekly window) and passes; GrokProvider 28/28, cliproxyApi 39/39. `vp run check:changed`: lint, knip, graphql, typecheck (10 packages) and 30 tests in 2 files pass; format passed after `vp fmt` re-wrapped the new test assertion.
- Runtime: the fixed `readGrokAccount` against hub2's live Grok login returned `windows: []`.
- Open: unknown Grok is still picked when it is the first usable candidate in a chain. After "usage limit reached" Grok gives no reset time, so Auto benches it for 30 minutes (`LIMIT_COOLDOWN_MS`) and then tries it again. Using the billing period end as the reset would stop those retries until the week ends.
- Next: Tomáš merges the PR, then switches the hubs to the new build.

## 2026-11-19: Fork synced with upstream `8edefc8818` by a merge

- What: upstream main `8edefc8818`, 41 commits newer than the last sync base `aced664ed9`, was merged into fork main `fefb7f24a7` with a real merge (`6e4ad0e032`). Fork main stays an ancestor, so the PR merges without a force-push and the fork's commits keep their ids. The last three syncs replayed the fork commits onto upstream and recorded fork main with an `-s ours` merge; with 41 commits and no textual conflicts, a merge is the smaller change.
- Why: fork main was 41 upstream commits behind after #16.
- Conflicts: none in the text. Seven files changed on both sides and git merged them: `ClaudeAdapterV2.ts`, `Orchestrator.ts`, `ProviderTurnStartService.ts` and its test, `ProviderRegistry.test.ts`, `ChatView.tsx` and `packages/shared/package.json`.
- Semantic conflict: upstream #39229 hides Resume when the run's provider session reports `supportsNativeResume: false` (ACP, so Grok, Kiro, fx and ACP Registry, plus Pi and Muse) and no message is left unsent, because upstream's server refuses such a resume. The fork's server sends "Continue where you left off." instead (2026-11-15), so `deriveResumableRunId` offers Resume for every interrupted or usage-limited run again. Upstream's capability flag and adapter values stay. Sessions recorded before this build carry no flag, so the gate would first have shown on new Grok sessions.
- Fork behavior kept: per file, the lines the fork adds and removes in `git diff upstream/main...origin/main` (old base) and `git diff upstream/main...HEAD` (new base) are the same for 59 of 61 files; the other two are the Resume fix.
- Checked and left alone: #39103 (a turn start reads fewer subagents, transfers and messages; the unsent message and the handoffs the resume prompt needs are still read), #39114 (`modelsRetained` keeps a failed check's models in the picker; Auto's `usable()` never read provider status), #39049 (released sessions), #39132 (fresh runs retire side-chat handoffs).
- Found on the way: `handoff.test.ts` "previews an Auto selection as the model Auto keeps, not as a handoff" has failed on fork main since #17 (a `TypeError` reading `window.id`). Its usage windows lacked the `id` and `label` the contract requires, and #17's checks ran only autoModel and usageLimits. The fixture now has them. Comments in `ProviderTurnStartService` listed OpenCode among the providers without native resume; both OpenCode adapters resume natively.
- Numbers: `vp run check:changed` against fork main (157 files, at `9a5230d0f6`): unused patches, format, lint, knip, graphql, typecheck (42 packages) and react compiler pass; tests 3705/3706 in 79 files. The one failure, upstream's `ChatView.browser.test.tsx` retention test ("lets go of the thread structures it has replaced", #36390), hit its 15 s timeout under that load and passes alone. `vp run check:changed upstream/main` (the fork's 61 files, at `604e422094`): all pass, 1062 tests in 29 files. `vp run i18n:check` pass. Focused: ClaudeAdapterV2 470/470, ProviderTurnStartService 90/90, ProviderRegistry 94/94, the 3 Orchestrator files 34/34, AutoFailoverService 8/8, GrokProvider 28/28, autoModel 24/24, usageLimits 99/99, usagePoolProjection 7/7, handoff 17/17, threadExecution 37/37 (its no-native-resume row failed on the merge).
- Real run (worktree `.t3` seeded from a read-only snapshot of the live database, settings with only the two Auto instances and `autoResumeLimitedThreads` off): migration `100_TurnStartReadIndexes` applied to the snapshot, and the server started with no errors in its log. One Auto Low turn in a scratch project, sent over the CLI, went to Auto B on Sonnet 5.5 and answered "OK" with `Auto level: low` from its system prompt.
- Review: one read-only review on the second Claude account found no bugs. Taken: the OpenCode comment. Left: upstream's Resume test table now expects Resume in every row; keeping upstream's rows keeps later syncs simple.
- Switching the hubs: migration `100_TurnStartReadIndexes` adds three partial indexes. The Node pins did not change.
- Next: Tomáš merges the PR, then switches hub2 and hub to the new build. Not checked in a browser: the Resume button on a stopped Grok run.

## 2026-11-19: "Resume after usage limits" says it also moves Auto threads

- What: the description of **Resume after usage limits** (web Settings → Threads, mobile thread settings) now reads "Continue threads after a usage limit: threads on Auto move to the next subscription with room, other threads resume when their limit resets. You can cancel auto-resume in each thread." Settings search also matches "auto failover switch subscription account". `docs/user/thread-sidebar.md` says the same switch gates the Auto move. Translated in all 9 non-English web and mobile catalogs. No server change: `AutoFailoverService` still sends nothing while the switch is off.
- Why: the switch was off on both hubs. When Claude A hit its 5-hour limit, Auto benched it but never moved the thread, which sat idle for 50 minutes. The old text only spoke of resuming at reset.
- Numbers: `vp run i18n:check` pass; `vp run check:changed`: format, lint, knip, typecheck (3 packages), 2 test files and react compiler pass.
- Real run: dev server on a seeded worktree `.t3`; Settings → Threads shows the new text, and searching "failover" lists the switch.
- Next: Tomáš merges the PR.

## 2026-11-19: Fork Usage strings translated

- What: the 17 web strings the fork added to Usage → Limits (the pooled view: "Pool empty", "First empty", "Next reset", the burn labels, "Reset advice:", "Subscriptions", the chart's "Now", "projected" and aria label, and their values) are translated in de, es, fr, ja, ko, pt-BR, ru, sv and zh, following each catalog's existing words for pool and reset. Mobile has none of these keys.
- Why: they were added before the 2026-11-18 sync and stayed English in every non-English catalog.
- How found: keys in the fork's web `en.json` that upstream's lacks: 17, all still English in `ja.json`.
- Numbers: `vp run i18n:check` pass; `vp run check:changed`: format and typecheck (2 packages) pass.
- Next: Tomáš merges the PR.

## 2026-11-20: Fork synced with upstream `66b8a94f8d` by a merge

- What: upstream main `66b8a94f8d`, 93 commits newer than the last sync base `8edefc8818`, was merged into fork main `2f21fd0fbe` with a real merge (`29aceeea47`), as in the last sync. Fork main stays an ancestor, so the PR merges without a force-push and the fork's commits keep their ids.
- Why: fork main was 93 upstream commits behind after #19.
- Conflict: one, in `ProviderTurnStartService.ts`. Upstream #39306 wraps the text sent to the provider in `withMessageSenderNote`, a line that tells the agent when another agent, a scheduled task or a T3 tool sent the message. The fork sends "Continue where you left off." when Resume is pressed on a session without native resume (2026-11-15). The note now wraps whichever text the fork picks. Every client sends Resume as `createdBy: "user"`, which gets no note, so Resume still sends the bare prompt. The 30 other files changed on both sides merged without conflicts, among them AGENTS.md and the web and mobile catalogs.
- Fork behavior kept: `git diff upstream/main...origin/main` (old base) and `git diff upstream/main...HEAD` are both 75 files, +3637/-242, and per file the lines the fork adds and removes are the same in 74. The 75th is the conflict above.
- Checked and left alone: #39283 (the mobile goal pill sends `/goal clear` and `/goal resume` with the thread's stored model; Auto routing also matches a routed selection by its stamped `auto` option, so the command routes like a typed message, as on web), #39281 (a delivered handoff of a failed run is not re-sent to later fresh sessions; Auto failover gets a new handoff for its new provider thread), #35343 (camel-case badge initials; the fork's instance names have two words), #39287 (no `MemoryHigh` for agents on hosts without swap; both hubs have swap). Auto failover's message (`createdBy: "agent"`, `creationSource: "server"`) gets no sender note.
- Numbers: `vp run check:changed upstream/main` (the fork's 75 files): unused patches, format, lint, knip, graphql, typecheck (42 packages), 1105 tests in 31 files (the fork's 15 test files among them) and react compiler pass. `vp run i18n:check` pass. The agent context budget did not change.
- Real run (worktree `.t3` seeded from a read-only snapshot of the live database, settings with only the two Auto instances and `autoResumeLimitedThreads` off): migration `101_DelegatedTaskReadIndexes` applied to the snapshot, and the server ran for 15 minutes with the three Claude drivers, provider status probes and usage sweeps. Of its 4147 trace spans, the only failures are two lookups for managed Codex and Antigravity installs the fresh data dir lacks, and two spans interrupted at shutdown. No agent turn was sent.
- Review: one read-only review on the second Claude account found no bugs. It confirmed that only clients start a manual Resume, so that path never gets a sender note, and that #39281 leaves Auto failover alone: failover moves the thread to another provider thread, which gets its own new handoff. Noted, not acted on: a run on a provider without native resume that failed after an injected handoff now resumes with only "Continue where you left off.", so if that session never kept the failed prompt, the handoff's context is missing. Upstream accepts the same trade-off for native resume.
- Switching the hubs: migration `101_DelegatedTaskReadIndexes` adds two partial indexes. The Node pins did not change.
- Next: Tomáš merges the PR, then switches hub2 and hub to the new build. Upstream main moved 61 commits overnight (`da54e47f26`); they merge without textual conflicts but touch 29 fork files, among them `threadExecution.ts` (the Resume gate), `server.ts`, `Orchestrator.ts` and `ClaudeAdapterV2.ts`, so they go in the next sync.

## 2026-11-20: Fork synced with upstream `16d40942ac` by a merge

- What: upstream main `16d40942ac`, 69 commits newer than the last sync base `66b8a94f8d`, was merged into fork main `9b157f83e0` with a real merge (`04ba054acf`), as in the last two syncs. Fork main stays an ancestor, so the PR merges without a force-push and the fork's commits keep their ids.
- Why: fork main was 69 upstream commits behind after #22 (the 61 noted there at `da54e47f26`, plus 8 since, among them the v0.1.11 release commit).
- Conflicts: none. The 29 files changed on both sides merged cleanly: the web and mobile catalogs, `ClaudeAdapterV2.ts`, `Orchestrator.ts`, `server.ts`, `ProviderRegistry.test.ts`, `ChatView.tsx`, `settingsSearch.ts`, `docs/user/thread-sidebar.md`, and `threadExecution.ts` and its test.
- Fork behavior kept: the fork's diff against upstream is 76 files before (`66b8a94f8d..9b157f83e0`, +3653/-243) and after the merge (`16d40942ac..04ba054acf`, +3643/-233). Per file, the lines the fork adds and removes are identical in 66. The other 10 are the web catalogs, where one key line (`1b16346722b65812`) counted as moved in the old diff and not in the new one. Parsed as JSON, each of the 20 web and mobile catalogs equals the old base plus the fork's key changes plus upstream's, and no key was changed by both.
- The Resume gate: upstream's only change to `threadExecution.ts` (#37419) adds `lastErrorSource`, which keys the error banner. `deriveResumableRunId`, and with it Resume on providers without native resume, is untouched.
- Checked and left alone: #39417 (an agent's automatic send waits behind a queued agent message; Auto failover sends only after the run failed, so there is no active run to overtake), #38869 and #39455 (subagent delegation after the parent's turn, compaction follow-ups), #39528 (Claude steering no longer interrupts tools; the `Auto level:` line and the reopen on a level change are untouched), #39502 (provider batches drop superseded entity snapshots; failover listens for `run.updated`, which still arrives), #39378 (Antigravity's new "Auto" is agy's own auto-review permission mode, not the Auto model). No upstream change touched `autoModel.ts`, `AutoFailoverService.ts`, `ProviderTurnStartService.ts`, the Grok usage reader, or the contract files the fork reads (`server.ts`, `providerUsageLimits.ts`, `modelSelection.ts`, `orchestrationV2.ts`).
- Numbers: `vp run check:changed 16d40942ac` (the fork's 76 files): unused patches, format, lint, knip, graphql, typecheck (42 packages), 1107 tests in 31 files and react compiler pass. `vp run i18n:check` pass.
- Real run: `vp run migrate-dev-db` seeded the worktree's `.t3` from a read-only snapshot of the live database (5 projects, 28 threads, 137.5 MB) and applied `101_DelegatedTaskReadIndexes` (from the last sync, not yet deployed) and `102_ThreadItemCounts`. The new per-thread item totals match the per-run counts for all 28 threads. The server then booted on that data dir with settings holding only the two Auto instances and auto-resume off. Replaying Auto on the snapshots it cached (A at 99% weekly, past the 90% guard; B at 78%): Low → Auto B Sonnet 5.5 at low, Medium → Auto B Opus 5.5 at medium, High → Auto B Opus 5.5 at max. No agent turn was sent.
- What went wrong in the run: the first boot inherited this agent's `CLAUDE_CONFIG_DIR` (Claude B), so the instances without their own home path read account B's usage. The second boot unset the Claude session variables; agents running on Claude B should do the same before starting a dev server. On a fresh data dir, the startup welcome thread (dev and `t3 start` only; `t3 serve`, which the hubs run, never creates it) is created about 4 s before the first Claude probe returns, so Auto rejects it and it is skipped with a warning. With cached snapshots it routes like any thread (the second boot: Auto Medium, Opus 5.5). That path is unchanged by this merge. Trace of the second boot: 3406 spans in about 4 minutes, 2 failures (the managed Codex install the fresh data dir lacks, one transport error from Claude's usage endpoint); all three Claude checks passed.
- Fixed (`6606a46979`): Auto skips a provider whose runtime the manifest rates broken. Upstream #38970 rates Antigravity below 1.5 broken for T3 0.1.10 and up (hub2's live manifest already did; now the bundled one does too), and #39427 refuses a session on any runtime rated broken. Auto's `usable()` ignored the rating. On hub2, Antigravity A and B run 1.4.5 and still list Gemini 3.8 Flash, and B's Gemini pool is 7% used. Replaying Auto on hub2's live provider snapshots with both Claude accounts exhausted, Auto Low went to Antigravity B before the fix (a refused session, which failover does not handle) and goes to OpenCode after it; Medium and High reach Grok first either way. The new row in the Antigravity fallback test failed on the merge and passes; autoModel 24/24, autoRoute and AutoFailoverService pass.
- Review: one read-only review on the second Claude account found no semantic conflicts and confirmed each call above (failover sets no `deliveryIntent`, so #39417 never queues it; a stream's failure waits for its queued snapshots, so the error item commits before `run.updated: failed`). Its one finding, Auto routing to a broken runtime, is the fix above.
- Switching the hubs: migrations `101_DelegatedTaskReadIndexes` (two partial indexes) and `102_ThreadItemCounts` (a table filled from the existing counts, an index and five triggers). The app version is 0.1.11. The Node pins and the lockfile did not change.
- Next: Tomáš merges the PR, then switches hub2 and hub to the new build. Update Antigravity A and B in Antigravity setup: until they run 1.5 or newer, the server refuses them and Auto now skips them. Upstream main moved 3 commits during the sync (`f2d4df0367`: #39585, #39579, #39569); they touch none of the fork's files and go in the next sync.

## 2026-11-21: Threads launched from a thread are listed under it and notify it

- What: `t3_thread_launch` called from a thread here stamps the new thread's `delegatedFrom` with the caller. The web lineage panel lists launched threads, the web sidebar nests them under the launcher, and their approvals and questions roll up to the launcher's row. `LaunchedThreadNoticeReactor` sends the launcher a `delegated_task` notice when a launched thread's run ends completed, failed or interrupted, through the same steer-or-queue path delegated tasks use.
- Why: a maintainer thread that launched workers lost track of them in the UI and had to poll with `t3_thread_wait`.
- Left out on purpose: runs the user typed in the launched thread, runs its own monitor woke, cancelled runs, interrupted runs a queued run carries on, and archived launchers send no notice. A linked environment cannot name a thread here as a parent. Mobile has no lineage view, so there a launched thread keeps its own row.
- Numbers: `vp run check:changed` over 31 files: format, lint, knip, graphql, typecheck (38 packages), 231 tests in 20 files and react compiler pass.
- Real run: dev server on the worktree's seeded `.t3`, a Haiku 5.5 launcher calling `t3_thread_launch`. Before, the worker was its own sidebar row and the launcher showed nothing; after, the launcher listed it under its lineage, the sidebar nested it, and its finished run landed as a notice in the launcher's turn. Archiving the worker removed it from the launcher's lineage.
- Review: one read-only review on the second Claude account. Fixed: a user's own turns in a launched thread woke the launcher, mobile hid launched threads with no way in, interrupted-then-continued runs sent two notices, a link could name a local parent, the roll-up walked through an archived launcher, and the graph's environment was optional. Documented, not fixed: the notice follows the live event stream, so a run that ends while the server is down sends none.
- Next: Tomáš decides whether the `t3_thread_launch` tool text ("new top-level thread") should change; that needs the model evals in `evals/README.md` first.

## 2026-11-21: Queued Auto messages follow the thread's failover choice

- What: queued messages and unread steers stamped by Auto routing now use the thread's current model selection when their run starts. `queuedRunFollowsCurrent` treats an Auto-stamped run like a delegated completion or unpinned scheduled delivery, and the unread-steer requeue reads the thread selection instead of the one frozen in the steer or run.
- Why: after an Auto usage-limit failover moves the thread to another instance, messages already in its queue and steers requeued by `requeueUnreadSteers` still started on the limited instance. Pinned, user-chosen selections stay unchanged, and the existing `autoResumeLimitedThreads` gate still decides whether Auto resumes at all.
- Fix: one helper in `Orchestrator.ts` shared by the two queue-selection paths, plus one selection override in the steer requeue. No change to routing, failover, or the queue order.
- Tests: two cases in `runtimeLayer.test.ts`, stamped through events because the test layer has no usable Auto provider. Both failed on the base (a queued run stayed `queued`; a requeued steer kept `codex` instead of `codex_alternate`) and pass with the fix. `vp run check:changed` passes all seven steps: format, lint, knip, graphql, typecheck (3 packages), 233 tests in 5 files.
- Real run: a scratch database was migrated from a read-only snapshot of the live data into the worktree's `.t3/verify` (69 MB, 5 projects). `vp run dev:server --home-dir .t3/verify` booted on port 15326 and answered an HTTP request before being stopped by the PIDs this task started. The GitHub probe in the log failed on DNS; it is unrelated to this path. No agent turn was sent.
- Next: review, commit, push, then open the PR.

## 2026-11-21: Fork synced with upstream `194025ef11` by a merge

- What: upstream main `194025ef11`, 273 commits newer than the last sync base `16d40942ac` (2116 files), was merged into fork main `076c653424` with a real merge (`49de175ae0`), as in the last three syncs. Fork main stays an ancestor, so the PR merges without a force-push and the fork's commits keep their ids. Replaying the fork's commits would have meant selecting its originals out of 160 ancestors, many of them earlier replay copies; a merge is the smaller change.
- Why: fork main was 273 upstream commits behind after #26.
- Conflicts: 13 files. `Orchestrator.ts`: combined comments and kept the fork's `isAutoModelSelection` selection for unread steers alongside upstream's `followsThreadSelection` omission. `ProviderTurnStartService.ts`: kept the fork's prompt fallback for sessions without native resume under upstream's `messageText` rename. `usageLimitsCopy.ts`: kept both imports. The nine web catalogs kept upstream's renamed "Open subagent" key and the fork's launched-thread key; the old "Open subagent in this chat" key became stale after upstream's rename and was removed from en plus the nine translations.
- Fork behavior kept: the fork's diff against upstream is 95 files both before (`16d40942ac..origin/main`) and after the merge; per-file added and removed line counts match everywhere except `Orchestrator.ts` (+2/-3, the combined comment).
- Numbers: `vp run check:changed upstream/main` all steps pass (43 packages, 1442 tests in 43 files, lint, knip, format, graphql, react compiler). `vp run check:changed origin/main`: every step passes except the 751-file test step, killed by the runner's 900 s timeout (an 1800 s retry also ran past this agent's shell timeout); that is a timeout under load, not a failed assertion, and CI owns the full suite. `vp run i18n:check` pass.
- Real run: `vp run migrate-dev-db --base-dir .t3` seeded the worktree's own `.t3` from a read-only snapshot (67.5 MB, 5 projects, 31 threads) and applied migrations `103_IssueTrackerAdditionalScopes`, `104_ProjectionProjectsTrackedFolders` and `105_TaskFolders`. The server then booted on that data dir on port 15168, answered HTTP 302 and was stopped by the PID this task started. No agent turn was sent.
- Review: one read-only fallback review on the first Claude account (the second was at its weekly limit) found no bugs. It confirmed both conflict resolutions and each fork behavior named above. Its one nit, the catalog count in the conflicts line, is corrected here.
- Next: Tomáš merges the PR, then switches hub2 and hub to the new build. Migrations 103-105 add tracker scopes, a tracked-folders table and task folders. Recheck upstream main before the merge if it has moved during the sync.

## 2026-11-21: Machine bar under the header

- What: a 22 px strip under the window's header row (web and desktop, 768 px and wider) shows each connected machine as `hub2 ● 1/2 · 3.5 GB · +1` (working agents over the machine's agent limit, free memory, agents that still fit), each Claude account's 5-hour and weekly use as `A 48·19`, and `Next → hub2 · Auto: Opus 5.5 (A)`. Hovering or clicking a machine opens CPU load, memory, swap, disk, Linux pressure, room, the agent limit and the machine's working and open agents. Each server answers the new `server.getMachineStatus` (capability `machineStatus`): Linux reads `/proc/meminfo`, `/proc/loadavg` and `/proc/pressure/*`; Windows and macOS use Node `os` and HostResources (no load or pressure gates there). Working = threads with a run preparing, starting or running, delegated children included; open = a live provider session still bound to the thread without such a run. The server caches a sample for 5 s and the bar polls every 25 s only while it is shown. `machineCapacity()` and `recommendNextMachine()` in `packages/shared` port Hub Power's `capacity()` with its constants. New settings: Maintenance → Agent limit (`machineStatus.maxWorkingAgents`, per server, default memory only) and General → Machine bar (per device, default on).
- Why: Tomáš wants to see where the next thread should start without opening Hub Power.
- Differences from the brief: Hub Power reads PSI avg60 for memory and CPU, so the bar does too (the brief said avg10; the IO gate is avg10 as in the hubs' rules). The 800 MB gate needs no code: the reserve already leaves no room below about 1.2 GB. Ties go to the larger share of free memory, then list order, since nothing generic tells hub2, the notebook and hub apart. A queued run on an idle thread is not working (the brief counted queued): it waits on a held queue, a usage limit or the user and runs no agent. Machines the client is not connected to (`machineStatus.sshPeers` over SSH) are not in this change.
- Numbers: machineCapacity 19/19, MachineStatus (server) 5/5 (its table failed on the first SQL with the review's rows), machineBar.logic 2/2. `vp run check:changed`: format, lint, knip, graphql, typecheck (43 packages), 290 tests in 22 files and react compiler pass. `vp run i18n:check` pass with 44 new keys translated in the 9 other web locales.
- Real run (worktree `.t3`, seeded from a read-only snapshot of the live database): the hub2 chip read `0 · 3.9 GB · +4`; after Agent limit 2 and a Replay showcase turn it read `1/2 · 3.5 GB · +1` and the popover listed the working thread; the Auto label matched the picker. At 700 px the bar is hidden with no gap under the headers; at 900 px the Claude accounts drop out; the General switch removes the bar and its gap.
- Review: one read-only review on the first Claude account (the second was at its weekly limit until Nov 25). Fixed: threads with only a held or limit-blocked queued run counted as working, and threads detached from a live session still counted as open (both with failing rows first); the popover now shows the pressure averages the gates use; the bar no longer mounts below 768 px, where it polled while hidden; a chip no longer reads "off" while its first answer loads and goes grey when a server stops answering for about two minutes; provider status pushes re-render only the accounts and Next parts; a margin on a header that never renders was dropped. Left as is: two T3 servers on one host show the first server's counts; account letters assume instances named "Auto" and "Auto B"; a new agent limit shows within about 30 s.
- Next: SSH peers for machines the client is not connected to (hub from the notebook; hub and the notebook from a browser on hub2). After deploying on Tomáš's word, set the agent limits (hub2 2, hub 2, notebook 3).

## 2026-11-22: Fork synced with upstream `dac6422b89` by a merge

- What: upstream main `dac6422b89`, 26 commits newer than the last sync base `194025ef11` (82 files, +3531/-693), was merged into `tomas/sync-upstream-2026-11-21b` at fork main `a4d52b0275` with a real merge (`e7b0fff049`), as in the last four syncs. Fork main stays the first parent, so the PR needs no force-push; `origin/main` was already an ancestor when the merge was staged, so no `-s ours` merge was needed.
- Why: fork main was 26 upstream commits behind after #28 (the machine bar).
- Conflicts: none in the text. Three files changed on both sides and git merged them: `ChatView.tsx` (fork's Auto level, lineage and machine bar next to upstream's queued-dictation capture), `usageLimitsCopy.ts` (fork's reset advice beside upstream's unsupported-limit notice) and `usageLimits.test.ts` (fork's advice rows beside upstream's notice test). Both behavior sets are present in the merged files.
- Fork behavior kept: the fork's diff against upstream is 119 files before (`194025ef11..a4d52b0275`) and after the merge; per-file added and removed line counts match everywhere.
- Numbers: `vp run check:changed upstream/main` (the fork's 119 files): unused patches, format, lint, knip, graphql, typecheck (43 packages), 1602 tests in 57 files and react compiler all pass. `vp run check:changed origin/main` (upstream's 82 files): every step passes except the test step, where 3 cases of the new upstream `browserHistoryStore.browser.test.ts` failed under the 44-file parallel run (two 15 s timeouts, one cascading assertion after them); that file alone passes 10/10, and the other 1756 tests pass. `vp run i18n:check` pass. CI owns the full suite.
- Real run: `vp run migrate-dev-db --base-dir .t3/verify` seeded a scratch data dir from a read-only snapshot of the live database (67.8 MB, 5 projects, 31 threads) and applied migrations 103-105 from earlier syncs. The server then booted on that dir on port 16257, completed V2 orchestration recovery and answered HTTP 302; it was stopped by the PIDs this task started and the port was released. No agent turn was sent. The dev runner had no Rust build for the resource monitor, so it started without process telemetry; the scratch home inside the Git repo also warns, as expected.
- Next: Tomáš merges the PR, then switches hub2 and hub to the new build. Recheck upstream main before the merge if it moved during the sync; no new migrations came with these 26 commits.

## 2026-11-22: Fork synced with upstream `3b3f8808f4` by a merge

- What: upstream main `3b3f8808f4`, 32 commits newer than the last sync base `dac6422b89` (231 files, +7455/-3026), was merged into `tomas/sync-upstream-2026-11-22` at fork main `cfbcb25a04` (#29) with a real merge (this commit), as in the last five syncs. Fork main is the first parent and was the branch head, so no `-s ours` merge was needed and the PR needs no force-push.
- Why: upstream main moved 32 commits while #29 was being checked.
- Conflicts: the 10 web catalogs, at their tails. Upstream moved the two "Move this command to the front of the queue" keys from the end into source order, and the fork had appended its keys after them. Resolved per JSON key: base, plus the fork's key changes (64 added, 3 removed), plus upstream's (4 added, 5 removed). No key was changed by both sides, and each catalog parses to exactly that merge with no duplicate keys. The other 14 files changed on both sides merged without conflicts: `Orchestrator.ts`, `ProviderTurnStartService.ts`, `server.ts`, `ws.ts` and its test, the MCP project `handlers.ts`, `orchestrationV2.ts`, `packages/shared/package.json`, `ChatView.tsx`, `ComposerFooterControls.tsx`, `settingsSearch.ts`, `index.css`, `docs/user/thread-sidebar.md` and mobile `use-thread-composer-state.ts`.
- Fork behavior kept: the fork's diff against upstream is 119 files, +6924/-308, before (`dac6422b89..cfbcb25a04`) and after the merge (`3b3f8808f4..HEAD`), with identical per-file added and removed line counts. In 109 of the files the added and removed lines themselves are identical; in each of the 10 web catalogs, only the line that gains a comma before the fork's appended keys differs.
- Checked and left alone: #40622 (a steer that missed its turn keeps its queue place) changes where such a steer queues, not which model it runs on: a queued Auto-stamped run still takes the thread's current pick when it starts (`queuedRunFollowsCurrent`), and the fork's unread-steer requeue still queues behind its source run. #40670 (a dropped Cursor prompt keeps its inline handoff) makes `unsentManualContinuationSource` skip dropped turns, so Resume re-sends a dropped prompt instead of the fork's "Continue where you left off."; only Cursor marks prompts dropped. #40567 (`t3_thread_launch` sets `titleRenamed`) sits beside the fork's `delegatedFrom` stamping. #40633 and #40604 change `t3_thread_wait` only for app-owned delegated tasks, not launched threads. #40594 moves the feature flags into one `T3CODE_FEATURE_FLAGS` list (`secret_providers`, `tanstack_source`, `github_app_client_id=…`) and restructures settings search; the Machine bar, Agent limit and failover search entries are intact, and neither hub sets the removed `T3CODE_FEATURE_SECRETS`, `T3CODE_TANSTACK_SOURCE` or `T3CODE_GITHUB_APP_CLIENT_ID`. #27866 drops `react-markdown` and remark from the web app; no fork file imports them. `OrchestratorV2Shape` did not change, so Auto routing still wraps every dispatch. Upstream did not touch `autoModel.ts`, `AutoFailoverService.ts`, `ClaudeAdapterV2.ts`, `ThreadMessageIntake.ts` or the Grok usage reader.
- Numbers: `vp run check:changed upstream/main` (the fork's 119 files): unused patches, format, lint, knip, graphql, typecheck (43 packages) and react compiler pass; tests 1603/1604 in 57 files. The one failure, the first case of `ChatView.browser.test.tsx`, hit its 15 s timeout under the parallel run while the review agent was also working; that file alone passes 18/18. `vp run check:changed origin/main` (upstream's 231 files): unused patches, format, lint, knip, graphql, typecheck (43 packages) and react compiler (65 files) pass. Its 114-file test step ran past the runner's 900 s timeout on the first run and was killed without output; rerun with `--timeout 2700`, it finished in 835 s with 3253 of 3266 tests passing (12 skipped). The one failure, a drag-scroll case in upstream's `FilePreviewPanel.browser.test.tsx` (a file the fork does not touch), missed its wait under that load; that file alone passes 15/15. `vp run i18n:check` pass.
- Real run: a copy of the live database was taken through a read-only connection (`VACUUM INTO`, 381 MB), and `vp run migrate-dev-db --base-dir .t3/verify --source <that copy>` seeded a scratch data dir from it (65.6 MB, 5 projects, 29 threads), applying migrations 103-105 from earlier syncs. The server booted on that dir on port 13990, completed V2 orchestration recovery and answered HTTP 302. The harness stopped its process tree and the port was released. No agent turn was sent. The only warnings were the expected two: no Rust build for the resource monitor, and the scratch home inside the Git repo.
- Review: one read-only review on the first Claude account found no bugs (the second account is at its weekly limit until Nov 25, and the Codex account had no quota for a GPT reviewer). It compared the fork's added and removed lines file by file, parsed the 10 catalogs per key, and confirmed each call above.
- Switching the hubs: these 32 commits add no migrations; hub2's live database is still at 102, so its switch applies 103-105 from earlier syncs. The lockfile changed (#27866 vendors `@pierre/words` as `apps/web/deps/pierre-words-0.2.2-t3.4-7c04b7f1.tgz`), so the new build needs `vp i`.
- Next: Tomáš merges the PR, then switches hub2 and hub to the new build. Upstream main moved 6 commits during the sync (`4ac5e6e791`: #40693, #40676, #40702, #40701, #40699, #40682); they touch one fork file (`ProviderRegistry.test.ts`), merge without conflicts, and go in the next sync.

## 2026-11-22: Fork synced with upstream `c9e9e7d36a` by a merge

- What: upstream main `c9e9e7d36a`, 7 commits newer than the last sync base `3b3f8808f4` (17 files, +203/-33), was merged into `tomas/sync-upstream-2026-11-22b` at fork main `5a349ab4ae` (#30) with a real merge (this commit), as in the last six syncs. Fork main is the first parent and was the branch head, so no `-s ours` merge was needed and the PR needs no force-push.
- Why: the 6 upstream commits left for this sync by #30 (`4ac5e6e791`), plus #40708, which landed before the merge.
- Conflicts: none. The only file both sides changed is `ProviderRegistry.test.ts`, where the fork's Auto-slug filter in the Claude catalog case and upstream's login-shell PATH cases (#40693) are in different hunks.
- Fork behavior kept: the fork's diff against upstream is 119 files, +6937/-308, before (`3b3f8808f4..5a349ab4ae`) and after the merge (`c9e9e7d36a..HEAD`), and the added and removed lines are identical in every file.
- Checked and left alone: #40699 (text generation skips models marked `supportsTextGeneration: false` and tries the rejected instance's other models last) cannot pick an Auto slug: the fallback offers only each driver's default text model or a custom thread default, and the fork's Auto models leave `supportsTextGeneration` unset. #40693 makes a provider refresh re-read PATH from the login shell, beside the startup `fixPath`; it rebuilds only instances still missing their CLI, so installed Auto instances keep their sessions. The other five (#40676 mobile token, #40702 Antigravity command text, #40701 setup-script output, #40682 Windows drive listing, #40708 scheduled-task draft) touch no fork code.
- Numbers: `vp run check:changed upstream/main` (the fork's 119 files): unused patches, format, lint, knip, graphql, typecheck (43 packages), 1605 tests in 57 files and react compiler (27 files) pass in 10m54s. `vp run check:changed origin/main` (upstream's 17 files): format, lint, knip, graphql, typecheck (9 packages), 284 tests in 11 files and react compiler (5 files) pass in 3m02s. No browser test timed out in either run. `vp run i18n:check` pass.
- Real run: a copy of the live database was taken through a read-only connection (`VACUUM INTO`, 370 MB, written under the worktree's ignored `.t3` because `/tmp` is tmpfs on hub2, and deleted after seeding), and `vp run migrate-dev-db --base-dir .t3/verify --source <that copy>` seeded a scratch data dir from it (65.6 MB, 5 projects, 29 threads), applying migrations 103-105 from earlier syncs. The server booted on that dir on port 16615, completed V2 orchestration recovery and answered HTTP 302. The harness stopped its process tree and the port was released. No agent turn was sent. The only warnings were the expected two: no Rust build for the resource monitor, and the scratch home inside the Git repo.
- Switching the hubs: these 7 commits change no migrations, lockfile or package manifests; hub2's live database is still at 102, so its switch applies 103-105 from earlier syncs.
- Next: Tomáš merges the PR, then switches hub2 and hub to the new build. Upstream main moved 3 commits during the checks (`11224f63d2`: #39822, #40154, #40703); they touch 8 files the fork does not change (the Antigravity provider, `ChatView.browser.test.tsx`, client-runtime `commands.ts`), merge without conflicts, and go in the next sync.

## 2026-11-22: Keep-awake stops retrying when logind denies the sleep inhibitor

- What: `KeepAwake.ts` now treats a `systemd-inhibit` exit whose stderr says "Access denied", "interactive authentication" or "not authorized" as permanent. The hold logs one warning without a stack (`keep-awake disabled until restart: ...`) and every later hold in that process does nothing. Other inhibitor failures keep the old retry with exponential backoff (5 s, capped at 10 min). `keepAwakeWhileAgentsWork`, the platform commands and run detection are unchanged.
- Why: the hubs run T3 as a systemd user service with no interactive session, so polkit refuses `--mode=block` every time. The old hold logged a full stack on every retry, forever: about 7,600 lines in hub's `boot-service.log` on 2026-11-19.
- Numbers: `KeepAwake.test.ts` gains two `makeHold` cases on the TestClock: a denied hold run twice across an hour spawns once and logs one warning with an empty cause; a plain non-zero exit retries at 5 s and again 10 s later. Both failed before the change (no `makeHold`), 3/3 pass after.
- What worked: pulling the retry policy into an exported `makeHold(holdOnce)` with a `denied` Ref, so the test drives it with a fake `holdOnce` instead of spawning `systemd-inhibit`.
- Next: Tomáš merges the PR and switches hub2 and hub to the new build; their logs should show one `keep-awake disabled until restart` line per server start instead of a stack every few minutes.

## 2026-11-22: Fork synced with upstream `c198f73b37` by a merge

- What: upstream main `c198f73b37`, 17 commits newer than the last sync base `c9e9e7d36a` (88 files, +1878/-318), was merged into `tomas/sync-upstream-2026-11-22c` at fork main `2479ed911e` (#32) with a real merge (this commit), as in the last seven syncs. Fork main is the first parent and was the branch head, so no `-s ours` merge was needed and the PR needs no force-push.
- Why: upstream changed 27 files the fork also changes: `Orchestrator.ts`, `ProviderTurnStartService.ts` and its test, `runtimeLayer.test.ts`, `ChatView.tsx`, client-runtime `threadWorkflows.ts` and its test, and the 10 web and 10 mobile catalogs. The sync was asked for at `70b5e489b9` (15 commits); #40767 and #40776 landed during the work and are included.
- Conflict: one, in `ProviderTurnStartService.ts`. Upstream #40764 keeps the "Native resume is unavailable" refusal for a Resume on a provider without native resume and skips it only when pending context goes with the resume (handoffs, missed attachments, side chat, a restart note); that resume then becomes a prompted turn with "Continue where you left off.". The fork never refuses there: since 2026-11-15 such a Resume starts a normal turn with that text (`continueInstead`, `resume: false`), and that start already carried pending context through the delivery session. Kept upstream's `carriesPendingContext`, which now picks the delivery session, and dropped the refusal.
- Proof: with upstream's refusal kept, the fork's "asks to continue when the provider cannot resume natively" fails (93/94 in `ProviderTurnStartService.test.ts`); with the resolution the file passes 94/94, including upstream's two new pending-context cases, which expect the same text the fork's start sends.
- Catalogs: the 20 catalogs merged without conflicts. Each parses to base plus the fork's key changes (+64/-3 keys per web catalog, +1/-1 per mobile catalog) plus upstream's (-2 per web catalog, +1 per mobile catalog), with no key changed by both sides and no duplicate keys. `vp run i18n:generate` in apps/web and apps/mobile changed no key or value: it only moved the fork's keys from the catalog tails into source order and rewrapped arrays, so the merged layout was kept. `vp run i18n:check` passes.
- Fork behavior kept: the fork's diff against upstream is 121 files before (`c9e9e7d36a..2479ed911e`) and after the merge (`c198f73b37..HEAD`). The added and removed lines are identical in every file except `ProviderTurnStartService.ts`, where the removed refusal is now upstream's longer form of the same check (+11/-16 before, +11/-22 after). In the other direction, `2479ed911e..HEAD` holds upstream's 88-file change line for line except that refusal.
- Checked and left alone: #40767 (Queue instead of Steer for sessions that cannot steer) changes `ChatView.tsx` and `threadWorkflows.ts` away from the fork's hunks (Auto level, lineage and machine bar; `threadSupportsProviderHandoff`). #40745 (Edit from here after a failed checkpoint capture) changes `Orchestrator.ts` at the rewind check, apart from the fork's Auto routing; `OrchestratorV2Shape` did not change, so Auto routing still wraps every dispatch. #40738 makes `t3 thread list` include delegated threads (all but subagents), so threads launched with the fork's `delegatedFrom` show there too. #40154 and #39822 concern Antigravity's own Auto runtime mode, not the fork's `auto-*` model slugs. #40734, #40703, #40736, #40759, #40741, #40726, #40739, #40744, #40758, #40755 and #40776 touch no fork code.
- Agent context: #40741 adds TanStack Source text to the pull-request MCP tools, so `mcpToolListJsonBytes` grows 59052 -> 59192 (+140); `AgentContextBudget.test.ts` passes 2/2. The PR needs the `agent-context-increase` label for the Agent context budget check.
- Numbers: `vp run check:changed upstream/main --timeout 2700` (the fork's 121 files): unused patches, format, lint, knip, graphql, typecheck (43 packages), 1616 tests in 58 files and react compiler (27 files) pass in 11m02s. `vp run check:changed origin/main --timeout 2700` (upstream's files): format, lint, knip, graphql, typecheck (39 packages), 1677 tests in 54 files and react compiler (13 files) pass in 11m43s. Both ran on the merge with `c3a330d834`; #40776 landed meanwhile, so the unpushed merge was redone on `c198f73b37` with the same resolution (the trees differ only by #40776's 2 files), and `vp run check:changed <first merge>` checked those 2 files: format, lint, knip, typecheck (2 packages), its browser test 2/2 and react compiler pass in 2m07s. `vp run i18n:check` passes on the final tree.
- What worked: `check:changed` diffs against `git merge-base HEAD <rev>`, so to check only the files a redone merge adds, detach at a throwaway commit with the new tree whose parent is the first merge (`git commit-tree HEAD^{tree} -p <first merge>`); the working tree does not change. The per-key catalog check must compare nested plural values by their JSON text and look for duplicate keys per object.
- Real run: a copy of the live database was taken through a read-only connection (`VACUUM INTO`, 405 MB, written under the worktree's ignored `.t3` and deleted after seeding), and `vp run migrate-dev-db --base-dir .t3/verify --source <that copy>` seeded a scratch data dir from it (62.2 MB, 5 projects, 28 threads), applying migrations 103-105 from earlier syncs. `vp run dev:server --home-dir .t3/verify` with seeding off booted on that dir on port 14254, completed V2 orchestration recovery and answered HTTP 302. The harness stopped its process tree and the port was released. No agent turn was sent. Warnings: the expected two (no Rust build for the resource monitor, the scratch home inside the Git repo), plus, on stop, upstream's keep-awake run event stream logging its interrupt; this sync does not change that code.
- Review: one independent read-only review found no bugs. It confirmed that in `ProviderTurnStartService.ts` the merge differs from upstream by exactly the fork's three changes (`continueInstead`, the dropped refusal, `resume: false` for it), that `resume: false` keeps upstream's new delivery-session `resumeTurn` and resume `operation` branch unreachable for these sessions, that pending context is delivered once, and that the other shared files differ from fork main by exactly upstream's lines.
- Switching the hubs: these 17 commits add no migrations and change no lockfile or package manifests; hub2's live database is still at 102, so its switch applies 103-105 from earlier syncs.
- Next: Tomáš merges the PR, then switches hub2 and hub to the new build.

## 2026-11-23: Fork synced with upstream `ba588ef663` by a merge

- What: upstream main `ba588ef663`, 163 commits newer than the last sync base `c198f73b37` (696 files, +58498/-3997), was merged into `tomas/sync-upstream-2026-11-23` at fork main `0830f64a0f` (#33) with a real merge (`658ba99ae7`), as in the last eight syncs. Fork main is the first parent and was the branch head, so no `-s ours` merge was needed and the PR needs no force-push. The upstream commits bring durable workflows (#38882, #38884), milestones over MCP (#40774, #41141), more Linear accounts (#39179) and agent feedback (#35871).
- Why: fork main was 156 upstream commits behind when the sync was asked for. Seven more landed during the checks (#41263, #25208, #41256, #41264, #26965, #41258, #24034). They touch none of the fork's files, so the unpushed merge was redone on `ba588ef663` with the same resolutions: `git merge-tree` of the first merge (`d67b02a55c`) and the new head, committed with fork main and `ba588ef663` as parents. Its tree differs from the first merge by exactly those seven commits, and the fork's diff against upstream is byte-identical.
- Conflicts: four code files and the 10 web catalogs, each resolved by keeping both sides. `useSidebarRowThreadKey.ts` (mobile): upstream #41143 moved the lookup into an atom family, and the fork's `nestLaunchedThreads: false` moved with it. MCP project `handlers.ts`: the fork's computed `delegatedFrom` (a local launch's caller is its parent) beside upstream's link-only `workflowRun`. `Orchestrator.ts` `thread.create`: the fork's unconditional `delegatedFrom` beside upstream's `workflowRun`; `withCreationProvenance` strips both from client commands. `server.ts`: the fork's `LaunchedThreadNoticeReactor` beside upstream's `MilestoneHub` and `OrchestrationMilestones` reactor. The web catalogs conflicted at their tails: upstream's 4 tracker-account keys come first, then the fork's keys.
- Shared catalog key: upstream's workflow feed added `gt("working")`, and the fork's machine bar had already appended the same key (`30a5be40eb956663`; a key is the hash of its source text). Git kept both copies, so the fork's tail copy was dropped and upstream's entry, in source order, serves both. The values match in 9 locales; fr now reads upstream's "en cours" instead of the fork's "au travail". Each of the 20 catalogs parses to base plus the fork's key changes (+64/-3 per web catalog, +1/-1 per mobile catalog) plus upstream's (+210/-6 per web catalog, +133/-1 per mobile catalog), with no duplicate keys and no other key changed by both sides.
- Fork behavior kept: the fork's diff against upstream is 121 files before (`c198f73b37..0830f64a0f`, +7064/-319) and after the merge (`ba588ef663..658ba99ae7`, +7054/-319). The added and removed lines are identical in 110 files. The other 11 are the mobile hook (the same change, one level deeper) and the 10 web catalogs (the comma anchor moved to upstream's last key, and the shared key left the fork's tail). In the other direction, `0830f64a0f..658ba99ae7` carries upstream's change line for line in all but those 11 files.
- Follow-ups, one commit each after the merge. `fix(server): Auto failover leaves workflow steps to their workflow`: a workflow retries a step whose turn died, on a new thread or the same one, and the fork's failover would also have sent "Continue where you left off" to the dead step's thread 1.5 s later, so the step ran twice and a step model the workflow pinned moved to Auto. `autoFailoverPlan` now returns null for `lineage.workflowStep`; the new row in `AutoFailoverService.test.ts` failed before the fix and the file passes 8/8 after. `test(mobile)`: upstream's new `useSidebarRowThreadKey.test.tsx` (#41143) uses a delegated child whose parent is in the same environment. In the fork that is a launched thread, which keeps its own row on mobile, so the test failed on the merge (the child's key instead of the parent's). Its parent now lives in a linked environment, the case upstream's `delegatedFrom` stands for; 1/1.
- Checked and left alone: #41086 restarts the updated Claude CLI on a model change and #41174 releases idle sessions after 2 minutes; the fork's Auto level is part of the query identity and of `canApplyClaudeSelectionLive`, so a new process gets it from the selection again. #30261 (slash commands go verbatim) and #34499 (a stopped parent hears which tasks its Stop interrupted) sit beside `continueInstead`, whose resume prompt and dropped refusal are unchanged. #25537's new "no child asks" short-circuit in `threadShell.ts` uses `asksParent`, which already counts launched threads through `delegatedFrom`. In ChatView, the workflow-run parent link takes precedence over `delegatedFrom`, and `ThreadForkService` strips both from forks. `OrchestratorV2Shape` did not change, so Auto routing still wraps every dispatch, and workflow step launches go through `ThreadLaunchService` and get Auto-routed. Upstream did not touch `autoModel.ts`, `AutoFailoverService.ts`, `KeepAwake.ts`, `MachineStatus.ts`, `ThreadMessageIntake.ts`, `LaunchedThreadNoticeReactor.ts` or the usage-limit helpers.
- Review: one read-only review on the Auto instance (the Codex reviewer was unavailable) confirmed all five resolutions and found the failover bug above. Its second point was left as is: a thread launched by a workflow step's agent nests under that step thread, which lives in the run's view, not the sidebar. That is the fork's nesting rule (a launched thread shows under its launcher, as under a subagent launcher). The thread stays reachable from the run's step thread, and its notice waking the step is wanted, since a workflow step may end its turn and be woken to submit its result.
- Agent context: `mcpToolListJsonBytes` grows 59192 -> 61724 (+2532), all from upstream: #35871 agent feedback +1206, #38882 workflows +1350, #40806 and #41005 -24. The fork's tool text is unchanged: `AgentContextBudget.test.ts` passes 2/2 against upstream's budget file. The PR needs the `agent-context-increase` label for the Agent context budget check.
- Numbers: `vp run check:changed upstream/main --timeout 2700` on the first merge (the fork's 121 files): unused patches, format, lint, knip, graphql, typecheck (43 packages) and react compiler (27 files) pass; tests 1641/1642 in 59 files in 11m39s. The one failure was the mobile test above. `vp run check:changed origin/main --timeout 3600` on the final head (upstream's 696 files and the two follow-ups): unused patches, format, lint, knip, graphql (2), typecheck (43 packages) and react compiler (166 files) pass; tests 8600/8601 in 293 files (8 skipped) in 30m08s of a 34m36s run. The one failure, upstream's "a mounted thread view lets go of the thread structures it has replaced" in `ChatView.browser.test.tsx`, hit its 15 s timeout under the parallel run; that file alone passes 19/19. `vp run check:changed upstream/main --timeout 2700` on the final head (the fork's 122 files, the follow-ups included): every step passes, tests 1642/1642 in 59 files, in 7m34s. `vp run i18n:check` passes.
- Real run: a copy of the live database was taken through a read-only connection (`VACUUM INTO`, 472 MB, under the worktree's ignored `.t3` and deleted after seeding). `vp run migrate-dev-db --base-dir .t3/verify --source <that copy>` seeded a scratch data dir from it (49.7 MB, 5 projects, 26 threads), applying migrations 103-105 from earlier syncs and upstream's new 106-110 (`WorktreePathKeyIndex`, `DeferredSlashCommandIndex`, `AgentFeedback`, `IssueTrackerAccounts`, `Workflows`). `vp run dev:server --home-dir .t3/verify --no-seed` booted on that dir on port 16306, completed V2 orchestration recovery and answered HTTP 302. The harness stopped its task; the port was released. No agent turn was sent. Warnings: the expected two (no Rust build for the resource monitor, the scratch home inside the Git repo), and on stop the keep-awake run event stream logged its interrupt, as in the last sync.
- Switching the hubs: hub2's live database is at migration 102, so its switch applies 103-110. The lockfile and package manifests changed (`pnpm-lock.yaml`, `pnpm-workspace.yaml`, client-runtime and shared `package.json`), so the new build needs `vp i`. Workflows stay off until **Settings → Labs** turns them on.
- Next: Tomáš adds the `agent-context-increase` label and merges the PR, then switches hub2 and hub to the new build.

## 2026-11-24: Fork synced with upstream `d73e41a3fa` by a merge

- What: upstream main `d73e41a3fa`, 278 commits newer than the last sync base `ba588ef663` (921 files, +41096/-17024), was merged into `tomas/sync-upstream-2026-11-24` at fork main `0b657fb4b2` (#34) with a real merge (`c7b3e1f78f`), as in the last nine syncs. Fork main is the first parent and was the branch head, so no `-s ours` merge was needed and the PR needs no force-push. The upstream commits bring the docs reorganisation (#41330: numbered `docs/internals/` and `docs/operations/` pages, `docs/orchestration-v2/` gone), runs that complete when the provider turn ends with the checkpoint captured afterwards (#41362), the model kept when a queued message is edited (#41814), reasoning effort for scheduled tasks (#30253), stack auto-merge (#41809) and many small fixes.
- Why: fork main was 278 upstream commits behind when the sync was asked for.
- Conflicts: 13 files, each resolved by keeping both sides. `AGENTS.md`: upstream condensed the pull request rules; the fork's "Commits" section and its merge-commit rule stay, the rule after "One request is one PR". `KeepAwake.test.ts`: the fork's two `makeHold` cases beside upstream's `inhibitorCommand` case (#41767, PowerShell by its System32 path); `KeepAwake.ts` merged cleanly with both. `docs/orchestration-v2/orchestrator-mcp-server.md`: upstream deleted it, and the fork's paragraph on launched threads went with it, since the documentation rules both sides share say not to document every feature; the one trap it named (a notice follows the live event stream, so a run that ends while the server is down sends none) is in the 2026-11-21 entry. The 10 web catalogs conflicted at their tails: upstream's 11 stack auto-merge keys come first, then the fork's keys. The other 39 files changed on both sides merged without conflicts, among them `Orchestrator.ts`, `ProviderTurnStartService.ts`, `ClaudeAdapterV2.ts`, `threadExecution.ts`, the MCP project `handlers.ts`, `server.ts`, `ws.ts`, `RpcAuthorization.ts`, `ChatView.tsx`, `ThreadRelationshipsControl.tsx`, the settings files, the 10 mobile catalogs and three CI workflows.
- Catalogs: each of the 20 catalogs parses to base plus the fork's key changes (+63/-3 per web catalog, +1/-1 per mobile catalog) plus upstream's (+27/-7 per web catalog, +2/-4 per mobile catalog), with no duplicate keys and no key changed by both sides. No source key changed, so `i18n:generate` was not run; `vp run i18n:check` passes.
- Fork behavior kept: the fork's diff against upstream is 122 files before (`ba588ef663..0b657fb4b2`, +7085/-322) and 121 after the merge (`d73e41a3fa..c7b3e1f78f`, +7072/-322). The added and removed lines are identical in 111 files; in the 10 web catalogs only the comma anchor moved to upstream's last key; the missing file is the deleted doc (13 lines). With the two follow-ups below it is 126 files, +7150/-334.
- Follow-up `282242cdf7`, `fix(web): editing a queued message on an Auto thread keeps it on Auto`: #41814 opens a queued message's edit on the run's model and saves it with the composer's pick. An Auto-routed run's model is the concrete one plus the `auto` option, and the composer keeps only options a model describes, so a save, even of the text alone, sent the concrete model: the message left Auto, stopped following a failover and ran on the subscription it was first routed to. The edit now opens on `autoLevelSelection(...)`, as the pickers already show a routed thread, so the save goes through Auto again; mobile's queue sheet does the same (it kept the option on save but showed the concrete model). The new case in `useQueuedRunEdit.browser.test.tsx` failed on the merge (the draft held `claude-opus-5-5` with the option) and passes, 19/19. The server needs no change: `withAutoModelRouting` routes any command's `auto-*` selection, and a routed run follows the thread's pick when it starts.
- Follow-up `beeef1ee21`, `fix(web): changing a scheduled task's effort keeps it on Auto`, from the review: #30253's effort picker rebuilds options from the model's descriptors, so it dropped the `auto` option of a task that `schedule_task` created from an Auto thread (it copies the thread's routed model), and the task left Auto. Before #30253 the editor saved the stored selection while the model stayed the same. `taskToDraft` now opens such a task on its Auto level; the new case in `scheduledTasksSettings.logic.test.ts` failed on the merge and passes, 29/29.
- Checked and left alone: #41362 makes a run `completed` at turn end and the checkpoint capture emit a second `run.updated` with status completed. Auto failover reacts only to `failed`, which is unchanged. `LaunchedThreadNoticeReactor` handles both completed events, but its dispatch has the deterministic command id `server:launched-thread-notice:<run>`, so the second replays the receipt and no second notice is sent. #41814 also starts a queued run whose instance no longer matches its reserved provider thread on a thread of that instance; a queued Auto run that follows a failover now takes that path. #41521 (a declined steer follow-up is not steered again) covers the fork's notices, which take the delegated_task notice path. #33995 counts only user and MCP-agent messages as resuming; Auto failover and launched-thread notices are server-created. #41860's parent Stop walks subagent tasks, not launched threads. #41746 records each turn's `startedModes` on the common start path, which the fork's continue-prompt Resume also takes. #26946 credits run models in PR text only when the template asks, and routed runs carry concrete models. #41798 adds elapsed time only to remote subagent rows. The two new EAS workflows are `workflow_call` only. The machine bar counts preparing, starting and running runs, so #41362's earlier `completed` does not change it. `OrchestratorV2Shape` did not change, so Auto routing still wraps every dispatch. Upstream did not touch `autoModel.ts`, `AutoFailoverService.ts`, `LaunchedThreadNoticeReactor.ts`, `MachineStatus.ts`, `threadShell.ts` or the usage-limit helpers.
- Agent context: `mcpToolListJsonBytes` shrinks 61724 -> 61709 (-15), so the PR needs no `agent-context-increase` label.
- Numbers: `vp run check:changed upstream/main --timeout 2700` on `282242cdf7` (the fork's 124 files): unused patches, format, lint, knip, graphql, typecheck (43 packages), 1698 tests in 60 files and react compiler (29 files) pass in 11m47s. `vp run check:changed origin/main --timeout 3600` on the same head (926 files; a `.coderabbit.config.ts` change makes it run everything): unused patches, format, lint, knip, graphql (2), typecheck (43 packages), `node --test` (3 files) and react compiler (165 files) pass; tests 11065/11084 in 393 files (15 skipped) in 39m01s of a 41m55s run. The 4 failures were browser cases in upstream files under that load: two in `ChatView.browser.test.tsx` (a 15 s timeout, then a strict-mode locator error on two "Toggle right panel" buttons, most likely the timed-out case's view still mounted), the drag-scroll case in `FilePreviewPanel.browser.test.tsx` and one in `KeybindingsSettings.browser.test.tsx` (a 16 s timeout). The three files alone pass 43/43. `vp run check:changed 282242cdf7` (the second follow-up's 3 files): format, lint, knip, typecheck (2 packages), 29 tests in 1 file and react compiler (1 file) pass in 2m02s, and `ScheduledTasksSettings.browser.test.tsx` passes 11/11. `vp run i18n:check` passes.
- Real run: a copy of the live database was taken through a read-only connection (`VACUUM INTO`, 466 MB, under the worktree's ignored `.t3` and deleted after seeding). `vp run migrate-dev-db --base-dir .t3/verify --source <that copy>` seeded a scratch data dir (47.9 MB, 5 projects, 26 threads) and applied migrations 103-111, among them upstream's new `111_SupersededRunAttemptIndex`. `vp run dev --home-dir .t3/verify --no-seed` stopped itself on the first start: the dev tree passed the runner's 3.6 GiB cap (half of hub2's RAM) about 30 s into the first page load, while Vite built its dependency cache. The second start reused that cache and stayed near 2.7 GB. The pairing URL opened the app with the seeded sidebar, the machine bar (`hub2 0 · 3.6 GB · +3`, Claude A, `Next → hub2 · Auto: Opus 5.5 (A)`) and a seeded thread with its history. The harness stopped the task and both ports were released. No agent turn was sent. Warnings: the expected ones (no Rust build for the resource monitor, the scratch home inside the Git repo, keep-awake's run event stream interrupted on stop).
- Review: one read-only review on OpenCode, since the second Claude account refused the session ("payment is past due") and the Codex account had no quota for a GPT reviewer. It confirmed the 13 resolutions, the catalogs and the queued-edit fix, and found the scheduled-task conflict fixed above. Each of its quoted lines was checked against the source.
- Switching the hubs: hub2's live database is at migration 102, so its switch applies 103-111. The lockfile and package manifests changed (`pnpm-lock.yaml`, `pnpm-workspace.yaml`, root, web, client-runtime and shared `package.json`), so the new build needs `vp i`.
- Next: Tomáš merges the PR, then switches hub2 and hub to the new build, and renews Claude B's subscription. Mobile's scheduled-task editor (unchanged by upstream) still rebuilds options without the `auto` option when effort changes; it is left for its own fix. Upstream main moved 20 commits during the sync (`27c2d01a83`, 97 files); they touch 23 fork files (the 20 catalogs, `ws.ts` and its test, contracts `settings.ts`), merge without conflicts, and go in the next sync.

## 2026-11-24: Auto uses the ChatGPT Plus candidates by level

- Request: use the Plus subscription before Antigravity Opus at high and medium, with separate Codex model lists and efforts to conserve the monthly allowance. Low keeps cheap/free candidates first. Unlisted models still fall through, including a listing without the newer models.
- Fix: updated the shared candidate order and existing routing test cases. Lapsed Claude subscriptions now receive the same cooldown as a usage limit instead of trapping Auto on an account whose token still looks valid. Unrelated provider errors still do not trigger failover.
- Review: an independent read-only review confirmed the candidate order and caught outdated hand-picked failover levels for Sol and Terra; aligned those with medium and low and extended the existing regression case. Added assertions for primary Claude and low-cost candidate precedence. Kept the existing generic continuation message for a separate copy change.
- Validation: the hand-picked level regression failed before the fix (Sol chose high instead of medium). `vp run check:changed --concurrency 1` passes: format, lint, both knip checks, server GraphQL, typechecks across 37 affected packages and 35/35 tests in 3 files. Initial checks caught an overlong comment and tuple inference in the added test; both were corrected before the passing run.
- Next: merge the PR after review; switching the running fork remains a separate action for Tomáš.

## 2026-11-25: Local launches retain ordinary settlement settings

- What: settlement distinguishes local launches from tasks delegated by a linked environment, using the server environment identity. Subagents and remote tasks keep upstream's immediate settlement policy; local launches use the ordinary thread settings.
- Why: upstream #42210 treated the fork's local `delegatedFrom` lineage as a remote task and hid finished launches even with automatic settlement disabled.
- Proof: extending the linked-task case with a local launch failed before the fix; `ThreadSettlementService.test.ts` passes 53/53 after it. The final sync checks pass all 1789 tests in 62 files and typecheck all 43 affected packages. Independent read-only review approved this fix.
- Next: merge with the upstream sync; deploying remains Tomáš's decision.

## 2026-11-25: Fork replayed onto upstream `c5d6aa19de`

- What: synced the 280 upstream commits since `d73e41a3fa` onto fork main `fd589583ee` (#36), using the 2026-11-18 replay method requested by the maintainer. Replayed 78 fork commits (one superseded), restored five progress entries held only in merges, and record fork main as an ancestor with this `-s ours` merge. No force-push is needed.
- Verification of replay: first built an oracle merge at `61c323fda9`, resolving AGENTS.md, the pooled usage view and ten web catalogs. Before integration fixes, the replay tree was byte-identical to that oracle. Of the old fork's 126 files, 115 preserve identical added/deleted lines; the other eleven are the pooled view and ten catalogs. Upstream changed 896 files, including 51 also changed by the fork.
- Integration: preserved the fork's pooled layout alongside upstream's HTTP usage sources. Dropped the obsolete pooled refill sentence from ten catalogs. Adapted the existing reset test and skipped elapsed resets. Launch option validation now passes Auto selections to routing, including a previously routed model that has retired from the catalog; concrete selections retain validation. Local launched threads keep ordinary settlement settings, as recorded above.
- Review: two independent read-only GPT review rounds in T3. The first found that reset projection order could select a later refill in the same step and that catalog validation could reject a retired Auto model. Both regressions failed before their fixes; the final round approved all changes with no open findings. The fixes choose the earliest future refill and check Auto before concrete-model catalog validation.
- Checks: `vp run check:changed upstream/main --concurrency 1 --timeout 2700` passes on the final code: unused patches, format, lint, both knip checks, server GraphQL, typecheck of 43 affected packages, 1789/1789 tests in 62 files, and React Compiler coverage of 30 files. Focused launch and pooled-browser files pass 26/26; settlement passes 53/53. `vp run i18n:check` passes for web, mobile and desktop. The first check run caught an overly broad settlement helper parameter and the new retired-model regression; both were corrected. No separate repo-wide check was run; upstream-only full suites remain for CI.
- Runtime: `vp run migrate-dev-db --base-dir .t3/verify --projects 3 --threads-per-project 3` reads the live source through a read-only SQLite attachment and creates isolated scratch data (9.2 MB, 3 projects, 5 retained threads, 1063 events), applying migrations 103-117. `vp run dev:server --home-dir .t3/verify --no-seed` completed V2 recovery and answered HTTP 302 on port 13872. Stopped only this task's processes after checking the port owner's cwd; the port is released. No paid agent turn, live database write, service restart or deployment. Expected warnings: Rust resource monitor unavailable and scratch home inside the repository.
- Surfaces: no new layout or transport contract is introduced by the integration fixes. Launch validation and settlement are shared server behavior across web, desktop, mobile, local and remote clients. Auto routing, queued-message failover, model-aware usage, machine bar, launch lineage, keep-awake denial handling and #36's candidate order remain in the fork delta. Translation consistency is checked across all clients.
- Next: Tomáš verifies and merges the fork PR, then separately decides deployment. Upstream raises MCP tool-list context from 61709 to 61914 bytes (+205), requiring the maintainer's `agent-context-increase` label. The lockfile and package manifests changed, so a later deployment needs dependency installation; a server at migration 102 will apply 103-117. This task does not switch either hub.

## 2026-11-25: Fork synced onto stable upstream `v0.1.12`

- What: merged upstream main `226113fee0` into the fork branch from `origin/main` `ba3405e884` with a real merge, so fork main stays an ancestor and the PR needs no replay or force-push. The 28 upstream commits include stable release `v0.1.12` (`ca81b7b97a`, 10 commits from the old base) and 18 fixes after it.
- Why: the fork was 28 upstream commits behind after #37; this brings the stable release line onto the fork without dropping its changes.
- Conflicts: 10 of the 20 overlapping files, all English-and-locale web catalogs; the other 10 mobile catalogs auto-merged. No code file changed on both sides since the old base `c5d6aa19de` (140 upstream files, 6403 insertions, 1718 deletions). Resolved each catalog key by key: kept all 63 fork keys per web locale, added upstream's 9 new web keys and 8 new mobile keys with their translations, then regenerated catalogs. Generation dropped 4 obsolete web keys and 1 obsolete mobile key that the fork had already replaced with its own Auto-failover copy. Final counts: 10332 keys per web locale, 5091 per mobile locale; no fork key lost and no value overwritten.
- Checks: `vp run i18n:generate` in `apps/web` and `apps/mobile`, then `vp run i18n:check` pass. `vp run check:changed --concurrency 1 --timeout 2700` against fork main passed unused patches, lint, both knip checks, server GraphQL, typecheck (43 packages), 1862 tests in 63 files and React Compiler (37 files); only format failed, on the generated web catalogs. `vp fmt` on those 10 files and `vp fmt --check` fixed it; a clean rerun of `vp run check:changed --concurrency 1 --timeout 2700` passes all nine steps, including 1862 tests in 63 files. Focused fork regression set (autoModel, usageLimits, KeepAwake, ProviderTurnStartService) passes 230/230.
- Runtime: `vp run migrate-dev-db --base-dir .t3/verify --projects 3 --threads-per-project 3` copied the live database through a read-only attachment into 9.2 MB of scratch data (3 projects, 5 retained threads, 1065 events) and applied migrations 103-118, including upstream's new `118_WorkflowPools`. `vp run dev:server --home-dir .t3/verify --no-seed --port 13872` completed V2 recovery and answered HTTP 302; stopped only this task's two PIDs after checking their cwd and the port owner, and the port is free. No live database write, service restart or deployment. Expected warnings: no Rust resource monitor and a scratch home inside the repository.
- What worked: a merge was smaller than the replay used for the last two syncs because only catalog text overlapped. Keeping the fork's replaced keys rather than both copies of the same sentence left the catalogs matching the source.
- Next: Tomáš merges the PR, then decides deployment separately. Upstream's MCP tool-list context grows from 61914 to 62055 bytes (+141). Manifests and the lockfile changed, so deployment needs dependency installation; a server at migration 102 will apply 103-118. Neither hub is switched here.

## 2026-11-26: Fork synced with upstream `60375a5636` by a merge

- What: merged upstream main `60375a5636` into the fork branch from `origin/main` `ca96e385c3` with a real merge, so fork main stays an ancestor and the PR needs no replay or force-push. A follow-up commit drops the Antigravity case from the fork's `usageWindowLimitsModel`: upstream #43026 stopped reading Antigravity usage limits, from the local probe and from CLIProxyAPI hubs, and deleted its own copy of that rule.
- Why: the fork was 207 upstream commits behind after #38.
- Conflicts: 25 of the 53 files both sides changed. `Orchestrator.ts` keeps the fork's `withAutoModelRouting` wrapper and takes upstream's `WorktreeSetupTracker` layer, so ThreadLaunchService still shares the tracker. The MCP project `handlers.test.ts` keeps the fork's Auto launch test beside upstream's agent-mode test (#39489). `usageLimits.ts` keeps the fork's per-window rules. `thread-sidebar.md` and `usage.md` take upstream's copy pass (#43206) and re-add the fork's Auto failover sentence, Grok unified-billing note and Machine bar section. The 10 web and 10 mobile catalogs were merged per key, three ways, in upstream's layout with the fork's keys at the tail. No key changed on both sides: per web locale the fork has +63/-4 keys and upstream +32/-14; per mobile locale, +1/-1 and +15/-4. `vp run i18n:generate` in apps/web and apps/mobile produced the same keys and values (10350 web, 5102 mobile per locale), so the merged layout was kept, and `vp fmt` normalized the web catalogs.
- Fork behavior kept: the fork's added and removed lines are identical before and after the merge in 105 of 129 files. Upstream's change carries over line for line in 828 of 852 files. In both counts, the other 24 are the conflict files. Upstream's new MCP agent-mode guard (#39489) runs before the fork's Auto short-circuit in launch validation. It matches only `_t3/session-mode` or `role: "mode"` descriptors, so the `auto` level stamp passes. No new upstream code rebuilds a model selection from option descriptors. Auto now sees no Antigravity usage windows: Antigravity candidates rank as unknown usage, after accounts with known room, and a hidden limit still fails over through AutoFailoverService.
- Review: two read-only GPT review rounds in T3. Round 1 approved the Orchestrator layer and the Antigravity removal. It also raised two points: for an unsent Auto draft, upstream's Claude permission-mode picker (#43162) reads the settings of the Claude instance that lists Auto, and a docs sentence promised a move even when no subscription has room. I declined the picker point: the limit only greys out Claude's Auto permission mode, the account that runs the turn checks its own settings on the server, a started thread's selection names the routed account, and neither Claude settings file on hub2 sets `disableAutoMode`. It stays a follow-up. The sentence now reads "can move". Round 2 approved with no open findings.
- Checks: `vp run check:changed upstream/main --concurrency 1 --timeout 2700` (the fork's 129 files) passes all nine steps in about 11 minutes: unused patches, format, lint, both knip passes, graphql, typecheck (43 packages), 1801/1801 tests in 62 files, and React Compiler on 30 files. `vp run check:changed origin/main --concurrency 1 --timeout 3600` (upstream's 857 paths) passes unused patches, format, lint, both knip passes, graphql (2), typecheck (43 packages) and React Compiler on 316 files. Its test step took 30 minutes: 8945 of 8960 tests passed in 359 files, with 10 skipped and 5 failed. All five failures pass when run alone: `Sidebar.browser.test.tsx` 12/12, `ChatView.browser.test.tsx` with `FilePreviewPanel.browser.test.tsx` 41/41, and the megabyte split in `threadRequests.test.ts`, which hit its 5 s timeout under the full run and takes about 2 s alone. None of those files or their runtime imports are fork-changed. Also passing: `vp run i18n:check`, `AgentContextBudget.test.ts` 2/2, and `autoModel` with `usageLimits` 122/122 after the follow-up.
- Runtime: `vp run migrate-dev-db --base-dir .t3/verify --projects 3 --threads-per-project 3` copied the live database through a read-only attachment into 2.2 MB of scratch data (3 projects, 4 threads, 144 events) and applied migrations 103-119, including upstream's new `119_WorkflowRunSubject`. `vp run dev:server --home-dir .t3/verify --no-seed --port 13872` listened on 13872, completed V2 recovery and answered HTTP 302. It was stopped through the harness; its seven PIDs are gone and the port is free. No live database write, service restart or deployment. Expected warnings: no Rust resource monitor, and a scratch home inside the repository.
- What worked: the per-key three-way catalog merge turned 20 conflicted catalogs into a mechanical step, and comparing its result with `i18n:generate` proved that no key or translation was lost.
- Next: Tomáš merges the PR, then decides deployment separately. Upstream grows the MCP tool-list context from 62055 to 62140 bytes (+85), which needs the maintainer's `agent-context-increase` label. Manifests and the lockfile changed, so deployment needs a dependency install, and a server at migration 118 will apply 119. Follow-up: for an unsent Auto draft, the permission picker could skip the listing instance's Claude limits.

## 2026-11-28: Auto recovers from OpenCode free quota exhaustion

OpenCode can report free quota exhaustion as an untyped provider error. The adapter now
classifies that specific message as a usage limit so Auto can cool down the instance and
route the next attempt. The adapter regression reproduced the failure before the fix.
The OpenCode adapter, Auto failover and routing suites then passed 244 tests.

## 2026-11-28: Hide speculative Antigravity Auto routes

Both Hydrogen pools were on server cooldown, but the picker preview used only
client-visible provider snapshots and still named Hydrogen. Auto now omits speculative
Antigravity destinations from the picker, machine bar and pending handoffs. The server
still uses the persisted pool cooldowns and records the actual destination at dispatch.

## 2026-11-28: Show Antigravity quota state in the Limits tab

Antigravity reports no usage, so the Limits tab showed nothing for either account, not even
that both Hydrogen pools are out until December 5. The server now adds display-only windows
from Auto's own state to Antigravity providers sent to clients: "<pool> · out of quota" at
100% until the benched pool resets, else "<pool> · Auto budget today (n/cap turns)" resetting
at local midnight. Routing strips these windows (ids start with `auto-`), so the daily cap stays
a soft preference; a test fails without that filter. Also fixed the Effect lint errors that
`0832307` introduced in the server (node:fs/path imports), missed because the server package
has no `typecheck` script; checked with `effect-tsgo` directly.

## 2026-11-28: Reserve free DeepSeek for delegated workers

Auto could spend the shared free DeepSeek quota on the main thread and leave the thread
on a depleted provider. Removed DeepSeek from all three Auto tiers while retaining
explicit model selection and delegation. Moved the remaining Codex fallbacks ahead of
free OpenCode in their respective tiers. Kept the Limits-tab and cooldown fixes in the build.

## 2026-11-28: Antigravity has two quota pools, not four

Tomáš saw "GPT-OSS 0/30 turns" in the Limits tab while Auto said Antigravity was out. A probe
of every model on both accounts with `agy -p` showed the real metering: Hydrogen and Flash fail
together ("Individual quota reached", resets in 158 h), GPT-OSS and the Claude 4.6 models
together ("Third-party quota reached", resets in 150 h). Both accounts are out until about
Dec 4-5. `autoQuotaPool` now maps Antigravity to `gemini` and `third-party` (daily budgets 10
and 6), so one quota error benches the whole shared pool and the Limits tab no longer shows a
fake free GPT-OSS pool. GPT-OSS joins the low, medium and high tiers.

## 2026-11-29: Route Auto effort per turn

- Added Auto Adaptive to the Claude and Codex catalogs. The server estimates effort from the message and attachment presence, then applies the existing quota, cooldown, and candidate tiers. Fixed Auto selections remain explicit overrides. Adaptive continuations and quota failovers keep their prior effort.
- Auto High sends planning guidance through the normal provider turn input. Native commands and native resumes retain their original prompts. The provider receives an instruction to plan before implementation, and thread permissions still govern execution.
- Codex-only environments expose Auto through their live catalog. Eligible Codex models can use a ChatGPT Free login. Documented existing OpenCode and local Ollama worker options.
- The control-read test caught an extra thread-shell query on messages that inherit their model. The router now reads only the thread record and passes that regression check. The picker browser suite passed 7 tests in Chromium. No live Free-account run or mobile simulator verification was performed.

## 2026-11-30: Offer an effort change on fixed Auto turns

- Fixed Auto can ask a structured question when a new user task clearly needs a different effort. It gives one reason, offers to keep the current effort, and uses the existing thread configuration tool after explicit acceptance. The model picker is the fallback.
- The guidance skips Adaptive, automated messages, scheduled runs, structured-output runs, commands and resumes. Reused the existing question surface and permission checks without adding a client or RPC.
- Turn-start tests cover delivery on Claude, Codex and Antigravity and exclusions for Adaptive, scheduled jobs and continuations. The changed-file suite passed all 112 tests, and the focused configuration permission test passed. Live provider compliance remains to be checked.

## 2026-12-02: Sync the fork with upstream main

- Merged upstream through `0da2e6319a`. Preserved Auto routing, worker budgets, queued Auto edits, and local settlement policy while adopting upstream's Grok Build adapter and translation syntax.
- Verified 279 focused Auto, provider, settlement, and thread-state tests, 119 MCP and pool-projection tests, 36 Chromium tests, mobile typechecking, and catalog checks across web, mobile, and desktop.

## 2026-12-03: Fable only where the plan includes it; Claude workers on spare quota

- Auto High starts with Fable 5.2 in its own tier, and Medium tier 2 offers it too, but only on accounts whose usage shows a `seven_day_fable` window (today the Claude W Team seat). Pro bills Fable as paid credits. The earlier shared High tier could send Fable to Pro, and with live numbers the weekly-pace bucket picked Opus over Fable (1.33 vs 1.31).
- Pro and Max stay ordered by the weekly-pace rule (quota that would expire unused goes first), not by plan size. Probe on 2026-12-03: W 2% used (resets Dec 8), B 14% (Dec 9), A 100% (Dec 5).
- Claude Sonnet 5.5 and Haiku 5.5 can take Auto worker jobs, only on a plain login that is ahead of its weekly pace. Codex, Opus and Fable worker targets are refused. When the named OpenCode or Antigravity pool is out, the job falls back to a Claude worker with spare quota; both Antigravity Gemini pools were benched this week. An overloaded worker benches only its model for five minutes, so it cannot move the orchestrators on the same login.
- The web picker keeps a routed Auto level whose row is hidden on that account instead of swapping the thread to the first visible model (Fable 5.1, Opus 5.5 Medium).
- autoModel 76 tests and AutoFailover plus Orchestrator MCP 130 tests pass; the new Fable, worker and bench tests fail on the old code. `check:changed` passed. Live routing is not observed yet; it needs the AppImage redeploy.

## 2026-12-03: Auto Fast pace (keyword step), top bar accounts, review fixes

- Fast is a second setting next to the Auto level. "auto fast" in a message (also "auto high fast", "auto fast high") stamps `autoFast` on the routed selection, and it stays until "auto normal". Fast routes the orchestrator one effort notch lower, replaces the line thresholds with "delegate every specified piece", and allows one more worker (2 / 3 / 4). Claude gets an `Auto pace: fast.` line in its system prompt; Codex and Antigravity get it in the per-turn note. A selection can also carry `autoFast` true or false, which is what a picker toggle will send.
- Not built: the picker toggle (web and mobile) and layered subagents. A lead layer at High (Fable plans, Sonnet leads, free workers edit) needs a server-side delegation depth limit first; today "workers do not delegate" and the worker caps are prompt rules only. No time cap: it would kill a turn midway.
- The top bar lists Claude A, B and W and Codex (`Cx`) with distinct labels. W had shown as a second "A" and Codex was filtered out. Observed in a dev server on copied settings: `A 0·100  B 0·14  W 50·10  Cx 22·35`.
- Free-worker review of the Claude worker change found two real gaps, both fixed with tests: a model-only target skipped the spare-quota pick, and a rate limit without a spent window benched the whole login. Left open, both older than this work: Antigravity's Claude Opus is accepted as a worker, and targets on a linked peer environment skip the Auto worker rules.
- 81 autoModel tests, 534 Claude adapter tests and the turn-start guidance tests pass. `check:changed` passed except one citation-draft browser test that passes alone (twice). Whether Fast turns are actually shorter is not measured yet.

## 2026-12-04: Fast toggle, keyword and worker gaps closed, hidden-model fallback

- The Fast pace is now a declared option on every Auto row (`autoFast`, a boolean), so the model picker's option column shows a "Fast" switch with no custom UI, and the trigger reads "Auto High Fast". A routed thread hands its pace back through `autoLevelSelection`, so the switch shows what the thread runs at. Off is sent as `false`, which also ends a pace that came from "auto fast" in a message.
- "auto fast" and "auto high" count only where a line starts or ends with them. A mention inside a sentence changes nothing.
- Auto refuses Opus and Fable as workers on any provider (Antigravity's Claude Opus passed before) and applies the same rule to targets on a linked machine, where the thread must name the driver and the model.
- A thread that Auto routed to a model hidden on its Auto account kept falling back to the first visible model in the composer (seen live as Auto medium running on the legacy Fable 5.1, without the Auto stamp). The Auto rows were fixed on 2026-12-03 (`172494c575`); the routed model itself is now kept too.
- What did not work: driving the dev app through the Browser panel. The T3 window was not on screen, so the panel produced no frames and scripted clicks did nothing. The switch is proven in a headless browser test instead; the full click-to-server round trip was not observed in a running app.
- 82 router tests, the composer store tests, the orchestrator worker test and 3 effort-column browser tests pass. `check:changed` passed after one pinned Codex catalog expectation was updated for the new option.
- Next: watch real "auto fast" runs for duration, and check the Fast switch on mobile, which renders model options from the same descriptors but was not opened.

## 2026-12-04: Super mode, Medium keeps W for Fable, review fixes

- Super is a second switch on the Auto High row (`autoSuper`), also "auto super" in a message, off with "auto normal". It exists only at High. With it on, `delegate_task` accepts strong workers: Claude Sonnet 5.5 on any plain login with room, Codex `gpt-6.2-sol` and `gpt-6-luna`, and Claude Opus 5.5 on a login ahead of its weekly pace. Fable is never a worker.
- The guards live in the server gate, not in the prompt: a strong worker needs a plain login with at least 30% of every usage window left; an account with a Fable allowance is picked last; at most 2 strong workers run at once; when nothing qualifies the job goes to a normal worker instead of failing, and the task result names the model that ran.
- Chosen against the side thread's proposal of one three-way pace control: Fast and Super are two switches. They change different things (how the orchestrator works, and which workers it may use) and can both be on, and the picker already draws boolean options, so no new UI was needed.
- Below High, a Claude account with a Fable allowance (W) is held back: Medium and Low take Claude from A and B and use W only when nothing else has room. A thread parked on W moves back once another account has room.
- Free-worker review of the earlier commits found two real things, both fixed: the composer guard from `a91725ae1f` never ran in the app (removed), and a keyword at the end of a CRLF line did not match. It also noted that `create_threads` from an Auto thread skips the worker rules; that is older than this work and left open, since it starts top-level threads the user asked for, not worker jobs.
- 85 router tests, 216 orchestrator and registry tests and 3 effort-column browser tests pass; `check:changed` passed all 76 test files, then its typecheck step was fixed in two test files. Not measured: whether Super changes results enough to be worth its quota, and none of this was clicked through in a running app.
- Next: a real Auto High task with "auto super", watching which accounts the strong workers land on.

## 2026-12-04 — Fast becomes Swarm

**What and why.** Tomáš pointed out that "Fast" named the wrong thing: its real effect was
pushing work onto weak free workers. He chose the name Swarm, a lead that keeps its full
effort, and caps of 2 / 5 / 10 workers (low / medium / high).

- The switch, the keyword (`auto swarm`) and the prompt line (`Auto workers: swarm.`) are
  renamed; the option id is `autoSwarm`. "auto fast" is no longer a command. No thread in
  the live database had the old option stored, so there is no migration.
- The effort drop is gone. With many weak workers the lead's review is the only quality
  gate, so it no longer thinks one notch lower at the same moment.
- The note now tells the lead to split the work into small independent briefs, use free
  workers, and read every worker diff.
- Same day, earlier (`4e9e9c14a7`): the switches did nothing on a thread Auto had already
  routed, because a pending Auto pick was compared to the thread by level only and dropped
  as already applied. Found by reproducing it in the dev app.

**Not enforced.** The worker cap is a prompt rule; the server does not count workers.
**Not measured.** Whether ten free workers finish a real task faster or better than three.
The free daily budgets (OpenCode 100 per model, OpenRouter 50 shared) bound it.

## 2026-12-04 — Claude's Auto lines move to each turn; free workers bench per model

**What and why.** Tomáš asked why a Swarm thread never used workers and why the Max seat
(Claude W) was nearly spent.

- Claude Code 2.1.336 writes a `prompt_snapshot` of the system prompt into the session
  transcript at session start and at each compaction, and a resumed process reuses it.
  T3 put `Auto level:` and the Swarm and Super lines at the end of Claude's system prompt and
  reopened the process to change them, so a resumed session kept the old lines. This thread
  ran on the 12-03 snapshot (`Auto level: medium`, no Swarm line) after Swarm was switched
  on, and later on the compaction snapshot (medium with Swarm) while it was Auto High without
  Swarm. Claude now gets the level and the switches on every task turn (`autoStateNote`),
  worded to replace older lines; the system prompt no longer carries them, and a level or
  switch change no longer reopens the process.
- W's drain: this thread itself ran 12 Fable turns at Auto High on W (runs 124 to 135), after
  15 Sonnet worker turns there in the morning. Claude workers now stop at half of a login's
  session (`ec4c69b9aa`) and run only for Super threads (`134fbcde15`).
- Free workers failed without being benched. OpenCode 2.4.4 reports a spent free allowance as
  `provider.free-limit`, which was not classed as a usage limit (`174244d82d`). On OpenRouter,
  9 of 11 free models refused every request while account-wide ZDR was on; Tomáš turned it
  off and 7 of 11 now answer. A model its provider cannot serve is benched alone for six
  hours, and one model's upstream rate limit benches only that model (`1717232642`). The
  OpenRouter budget is 80 turns a day after the 10-credit top-up (`624c1faf69`).

**Proof.** The turn-start test's three Claude rows fail on the old code and pass; the
adapter test asserts no Auto line in the system prompt and the same process across a level
and a Swarm change; 534 adapter, 132 turn-start and 90 router tests pass.

**Not verified.** None of this runs until the desktop build is replaced, and no real Swarm
task has run on it yet. Sessions snapshotted before this change keep their stale lines until
their next compaction; the per-turn note says it replaces them.

**Next.** Rebuild, restart when idle, and run one real Swarm task to see workers land on
OpenRouter free models.

## 2026-12-04 — Review of the day's routing changes, run on OpenRouter free workers

- Ten commits since `979fdc9ec7` (603 lines added, 127 removed) were reviewed by three free
  workers on OpenRouter models, one area each: Nemotron 3 Ultra (router), Flint 1.1 (worker
  gate and benching), Ernie 5.5 Flash (Claude's Auto lines and the picker). All three ran
  through `delegate_task` on the funded account and finished; these were the first worker
  turns on OpenRouter since the top-up.
- Two findings were real and are fixed: an OpenRouter free model limited by its own upstream
  still benched the whole OpenRouter pool when the provider showed a spent window, and when a
  hand-picked thread on such a model failed over. Both paths now use the per-model rule.
- Dismissed: a Claude login at 90% of a window gets no worker jobs (older and deliberate, the
  brief did not list it); the `Free usage limit reached` text match is strict on purpose and
  the typed `provider.free-limit` error covers OpenCode 2.4.4.
- One reviewer corrected the brief: scheduled turns do get the Auto note; only resumes and
  slash commands skip it.
- Each OpenCode session on OpenRouter costs about $0.00005 for its title, also on a free
  model: $0.0006 for the first 13 sessions.

## 2026-12-05 — GPT Sol leaves Auto routing

- Tomáš asked to stop seeing GPT Sol in Auto. Auto Medium now runs GPT-6.2 Astra at medium
  effort in tier 1 and GPT-6 Astra at medium in tier 2 (were GPT-6.2 Sol and GPT-6.1 Sol).
  Auto High drops GPT-6.2 Sol from tier 4. Super's Codex workers are GPT-6.2 Astra or
  GPT-6 Luna.
- A thread already on Sol is not sticky any more, so it moves to the best tier with room on
  its next message. Picking Sol by hand still works; only Auto stops choosing it.

**Proof.** Router tests: Medium picks GPT-6.2 Astra at medium; a catalog with only Sol never
routes to Codex; a thread on Sol moves off it; Super accepts Astra and refuses Sol as a
worker. `check:changed` passes (2574 tests).

**Next.** Rebuild and restart so the live app stops routing to Sol.

## 2026-12-05 — More OpenRouter workers, full daily allowance, spread over models

- Tomáš asked for more OpenRouter subagents by default, simpler rules, and the full 1000 free
  requests a day. The day had 0 OpenRouter worker turns, so the 80-turn cap was not what left
  requests unused; orchestrators did not delegate.
- Worker limits in the orchestrator notes: low 2, medium 4, high 6 (Swarm 3, 6, 10). One
  delegation sentence replaces the per-level line thresholds: free workers get every
  checkable public-code piece and any reading or research without private data.
- `AUTO_DAILY_TURN_CAPS.openrouter` is 1000: a turn makes at least one request, so Auto never
  stops before OpenRouter's own daily-limit error, which benches the pool until its reset.
- Delegations to OpenRouter also record a turn under the model, and `pickAutoWorker` breaks
  ties by the fewest turns today, so parallel jobs spread over the models and their separate
  upstream rate limits instead of all landing on the first one.

**Proof.** The router tests (updated by an OpenRouter worker, reviewed and re-run here) cover
the 1000 cap, the new limits and note, and the spread; `check:changed` passes (2576 tests).
**Not covered by a test:** the per-model record in `OrchestratorMcpService`, a one-line call.
**Next.** Rebuild and restart, then watch a day of OpenRouter use in the Limits tab.

## 2026-12-05 — Every Auto turn carries the reply format

- A 585-word report in another thread buried its two asks among "what changed / verified /
  open" sections, after Tomáš had already asked for short replies. Rules in a long system
  prompt drift; the per-turn Auto note sits next to the user's message on every turn.
- `AUTO_REPLY_NOTE` rides both notes (Claude's `autoStateNote`, the other drivers'
  `autoOrchestratorNote`): asks go through the question tool as a card (T3 flags the thread
  "Needs your input"), or a first line starting **You:** without one; the text is at most
  5 short lines with no headings, logs, file lists or hashes unless asked.

**Proof.** The new test and the updated exact-note test fail without the note and pass
with it; `check:changed` passes (2577 tests).
**Next.** Rebuild and restart; watch whether threads keep to five lines.

## 2026-12-07 — Auto weighs Claude accounts by plan size

**What and why.** Tomáš saw Auto send work to Claude B (Pro) while Claude W (Max 5x)
stayed nearly idle. Auto ranked accounts by percent of weekly quota left per hour, as if
every plan were the same size, and broke ties within 15% by the further-along 5-hour
window, which on a Pro plan fills five times faster. On 2026-12-07 B stood at 95% of its
5-hour window and 88% of its week; W at 3% and 71%.

- Claude usage limits now carry `planScale` (Max 5x = 5, Max 20x = 20), read from the
  `rateLimitTier` in Claude's sign-in file with usage access, kept through mid-turn updates.
- `compareInstances` compares weekly pace times plan size, so 1% of W counts five times
  1% of B. Two Pro accounts rank as before.

**Proof.** The new routing test sends the 2026-12-07 numbers to B without the plan size and
to W with it, and fails with the scaling removed; tier parsing and the merge are covered.
**Next.** Rebuild and restart; watch new Claude turns land on W.

## 2026-12-07 — Messages for you stay pinned above the composer

**What and why.** Tomáš opened a long NextApp turn and had to hunt for what he had to do:
the agent had answered him mid-turn with `send_to_user` (a Slack DM draft for his boss),
then kept working, and its work rows pushed the message out of view. Rules already said
actions go in a question card, but a card stops the turn, so agents reach for
`send_to_user` instead. The fix makes that tool's output impossible to lose rather than
adding another rule.

- Every `send_to_user` message since the user last wrote shows as a "Message for you"
  card above the composer, built from the `ComposerBanner` slots. It leaves when the user
  writes or dismisses it; a dismissal lasts the session and only newer messages bring the
  card back. The message also stays in the timeline.
- Web and desktop. The mobile app is unchanged.

**Proof.** Unit tests cover the scan, dismissal and titles. In a dev server a free model
called the real `send_to_user`; the card rendered at 1280 and 390 px and dismissing it
removed it while the timeline row stayed.
**Next.** Watch whether long turns still bury anything the card does not cover, such as
questions an agent writes in narration instead of a card.

## 2026-12-07 — Free workers default to models that do not train on inputs

**What and why.** Tomáš wanted more workers by default, the daily free quota used up every
day, and a way to keep free models out of work and commercial projects. Workers were few
because the rules kept private code off free models, and Hydrogen, the private-code worker,
gives only about nine turns a week. T3 now enforces the privacy line itself, so the rules
can let free workers take private code.

- Every OpenCode server T3 starts asks OpenRouter for `data_collection: deny`, merged under
  the instance's own `OPENCODE_CONFIG_CONTENT` (an explicit value there still wins).
  Measured through `opencode serve` 2.4.5: an impossible provider filter set this way was
  rejected by OpenRouter, and the free router still answered with the deny. `opencode run`
  ignores the variable, so only a real server request proves it.
- A normal Auto thread's workers use only free models that do not train on inputs: five
  Zen models by Zen's published policy, plus OpenRouter's free router, Flint v1.1 and
  Toolcall, the free models that still serve under the deny. A named model outside the list
  is swapped for one on it; a linked machine, where T3 cannot swap, refuses it. Swarm adds
  Zen's other free models; OpenRouter's other free models have no endpoint under the deny,
  so no mode uses them.
- `t3_project_update` takes `providerInstances` to switch an instance on or off for one
  project (null follows the environment), and project tools show the switches. An Auto
  worker request for a driver the project switches off now says so instead of reporting
  an empty budget, and the switch also keeps that project's work off the driver on linked
  machines.
- The Auto notes no longer state the public/private split; they defer to the `auto` skill,
  whose new text installs only after the work projects are switched off.

**Proof.** Unit tests for the picker in both modes, the config merge (including the spawned
server's environment) and the project switches; the server tests for Auto workers.
**Next.** Restart, switch OpenCode off for NextApp, CanSmallModelsModel, overview dashboard
and School AI Server, then install the new `auto` skill text and watch the daily OpenRouter
count.

## 2026-12-07 — Swarm-only OpenCode instance for OpenRouter's data-collecting models

**What and why.** The deny left eight OpenRouter free models (four Nemotron, two Gemma, LFM,
Particle) unusable in every mode, but Tomáš wants Swarm to use every free model. An OpenCode
instance whose config lets OpenRouter collect data now serves Swarm threads only.

- Every OpenCode snapshot says whether OpenRouter may keep its requests (`dataCollection`),
  read from the environment its server starts with, so Auto sees what OpenRouter is told.
- Normal threads use only instances that say `deny`. An instance that says `allow`, or says
  nothing, serves only a swarm, with any free model.
- On a linked machine a swarm may name any free model; the peer decides whether it serves.

**Proof.** Driver, runtime and picker tests: a normal thread naming a model on the open
instance gets the private instance's model, a swarm gets the open one, and an instance that
says nothing counts as open.
**Next.** Tomáš adds an OpenCode instance labelled "Swarm" (id `opencode_swarm`) whose
`OPENCODE_CONFIG_CONTENT` allows data collection; the four work projects switch it off first.

## 2026-12-09 — Free workers first in every project that leaves them on

**What and why.** On 2026-12-09 Auto's free workers ran 5 turns against about 39 lead-model
turns, with OpenRouter's 1000 daily requests barely touched; the dashboard showed Claude W
at 204.9M tokens for the day and OpenRouter at 32.6M. The picker and the caps were fine: the
leads did not delegate, and a `delegate_task` with no target went to Hydrogen (8 of its 10
daily turns), not to a free model.

- A `delegate_task` with no target now picks a free OpenCode worker first, and Hydrogen only
  where the project switches OpenCode off or no free worker has room.
- Each Auto turn note says which default applies. `Free workers first` (the project leaves
  an OpenCode instance on): every specified piece goes to a free worker whatever its size,
  and reading too, before the lead opens more than three files, because a lead pays again
  for everything it has read on each later turn. `Free workers are switched off in this
  project`: the old triggers, and no swarm note even with the Swarm switch on.
- The default still uses only models that do not train on inputs; Swarm stays the opt-in
  for the rest and for more workers at once.

**What did not work.** A free worker on `scaledown/toolcall` produced one import line in
forty minutes on the wiring piece; the lead cancelled it and re-briefed the tests alone.
**Proof.** Picker test for no target with OpenCode on and off, note tests for both defaults
with and without Swarm and Super, and the turn-start test with the project switch.
**Next.** Restart, install the matching `auto` skill text, and compare the OpenRouter and
Claude token counts on the dashboard over a few days.

## 2026-12-10 — Free-first live: what it changed, and where the free ceiling is

**Numbers.** The free-first build went live at about 10:30. Before it that morning: 4
free-worker turns against 31 lead turns. In the 90 minutes after: 21 against 21, and
OpenRouter led the day's token list (91.2M, Claude W 90.2M, Claude B 73.2M).

**The ceiling.** OpenRouter's free allowance is 1000 requests per UTC day for the whole
account, and one worker turn makes dozens of requests: it was spent by noon after about 22
worker turns. More free work in a day can only come from OpenCode Zen's free models, and
DeepSeek V4.1 Flash hit Zen's own free limit the same afternoon after 8 turns.

**Fixed.**

- OpenRouter's daily-cap error names no reset, so T3 benched the pool for 30 minutes and
  then sent workers back to fail again. The OpenCode adapter now reports the next 00:00 UTC
  as the reset for a `free-models-per-day` failure, and the bench holds until then.
- Auto Low, Medium and High vanished from the picker's Favorites when Claude A's Auto
  instance was switched off, because the stars pointed at it. The pinned Auto rows now come
  back from an instance the picker still offers, same driver first.

**What did not work.** Three of five free workers today died on a provider's daily limit
mid-task (two OpenRouter, one Zen); the lead re-briefed or finished each piece. Nothing
restarts a failed worker on another free model.
**Next.** Rebuild and restart. Open question for Tomáš: retry a limit-failed worker on
another free model, and whether to trim the leads' own context, which is where most Claude
tokens go.

## 2026-12-10 — Lead context: auto-compact at 200k on the Claude leads

**Why.** Free workers cut what a lead delegates, but most Claude tokens are the lead
re-reading its own history. Claude W on 2026-12-10, from its session logs: 10 sessions, 1001
API calls, 200.2M tokens, 97% of them cache reads. Context per call: median 182k, p75 258k,
p90 336k, max 365k.

**Decision (Tomáš).** "Auto-compact after" went from 400k to 200k on both Claude W instances
and both Claude B ones. Tokens above a 200k line were 34.4M that day (17%); a 150k line
would have saved 61.6M (31%) but compacts mid-task far more often, so 200k is the first
step. No code change: it is the per-instance setting.

**Next.** Compare tokens per lead turn over a few days; go to 150k only if summaries stay
good enough to resume from.

## 2026-12-10 — Worker retry: a failed free worker continues on another free model

**Why.** Free workers died mid-task on provider limits (three of five that day), and the
lead paid to re-brief or finish each piece.

**What.** When an OpenCode execution of a delegated Auto worker fails, the adapter asks an
optional `WorkerModelFallback` service once per turn. The server benches the failed pool
(same cooldown rules as failover, now shared in `AutoWorkerBench`), picks another free model
on the same instance with the delegation picker, switches the native session to it and sends
a short "continue, do not redo finished steps" message instead of the brief. A Stop during
the decision ends the turn as interrupted; if the retry fails too, failover benches the
replacement. The next turn switches the session back to its own model.

**Proof.** Adapter fallback tests 8/8 (2 fail with the fix reverted), adapter suite 218,
fallback service 11, failover 22; changed-file tests 2820 pass.

**Didn't work.** Free and Hydrogen reviews could not run: every free pool was capped or
geo-blocked that day, so the concurrency review was done by the lead. An end-to-end replay
test is parked (its OpenCode transcript does not match yet).

**Next.** Rebuild the AppImage; watch the logs for "worker model fallback" on a real limit.

## 2026-12-25: Projects without an icon show a folder, not letters

Tomáš found the generated one- and two-letter project tiles ugly, in the app and at the top of
READMEs. New named projects no longer get a generated `assets/icon.svg` or a README image, and a
project without an icon or favicon shows a folder in the color its name already had. Mobile also
turned a picked Lucide icon into letters; it now shows a folder in the picked color, because the
app ships no Lucide glyphs. Monograms remain only as something the user picks by hand. Checked with
unit and browser tests and a screenshot of the web icons; not yet seen on a phone.

**Next.** Install the rebuilt app.

## 2026-12-25: Auto stops using Codex models the ChatGPT plan no longer has

**Why.** The ChatGPT plan ended on 2026-12-23 and Codex went back to listing only Luna. Auto Medium
still sent threads to `gpt-6.3-astra`, and every message failed with "model is not supported when
using Codex with a ChatGPT account". The model was still in T3's list because it had been added by
hand on 2026-12-12, a day before the Codex catalog caught up, and Auto treated that entry as proof
the plan includes it. Failover knew the lapsed-plan error only for Claude, so nothing moved the
thread or benched the login.

**What.** Auto ignores hand-added Codex models; they stay available as a manual pick. The Codex
error now benches the login for 30 minutes and moves the thread on, like a lapsed Claude plan. That
covers the time before Codex refreshes its list.

**Proof.** Both new tests fail without the fix. Replaying the router on the live provider state:
Medium went to `gpt-6.3-astra` before and goes to Opus on Claude W now.

**Trade-off.** A new Astra is used once the catalog lists it, not on release day.

## 2026-12-26: Auto uses Gemini 4 Neon; fewer Antigravity charts in Limits

**Why.** Tomáš's Antigravity login now has a Google AI Pro plan with Gemini 4 Neon, which Auto did
not know. The Limits page drew up to six Antigravity charts and showed Codex, now a free plan, in
the middle.

**What.** Neon comes before Hydrogen at High and Medium; Hydrogen stays the fallback, the Low choice
and the worker. A login that reports its weekly usage is now budgeted by it instead of by the ten
turns a day guessed for the free tier. Limits (web and desktop; mobile unchanged) charts only
Gemini's session and weekly quota for Antigravity, keeps the rest in the Subscriptions rows, and
puts a provider with only ChatGPT Free accounts last.

**Bug found.** Routing counted Antigravity's separate Claude and GPT quota against Gemini models, so
a spent one would have pushed Gemini out of Auto.

**Proof.** The five new routing tests fail without the change. Replayed on live provider state:
Medium goes to Neon, High to Fable, and High to Neon when no Claude is available.

**Next.** Watch how fast Neon spends the weekly quota; users report heavy use at high effort.

## 2026-12-26: Auto reviews on a different model family

**Why.** Tomáš asked whether Neon could step in between turns, so the model that wrote the work does
not also review it. Auto had no notion of a review: a thread stays on its model for a "review it"
message, and `delegate_task` ignored `role: "review"`, so reviews went to the default free worker.

**What.** When a Claude or GPT lead on Auto delegates a review without naming a model, T3 runs it on
Neon. It goes to a normal free worker when Neon leads, has no room, or already runs a review for
that thread, and in a swarm. The lead keeps its thread, so nothing is handed off and its prompt
cache survives. Swapping the thread's own model on review messages was rejected for that cost.

**Proof.** Before building, Neon reviewed the commit that added it to Auto: about 5 minutes, about 1%
of the weekly Gemini quota, 2 findings, both real and both fixed here. With one paid and one free
Antigravity login, Auto's pick depended on the order they were listed in. And the picker's Auto
label named no model for a login that reports its weekly usage. The new tests fail without the
changes.

**Next.** The lead still has to ask for the review. Watch how much of the weekly quota reviews take.

## 2026-12-28: The fork moves to upstream 0.1.18

**Why.** Tomáš asked for the newest T3 with every feature of the fork kept, and for later releases
to come in by themselves.

**What.** One branch now holds both laptop build lines (`471879e`, the installed one, and
`t3/local-auto-route`), upstream v0.1.18 (2,963 commits since the last sync, Wrapped included) and
the history of `main`. Two rules changed on the way. A thread an agent launches is a normal sidebar
thread, and the launcher hears about its end only when it asked to. A review an Auto lead delegates
goes to Neon, then to Claude Sonnet or a Codex GPT with at least 30% of every limit left, then to a
free worker.

**Bugs found.** Three in how the merge met the free-worker fallback: a busy model failed the job
instead of handing it on, its deadline could end the next model's run, and an overloaded model stayed
first in line. Two older ones: the model picker and the machine bar read the clock an hour early, and
a screen reader heard message syntax instead of the number of free places.

**Proof.** 11,994 server and package tests, 647 web and mobile test files and 240 browser test files
pass. The failures left are upstream's own on this laptop. The build ran on a copy of the real chats,
and after the live switch to 0.1.18 (`7f2eef19bed`) all 2,926 threads and 67,286+ messages opened
cleanly after the database upgrade (migration 157 to 185).

**Next.** Later releases come in through the updater, `linux/t3-update` in `t3-setup-improvements`,
with automatic conflict agents and `main` fast-forwarding after each update. Upstream moved Ctrl+Tab
from recent threads to sidebar order; it can be bound back in Settings.
