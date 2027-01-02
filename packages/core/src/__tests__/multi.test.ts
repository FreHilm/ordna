import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NeedsModeSelection, ensureStorageConfig } from "../storage/auto-detect.js";
import { mergeStatuses, openContextWithoutTrace, repoKeys } from "../multi.js";
import { listTasks } from "../store.js";

describe("repoKeys", () => {
	it("uses the folder name, made safe, and numbers repeats in order", () => {
		expect(repoKeys(["/w/api", "/w/one/app", "/w/two/app", "/w/My Site!", "/"])).toEqual([
			"api",
			"app",
			"app-2",
			"my-site",
			"repo",
		]);
	});
});

describe("mergeStatuses", () => {
	it("leaves a single list as it is", () => {
		expect(mergeStatuses([["todo", "doing", "done"]])).toEqual(["todo", "doing", "done"]);
	});

	it("slots another repo's statuses in before the next shared one, so done stays last", () => {
		expect(
			mergeStatuses([
				["todo", "doing", "done"],
				["backlog", "in progress", "review", "done"],
			]),
		).toEqual(["todo", "doing", "backlog", "in progress", "review", "done"]);
	});

	it("puts a status with nothing shared after it behind that repo's previous one", () => {
		expect(
			mergeStatuses([
				["todo", "doing", "done"],
				["todo", "blocked"],
				["idea"],
			]),
		).toEqual(["todo", "blocked", "doing", "done", "idea"]);
	});
});

describe("openContextWithoutTrace", () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "ordna-multi-"));
	});
	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("applies the detected storage mode without writing a config", async () => {
		mkdirSync(join(root, "tasks"));
		writeFileSync(
			join(root, "tasks", "T-001.md"),
			"---\nid: T-001\ntitle: Here\nstatus: todo\n---\n",
			"utf8",
		);
		const ctx = await openContextWithoutTrace(root);
		expect(ctx.config.storage).toBe("file");
		expect((await listTasks(ctx)).map((t) => t.id)).toEqual(["T-001"]);
		expect(existsSync(join(root, ".ordna"))).toBe(false);

		// Starting Ordna in the folder afterwards still sets it up as usual.
		await ensureStorageConfig(root);
		expect(existsSync(join(root, ".ordna", "config.yaml"))).toBe(true);
	});

	it("reads an existing config", async () => {
		mkdirSync(join(root, ".ordna"));
		writeFileSync(join(root, ".ordna", "config.yaml"), "statuses: [a, b]\n", "utf8");
		expect((await openContextWithoutTrace(root)).config.statuses).toEqual(["a", "b"]);
	});

	it("throws NeedsModeSelection for a bare git repo, and leaves it bare", async () => {
		spawnSync("git", ["init", "--initial-branch=main", "--quiet"], { cwd: root });
		await expect(openContextWithoutTrace(root)).rejects.toBeInstanceOf(NeedsModeSelection);
		expect(existsSync(join(root, ".ordna"))).toBe(false);
	});

	it("rejects a folder that doesn't exist without creating it", async () => {
		const missing = join(root, "nope");
		await expect(openContextWithoutTrace(missing)).rejects.toThrow("No such folder.");
		expect(existsSync(missing)).toBe(false);
	});
});
