import type { FetchResponse, RepoInfo, WireTask } from "../shared/types.js";

async function json<T>(res: Response): Promise<T> {
	if (!res.ok) {
		const text = await res.text();
		let message = text;
		try {
			const parsed = JSON.parse(text) as { error?: string; message?: string };
			message = parsed.error ?? parsed.message ?? text;
		} catch {
			// not JSON — use raw text
		}
		throw new Error(message || `${res.status} ${res.statusText}`);
	}
	return (await res.json()) as T;
}

/** Every task route is scoped to the repo the task lives in. */
const base = (repo: string): string => `/api/repos/${encodeURIComponent(repo)}`;
const taskUrl = (repo: string, id: string): string =>
	`${base(repo)}/tasks/${encodeURIComponent(id)}`;

export const api = {
	repos: (): Promise<RepoInfo[]> => fetch("/api/repos").then((r) => json<RepoInfo[]>(r)),
	list: (repo: string): Promise<WireTask[]> =>
		fetch(`${base(repo)}/tasks`).then((r) => json<WireTask[]>(r)),
	/**
	 * The repo list plus the tasks of every ready repo. A repo whose
	 * tasks fail to load contributes none rather than failing the board.
	 */
	board: async (): Promise<{ repos: RepoInfo[]; tasks: WireTask[] }> => {
		const repos = await api.repos();
		const lists = await Promise.all(
			repos.filter((r) => r.ready).map((r) => api.list(r.key).catch(() => [] as WireTask[])),
		);
		return { repos, tasks: lists.flat() };
	},
	create: (repo: string, input: { title: string }): Promise<WireTask> =>
		fetch(`${base(repo)}/tasks`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(input),
		}).then((r) => json<WireTask>(r)),
	move: (repo: string, id: string, status: string): Promise<WireTask> =>
		fetch(`${taskUrl(repo, id)}/move`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ status }),
		}).then((r) => json<WireTask>(r)),
	update: (repo: string, id: string, patch: Partial<WireTask>): Promise<WireTask> =>
		fetch(taskUrl(repo, id), {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(patch),
		}).then((r) => json<WireTask>(r)),
	remove: (repo: string, id: string): Promise<void> =>
		fetch(taskUrl(repo, id), { method: "DELETE" }).then((r) => {
			if (!r.ok) throw new Error(r.statusText);
		}),
	agent: (repo: string, id: string): Promise<{ ok: true }> =>
		fetch(`${taskUrl(repo, id)}/agent`, { method: "POST" }).then((r) => json<{ ok: true }>(r)),
	fetchRemote: (repo: string): Promise<FetchResponse> =>
		fetch(`${base(repo)}/fetch`, { method: "POST" }).then((r) => json<FetchResponse>(r)),
	uploadAttachment: (repo: string, id: string, file: File): Promise<WireTask> => {
		const form = new FormData();
		form.append("file", file);
		return fetch(`${taskUrl(repo, id)}/attachments`, {
			method: "POST",
			body: form,
		}).then((r) => json<WireTask>(r));
	},
	deleteAttachment: (repo: string, id: string, attId: string): Promise<WireTask> =>
		fetch(`${taskUrl(repo, id)}/attachments/${encodeURIComponent(attId)}`, {
			method: "DELETE",
		}).then((r) => json<WireTask>(r)),
	attachmentUrl: (repo: string, id: string, attId: string): string =>
		`${taskUrl(repo, id)}/attachments/${encodeURIComponent(attId)}`,
};
