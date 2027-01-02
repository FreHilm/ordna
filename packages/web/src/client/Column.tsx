import { useDroppable } from "@dnd-kit/core";
import { type AgentHookInfo, type WireTask, taskUid } from "../shared/types.js";
import { Card } from "./Card.js";
import type { RepoBadgeInfo } from "./repos.js";

export const COLUMN_COLORS = ["slate", "blue", "amber", "violet", "emerald"] as const;

const STATUS_COLOR_MAP: Record<string, string> = {
	todo: "slate",
	backlog: "slate",
	"in progress": "amber",
	doing: "amber",
	review: "violet",
	done: "emerald",
	blocked: "blue",
};

export function colorForStatus(status: string, fallbackIndex: number): string {
	const key = status.toLowerCase();
	return STATUS_COLOR_MAP[key] ?? (COLUMN_COLORS[fallbackIndex % COLUMN_COLORS.length] as string);
}

interface Props {
	status: string;
	color: string;
	tasks: WireTask[];
	/** Set on a multi-repo board: badge info per repo key. */
	repoBadges?: Record<string, RepoBadgeInfo> | null;
	/**
	 * True while a card is being dragged whose repo doesn't have this
	 * status: the column dims and refuses the drop.
	 */
	dropDisabled?: boolean;
	compact?: boolean;
	onSelect?: (id: string) => void;
	onEdit?: (id: string) => void;
	onDelete?: (id: string) => void;
	agentHook?: AgentHookInfo | null;
	onAgent?: (id: string) => void;
}

export function Column({
	status,
	color,
	tasks,
	repoBadges,
	dropDisabled,
	compact,
	onSelect,
	onEdit,
	onDelete,
	agentHook,
	onAgent,
}: Props): JSX.Element {
	const { setNodeRef, isOver } = useDroppable({
		id: `column:${status}`,
		disabled: Boolean(dropDisabled),
	});

	return (
		<div className={`col${dropDisabled ? " drop-disabled" : ""}`}>
			<div className="col-head">
				<span className={`col-dot ${color}`} />
				<span className="col-title">{status}</span>
				<span className="col-count">{tasks.length}</span>
			</div>
			<div ref={setNodeRef} className={`col-body ${isOver ? "drop-active" : ""}`}>
				{tasks.length === 0 ? <div className="col-empty">Drop tasks here</div> : null}
				{tasks.map((task) => (
					<Card
						key={taskUid(task)}
						task={task}
						repo={repoBadges?.[task.repo]}
						compact={compact}
						onSelect={onSelect}
						onEdit={onEdit}
						onDelete={onDelete}
						agentHook={agentHook}
						onAgent={onAgent}
					/>
				))}
			</div>
		</div>
	);
}
