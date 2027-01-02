# @frehilm/ordna-web

A local Kanban for [Ordna](../../README.md) in your browser. Hono server + prebuilt React SPA. Re-exports the entire [@frehilm/ordna-core](../core/README.md) API — no separate core install needed.

## Install

```bash
pnpm add @frehilm/ordna-web
```

If you also have `@frehilm/ordna-cli` globally, just run `ordna web` — it delegates here.

## Run standalone

```bash
ordna web
# → opens http://127.0.0.1:7420 in your browser
```

Flags: `--port <n>`, `--host <h>`, `--no-open`.

### One board over several projects

```bash
ordna web ../api ../webapp ../docs
```

Give `ordna web` a list of folders and it shows one board built from all of them. Each folder stays its own Ordna project, with its own config, storage and task ids.

- Cards from all repos share the columns; each card carries a badge naming its repo, and the sidebar gets a **Repos** section to narrow the board to one or more of them.
- The columns are every status any repo has. A card can only be dropped into a column its own repo has; the others dim while you drag it.
- **New task** asks which repo the task goes into.
- A folder that has no storage mode yet is listed as "set up" in the sidebar and does not hold up the others.

The shared board is only a view. It stores nothing about itself in the folders, and when a folder has no `.ordna/config.yaml` it uses the detected storage mode without writing one. Running `ordna web` (or the TUI) inside any of the folders works as before.

With no paths, or one, `ordna web` is the regular single-project board. The TUI does the same with `ordna board <paths...>`.

## Run programmatically

```ts
import { runWeb } from "@frehilm/ordna-web";

const handle = await runWeb({
  cwd: "/path/to/repo",
  port: 0,                       // OS-assigned
  openBrowser: false,
  agentHook: {                   // optional
    url: "http://127.0.0.1:9999/agent",
    label: "Claude",
    headers: { "X-Token": "..." },
  },
});

console.log(`Listening on http://127.0.0.1:${handle.port}`);
await handle.close();            // graceful shutdown
```

Pass `paths` instead of `cwd` for one board over several folders:

```ts
const handle = await runWeb({
  paths: ["/work/api", "/work/webapp"],
  port: 0,
  openBrowser: false,
});

handle.repos;
// [{ key: "api", name: "api", path: "/work/api", context, needsSetup: false }, …]
```

Each folder gets a `key` (its basename, made URL-safe; `app`, `app-2`, … when basenames repeat).

| | Single folder | Any board |
|---|---|---|
| Repo list | | `GET /api/repos` → `RepoInfo[]` (`key`, `name`, `path`, `ready`, `needsSetup`, `reason`, `config`) |
| Tasks | `/api/tasks/...` (the first folder) | `/api/repos/:key/tasks/...`, same routes and bodies |
| Config, fetch | `/api/config`, `/api/fetch` | `/api/repos/:key/config`, `/api/repos/:key/fetch` |
| Setup | `POST /api/setup-mode` | page `GET /repos/:key/setup`, `POST /api/repos/:key/setup-mode` |

Task ids are only unique within a repo, so every task on the wire carries `repo` (the key), and every `/ws` event does too: `{ type: "added" | "changed", repo, task }`, `{ type: "removed", repo, id }`, `{ type: "renamed", repo, oldId, newId, task }`. `{ type: "repos-changed" }` is sent when a folder finishes setup. The agent hook's `context.cwd` is the path of the repo the task lives in.

## Web UI

- **Topbar**: brand, tasks-dir crumb, search, theme toggle, shortcuts, primary `+ New task`.
- **Sidebar**: Views (All + per-status + Archived) · Priority · Tags. Counts are live.
- **Subbar**: current view title and visible/total counts.
- **Board**: columns per configured status, drag-and-drop with a rotated floating overlay and optimistic updates (rolls back on server rejection).
- **Cards**: id, priority chip, title, tag chips (hashed colors), bottom meta (assignee + AC progress). Hover reveals Edit / Delete action buttons. Click opens a view-mode modal.
- **Modal**: read-only by default. Press **Edit** for in-place editing — title, status, priority, assignee, tags (chip input), depends_on (chip input), structured acceptance-criteria checklist, section textareas. Save / Cancel.
- **Theme**: light / dark toggle, persisted in `localStorage`.

## Keyboard shortcuts

| Key            | Action                          |
|----------------|---------------------------------|
| `⌘/Ctrl + K`   | Command palette                 |
| `n`            | New task                        |
| `/`            | Focus search                    |
| `t`            | Toggle theme                    |
| `?`            | Toggle shortcut cheatsheet      |
| `Esc`          | Close modal / overlay           |

## Live updates

Everything is over WebSocket. Changes from the TUI, CLI, an editor, an agent script, or another browser tab show up instantly. The web process is local — nothing leaves the machine.

## REST API

If your IDE wants to talk to the running server directly:

```
GET    /api/config            Returns the resolved OrdnaConfig + agentHook info
GET    /api/tasks             All tasks
GET    /api/tasks/:id         One task
POST   /api/tasks             Create
PATCH  /api/tasks/:id         Update
POST   /api/tasks/:id/move    Change status (depends_on gate)
DELETE /api/tasks/:id         Delete
POST   /api/tasks/:id/agent   Forward to ORDNA_AGENT_HOOK_URL (501 if unset)
WS     /ws                    Broadcasts {added | changed | removed}
```

Bodies are JSON; `Task` shape comes from [@frehilm/ordna-core](../core/README.md#api).

## Configuration

Inherits from [@frehilm/ordna-core](../core/README.md#configuration). The relevant key for this package is `webPort` (default `7420`).

The agent hook is configured via env (`ORDNA_AGENT_HOOK_URL`, `ORDNA_AGENT_HOOK_LABEL`, `ORDNA_AGENT_HOOK_HEADERS`) **or** programmatically via the `agentHook` option on `runWeb`. The programmatic option wins. Pass `null` to disable explicitly.

## License

MIT — see [LICENSE](../../LICENSE).
