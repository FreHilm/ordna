import { basename, resolve } from "node:path";
import {
	createContext,
	ensureStorageConfig,
	NeedsModeSelection,
	openContextWithoutTrace,
	repoKeys,
	writeStorageConfig,
} from "@frehilm/ordna-core";
import { render } from "ink";
import React from "react";
import type { AgentHookConfig } from "../agent.js";
import { App } from "./App.js";
import type { BoardRepo } from "./repos.js";
import { SetupModal } from "./SetupModal.js";

const ENTER_ALT_SCREEN = "\x1b[?1049h\x1b[H";
const EXIT_ALT_SCREEN = "\x1b[?1049l";

export interface RunBoardOptions {
	/**
	 * Folders to build one board from. Each is its own Ordna project (own
	 * config, storage and task ids); their tasks are shown together.
	 * Relative paths resolve against the current folder. One path opens
	 * that folder as a regular board. Omit it for the current folder.
	 */
	paths?: string[];
	/**
	 * Programmatic agent hook config. Overrides ORDNA_AGENT_HOOK_* env vars.
	 * Pass `null` to disable the hook explicitly even if env vars are set.
	 */
	agentHook?: AgentHookConfig | null;
}

export async function runBoard(options: RunBoardOptions = {}): Promise<void> {
	const useAltScreen = process.stdout.isTTY;
	if (useAltScreen) process.stdout.write(ENTER_ALT_SCREEN);

	const cleanup = (): void => {
		if (useAltScreen) process.stdout.write(EXIT_ALT_SCREEN);
	};

	try {
		const paths = [
			...new Set((options.paths?.length ? options.paths : ["."]).map((p) => resolve(p))),
		];
		const keys = repoKeys(paths);
		const repos: BoardRepo[] = [];

		if (paths.length === 1) {
			const cwd = paths[0] as string;
			// Ensure a config exists (auto-detect + optionally write) before
			// mounting the main App. If detection lands on `ask`, this
			// throws NeedsModeSelection — we render the setup modal first,
			// write the chosen config, then continue to the board.
			try {
				await ensureStorageConfig(cwd);
			} catch (err) {
				if (!(err instanceof NeedsModeSelection)) throw err;
				const picked = await showSetupModal(err.reason);
				if (picked === null) {
					// User cancelled — exit cleanly without rendering the board.
					return;
				}
				writeStorageConfig(cwd, picked);
			}
			repos.push({
				key: keys[0] as string,
				name: basename(cwd) || cwd,
				path: cwd,
				ctx: createContext(cwd),
				reason: null,
			});
		} else {
			// A board over several folders is only a view: it writes nothing
			// into them (no config, no setup prompt), and a folder that can't
			// be opened is left out instead of stopping the board.
			for (const [i, path] of paths.entries()) {
				const repo: BoardRepo = {
					key: keys[i] as string,
					name: basename(path) || path,
					path,
					ctx: null,
					reason: null,
				};
				try {
					repo.ctx = await openContextWithoutTrace(path);
				} catch (err) {
					repo.reason =
						err instanceof NeedsModeSelection
							? "needs setup: run ordna there"
							: (err as Error).message.replace(/\.$/, "").toLowerCase();
				}
				repos.push(repo);
			}
		}

		const { waitUntilExit } = render(
			<App agentHook={options.agentHook} repos={repos} />,
			{ exitOnCtrlC: true },
		);
		await waitUntilExit();
	} finally {
		cleanup();
	}
}

/**
 * Render the SetupModal in its own short-lived Ink instance, await
 * the user's choice, return the picked mode (or `null` on Esc).
 */
function showSetupModal(
	reason: string,
): Promise<"file" | "hybrid" | "namespace" | null> {
	return new Promise((resolve) => {
		let resolved = false;
		const settle = (value: "file" | "hybrid" | "namespace" | null): void => {
			if (resolved) return;
			resolved = true;
			instance.unmount();
			resolve(value);
		};
		const instance = render(
			<SetupModal
				reason={reason}
				onPick={(mode) => settle(mode)}
				onCancel={() => settle(null)}
			/>,
			{ exitOnCtrlC: true },
		);
		instance.waitUntilExit().then(() => settle(null));
	});
}
