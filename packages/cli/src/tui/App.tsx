import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import {
	ARCHIVED_STATUS,
	type Attachment,
	type StoreContext,
	type TaskEvent,
	addAttachment,
	canAttach,
	canFetch,
	createContext as createStoreContext,
	createTask,
	fetchTasks,
	getTask,
	listTasks,
	mergeStatuses,
	moveTask,
	removeAttachment,
	repoKeys,
	updateTask,
	watchTasks,
} from "@frehilm/ordna-core";
import { Box, Text, useApp, useInput, useStdin } from "ink";
import type React from "react";
import { startTransition, useCallback, useEffect, useMemo, useState } from "react";
import { type AgentHookConfig, loadAgentHook, sendAgent } from "../agent.js";
import { expandPath, openPath, resolveOpenablePath } from "../lib/attachment-utils.js";
import { Column } from "./Column.js";
import { ErrorDialog } from "./ErrorDialog.js";
import { FileViewer } from "./FileViewer.js";
import { SelectPrompt } from "./SelectPrompt.js";
import {
	Sidebar,
	type SidebarItem,
	type SidebarRow,
	buildSidebarRows,
	matchesFilter,
	rowKey,
} from "./Sidebar.js";
import { Subbar } from "./Subbar.js";
import { TaskDetail } from "./TaskDetail.js";
import { TaskEditor } from "./TaskEditor.js";
import { TextPrompt } from "./TextPrompt.js";
import { useTerminalSize } from "./hooks.js";
import {
	type BoardRepo,
	type BoardTask,
	type RepoTag,
	plainTask,
	repoColor,
	repoLabels,
	tagTask,
	uidOf,
} from "./repos.js";
import { theme } from "./theme.js";

type Mode =
	| { kind: "browse" }
	// `focusAttId` restores the attachment selection when the detail view
	// remounts after a round-trip through the file viewer.
	| { kind: "detail"; task: BoardTask; focusAttId?: string }
	| { kind: "edit"; task: BoardTask; returnTo: "browse" | "detail" }
	// Multi-repo boards ask which repo a new task goes into first.
	| { kind: "pickRepo" }
	| { kind: "create"; repo: string }
	| { kind: "assign"; task: BoardTask }
	| { kind: "move"; task: BoardTask }
	| { kind: "attach"; task: BoardTask }
	| { kind: "viewfile"; task: BoardTask; att: Attachment }
	| { kind: "error"; message: string }
	| { kind: "search" };

type Focus = "board" | "sidebar";

const SIDEBAR_WIDTH = 22;

function groupByStatus(tasks: BoardTask[], statuses: string[]): Map<string, BoardTask[]> {
	const groups = new Map<string, BoardTask[]>();
	for (const status of statuses) groups.set(status, []);
	for (const task of tasks) {
		const bucket = groups.get(task.status);
		if (bucket) bucket.push(task);
	}
	return groups;
}

function flattenSidebarRows(rows: ReturnType<typeof buildSidebarRows>): SidebarRow[] {
	return [...rows.repos, ...rows.views, ...rows.priorities, ...rows.assignees, ...rows.tags];
}

// Insert-or-replace a task in the sorted list. If the task is already present
// with identical rawContent, the previous array reference is returned so
// React/Ink + the Card/Column memos bail out without re-rendering.
// By id, then by repo: on a multi-repo board the T-001s sit together.
function compareTasks(a: BoardTask, b: BoardTask): number {
	return a.id.localeCompare(b.id, undefined, { numeric: true }) || a.repo.localeCompare(b.repo);
}

function mergeTask(prev: BoardTask[], task: BoardTask): BoardTask[] {
	const idx = prev.findIndex((t) => t.id === task.id && t.repo === task.repo);
	if (idx === -1) {
		const next = [...prev, task];
		next.sort(compareTasks);
		return next;
	}
	const existing = prev[idx];
	if (existing && existing.rawContent === task.rawContent) return prev;
	const next = prev.slice();
	next[idx] = task;
	return next;
}

function matchesSearch(task: BoardTask, q: string): boolean {
	if (!q) return true;
	return (
		task.title.toLowerCase().includes(q) ||
		task.id.toLowerCase().includes(q) ||
		task.tags.some((tag) => tag.toLowerCase().includes(q))
	);
}

function removeTaskByPath(prev: BoardTask[], repo: string, filePath: string): BoardTask[] {
	const idx = prev.findIndex((t) => t.repo === repo && t.filePath === filePath);
	if (idx === -1) return prev;
	return prev.filter((_, i) => i !== idx);
}

export interface AppProps {
	agentHook?: AgentHookConfig | null;
	/**
	 * The folders to build the board from. Omit for the current folder.
	 * More than one turns on the multi-repo parts of the UI (repo tag on
	 * cards, Repos in the sidebar, a repo choice when creating).
	 */
	repos?: BoardRepo[];
}

function currentFolderRepo(): BoardRepo {
	const ctx = createStoreContext();
	return {
		key: repoKeys([ctx.cwd])[0] as string,
		name: basename(ctx.cwd) || ctx.cwd,
		path: ctx.cwd,
		ctx,
		reason: null,
	};
}

