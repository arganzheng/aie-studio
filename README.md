# aie-studio

A browser-based workbench for driving AI coding agents (Claude Code, Devin CLI) on a remote machine. Open it from a phone or laptop, pick a project directory, and chat with the agent while browsing and previewing the files it touches.

## Features

- **Agent tabs** — run multiple Claude Code / Devin sessions side by side, each pinned to a project directory; resume previous sessions
- **`!` shell commands** — `!cmd` in a Claude (SDK) chat runs a shell command in the project directory; Claude sees its output with your next message, like Claude Code's bash mode. Obviously destructive commands are refused (see *Shell guard*)
- **Message actions** — hover a message (tap on a phone) for a row like Devin's: when it was written, **Copy** (its Markdown), **Copy link** (`/#msg=<project>/<session>/<message>` opens that session scrolled to the message, flashing it) and, on Claude's replies, **Side chat** — the side chat opens "Branched from message" and your next question goes out with that reply quoted. Bookmark and 🍚 rich copy live in the same row.
- **Side panel & Changes** — the right-hand column is a workspace with its own tabs, "+" (or ⌥T) for a new tab, Maximize (cover the chat area) and Collapse; on phones it is a drawer. **Changes** that follows a session shows, like Devin's, what that session changed — in every checkout it worked in, committed or not — with a menu for **All changes** (since the session began), **Last agent turn** (since your last message) and **Since last seen** (with **Mark all changes as seen**); files the session itself edited carry ✎. Under the hood each point is a snapshot of the checkout's content (a throwaway index, kept by a hidden ref `refs/aie-session/…`; the real index and working tree are not touched), so commits, pushes and rebases in between don't hide anything. The same menu (and any checkout tab) also shows what a checkout changed since its branch left the main branch — commits, uncommitted edits and new files — or only what is uncommitted, file by file: long lines wrap, the words that changed inside a replaced line are marked, and the unchanged lines between hunks open with ↧ / ↕ All / ↥, refreshing itself every few seconds while visible. By default it follows the session you are in, including a child session's worktree; the "+" launcher lists the project and every worktree with branch, commits and uncommitted count. Select diff lines to add them to the chat with the file and line span. Under the branch line, the branch's **pull request** (via the server's `gh` login): state, review, conflicts and CI checks counted by outcome — click for each check with a link to its run; failed checks open the list by themselves. Review (when on) is one of its tabs
- **Automations** — project menu → ⏱ Automations (or ⌘K "Automations"): "when <trigger>, do <action>". Triggers: a schedule (cron, in the server's time; presets for every hour / every day / weekdays), a webhook (a secret URL — POST JSON or text to it; a new URL on demand), or a condition the server checks — a pull request merged, its CI checks finished, or it (or a commit) deployed to this server — which fires once and turns itself off. Actions: start a new Claude session in a project with the prompt (model and its own worktree optional), or write the prompt into an existing session. `{{date}}` and `{{body}}` (the webhook's body, or what the condition saw) fill in. Conditions are the ones of Watches (below) and are looked at on the same timer; messages into sessions go through the same queue; the dialog also lists what sessions' agents are waiting on (stop any of them), and the recent runs of both, each opening its session. Runs are ordinary sessions ("⏱ name · date" in Sessions, alerts and push when they end). Missed schedules are not made up after a restart; a webhook called again within 5 s gets 429; `AIE_AUTOMATIONS=off` stops schedules and conditions
- **Side chat (/btw)** — type `/btw <question>` in a Claude session (also while it is working), or pick "Side chat" from the side panel's "+": the answer comes in a side panel tab from a read-only copy of the session's conversation (an unsaved fork), so the session itself is not interrupted and nothing is added to it or to the Sessions list. The side chat can read and search files but not edit them or run commands. Follow-up questions go in the tab; select a passage in an answer to quote it in the next one. It stays open while you switch tabs, and remembers what was said in it after a dropped connection, a project switch or a reload
- **App preview** — the side panel's "+" lists the dev servers running on this machine (those started in the project first), or takes a port; the Preview tab shows that app through aie-studio's own address and login (`/preview/<port>/`), so it works on a phone or through a tunnel too. Absolute paths, client-side routers, full page loads and hot reload (Vite's WebSocket) all work: a service worker scoped to the port keeps the app's requests under the prefix, and a script added to its pages hands the router its own paths. Back / forward / reload, an address bar and ↗ (open in a new window). Pages Claude shows (its `show_preview` tool) open here too, one tab per port and as many as it likes, also those shown while you were away; such a tab closes by itself about a minute after its server stops (a tab you opened from "+" never does). Only ports on this machine, never aie-studio's own. Select text in the page to **Add to chat**: the passage becomes a card above the prompt input, named by its page, with an optional comment (a card's comment can be written or changed on the card, too)
- **Plan strip** — when the agent keeps a task list (Claude's `TodoWrite` / `TaskCreate` / `TaskUpdate`, Devin's plan), a line above the chat shows progress and the step in progress, however far the chat has scrolled; tap it for the whole list. It survives a reload, even when the list was written long before the part of the chat that is loaded. Recent claude CLIs leave the task-list tools off; aie-studio turns them on for the Claude sessions it starts (`CLAUDE_CODE_ENABLE_TODO_TOOLS=1`), switchable in Settings → Claude → Task list
- **Claude's work, folded** — in a Claude (SDK) session, the tool calls and thinking between messages meant for you fold into one line per stretch of work: "Working for 1m 12s" while it runs (open, a fixed window that follows the newest step), "Worked for 9m 25s +464 −13 · 41 steps" when done (closed; click to open). Inside, one light line per step: what it was for and the command behind it ("Ran  Run the tests  npx vitest run"), files edited with their +/− lines, task changes, "Thought for 4s" (opens to the thinking when it has text), and Claude's short notes along the way; calls made together in one response fold into "Ran 3 tool calls". Click a step for its command and output. A stretch ends at your messages, at a message of Claude's that asks you something, is a report (list, table, heading or long) or ends its turn, and at question forms and plan approvals.
- **Sending while Claude works** — in a Claude (SDK) session, Send during a turn steers it: a command or subagent running in the foreground is moved to the background, where it keeps running (nothing is cancelled), so Claude reads the message within seconds and can change course (commands it had lined up in the same step are moved there too as they start; until it has read the message, the message says so); with nothing running (Claude is writing) it reads it once that step is done. A slash command written during a turn runs only once the turn has ended, so Send puts it in the queue (the input says so); **Stop and send** with `/compact` stops Claude, compacts, then has it carry on. The context card's compact button offers the same two while Claude works: **Compact after this turn** and **Stop, compact, carry on**. The ▾ next to Send offers two more: **Stop and send** stops everything Claude is doing, running commands included, and sends the message as soon as it has stopped (a stopped turn shows as a grey "Stopped by the user" note); **Send after this turn** puts it in a queue above the input, where you can edit it, drop it (×) or send it now, and everything queued goes out when the turn ends (text as one message, each slash command on its own). The queue is kept by the server, so it still goes out with the page closed, survives a reload and shows on every device. A question or form Claude is waiting on still takes what you type as the answer
- **Tab menu** — right-click a tab, active or not: Reload, Duplicate (a Claude (SDK) session: its conversation so far becomes a new, independent session; a file: a second tab), Pin (an icon at the left of the strip, kept across reloads and spared when closing several), Rename, Observe, Copy Session ID / Path, Close, Close Other Tabs, Close Tabs to the Right, Reopen Closed Tab (those closed since the page was loaded). The + after the last tab starts a new session
- **Command palette** — ⌘K / Ctrl+K (or ⌕ in the tab bar, on phones too) searches every session of every project, archived ones included, plus the projects and a few actions (new Claude / Devin session, side panel, settings); Enter opens it, switching project if needed. ⌥J / ⌥K move to the next / previous tab
- **History** — what you asked and what Claude answered, in every Claude session, searchable from the Sessions search box (Enter), ⌘K → "Search history", or "Search…" in the My prompts tab. **My prompts** lists only what you typed (child sessions' reports, notifications and compaction summaries are left out; very short replies are folded away); **Everything** adds the answers. A result opens in its conversation beside the list; from there: Open in session (scrolls to it, from before a compaction too), Copy, and Use again (puts it in the input, not sent). The side panel's **My prompts** tab lists every prompt of the session you are in. The text is kept in `<config dir>/session-library.db`, read from Claude Code's transcripts as they grow, so it is still there ("text only") after Claude Code cleans a transcript up (`cleanupPeriodDays` in `~/.claude/settings.json`, 30 days unless set). Deleting a session deletes its text too. Images and tool output are not kept; Devin sessions are not covered
- **File browser & viewer** — tree view of the project, preview of text, Markdown, images, PDFs
- **Files beside the chat** — a file Claude names in a reply, as a link or as `inline code` that is the path of an existing file, opens as a tab in the side panel, at its line for `path:12`, with the conversation still in view. Select text in it (Markdown, code, rendered HTML; not PDFs) to **Add to chat**. **Copy** takes the whole file as text (Markdown as its source), **Download** saves it (any file, any size; file tabs in the main area have both too). ⟳ reads the file again, ⤢ moves it to the main area. The tab belongs to the session it was opened in; in a session with its own worktree, relative paths are looked up there first
- **Sessions** — one sidebar view for every session, newest first; sessions open in a tab are marked, and opening or closing a tab never moves a row; search, filter, archive. The ◔ button switches from one section per project to one group per status across every project — Needs you, Working, Ready to review, Other — each row naming its project
- **Subagent tree** — a Claude session that spawned subagents (its Agent tool) gets a caret and a `⑂ 2/3` badge in the Sessions list; expand it to see each subagent with its status, click one to follow its conversation live in a read-only tab, and stop a running one without stopping the session.
- **Child sessions** — "New child session" on a Claude session's menu starts a full Claude session filed under it in the Sessions tree (next to its subagents): its own process, prompt and model, so you can talk to it directly. Deleting the parent leaves its children as ordinary sessions. Claude can open them too: every Claude (SDK) session has `spawn_child_session` / `send_to_child_session` / `list_child_sessions` tools, and a child's answer is delivered back into the parent's conversation (waking the parent if it isn't running). When you type into a child that Claude opened, the parent is told what you said along with the child's answer, so it can adjust its plan. The parent can stop a child (`stop_child_session`); stopping one child yourself tells its parent, "Stop with child sessions" stops the whole tree quietly, and a child cut off by a server crash is reported as interrupted on the next start. A child can work in its own git worktree and branch (`.claude/worktrees/<name>`, branch `child/<name>`) so parallel edits don't collide: Claude asks for it with `isolation: "worktree"`, you with "New child session in a worktree"; the child's report says what to merge, and deleting the child removes the worktree when nothing would be lost. A child starts with context: one you open gets a summary of its parent ("Includes context from parent", previewable, removable with ×) sent with your first message; one Claude opens gets a `background` Claude writes for it. Claude can ask to hear from several children at once (`wait_for_child_sessions`: one message when the last finishes) and label a batch with `group`, which the tree shows as one node with a done/total count. Switch the tools off in Settings → Features → Child sessions.
- **Push notifications** — Settings → Features → Push notifications sends every "finished" / "needs you" alert to the devices you turn it on for, through the browsers' push services, so they arrive with aie-studio closed (a locked phone, a closed tab). Clicking one opens the session. Needs HTTPS; on iPhone / iPad add the app to the Home Screen first (iOS 16.4+). "Send a test" checks a device; devices the push service no longer knows are dropped by themselves. The server's VAPID key pair is made on first use (`<config dir>/vapid.json`); `AIE_PUSH_SUBJECT` overrides its contact URL
- **Export** — render a chat or file to PNG/PDF via headless Chrome
- **Multi-user** — password login per user; state stored per user under `~/.config/remote-ide/`
- **PWA** — installable on iOS/Android home screen

