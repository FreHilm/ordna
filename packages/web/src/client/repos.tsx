import type { CSSProperties } from "react";
import type { RepoInfo } from "../shared/types.js";

/** What a card needs to show which repo it belongs to. */
export interface RepoBadgeInfo {
	name: string;
	hue: number;
}

// Spread around the wheel so neighbouring repos don't look alike.
const REPO_HUES = [212, 28, 268, 152, 338, 186, 52, 300];

export function repoHue(index: number): number {
	return REPO_HUES[index % REPO_HUES.length] as number;
}

/** Badge info per repo key, coloured by the repo's position in the list. */
export function repoBadges(repos: RepoInfo[]): Record<string, RepoBadgeInfo> {
	const out: Record<string, RepoBadgeInfo> = {};
	repos.forEach((r, i) => {
		out[r.key] = { name: r.name, hue: repoHue(i) };
	});
	return out;
}

export function repoHueStyle(hue: number): CSSProperties {
	return { "--repo-hue": hue } as CSSProperties;
}

export function RepoBadge({ repo }: { repo: RepoBadgeInfo }): JSX.Element {
	return (
		<span className="repo-badge" style={repoHueStyle(repo.hue)} title={`Repo: ${repo.name}`}>
			{repo.name}
		</span>
	);
}

/**
 * A copy of core's `mergeStatuses` (core's entry point pulls in Node
 * modules, so the browser bundle can't import it); keep the two in step.
 *
 * The board's columns when repos have different status lists: every
 * status any repo has, once. The first repo's order is kept; a status
 * only a later repo has is slotted in just before the next status that
 * repo shares with the board (so a shared final "done" stays last), or
 * after that repo's previous status when nothing shared follows.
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
