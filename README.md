# Discord AI Agent

A modular Discord server agent powered by the OpenAI-compatible AI endpoint supplied by bot-hosting.net. It can operate server-management tools, search and fetch public webpages, manipulate files inside `workspace/`, execute short JavaScript/Python snippets, and retain per-user notes and conversation context.

## Tool-calling compatibility

**Detected mode: native OpenAI tool calling is supported.** The compatibility probe successfully received a `tool_calls` response from the configured API endpoint (tested against the first model returned by its `/models` endpoint). The bot therefore uses OpenAI `tools`/`tool_calls` by default. If a deployment endpoint does not support native tool calling, set `AGENT_TOOL_MODE=json`; the same tool handlers then use the JSON protocol (`{"tool":"name","args":{...}}` / `{"final":"text"}`). To rerun the probe, set the hosting environment variables and run `npm run test:tools -- <model>` if `BOTHOSTING_AI_MODEL` is not present in your local shell.

## Requirements and setup

- Node.js 18.17 or newer.
- A Discord application and bot, with its token kept private.
- A bot-hosting.net account/service that provides `OPENAI_BASE_URL`, `OPENAI_API_KEY`, and `BOTHOSTING_AI_MODEL` to the process.

1. Clone this repository and run `npm install`.
2. Copy `.env.example` to `.env` for local operation. Set `DISCORD_TOKEN` and the IDs in `ALLOWED_USER_IDS` and/or `ALLOWED_ROLE_IDS`. The bot reads its application ID after login. Optionally set `GUILD_ID` for immediate server-specific command registration. The bot-hosting AI variables are injected by that platform and must not be committed.
3. Invite the bot to your server with the permissions listed below, and enable the required privileged intents in the Discord Developer Portal.
4. Run `npm start`. On startup the bot registers its application slash commands. Set `GUILD_ID` to your test server ID for immediate guild-scoped commands; without it, commands are registered globally and may take up to an hour to appear.

### bot-hosting.net deployment

1. Create a Node.js application/service and connect it to this GitHub repository (`demon-richis/support.agent`), using the `main` branch.
2. Set the start command to `npm start` (the platform will install dependencies from `package.json`/`package-lock.json`).
3. Add `DISCORD_TOKEN` as a private environment variable. Add comma-separated `ALLOWED_USER_IDS` and/or `ALLOWED_ROLE_IDS`; at least one should be populated unless access is intentionally limited to each server owner. For commands to show immediately in your server, set `GUILD_ID` to that server's ID (enable Developer Mode in Discord, then right-click the server and choose **Copy Server ID**). If guild registration receives Discord's `Missing Access`, the bot falls back to global registration and logs a reminder to verify the guild ID and the `applications.commands` installation scope. Leave it unset for global registration, which can take up to an hour. Optionally set `MAX_STEPS`, `DAILY_TOKEN_CAP_PER_USER`, `REQUESTS_PER_MINUTE`, and `AGENT_TOOL_MODE=json` only when necessary.
4. Confirm bot-hosting.net has injected `OPENAI_BASE_URL`, `OPENAI_API_KEY`, and `BOTHOSTING_AI_MODEL`. Do not paste these into source code or commit them.
5. Enable `Guilds`, `GuildMessages`, `MessageContent`, and `GuildMembers` intents for the bot. Keep the service running, then invite the bot with the OAuth2 `bot` and `applications.commands` scopes.
6. Test `/agent-usage`, `/agent`, a text attachment, and a mention request after deployment.

## Commands

- `/agent task:<text> [attachment]` — run a task; supports text-file attachments and image URLs.
- `/agent-reset` — clear the user's conversation history (saved notes are kept).
- `/agent-usage` — show the user's daily/monthly tokens and global monthly usage against the stated 5,000,000-token platform limit.
- `/agent-model` — display the configured model to the server owner.
- Mention the bot in a server message followed by a task to invoke text mode.

## Discord permissions

Grant only the capabilities your server requires. Suggested bot permissions: View Channels, Send Messages, Read Message History, Embed Links, Attach Files, Manage Channels, Manage Roles, Manage Messages, Kick Members, Ban Members, Moderate Members, and View Server Insights. Role placement matters: the bot's highest role must be above roles/members it manages. Enable the `Guilds`, `GuildMessages`, `MessageContent`, and `GuildMembers` gateway intents; the last two are privileged intents that must be enabled in the developer portal.

## Safety and limits

- Users/roles are allowlisted with `ALLOWED_USER_IDS` and `ALLOWED_ROLE_IDS`; the server owner is always allowed. An empty list does **not** allow every user.
- Requester permissions and bot permissions are checked before server actions. Discord role hierarchy still applies.
- Channel/role deletion, kicks, bans, purges, and workspace file deletion require a private requester-only button confirmation; no confirmation in 60 seconds cancels the action.
- Per-user rate limit defaults to 5 requests per minute. `DAILY_TOKEN_CAP_PER_USER` defaults to 100,000. `MAX_STEPS` defaults to 10 and is capped at 10.
- Web fetch accepts public HTTP(S) links and limits extracted text to 8,000 characters. File operations are restricted to `workspace/`. Code runs as a child process with environment variables stripped, 15-second timeout, and bounded output. Note: child-process execution is not a full operating-system sandbox; only use this bot in a trusted hosting environment and limit access to trusted users.
- SQLite stores usage, saved notes, and a short per-user conversation history in `data/agent.db`. If the host cannot load `better-sqlite3`'s native binding, the bot logs a warning and uses an atomic-write JSON persistence fallback in `data/agent-fallback.json` rather than crashing. Ensure the host's data directory is writable and persistent if data must survive restarts.
- Tool exceptions are returned to the model as short error text; credentials and environment values are not included in bot responses.

## Checks

```sh
npm install
npm run check
npm run test:tools -- <model>  # optional live API compatibility probe
npm start
```

The compatibility probe requires working hosting API credentials and makes a real model request. Never include credentials in issue reports or commits.
