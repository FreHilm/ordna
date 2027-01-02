import type { StoreContext, Task } from "@frehilm/ordna-core";

/**
 * One of the folders the board is built from. A regular `ordna` has
 * exactly one; `ordna board <paths...>` has several.
 */
export interface BoardRepo {
	/** Unique per board (see core's `repoKeys`). */
	key: string;
	/** Display name: the folder's basename. */
	name: string;
	path: string;
	/** Null when the folder could not be opened; `reason` says why. */
	ctx: StoreContext | null;
	reason: string | null;
}

/**
 * A task plus the key of the repo it came from. Task ids are only
 * unique within one repo — every repo has its own T-001 — so anything
 * that identifies a task on the board must use `uidOf`, never the bare
 * id. `repo` exists only in memory: strip it (`plainTask`) before a
 * task leaves the board.
 */
export type BoardTask = Task & { repo: string };

export function tagTask(task: Task, repo: string): BoardTask {
	return { ...task, repo };
}

export function plainTask(task: BoardTask): Task {
	const { repo: _repo, ...rest } = task;
	return rest;
}

export function uidOf(task: { repo: string; id: string }): string {
	return `${task.repo}/${task.id}`;
}

/** What a card needs to show which repo it belongs to. */
export interface RepoTag {
	name: string;
	color: string;
}

// Distinct from the status, priority and tag palettes as far as 8 hues allow.
const REPO_COLORS = [
	"#60a5fa",
	"#fb923c",
	"#a78bfa",
	"#34d399",
	"#f472b6",
	"#22d3ee",
	"#facc15",
	"#e879f9",
];

export function repoColor(index: number): string {
	return REPO_COLORS[index % REPO_COLORS.length] as string;
}

/** The name shown for a repo: its folder name, with the key added when two folders share one. */
export function repoLabels(repos: BoardRepo[]): Record<string, string> {
	const seen = new Map<string, number>();
	for (const r of repos) seen.set(r.name, (seen.get(r.name) ?? 0) + 1);
	const out: Record<string, string> = {};
	for (const r of repos) out[r.key] = (seen.get(r.name) ?? 0) > 1 ? r.key : r.name;
	return out;
}
