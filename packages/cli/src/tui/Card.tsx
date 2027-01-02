import { extractAcceptanceCriteria, type Task } from "@frehilm/ordna-core";
import { Box, Text } from "ink";
import React, { useMemo } from "react";
import type { RepoTag } from "./repos.js";
import { tagColor, theme } from "./theme.js";

// The repo tag is cut to this many cells: columns are narrow.
const REPO_TAG_CELLS = 8;

interface Props {
	task: Task;
	/** Set on a multi-repo board: names the task's repo before its id. */
	repo?: RepoTag | undefined;
	focused: boolean;
	selected: boolean;
	grabbed?: boolean;
	width?: number;
}

const PROGRESS_BAR_CELLS = 5;

function renderProgress(done: number, total: number): string {
	if (total === 0) return "";
	const filled = Math.max(0, Math.min(PROGRESS_BAR_CELLS, Math.round((done / total) * PROGRESS_BAR_CELLS)));
	return "█".repeat(filled) + "░".repeat(PROGRESS_BAR_CELLS - filled);
}

function CardImpl({ task, repo, focused, selected, grabbed, width }: Props): React.JSX.Element {
	const isActive = selected && focused;
	const marker = grabbed ? "⇄" : isActive ? "›" : " ";

	const acStats = useMemo(() => {
		const items = extractAcceptanceCriteria(task.sections);
		if (items.length === 0) return null;
		const done = items.filter((i) => i.checked).length;
		return { done, total: items.length };
	}, [task]);

	const idColor = grabbed ? theme.grabMarker : isActive ? theme.accent : theme.textDim;
	const titleColor = grabbed || isActive ? theme.text : theme.textDim;
	const priorityColor = task.priority ? theme.priority[task.priority] : undefined;

	return (
		<Box width={width}>
			<Text wrap="truncate-end">
				<Text color={grabbed ? theme.grabMarker : theme.selectionMarker}>{marker} </Text>
				{repo ? <Text color={repo.color}>{`${repo.name.slice(0, REPO_TAG_CELLS)} `}</Text> : null}
				<Text color={idColor} bold={isActive || grabbed}>
					{task.id}
				</Text>
				{/* Priority slot is always 1 char wide so titles align across rows
				    whether or not the task has a priority. */}
				{task.priority ? (
					<Text color={priorityColor} bold>
						!
					</Text>
				) : (
					<Text> </Text>
				)}
				<Text color={theme.textFaint}>{"  "}</Text>
				<Text color={titleColor}>{task.title}</Text>
				{task.tags.length > 0 ? (
					<Text>
						{"  "}
						{task.tags.slice(0, 3).map((t, i) => (
							<Text key={t}>
								{i > 0 ? <Text> </Text> : null}
								<Text color={tagColor(t)}>#{t}</Text>
							</Text>
						))}
					</Text>
				) : null}
				{task.assignee ? (
					<Text color={theme.textMuted}>{`  @${task.assignee}`}</Text>
				) : null}
				{acStats ? (
					<Text>
						<Text color={theme.textFaint}>{"  "}</Text>
						<Text color={theme.accent}>
							{renderProgress(acStats.done, acStats.total)}
						</Text>
						<Text color={theme.textMuted}>
							{` ${acStats.done}/${acStats.total}`}
						</Text>
					</Text>
				) : null}
				{task.depends_on.length > 0 ? (
					<Text color={theme.textMuted}>{`  ↪${task.depends_on.length}`}</Text>
				) : null}
			</Text>
		</Box>
	);
}

// Listing tasks rebuilds Task objects from disk each time, so even an
// unrelated keystroke (move cursor) would re-render every card under default
// shallow equality. `rawContent` is the parser's full-file fingerprint —
// if it's the same and the id is the same, the rendered output cannot have
// changed.
export const Card = React.memo(CardImpl, (prev, next) => {
	if (
		prev.focused !== next.focused ||
		prev.selected !== next.selected ||
		prev.grabbed !== next.grabbed ||
		prev.width !== next.width ||
		prev.repo !== next.repo
	) {
		return false;
	}
	const a = prev.task;
	const b = next.task;
	return a === b || (a.id === b.id && a.rawContent === b.rawContent);
});
