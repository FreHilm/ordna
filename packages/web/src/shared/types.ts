import type { OrdnaConfig, Task, TaskCreateInput, TaskUpdateInput } from "@frehilm/ordna-core";

export type { OrdnaConfig, Task, TaskCreateInput, TaskUpdateInput };

export interface AgentHookInfo {
	enabled: boolean;
	label: string;
}

export interface UiCapabilities {
	fetch: boolean;
	attach: boolean;
}

export type UiConfig = OrdnaConfig & {
	agentHook: AgentHookInfo | null;
	capabilities: UiCapabilities;
};

export interface FetchResponse {
	ok: true;
	refsUpdated: number;
	durationMs: number;
}

/**
 * A task as sent to the client. `repo` is the key of the repo it lives
 * in (see `RepoInfo.key`). Task ids are only unique within one repo —
 * every repo has its own T-001 — so anything that identifies a task
 * across the board must use `taskUid`, never the bare id.
 */
export type WireTask = Omit<Task, "rawContent"> & { repo: string };

/**
 * One of the folders the server was started with. A board started on a
 * single folder has exactly one entry.
 */
export interface RepoInfo {
	/** URL-safe and unique per server; the `:repo` segment of `/api/repos/:repo/...`. */
	key: string;
	/** Display name: the folder's basename. */
	name: string;
	/** Absolute path of the folder. Matches `context.cwd` in the agent hook payload. */
	path: string;
	/** True when the repo has a storage config and its tasks are served. */
	ready: boolean;
	/** True when the repo only lacks a storage mode; `/repos/:key/setup` fixes it. */
	needsSetup: boolean;
	/** Why the repo isn't ready (setup hint or load error). Null when ready. */
	reason: string | null;
	/** The repo's own config. Null until ready. */
	config: UiConfig | null;
}

export type WsEvent =
	| { type: "added"; repo: string; task: WireTask }
	| { type: "changed"; repo: string; task: WireTask }
	| { type: "removed"; repo: string; id: string }
	| { type: "renamed"; repo: string; oldId: string; newId: string; task: WireTask }
	/** The repo list changed (a repo finished setup): re-read `/api/repos`. */
	| { type: "repos-changed" };

export function toWireTask(task: Task, repo: string): WireTask {
	const { rawContent: _rawContent, ...rest } = task;
	return { ...rest, repo };
}

/** Board-wide identity of a task: its repo key plus its id. */
export function taskUid(task: { repo: string; id: string }): string {
	return `${task.repo}/${task.id}`;
}
