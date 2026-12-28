# Usage and limits

Track token usage, cache hit rates, estimated API-equivalent costs, and pooled subscription quotas across all connected environments.

- **Open Usage**: Click **Usage** in the sidebar, press `mod+u` (web/desktop outside terminals), or pick **Usage** on mobile.
- **Quick shortcuts** (web/desktop on Usage): `C` (Cost), `T` (Tokens), `L` (Limits), `mod+Shift+1/2/3/4` (24h / 7d / 30d / 90d), `Esc` (back).

## Understand your usage

Usage aggregates history across Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi, and Muse Code from your selected environments. Estimates reflect API-equivalent rates (not your subscription bill); **Premium** shows Fast/Ultrafast surcharge, and **Other** shows unsplit provider-reported costs.

- **Usage access**: T3 Code reads an agent's local history only for agents you have turned on and allowed. The first time you open Usage, it asks which agents to include; change your answer per agent in **Settings → Providers → Usage access** (web/desktop). Grok Build, OpenCode Go, and Antigravity limits, Claude reset credits, and matching Claude limits to your account read the agent's sign-in, so they also wait for this permission.
- **Retention**: Servers keep scanned usage history for **92 days** by default (preserving Claude history after Claude's 30-day cleanup). Change `usageHistoryRetentionDays` in `<t3-home>/userdata/settings.json` (e.g. `365` or `"unlimited"`; views show up to 90 days).
- **Legacy Grok Build ACP**: Usage history stays visible for instances previously granted usage access.
- **Custom data directories**: Honors `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`, `OPENCODE_DATA_DIR`, `ANTIGRAVITY_DATA_DIR`, and `XDG_DATA_HOME` (Muse). Use absolute or `~/` paths. Set `T3CODE_HOST_ID` to pin a container's host identity.
- **Exclusions**: Codex and Claude Code 2.0.63+ text-generation runs (titles, commits, PR text, review guides) are not included.

## Custom model prices and filtering

- **Custom prices & model mapping**: Open the environment dropdown on **Usage → Model prices** (or click **Set price** on an unpriced model) to set USD per million input/output/cache tokens, or set **Map to** to merge a preview/alias model ID into a target model's totals.
- **Filter models**: Add `usageModelFilter` to `<t3-home>/userdata/settings.json` (applied before **Map to**):

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

## Subscription limits

**Usage → Limits** pools subscription quotas per provider across connected environments and hubs (deduplicating the same account signed in on multiple machines).

- **In chat**: Run `/usage-limits` in the composer to view the current model's snapshot without running the agent, or enable **Settings → Appearance → Thread details → Usage limits** (web/desktop). Drag the grip at an item's left edge to move it on the thread details card.
- **Reset credits**: Click an account segment/row to inspect plan details and redeem banked Codex/Claude reset credits via **Use reset** (Claude resets unavailable on macOS Keychain logins).
- **Provider notes**:
  - **OpenCode**: OpenCode 2 servers with usage reporting show Go allowances and Console budgets for the connected workspace. Local servers can also report Go usage from a Go API key (`OPENCODE_API_KEY`).
  - **Grok Build**: Reports monthly Auto + API quotas via `CURSOR_AUTH_TOKEN` or default-endpoint sign-in/`CURSOR_API_KEY`.
  - **Antigravity**: Google sign-ins report the Gemini and Claude/GPT 5-hour and weekly limits through `agy usage`, which needs Antigravity 1.5.22 or newer. The same Google account is not matched across environments, so it can appear once per environment.
  - **Muse Code**: Reports session/weekly limits after running in a thread (not persisted across restarts).
  - Pure API-key accounts generally do not report subscription limits.
- **Mobile widget**: Add the **Subscription usage** widget on iOS or Android to monitor Codex and Claude quotas from your home screen.

## Connect a CLIProxyAPI hub

Open **Settings → Providers → Usage providers → Add hub**, choose the environment, and enter the hub URL and management key. Pools Codex, Claude, and Grok accounts under **Usage → Limits** (including Codex **Use reset**). Configure the provider's endpoint to the same URL if you want threads to display that hub's limits.

## Connect an HTTP quota source

Open **Settings → Providers → Usage providers → Add HTTP source** with a GET endpoint (and optional bearer token) returning:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "primary",
      "label": "My coding plan",
      "providerInstanceId": "work-codex",
      "windows": [
        {
          "id": "monthly",
          "kind": "monthly",
          "label": "Monthly budget",
          "usedPercent": 35,
          "resetsAt": "2026-12-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

`kind` is `session`, `weekly`, `monthly`, or `other`. Setting `providerInstanceId` binds the quota windows to that instance's thread details card.

## Auto effort

Pick **Auto Adaptive** in the model picker to let T3 estimate effort for each message locally. Short, straightforward requests can use Low. Ambiguous work defaults to Medium. Tasks that mention risks such as migrations, permissions, or race conditions use High. Short confirmations and automatic failovers keep the previous effort. Name a level in the message, such as "auto high", to set it for that message. When the estimate is clearly wrong, the agent re-queues the task at the right level without asking. Pick **Auto Low**, **Auto Medium**, or **Auto High** to set the effort yourself.

With a fixed Auto level, the agent may ask whether to switch when the task clearly calls for more or less effort. The question explains why and lets you keep your current level. After you accept, the agent queues the original task to continue at the new effort. If queuing fails, send a follow-up to continue. If the agent cannot update the setting, use the model picker.

High asks the agent to inspect the relevant context and share a short plan before implementation. The agent can then proceed within the thread's permissions. Ask for a planning-only response if you want to review the plan before it starts.

Auto chooses among available catalog models using live quota and cooldowns. It puts a thread only on a strong paid model (Claude, ChatGPT through Codex, or Antigravity's Neon and Hydrogen), which plans and reviews. Free and lighter models, such as OpenCode's free models, Grok, Haiku and Gemini Flash, are never the thread's model; the agent can still hand them small, clearly scoped tasks as workers. When every eligible model is at its limit, Auto waits for a reset instead of falling back to a free model. On a machine with only Codex, connect your ChatGPT account or [use a Codex CLI login](./providers-codex.md#use-an-existing-codex-login). ChatGPT Free includes Codex with plan limits. Auto uses eligible models exposed by the account. [OpenAI plan details](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)

For delegated work, use a connected Codex account or an [OpenCode](./providers-opencode.md) instance that advertises a free model. OpenCode can also expose local Ollama models as explicitly selected workers. Free cloud providers receive the prompts and context their workers need. Auto hands free workers every clearly scoped piece first wherever a project leaves an OpenCode instance on; [turn OpenCode off for that project](./project-settings.md) to keep its work away from them. When Claude or ChatGPT leads the thread and an Antigravity account has Gemini 4 Neon with quota left, Auto gives code reviews to Neon, so a different model checks the work. When Gemini leads, or Neon has no quota left, Claude Sonnet or ChatGPT reviews if that account has at least 30% of every limit left; otherwise a free worker does. Use a local model for work that must stay on your machine. [OpenCode model configuration](https://opencode.ai/docs/models/)

## Machine bar

On web and desktop windows wider than 768 px, a strip under the header shows each connected
machine: working agents (over its agent limit, when one is set), free memory, and how many more
agents fit. Green means room, amber means the machine is at its limit or its memory reserve, red
means memory, CPU, or disk pressure, and grey means offline. Hover or click a machine for its CPU
load, memory, swap, disk, pressure, and the agents it runs. The strip also shows each Claude
account's 5-hour and weekly use, and where the next thread fits, with the model Auto would pick
there.

Room is free memory minus a reserve (15% of RAM, at least 512 MB), divided by 700 MB per agent,
and none while the machine is under pressure. Set each machine's limit in **Settings →
Maintenance → Agent limit**. Hide the strip on a device in **Settings → General → Machine bar**.
