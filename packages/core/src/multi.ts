import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { type StoreContext, createContext } from "./store.js";
import {
	NeedsModeSelection,
	detectStorageMode,
	readEnvStorageMode,
} from "./storage/auto-detect.js";

/**
 * Helpers for a board built from several project folders at once (the
 * web board's `paths` and the TUI's `ordna board <paths...>`). Each
 * folder stays its own Ordna project — own config, storage, watcher and
 * task ids — so these only deal with telling the folders apart and
 * opening them without disturbing them.
 */

/**
 * A short unique key per folder, from its basename, safe in a URL. Two
 * folders with the same basename get `name`, `name-2`, … in the order
 * given, so a key is stable for as long as the path list is.
 */
export function repoKeys(paths: string[]): string[] {
	const used = new Set<string>();
	return paths.map((path) => {
		const slug =
			basename(path)
				.toLowerCase()
				.replace(/[^a-z0-9_-]+/g, "-")
				.replace(/^-+|-+$/g, "") || "repo";
		let key = slug;
		for (let n = 2; used.has(key); n++) key = `${slug}-${n}`;
		used.add(key);
		return key;
	});
}

/**
 * Open a folder for a multi-folder board without writing anything into
 * it. `ensureStorageConfig` saves the detected storage mode to
 * `.ordna/config.yaml`; that is right when Ordna is started in the
 * folder, but a shared board is only a view over folders that belong to
 * their own Ordna instances and must leave them as it found them. So
 * the detected mode is applied in memory only. Starting Ordna in the
 * folder later detects (and saves) the same mode by itself.
 *
 * Throws `NeedsModeSelection` when there is no defensible mode, and a
 * plain error when the folder does not exist.
 */
export async function openContextWithoutTrace(path: string): Promise<StoreContext> {
	if (!(existsSync(path) && statSync(path).isDirectory())) {
		throw new Error("No such folder.");
	}
	if (existsSync(join(path, ".ordna", "config.yaml")) || readEnvStorageMode()) {
		return createContext(path);
	}
	const detected = await detectStorageMode(path);
	if (detected.mode === "ask") throw new NeedsModeSelection(path, detected.reason);
	if (detected.mode === "default-file") return createContext(path);
	return createContext(path, { storage: detected.mode });
}

/**
 * The board's columns when folders have different status lists: every
 * status any of them has, once. The first list's order is kept; a
 * status only a later list has is slotted in just before the next
 * status that list shares with the board (so a shared final "done"
 * stays last), or after that list's previous status when nothing shared
 * follows.
 */
export function mergeStatuses(lists: string[][]): string[] {
	const merged: string[] = [];
	for (const list of lists) {
		list.forEach((status, i) => {
			if (merged.includes(status)) return;
			const next = list.slice(i + 1).find((s) => merged.includes(s));
			if (next !== undefined) {
				merged.splice(merged.indexOf(next), 0, status);
				return;
			}
			const prev = i > 0 ? merged.indexOf(list[i - 1] as string) : -1;
			if (prev >= 0) merged.splice(prev + 1, 0, status);
			else merged.push(status);
		});
	}
	return merged;
}