## Requirements

- Node.js >= 20, pnpm 11 (`corepack enable`)
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) CLI on `PATH` (`claude`), and/or Devin CLI (`devin`)
- Chrome / Chromium for export (optional; set `CHROME_EXECUTABLE` if not auto-detected)

## Quick start

```bash
pnpm install
pnpm --filter web build          # server serves web/dist statically
pnpm --filter server adduser me  # create a login (interactive password prompt)
pnpm --filter server start       # http://0.0.0.0:9991
```

Development with hot reload:

```bash
pnpm dev                         # server (tsx watch) + web (vite) in parallel
```

## Configuration

Environment variables (a `.env` at the repo root is loaded automatically):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `9991` | HTTP/WebSocket listen port |
| `HOST` | `0.0.0.0` | Bind address |
| `REMOTE_IDE_CONFIG_DIR` | `~/.config/remote-ide` | Users, projects, sessions, caches |
| `CHROME_EXECUTABLE` | auto-detect | Chrome binary for export |
| `CLAUDE_CODE_MODEL_CATALOG_URL` | built-in | Override the Claude model catalog source |

Expose the port through your own reverse proxy / tunnel with TLS — the server itself speaks plain HTTP.

## Shell guard

`!` commands are checked before they run; the guard refuses `sudo`/`su`, recursive `rm`/`chmod`/`chown` on `/`, system dirs, `~` or `.`, disk formatting, shutdown/reboot, killing all processes or `node`, fork bombs and force-pushes to `main`/`master`. This catches slips; it is **not** a security boundary (scripts, aliases or encoded strings get around it).

Tune it in `<config dir>/shell-guard.json` (read on every check, no restart needed):

```json
{
  "disable": ["git-force-push"],
  "rules": [{ "id": "no-prod", "pattern": "kubectl .*--context=prod", "reason": "use the prod runbook" }]
}
```

Built-in rule ids: `sudo`, `rm-critical`, `perm-critical`, `disk`, `power`, `kill-all`, `fork-bomb`, `git-force-push`.

## Layout

```
server/   Fastify + WebSocket backend; spawns agent CLIs, serves web/dist
web/      React + Vite frontend
```

## Running as a service (macOS)

Use a launchd agent that runs `pnpm --filter server start` from the repo root with `KeepAlive`. Note that native build scripts (`esbuild`, `sharp`) must be allow-listed in `pnpm-workspace.yaml` (`allowBuilds`) or pnpm 11 will refuse to start.

## License

MIT