export function App({
	agentHook: agentHookProp,
	repos: reposProp,
}: AppProps = {}): React.JSX.Element {
	const { exit } = useApp();
	const { setRawMode } = useStdin();
	const { rows: termRows, columns: termCols } = useTerminalSize();
	const [repos] = useState<BoardRepo[]>(() => reposProp ?? [currentFolderRepo()]);
	const multi = repos.length > 1;
	// The repos that opened. Everything below works on these; a folder that
	// didn't open is only mentioned in the header.
	const readyRepos = useMemo(
		() => repos.flatMap((r) => (r.ctx ? [{ ...r, ctx: r.ctx }] : [])),
		[repos],
	);
	const ctxByKey = useMemo(
		() => Object.fromEntries(readyRepos.map((r) => [r.key, r.ctx])) as Record<string, StoreContext>,
		[readyRepos],
	);
	// Every task on the board came from a ready repo, so its context exists.
	const ctxOf = useCallback(
		(task: { repo: string }): StoreContext => ctxByKey[task.repo] as StoreContext,
		[ctxByKey],
	);
	const labels = useMemo(() => repoLabels(repos), [repos]);
	const repoTags = useMemo<Record<string, RepoTag> | null>(() => {
		if (!multi) return null;
		return Object.fromEntries(
			repos.map((r, i) => [r.key, { name: labels[r.key] ?? r.name, color: repoColor(i) }]),
		);
	}, [multi, repos, labels]);
	const repoStatuses = useMemo(
		() =>
			Object.fromEntries(readyRepos.map((r) => [r.key, r.ctx.config.statuses])) as Record<
				string,
				string[]
			>,
		[readyRepos],
	);
	const [lastCreateRepo, setLastCreateRepo] = useState<string | null>(null);
	const [tasks, setTasks] = useState<BoardTask[]>([]);
	const [loaded, setLoaded] = useState(false);
	const [columnIndex, setColumnIndex] = useState(0);
	const [rowIndex, setRowIndex] = useState(0);
	const [mode, setMode] = useState<Mode>({ kind: "browse" });
	const [searchQuery, setSearchQuery] = useState("");
	const [toast, setToast] = useState<string | null>(null);
	// Board-wide uid (`uidOf`) of the task being moved with Space, if any.
	const [grabbedId, setGrabbedId] = useState<string | null>(null);
	const [filter, setFilter] = useState<SidebarItem>({ kind: "all" });
	const [focus, setFocus] = useState<Focus>("board");
	const [sidebarFocusedKey, setSidebarFocusedKey] = useState<string | null>(null);
	const [sidebarPinned, setSidebarPinned] = useState<boolean>(true);
	const [sidebarPeek, setSidebarPeek] = useState<boolean>(false);
	const sidebarVisible = sidebarPinned || sidebarPeek;
	const [scrollOffsets, setScrollOffsets] = useState<Record<string, number>>({});
	const [agentHook] = useState<AgentHookConfig | null>(() => {
		if (agentHookProp !== undefined) return agentHookProp;
		return loadAgentHook();
	});

	// One repo: its statuses. Several: every status any of them has.
	const statuses = useMemo(
		() => mergeStatuses(readyRepos.map((r) => r.ctx.config.statuses)),
		[readyRepos],
	);

	// Reload reads the whole tasks directory once. Used only for the initial
	// mount and after `launchEditor` (where an external editor's atomic
	// write may bypass chokidar). Steady-state changes flow through
	// `applyEvent` instead.
	const reload = useCallback(async (): Promise<BoardTask[]> => {
		const lists = await Promise.all(
			readyRepos.map(async (r) => (await listTasks(r.ctx)).map((t) => tagTask(t, r.key))),
		);
		const fresh = lists.flat();
		if (lists.length > 1) fresh.sort(compareTasks);
		setTasks(fresh);
		setLoaded(true);
		return fresh;
	}, [readyRepos]);

	// Watcher events are merged incrementally into state. `mergeTask` is
	// idempotent: re-applying the same task (e.g., the chokidar event for
	// our own write) returns the previous array reference, so memoized
	// children skip rendering. Wrapped in `startTransition` so a burst of
	// watcher events yields to user input.
	const applyEvent = useCallback((repo: string, event: TaskEvent): void => {
		startTransition(() => {
			if (event.type === "removed") {
				setTasks((prev) => removeTaskByPath(prev, repo, event.filePath));
			} else if (event.type === "renamed") {
				// Drop the entry under the old id (if it's still there)
				// and re-insert the renamed task under its new id. A toast
				// nudges the user about the auto-renumber.
				setTasks((prev) => {
					const withoutOld = prev.filter((t) => !(t.repo === repo && t.id === event.oldId));
					return mergeTask(withoutOld, tagTask(event.task, repo));
				});
				const msg = `Renamed ${event.oldId} → ${event.newId}`;
				setToast(msg);
				setTimeout(() => setToast((t) => (t === msg ? null : t)), 2500);
			} else {
				setTasks((prev) => mergeTask(prev, tagTask(event.task, repo)));
			}
		});
	}, []);

	useEffect(() => {
		void reload();
		const unsubscribes = readyRepos.map((r) =>
			watchTasks(r.ctx, (event) => applyEvent(r.key, event)),
		);
		return () => {
			for (const unsubscribe of unsubscribes) void unsubscribe();
		};
	}, [readyRepos, reload, applyEvent]);

	const sidebarRows = useMemo(
		() => buildSidebarRows(tasks, statuses, filter, multi ? repos : null),
		[tasks, statuses, filter, multi, repos],
	);
	const flatRows = useMemo(() => flattenSidebarRows(sidebarRows), [sidebarRows]);

	useEffect(() => {
		if (focus !== "sidebar") return;
		if (sidebarFocusedKey === null && flatRows.length > 0) {
			const active = flatRows.find((r) => rowKey(r.item) === rowKey(filter));
			setSidebarFocusedKey(rowKey(active?.item ?? flatRows[0]?.item ?? { kind: "all" }));
		}
	}, [focus, flatRows, sidebarFocusedKey, filter]);

	const showingBoardColumns = filter.kind !== "archived";
	const boardStatuses = useMemo(() => {
		if (filter.kind === "archived") return [ARCHIVED_STATUS];
		if (filter.kind === "status") return [filter.status];
		// Narrowed to one repo: only the columns that repo has.
		if (filter.kind === "repo") return repoStatuses[filter.repo] ?? statuses;
		return statuses;
	}, [filter, statuses, repoStatuses]);

	const filteredTasks = useMemo<BoardTask[]>(() => {
		const q = searchQuery.toLowerCase();
		return tasks.filter((t) => matchesFilter(t, filter) && matchesSearch(t, q));
	}, [tasks, filter, searchQuery]);

	const groups = useMemo(
		() => groupByStatus(filteredTasks, boardStatuses),
		[filteredTasks, boardStatuses],
	);

	const activeStatus = boardStatuses[columnIndex] ?? boardStatuses[0] ?? "";
	const activeColumn = groups.get(activeStatus) ?? [];
	const selectedTask: BoardTask | undefined = activeColumn[rowIndex];
	const grabbedTask = grabbedId ? (tasks.find((t) => uidOf(t) === grabbedId) ?? null) : null;
	// While a task is grabbed: the statuses its repo has. Other columns dim.
	const grabbedStatuses = grabbedTask ? (repoStatuses[grabbedTask.repo] ?? []) : null;

	useEffect(() => {
		if (columnIndex >= boardStatuses.length) setColumnIndex(0);
	}, [boardStatuses.length, columnIndex]);

	useEffect(() => {
		if (rowIndex >= activeColumn.length) {
			setRowIndex(Math.max(0, activeColumn.length - 1));
		}
	}, [activeColumn.length, rowIndex]);

	const visibleCount = filteredTasks.length;
	const totalCount = useMemo(
		() => tasks.filter((t) => t.status !== ARCHIVED_STATUS).length,
		[tasks],
	);

	const launchEditor = useCallback(
		(task: BoardTask) => {
			// Namespace-mode tasks live as git blobs and have no on-disk
			// path — there's nothing to open in `$EDITOR`. Show a toast
			// rather than spawning the editor with `undefined`.
			if (!task.filePath) {
				flashToast(`${task.id} has no on-disk file (namespace mode).`);
				return;
			}
			const editor = process.env.EDITOR || process.env.VISUAL || "vi";
			setRawMode?.(false);
			const proc = spawn(editor, [task.filePath], { stdio: "inherit" });
			proc.on("exit", () => {
				setRawMode?.(true);
				void reload();
			});
		},
		[reload, setRawMode],
	);

	const flashToast = (message: string): void => {
		setToast(message);
		setTimeout(() => setToast((t) => (t === message ? null : t)), 2500);
	};

	const moveGrabbedTo = async (targetIndex: number): Promise<void> => {
		if (grabbedId === null) return;
		const targetStatus = boardStatuses[targetIndex];
		if (!targetStatus) return;
		const task = grabbedTask;
		if (!task || task.status === targetStatus) {
			setColumnIndex(targetIndex);
			return;
		}
		try {
			const updated = tagTask(await moveTask(task.id, targetStatus, ctxOf(task)), task.repo);
			// Optimistic merge — the watcher's "changed" event arrives shortly
			// after and is a no-op (rawContent matches). Compute next state
			// imperatively too so cursor positioning uses the same view.
			const next = mergeTask(tasks, updated);
			setTasks(next);
			setColumnIndex(targetIndex);
			const group = next.filter((t) => t.status === targetStatus);
			const nextIdx = group.findIndex((t) => uidOf(t) === grabbedId);
			const clampedIdx = Math.max(0, nextIdx);
			setRowIndex(clampedIdx);
			ensureRowVisible(targetStatus, clampedIdx, group);
		} catch (error) {
			flashToast((error as Error).message);
		}
	};

	// The column a grabbed task lands in when moved one step: the next one
	// in that direction its repo has a status for. On a multi-repo board
	// some columns belong to other repos only, and are stepped over.
	const grabTarget = (direction: -1 | 1): number => {
		const allowed = grabbedStatuses ?? [];
		for (let i = columnIndex + direction; i >= 0 && i < boardStatuses.length; i += direction) {
			if (allowed.includes(boardStatuses[i] as string)) return i;
		}
		return columnIndex;
	};

	const archiveSelected = async (task: BoardTask): Promise<void> => {
		try {
			const updated = tagTask(
				await updateTask(task.id, { status: ARCHIVED_STATUS }, ctxOf(task)),
				task.repo,
			);
			setTasks((prev) => mergeTask(prev, updated));
			flashToast(`${task.id} archived`);
		} catch (error) {
			flashToast((error as Error).message);
		}
	};

	// Re-read a task after an attachment mutation and refresh both the
	// board state and the open detail view. The watcher fires too (and is
	// a no-op merge), but file reads beat the poll/debounce so the detail
	// updates instantly. Returns the fresh task so callers coming from a
	// non-detail mode (e.g. the attach prompt) can land on it explicitly.
	const refreshDetail = async (task: BoardTask): Promise<BoardTask | null> => {
		const read = await getTask(task.id, ctxOf(task));
		if (!read) return null;
		const fresh = tagTask(read, task.repo);
		setTasks((prev) => mergeTask(prev, fresh));
		// Spread keeps `focusAttId` (and any future detail-mode extras) intact.
		setMode((m) =>
			m.kind === "detail" && uidOf(m.task) === uidOf(task) ? { ...m, task: fresh } : m,
		);
		return fresh;
	};

	const attachFile = async (task: BoardTask, rawPath: string): Promise<void> => {
		const ctx = ctxOf(task);
		if (rawPath.trim().length === 0) {
			setMode({ kind: "detail", task });
			return;
		}
		const abs = expandPath(rawPath, ctx.cwd);
		try {
			const bytes = await readFile(abs);
			const att = await addAttachment(task.id, { name: basename(abs), bytes }, ctx);
			// Close the prompt: we're in "attach" mode here, so refreshDetail's
			// conditional mode-swap doesn't fire — set the detail view with the
			// re-read task explicitly so the new attachment shows immediately.
			const fresh = await refreshDetail(task);
			setMode({ kind: "detail", task: fresh ?? task });
			flashToast(`Attached ${att.name}`);
		} catch (error) {
			setMode({ kind: "detail", task });
			flashToast((error as Error).message);
		}
	};

	const openAttachmentFor = async (task: BoardTask, att: Attachment): Promise<void> => {
		try {
			const path = await resolveOpenablePath(ctxOf(task), task, att);
			openPath(path);
			flashToast(`Opening ${att.name}`);
		} catch (error) {
			flashToast((error as Error).message);
		}
	};

	const removeAttachmentFor = async (task: BoardTask, att: Attachment): Promise<void> => {
		try {
			await removeAttachment(task.id, att.id, ctxOf(task));
			await refreshDetail(task);
			flashToast(`Removed ${att.name}`);
		} catch (error) {
			flashToast((error as Error).message);
		}
	};

	const triggerAgent = async (task: BoardTask): Promise<void> => {
		if (!agentHook) return;
		// The hook gets the task as stored, and the path of the task's own repo.
		const ctx = ctxOf(task);
		try {
			const result = await sendAgent(agentHook, plainTask(task), {
				tasksDir: ctx.config.tasksDir,
				cwd: ctx.cwd,
				schema: ctx.config.schema,
			});
			if (!result.ok) {
				flashToast(`${agentHook.label} hook failed (${result.status})`);
				return;
			}
			flashToast(`Sent ${task.id} to ${agentHook.label}`);
		} catch (error) {
			flashToast((error as Error).message);
		}
	};

	const fetchRepos = useMemo(() => readyRepos.filter((r) => canFetch(r.ctx)), [readyRepos]);
	const fetchSupported = fetchRepos.length > 0;
	const runFetch = async (): Promise<void> => {
		if (!fetchSupported) return;
		flashToast("Fetching…");
		// Every repo that can fetch, at once; one failing doesn't stop the rest.
		const started = Date.now();
		const results = await Promise.allSettled(fetchRepos.map((r) => fetchTasks(r.ctx)));
		const failed = results.flatMap((r, i) =>
			r.status === "rejected"
				? [`${multi ? `${fetchRepos[i]?.name}: ` : ""}${(r.reason as Error).message}`]
				: [],
		);
		if (failed.length > 0) {
			flashToast(failed.join(" · "));
			return;
		}
		const refs = results.reduce(
			(n, r) => n + (r.status === "fulfilled" ? r.value.refsUpdated : 0),
			0,
		);
		const ms = Date.now() - started;
		flashToast(
			refs === 0 ? `Up to date · ${ms}ms` : `Fetched ${refs} ref${refs === 1 ? "" : "s"} · ${ms}ms`,
		);
	};

	const applySidebarFocused = (): void => {
		if (sidebarFocusedKey === null) return;
		const row = flatRows.find((r) => rowKey(r.item) === sidebarFocusedKey);
		if (row) {
			// Applying the filter that is already on turns it off again.
			const next: SidebarItem =
				rowKey(row.item) === rowKey(filter) ? { kind: "all" } : row.item;
			setFilter(next);
			// Land the cursor on the first column that has tasks under the
			// new filter — blindly picking column 0 left NO visible
			// selection when that column was empty (e.g. filtering on a
			// person whose tasks are all in done), and the board felt dead.
			const q = searchQuery.toLowerCase();
			const matching = tasks.filter((t) => matchesFilter(t, next) && matchesSearch(t, q));
			const nextStatuses =
				next.kind === "archived"
					? [ARCHIVED_STATUS]
					: next.kind === "status"
						? [next.status]
						: next.kind === "repo"
							? (repoStatuses[next.repo] ?? statuses)
							: statuses;
			const firstCol = nextStatuses.findIndex((st) => matching.some((t) => t.status === st));
			setColumnIndex(Math.max(0, firstCol));
			setRowIndex(0);
			if (sidebarPeek) setSidebarPeek(false);
			setFocus("board");
		}
	};

	useInput(
		async (input, key) => {
			if (mode.kind !== "browse") return;

			if (key.tab) {
				if (focus === "board") {
					if (!sidebarPinned) setSidebarPeek(true);
					setFocus("sidebar");
					// If the current filter has no matching row (shouldn't
					// happen now that buildSidebarRows keeps the active
					// tag visible, but defense-in-depth) fall back to the
					// first row so ↑/↓ navigation still works.
					const filterKey = rowKey(filter);
					const exists = flatRows.some((r) => rowKey(r.item) === filterKey);
					setSidebarFocusedKey(exists ? filterKey : rowKey(flatRows[0]?.item ?? { kind: "all" }));
				} else {
					if (sidebarPeek) setSidebarPeek(false);
					setFocus("board");
				}
				return;
			}

			if (focus === "sidebar") {
				if (key.escape) {
					if (sidebarPeek) setSidebarPeek(false);
					setFocus("board");
					return;
				}
				if (key.upArrow || input === "k") {
					const idx = flatRows.findIndex((r) => rowKey(r.item) === sidebarFocusedKey);
					if (idx > 0) {
						setSidebarFocusedKey(
							rowKey(flatRows[idx - 1]?.item ?? flatRows[0]?.item ?? { kind: "all" }),
						);
					} else if (idx === -1 && flatRows.length > 0) {
						// Orphaned focus key — recover by landing on the first row.
						setSidebarFocusedKey(rowKey(flatRows[0]?.item ?? { kind: "all" }));
					}
					return;
				}
				if (key.downArrow || input === "j") {
					const idx = flatRows.findIndex((r) => rowKey(r.item) === sidebarFocusedKey);
					if (idx >= 0 && idx < flatRows.length - 1) {
						setSidebarFocusedKey(
							rowKey(flatRows[idx + 1]?.item ?? flatRows[0]?.item ?? { kind: "all" }),
						);
					} else if (idx === -1 && flatRows.length > 0) {
						// Same orphan-recovery as ↑ above.
						setSidebarFocusedKey(rowKey(flatRows[0]?.item ?? { kind: "all" }));
					}
					return;
				}
				if (key.return) {
					applySidebarFocused();
					return;
				}
				if (input === "q") {
					exit();
				}
				return;
			}

			if (grabbedId !== null) {
				if (input === " " || key.return) {
					flashToast(`Dropped ${grabbedTask?.id ?? ""}`);
					setGrabbedId(null);
					return;
				}
				if (key.escape) {
					setGrabbedId(null);
					return;
				}
				if (key.leftArrow || input === "h") {
					await moveGrabbedTo(grabTarget(-1));
					return;
				}
				if (key.rightArrow || input === "l") {
					await moveGrabbedTo(grabTarget(1));
					return;
				}
				return;
			}

			if (input === "q") {
				exit();
				return;
			}
			if (key.leftArrow || input === "h") {
				setColumnIndex((i) => Math.max(0, i - 1));
				setRowIndex(0);
			} else if (key.rightArrow || input === "l") {
				setColumnIndex((i) => Math.min(boardStatuses.length - 1, i + 1));
				setRowIndex(0);
			} else if (key.upArrow || input === "k") {
				const nextRow = Math.max(0, rowIndex - 1);
				setRowIndex(nextRow);
				ensureRowVisible(activeStatus, nextRow, activeColumn);
			} else if (key.downArrow || input === "j") {
				const nextRow = Math.min(Math.max(0, activeColumn.length - 1), rowIndex + 1);
				setRowIndex(nextRow);
				ensureRowVisible(activeStatus, nextRow, activeColumn);
			} else if (input === " " && selectedTask) {
				setGrabbedId(uidOf(selectedTask));
				flashToast(`Grabbed ${selectedTask.id} — ← → to move, space to drop`);
			} else if (key.return && selectedTask) {
				setMode({ kind: "detail", task: selectedTask });
			} else if (input === "c") {
				const only = filter.kind === "repo" ? filter.repo : readyRepos[0]?.key;
				if (!only) flashToast("No repo to create a task in.");
				else if (readyRepos.length > 1 && filter.kind !== "repo") setMode({ kind: "pickRepo" });
				else setMode({ kind: "create", repo: only });
			} else if (input === "m" && selectedTask) {
				setMode({ kind: "move", task: selectedTask });
			} else if (input === "a" && selectedTask) {
				setMode({ kind: "assign", task: selectedTask });
			} else if (input === "e" && selectedTask) {
				setMode({ kind: "edit", task: selectedTask, returnTo: "browse" });
			} else if (input === "E" && selectedTask) {
				launchEditor(selectedTask);
			} else if (input === "x" && selectedTask) {
				void archiveSelected(selectedTask);
			} else if (input === "g" && selectedTask && agentHook) {
				void triggerAgent(selectedTask);
			} else if (input === "f") {
				setSidebarPinned((p) => !p);
				setSidebarPeek(false);
			} else if (input === "r" && fetchSupported) {
				void runFetch();
			} else if (input === "/") {
				setMode({ kind: "search" });
			} else if (key.escape && searchQuery) {
				setSearchQuery("");
			}
		},
		{ isActive: mode.kind === "browse" },
	);

	const onCreate = async (title: string): Promise<void> => {
		if (mode.kind !== "create") return;
		const repo = mode.repo;
		try {
			const task = tagTask(await createTask({ title }, ctxOf({ repo })), repo);
			setLastCreateRepo(repo);
			setTasks((prev) => mergeTask(prev, task));
			flashToast(`Created ${task.id}${multi ? ` in ${labels[repo] ?? repo}` : ""}`);
			setMode({ kind: "browse" });
		} catch (error) {
			// Create failures can carry recovery instructions (e.g. "origin
			// is unreachable" in hybrid/namespace mode) — show them in a
			// dismissable dialog, not a 2.5s toast.
			setMode({ kind: "error", message: (error as Error).message });
		}
	};

	const onMove = async (targetStatus: string): Promise<void> => {
		if (mode.kind !== "move") return;
		try {
			const updated = tagTask(
				await moveTask(mode.task.id, targetStatus, ctxOf(mode.task)),
				mode.task.repo,
			);
			const next = mergeTask(tasks, updated);
			setTasks(next);
			flashToast(`${mode.task.id} → ${targetStatus}`);
			const group = next.filter((t) => t.status === targetStatus);
			const nextIdx = group.findIndex((t) => uidOf(t) === uidOf(mode.task));
			if (nextIdx >= 0) {
				const targetColIdx = boardStatuses.indexOf(targetStatus);
				if (targetColIdx >= 0) setColumnIndex(targetColIdx);
				setRowIndex(nextIdx);
				ensureRowVisible(targetStatus, nextIdx, group);
			}
		} catch (error) {
			flashToast((error as Error).message);
		}
		setMode({ kind: "browse" });
	};

	const onAssign = async (name: string): Promise<void> => {
		if (mode.kind !== "assign") return;
		try {
			const value = name.trim().length === 0 ? null : name.trim();
			const updated = tagTask(
				await updateTask(mode.task.id, { assignee: value }, ctxOf(mode.task)),
				mode.task.repo,
			);
			setTasks((prev) => mergeTask(prev, updated));
			flashToast(`${mode.task.id} ${value ? `→ @${value}` : "unassigned"}`);
		} catch (error) {
			flashToast((error as Error).message);
		}
		setMode({ kind: "browse" });
	};

	// A task can only move to the statuses its own repo has.
	const moveOptionsFor = (task: BoardTask): string[] => [
		...(repoStatuses[task.repo] ?? statuses),
		ARCHIVED_STATUS,
	];

	const sidebarWidth = sidebarVisible ? SIDEBAR_WIDTH : 0;
	const boardAreaWidth = Math.max(30, termCols - sidebarWidth);
	const subbarHeight = 1;
	// Reserve one row of margin below the footer so total rendered height is
	// strictly less than termRows. Ink 5's log-update redraw moves the
	// cursor up by the previous output's line count between frames; when
	// content fills the terminal exactly, that cursor-up sequence clamps
	// or scrolls and Ink falls back to clear-and-reprint — visible as a
	// full-screen blink on every keypress.
	const bodyHeight = Math.max(5, termRows - 4);
	const boardHeight = Math.max(5, bodyHeight - subbarHeight - 1);

	// Normal board column width = boardAreaWidth evenly split across configured statuses.
	// Archive view reuses this width (one column, same size as a regular lane).
	// Other views (all / status / tag) stretch columns to fill the board area evenly.
	const normalColCount = Math.max(1, statuses.length);
	// 24 is a comfortable minimum, but only while the columns still fit:
	// a multi-repo board can have more statuses than the terminal has room
	// for at that width, and overflowing would crush the last column.
	const normalColWidth = Math.max(10, Math.floor(boardAreaWidth / normalColCount));
	const isArchive = filter.kind === "archived";
	const stretchedColCount = Math.max(1, boardStatuses.length);
	const stretchedColWidth = Math.max(10, Math.floor(boardAreaWidth / stretchedColCount));

	// Each column body has (boardHeight - 2) usable rows after title + bottom border.
	const columnBodyLines = Math.max(1, boardHeight - 2);

	const columnLayout = useCallback(
		(status: string, all: BoardTask[]) => {
			const total = all.length;
			const needsScroll = total > columnBodyLines;
			// Reserve 1 row top + 1 row bottom for scroll indicators when needed.
			const visibleCount = needsScroll ? Math.max(1, columnBodyLines - 2) : columnBodyLines;
			const maxOffset = Math.max(0, total - visibleCount);
			const storedOffset = scrollOffsets[status] ?? 0;
			const offset = Math.max(0, Math.min(maxOffset, storedOffset));
			const visible = all.slice(offset, offset + visibleCount);
			return {
				visible,
				offset,
				visibleCount,
				aboveCount: offset,
				belowCount: Math.max(0, total - offset - visibleCount),
				total,
			};
		},
		[columnBodyLines, scrollOffsets],
	);

	const ensureRowVisible = useCallback(
		(status: string, nextRow: number, all: BoardTask[]): void => {
			const total = all.length;
			const needsScroll = total > columnBodyLines;
			const visibleCount = needsScroll ? Math.max(1, columnBodyLines - 2) : columnBodyLines;
			setScrollOffsets((prev) => {
				const cur = prev[status] ?? 0;
				let next = cur;
				if (nextRow < cur) next = nextRow;
				else if (nextRow >= cur + visibleCount) next = nextRow - visibleCount + 1;
				const maxOffset = Math.max(0, total - visibleCount);
				next = Math.max(0, Math.min(maxOffset, next));
				if (next === cur) return prev;
				return { ...prev, [status]: next };
			});
		},
		[columnBodyLines],
	);

	const popupWidth = Math.min(boardAreaWidth - 4, Math.max(40, Math.floor(boardAreaWidth * 0.75)));
	const popupHeight = Math.min(boardHeight - 2, Math.max(10, Math.floor(boardHeight * 0.85)));

	const renderBoard = (): React.JSX.Element => (
		<Box flexDirection="row" height={boardHeight} width={boardAreaWidth}>
			{boardStatuses.map((s, idx) => {
				const all = groups.get(s) ?? [];
				const layout = columnLayout(s, all);
				const isFocusedCol = idx === columnIndex && mode.kind === "browse" && focus === "board";
				const selectedRelativeIndex = isFocusedCol ? rowIndex - layout.offset : -1;
				let w: number;
				if (isArchive) {
					w = normalColWidth;
				} else if (idx === boardStatuses.length - 1) {
					w = boardAreaWidth - stretchedColWidth * (boardStatuses.length - 1);
				} else {
					w = stretchedColWidth;
				}
				return (
					<Column
						key={s}
						status={s}
						statusIndex={statuses.indexOf(s) >= 0 ? statuses.indexOf(s) : idx}
						visibleTasks={layout.visible}
						totalTasks={layout.total}
						aboveCount={layout.aboveCount}
						belowCount={layout.belowCount}
						focused={isFocusedCol}
						selectedRelativeIndex={selectedRelativeIndex}
						grabbedId={grabbedId}
						repoTags={repoTags}
						dimmed={grabbedStatuses !== null && !grabbedStatuses.includes(s)}
						width={w}
						height={boardHeight}
					/>
				);
			})}
		</Box>
	);

	const renderOverlay = (): React.JSX.Element | null => {
		if (mode.kind === "pickRepo") {
			const options = readyRepos.map((r) => labels[r.key] ?? r.name);
			return (
				<SelectPrompt
					label="New task in repo…"
					options={options}
					initialIndex={Math.max(
						0,
						readyRepos.findIndex((r) => r.key === lastCreateRepo),
					)}
					onSubmit={(label) => {
						const repo = readyRepos[options.indexOf(label)];
						setMode(repo ? { kind: "create", repo: repo.key } : { kind: "browse" });
					}}
					onCancel={() => setMode({ kind: "browse" })}
				/>
			);
		}
		if (mode.kind === "create") {
			return (
				<TextPrompt
					label={multi ? `New task title (${labels[mode.repo] ?? mode.repo})` : "New task title"}
					onSubmit={onCreate}
					onCancel={() => setMode({ kind: "browse" })}
				/>
			);
		}
		if (mode.kind === "move") {
			const moveOptions = moveOptionsFor(mode.task);
			return (
				<SelectPrompt
					label={`Move ${mode.task.id} to…`}
					options={moveOptions}
					initialIndex={Math.max(0, moveOptions.indexOf(mode.task.status))}
					onSubmit={onMove}
					onCancel={() => setMode({ kind: "browse" })}
				/>
			);
		}
		if (mode.kind === "assign") {
			return (
				<TextPrompt
					label={`Assign ${mode.task.id} (blank to unassign)`}
					initialValue={mode.task.assignee ?? ""}
					onSubmit={onAssign}
					onCancel={() => setMode({ kind: "browse" })}
				/>
			);
		}
		if (mode.kind === "attach") {
			const attachTask = mode.task;
			return (
				<TextPrompt
					label="Attach file (path, or drag a file onto the terminal)"
					onSubmit={(v) => void attachFile(attachTask, v)}
					onCancel={() => setMode({ kind: "detail", task: attachTask })}
				/>
			);
		}
		if (mode.kind === "error") {
			return (
				<ErrorDialog
					message={mode.message}
					onClose={() => setMode({ kind: "browse" })}
					width={Math.min(76, boardAreaWidth - 4)}
				/>
			);
		}
		if (mode.kind === "search") {
			return (
				<TextPrompt
					label="Search"
					initialValue={searchQuery}
					onSubmit={(v) => {
						setSearchQuery(v);
						setMode({ kind: "browse" });
					}}
					onCancel={() => setMode({ kind: "browse" })}
				/>
			);
		}
		return null;
	};

	const overlay = renderOverlay();
	const showDetail = mode.kind === "detail";
	type Hint = { keys: string; label: string };
	const sidebarHints: Hint[] = [
		{ keys: "Tab", label: "board" },
		{ keys: "↑/↓", label: "select" },
		{ keys: "Enter", label: "apply" },
		{ keys: "Esc", label: "back" },
	];
	const grabHints: Hint[] = [
		{ keys: "←/→", label: "move" },
		{ keys: "Space", label: "drop" },
		{ keys: "Esc", label: "cancel" },
	];
	const browseHints: Hint[] = [
		{ keys: "Tab", label: "sidebar" },
		{ keys: "f", label: sidebarPinned ? "hide filter" : "show filter" },
		{ keys: "←/→", label: "cols" },
		{ keys: "↑/↓", label: "tasks" },
		{ keys: "Space", label: "grab" },
		{ keys: "Enter", label: "open" },
		{ keys: "c", label: "new" },
		{ keys: "m", label: "move" },
		{ keys: "a", label: "assign" },
		{ keys: "e", label: "edit" },
		{ keys: "E", label: "$EDITOR" },
		{ keys: "x", label: "archive" },
		...(agentHook ? [{ keys: "g", label: agentHook.label.toLowerCase() }] : []),
		...(fetchSupported ? [{ keys: "r", label: "fetch" }] : []),
		{ keys: "/", label: "find" },
		{ keys: "q", label: "quit" },
	];
	const footerHints: Hint[] =
		focus === "sidebar" ? sidebarHints : grabbedId ? grabHints : browseHints;
	const footerPrefix =
		focus === "board" && grabbedTask ? `moving ${grabbedTask.id} · ` : null;
	const notReady = repos.filter((r) => !r.ctx);
	const headerNote = multi
		? `${repos.length} repos${
				notReady.length > 0
					? ` · not shown: ${notReady.map((r) => `${r.name} (${r.reason ?? "unavailable"})`).join(", ")}`
					: ""
			}`
		: (readyRepos[0]?.ctx.tasksDir ?? "");

	return (
		<Box flexDirection="column" width={termCols}>
			<Box paddingX={1} width={termCols}>
				<Text bold color={theme.accent}>
					Ordna
				</Text>
				<Text color={theme.textMuted} wrap="truncate-end">{`  ${headerNote}`}</Text>
				<Box flexGrow={1} />
				{toast ? <Text color={theme.accent2}>{toast}</Text> : null}
			</Box>

			<Box width={termCols} height={1} />

			<Box flexDirection="row" width={termCols} height={bodyHeight}>
				{sidebarVisible ? (
					<Box width={sidebarWidth} height={bodyHeight}>
						<Sidebar
							rows={sidebarRows}
							active={filter}
							focusedKey={focus === "sidebar" ? sidebarFocusedKey : null}
							focused={focus === "sidebar"}
							width={sidebarWidth}
							height={bodyHeight}
						/>
					</Box>
				) : null}

				<Box flexDirection="column" width={boardAreaWidth} height={bodyHeight}>
					<Subbar
						filter={filter}
						visible={visibleCount}
						total={totalCount}
						searchQuery={searchQuery}
					/>

					{overlay ? (
						<Box height={boardHeight} width={boardAreaWidth} paddingX={1} paddingY={1}>
							{overlay}
						</Box>
					) : mode.kind === "edit" ? (
						<Box
							height={boardHeight}
							width={boardAreaWidth}
							alignItems="center"
							justifyContent="center"
						>
							<TaskEditor
								task={mode.task}
								ctx={ctxOf(mode.task)}
								onClose={() => {
									if (mode.kind !== "edit") return;
									if (mode.returnTo === "detail") {
										setMode({ kind: "detail", task: mode.task });
									} else {
										setMode({ kind: "browse" });
									}
								}}
								onSaved={(saved) => {
									const updated = tagTask(saved, mode.task.repo);
									setTasks((prev) => mergeTask(prev, updated));
									flashToast(`Saved ${updated.id}`);
									if (mode.kind !== "edit") return;
									if (mode.returnTo === "detail") {
										setMode({ kind: "detail", task: updated });
									} else {
										setMode({ kind: "browse" });
									}
								}}
								width={popupWidth}
								height={popupHeight}
							/>
						</Box>
					) : showDetail && mode.kind === "detail" ? (
						<Box
							height={boardHeight}
							width={boardAreaWidth}
							alignItems="center"
							justifyContent="center"
						>
							<TaskDetail
								task={mode.task}
								repo={repoTags?.[mode.task.repo]}
								initialAttachmentId={mode.focusAttId}
								canAttach={canAttach(ctxOf(mode.task))}
								onClose={() => setMode({ kind: "browse" })}
								onEdit={() => {
									if (mode.kind !== "detail") return;
									setMode({ kind: "edit", task: mode.task, returnTo: "detail" });
								}}
								onEditExternal={() => {
									if (mode.kind !== "detail") return;
									const target = mode.task;
									setMode({ kind: "browse" });
									launchEditor(target);
								}}
								onAttach={() => {
									if (mode.kind !== "detail") return;
									setMode({ kind: "attach", task: mode.task });
								}}
								onOpenAttachment={(att) => {
									if (mode.kind !== "detail") return;
									void openAttachmentFor(mode.task, att);
								}}
								onRemoveAttachment={(att) => {
									if (mode.kind !== "detail") return;
									void removeAttachmentFor(mode.task, att);
								}}
								onViewAttachment={(att) => {
									if (mode.kind !== "detail") return;
									setMode({ kind: "viewfile", task: mode.task, att });
								}}
								width={popupWidth}
								height={popupHeight}
							/>
						</Box>
					) : mode.kind === "viewfile" ? (
						<Box
							height={boardHeight}
							width={boardAreaWidth}
							alignItems="center"
							justifyContent="center"
						>
							<FileViewer
								ctx={ctxOf(mode.task)}
								task={mode.task}
								att={mode.att}
								onClose={() => {
									if (mode.kind !== "viewfile") return;
									// Land back on the attachment we came from, not the top of the list.
									setMode({ kind: "detail", task: mode.task, focusAttId: mode.att.id });
								}}
								onOpenExternal={() => {
									if (mode.kind !== "viewfile") return;
									void openAttachmentFor(mode.task, mode.att);
								}}
								width={popupWidth}
								height={popupHeight}
							/>
						</Box>
					) : !loaded ? (
						<Box height={boardHeight} paddingX={1}>
							<Text color={theme.textMuted}>Loading…</Text>
						</Box>
					) : showingBoardColumns || filter.kind === "archived" ? (
						renderBoard()
					) : (
						renderBoard()
					)}
				</Box>
			</Box>

			<Box paddingX={1} width={termCols} flexShrink={0}>
				<Text wrap="wrap">
					{footerPrefix ? <Text color={theme.textMuted}>{footerPrefix}</Text> : null}
					{footerHints.map((hint, idx) => (
						<Text key={`${hint.keys}-${hint.label}`}>
							{idx > 0 ? <Text color={theme.textFaint}>{"  ·  "}</Text> : null}
							<Text color={theme.textDim} bold>
								{hint.keys}
							</Text>
							<Text color={theme.textMuted}>{` ${hint.label}`}</Text>
						</Text>
					))}
				</Text>
			</Box>
		</Box>
	);
}
