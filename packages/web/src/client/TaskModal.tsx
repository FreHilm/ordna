import { type DragEvent as ReactDragEvent, useEffect, useMemo, useRef, useState } from "react";
import { type AgentHookInfo, type OrdnaConfig, type WireTask, taskUid } from "../shared/types.js";
import { AcceptanceList } from "./AcceptanceList.js";
import { AcceptanceView } from "./AcceptanceView.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { TagInput } from "./TagInput.js";
import {
	ACCEPTANCE_HEADING_RE,
	type AcceptanceItem,
	parseAcceptance,
	serializeAcceptance,
} from "./acceptance.js";
import { api } from "./api.js";
import { Avatar, Icon, tagColor } from "./icons.js";
import { RepoBadge, type RepoBadgeInfo } from "./repos.js";

interface Props {
	task: WireTask;
	config: OrdnaConfig;
	/** Set on a multi-repo board: shown beside the id. */
	repo?: RepoBadgeInfo;
	startInEdit?: boolean;
	canAttach?: boolean;
	onClose: () => void;
	onSaved: (task: WireTask) => void;
	onDelete: (id: string) => void;
	agentHook?: AgentHookInfo | null;
	onAgent?: (id: string) => void;
}

function formatBytes(n: number): string {
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

type Priority = "high" | "medium" | "low";

interface EditableSection {
	heading: string;
	level: number;
	content: string;
}

type Draft = {
	title: string;
	status: string;
	assignee: string;
	priority: Priority | "";
	tags: string[];
	depends_on: string[];
	sections: EditableSection[];
	acceptance: AcceptanceItem[];
	acceptanceSectionIdx: number | null;
};

function isAcceptance(heading: string): boolean {
	return ACCEPTANCE_HEADING_RE.test(heading.trim());
}

function toDraft(task: WireTask): Draft {
	const sections = task.sections.map((s) => ({ ...s }));
	const acceptanceSectionIdx = sections.findIndex((s) => isAcceptance(s.heading));
	const acceptance =
		acceptanceSectionIdx >= 0 ? parseAcceptance(sections[acceptanceSectionIdx]?.content ?? "") : [];

	return {
		title: task.title,
		status: task.status,
		assignee: task.assignee ?? "",
		priority: (task.priority as Priority | null) ?? "",
		tags: [...task.tags],
		depends_on: [...task.depends_on],
		sections,
		acceptance,
		acceptanceSectionIdx: acceptanceSectionIdx >= 0 ? acceptanceSectionIdx : null,
	};
}

function sectionsForSave(draft: Draft): EditableSection[] {
	if (draft.acceptanceSectionIdx === null) return draft.sections;
	return draft.sections.map((s, idx) =>
		idx === draft.acceptanceSectionIdx
			? { ...s, content: serializeAcceptance(draft.acceptance) }
			: s,
	);
}

function arrayEq(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
	return true;
}

function isDirty(task: WireTask, draft: Draft): boolean {
	if (draft.title.trim() !== task.title) return true;
	if (draft.status !== task.status) return true;
	const assignee = draft.assignee.trim() === "" ? null : draft.assignee.trim();
	if (assignee !== (task.assignee ?? null)) return true;
	const priority = draft.priority === "" ? null : draft.priority;
	if (priority !== (task.priority ?? null)) return true;
	if (!arrayEq(draft.tags, task.tags)) return true;
	if (!arrayEq(draft.depends_on, task.depends_on)) return true;
	const next = sectionsForSave(draft);
	if (next.length !== task.sections.length) return true;
	for (let i = 0; i < next.length; i += 1) {
		const a = next[i];
		const b = task.sections[i];
		if (!a || !b) return true;
		if (a.heading !== b.heading || a.level !== b.level || a.content !== b.content) {
			return true;
		}
	}
	return false;
}

export function TaskModal({
	task,
	config,
	repo,
	startInEdit,
	canAttach,
	onClose,
	onSaved,
	onDelete,
	agentHook,
	onAgent,
}: Props): JSX.Element {
	const [editing, setEditing] = useState<boolean>(Boolean(startInEdit));
	const [draft, setDraft] = useState<Draft>(() => toDraft(task));
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pendingExit, setPendingExit] = useState<null | "close" | "exit-edit">(null);
	const [dragging, setDragging] = useState(false);
	const [uploading, setUploading] = useState(false);
	// Counts dragenter/leave so dragging over child elements doesn't flicker
	// the dropzone highlight off.
	const dragDepth = useRef(0);
	const fileInputRef = useRef<HTMLInputElement>(null);
	// Tracks whether this modal session was opened directly into edit mode
	// (e.g. via the card's Edit button). Save / Cancel close the modal in that
	// case; otherwise they fall back to view mode.
	const closeAfterEdit = useRef<boolean>(Boolean(startInEdit));

	const dirty = editing && isDirty(task, draft);

	const requestClose = (): void => {
		if (editing && dirty) setPendingExit("close");
		else onClose();
	};

	const requestExitEdit = (): void => {
		if (!editing) return;
		if (dirty) {
			setPendingExit("exit-edit");
		} else if (closeAfterEdit.current) {
			onClose();
		} else {
			setEditing(false);
		}
	};

	useEffect(() => {
		const onKey = (e: KeyboardEvent): void => {
			if (e.key !== "Escape") return;
			if (pendingExit !== null) return;
			if (editing && dirty) setPendingExit("close");
			else onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [editing, dirty, pendingExit, onClose]);

	useEffect(() => {
		setDraft(toDraft(task));
	}, [task]);

	useEffect(() => {
		if (startInEdit) {
			setEditing(true);
			closeAfterEdit.current = true;
		}
	}, [startInEdit, task.repo, task.id]);

	const viewAcceptance = useMemo<AcceptanceItem[]>(() => {
		const section = task.sections.find((s) => isAcceptance(s.heading));
		return section ? parseAcceptance(section.content) : [];
	}, [task]);

	const onSave = async (): Promise<void> => {
		setSaving(true);
		setError(null);
		try {
			const updated = await api.update(task.repo, task.id, {
				title: draft.title.trim(),
				status: draft.status,
				assignee: draft.assignee.trim() === "" ? null : draft.assignee.trim(),
				priority: draft.priority === "" ? null : draft.priority,
				tags: draft.tags,
				depends_on: draft.depends_on,
				sections: sectionsForSave(draft),
			});
			onSaved(updated);
			if (closeAfterEdit.current) {
				onClose();
			} else {
				setEditing(false);
			}
		} catch (e) {
			setError((e as Error).message);
		} finally {
			setSaving(false);
		}
	};

	const uploadFiles = async (files: File[]): Promise<void> => {
		if (files.length === 0) return;
		setUploading(true);
		setError(null);
		try {
			let latest: WireTask | null = null;
			// Sequential so the attachments list (and id allocation) stays
			// consistent — each upload reads the prior frontmatter.
			for (const file of files) {
				latest = await api.uploadAttachment(task.repo, task.id, file);
			}
			if (latest) onSaved(latest);
		} catch (e) {
			setError((e as Error).message);
		} finally {
			setUploading(false);
		}
	};

	const onDrop = (e: ReactDragEvent): void => {
		e.preventDefault();
		dragDepth.current = 0;
		setDragging(false);
		if (!canAttach) return;
		const files = Array.from(e.dataTransfer.files ?? []);
		void uploadFiles(files);
	};

	const onDragEnter = (e: ReactDragEvent): void => {
		if (!canAttach) return;
		if (!Array.from(e.dataTransfer.types ?? []).includes("Files")) return;
		dragDepth.current += 1;
		setDragging(true);
	};

	const onDragLeave = (): void => {
		if (!canAttach) return;
		dragDepth.current = Math.max(0, dragDepth.current - 1);
		if (dragDepth.current === 0) setDragging(false);
	};

	const removeAttachment = async (attId: string): Promise<void> => {
		setError(null);
		try {
			const updated = await api.deleteAttachment(task.repo, task.id, attId);
			onSaved(updated);
		} catch (e) {
			setError((e as Error).message);
		}
	};

	const quickToggleAc = async (id: string, checked: boolean): Promise<void> => {
		const section = task.sections.find((s) => isAcceptance(s.heading));
		if (!section) return;
		const items = parseAcceptance(section.content).map((i) =>
			i.id === id ? { ...i, checked } : i,
		);
		const nextSections = task.sections.map((s) =>
			isAcceptance(s.heading) ? { ...s, content: serializeAcceptance(items) } : s,
		);
		try {
			const updated = await api.update(task.repo, task.id, { sections: nextSections });
			onSaved(updated);
		} catch (e) {
			setError((e as Error).message);
		}
	};

	const sectionsForDisplay = task.sections.filter(
		(s) => !isAcceptance(s.heading) && s.heading !== "",
	);
	const editableNonAcSections = draft.sections.filter(
		(s, idx) => idx !== draft.acceptanceSectionIdx && s.heading !== "",
	);

	return (
		<div className="scrim" onClick={requestClose}>
			<div
				className={`modal${dragging ? " modal-dragging" : ""}`}
				onClick={(e) => e.stopPropagation()}
				onDrop={onDrop}
				onDragOver={(e) => {
					if (canAttach) e.preventDefault();
				}}
				onDragEnter={onDragEnter}
				onDragLeave={onDragLeave}
			>
				{dragging ? (
					<div className="modal-drop-overlay">
						<Icon.Paperclip />
						<span>Drop to attach</span>
					</div>
				) : null}
				<div className="modal-head">
					{repo ? <RepoBadge repo={repo} /> : null}
					<span className="modal-id">{task.id}</span>
					<span className="modal-sublabel">
						in <strong>{task.status}</strong>
					</span>
					<div className="modal-actions">
						{agentHook?.enabled ? (
							<button
								type="button"
								className="btn btn-agent"
								title={`Send task to ${agentHook.label}`}
								onClick={() => onAgent?.(taskUid(task))}
							>
								{agentHook.label}
							</button>
						) : null}
						<button
							type="button"
							className="btn-icon"
							title={editing ? "Exit edit" : "Edit"}
							onClick={() => {
								if (editing) requestExitEdit();
								else setEditing(true);
							}}
						>
							<Icon.Edit />
						</button>
						<button
							type="button"
							className="btn-icon btn-danger"
							title="Delete"
							onClick={() => onDelete(taskUid(task))}
						>
							<Icon.Trash />
						</button>
						<button type="button" className="btn-icon" title="Close" onClick={requestClose}>
							<Icon.X />
						</button>
					</div>
				</div>

				{editing ? (
					<input
						className="modal-title"
						value={draft.title}
						onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
						autoFocus
					/>
				) : (
					<h1 className="modal-title">{task.title}</h1>
				)}
				<div className="modal-sub">
					Created {task.created_at} · updated {task.updated_at}
				</div>
				{task.renamed_from ? (
					<div className="modal-rename-banner">
						Previously known as <code>{task.renamed_from}</code>
						<span className="modal-rename-hint">
							{" "}
							— another writer landed this id first; Ordna auto-renumbered yours.
						</span>
					</div>
				) : null}

				{error ? (
					<div style={{ padding: "0 24px 12px" }}>
						<div className="form-error">{error}</div>
					</div>
				) : null}

				<div className="modal-grid">
					<div>
						<div className="section">
							<span className="section-label">Tags</span>
							{editing ? (
								<TagInput
									id="tf-tags"
									values={draft.tags}
									onChange={(next) => setDraft((d) => ({ ...d, tags: next }))}
									placeholder="Type and press space, comma, or enter"
								/>
							) : task.tags.length > 0 ? (
								<div className="tags-view">
									{task.tags.map((t) => (
										<span key={t} className={`chip ${tagColor(t)}`}>
											#{t}
										</span>
									))}
								</div>
							) : (
								<div className="section-empty">No tags</div>
							)}
						</div>

						<div className="section">
							{editing ? (
								draft.acceptanceSectionIdx !== null ? (
									<AcceptanceList
										items={draft.acceptance}
										onChange={(next) => setDraft((d) => ({ ...d, acceptance: next }))}
									/>
								) : (
									<div className="section-empty">No Acceptance Criteria section in this task.</div>
								)
							) : (
								<AcceptanceView items={viewAcceptance} onToggle={quickToggleAc} />
							)}
						</div>

						{editing
							? editableNonAcSections.map((section) => {
									const idx = draft.sections.findIndex(
										(s) => s.heading === section.heading && s.level === section.level,
									);
									return (
										<div key={`${section.heading}-${idx}`} className="section">
											<span className="section-label">{section.heading}</span>
											<textarea
												className="textarea"
												value={section.content}
												onChange={(e) => {
													const next = e.target.value;
													setDraft((d) => ({
														...d,
														sections: d.sections.map((s, i) =>
															i === idx ? { ...s, content: next } : s,
														),
													}));
												}}
											/>
										</div>
									);
								})
							: sectionsForDisplay.map((section, idx) => (
									<div key={`${section.heading}-${idx}`} className="section">
										<span className="section-label">{section.heading}</span>
										{section.content ? (
											<p className="section-body">{section.content}</p>
										) : (
											<div className="section-empty">—</div>
										)}
									</div>
								))}

						{canAttach ? (
							<div className="section">
								<span className="section-label">Attachments</span>
								{task.attachments.length > 0 ? (
									<div className="attachments">
										{task.attachments.map((att) => {
											const url = api.attachmentUrl(task.repo, task.id, att.id);
											const isImage = (att.type ?? "").startsWith("image/");
											return (
												<div key={att.id} className="attachment">
													<a
														className="attachment-preview"
														href={url}
														target="_blank"
														rel="noreferrer"
														title={`Open ${att.name}`}
													>
														{isImage ? <img src={url} alt={att.name} /> : <Icon.File />}
													</a>
													<div className="attachment-meta">
														<span className="attachment-name" title={att.name}>
															{att.name}
														</span>
														<span className="attachment-size">{formatBytes(att.size)}</span>
													</div>
													<a className="btn-icon" href={url} download={att.name} title="Download">
														<Icon.Download />
													</a>
													<button
														type="button"
														className="btn-icon btn-danger"
														title="Remove attachment"
														onClick={() => void removeAttachment(att.id)}
													>
														<Icon.X />
													</button>
												</div>
											);
										})}
									</div>
								) : null}
								<button
									type="button"
									className={`dropzone${dragging ? " active" : ""}`}
									onClick={() => fileInputRef.current?.click()}
									disabled={uploading}
								>
									<Icon.Paperclip />
									<span>{uploading ? "Uploading…" : "Drop files here or click to attach"}</span>
								</button>
								<input
									ref={fileInputRef}
									type="file"
									multiple
									hidden
									onChange={(e) => {
										const files = Array.from(e.target.files ?? []);
										e.target.value = "";
										void uploadFiles(files);
									}}
								/>
							</div>
						) : null}
					</div>

					<div className="side-panel">
						<div>
							<span className="side-field-label">Status</span>
							{editing ? (
								<div className="select-wrap">
									<select
										className="select"
										value={draft.status}
										onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
									>
										{config.statuses.map((s) => (
											<option key={s} value={s}>
												{s}
											</option>
										))}
										<option value="archived">archived</option>
									</select>
								</div>
							) : (
								<div className="pill-value">{task.status}</div>
							)}
						</div>
						<div>
							<span className="side-field-label">Priority</span>
							{editing ? (
								<div className="select-wrap">
									<select
										className="select"
										value={draft.priority}
										onChange={(e) =>
											setDraft((d) => ({
												...d,
												priority: e.target.value as Priority | "",
											}))
										}
									>
										<option value="">—</option>
										<option value="high">High</option>
										<option value="medium">Medium</option>
										<option value="low">Low</option>
									</select>
								</div>
							) : task.priority ? (
								<div className="pill-value">
									<span
										className="prio-dot"
										style={{
											width: 8,
											height: 8,
											borderRadius: "50%",
											background:
												task.priority === "high"
													? "var(--prio-high)"
													: task.priority === "medium"
														? "var(--prio-med)"
														: "var(--prio-low)",
										}}
									/>
									{task.priority}
								</div>
							) : (
								<div className="pill-value" style={{ color: "var(--text-4)" }}>
									—
								</div>
							)}
						</div>
						<div>
							<span className="side-field-label">Assignee</span>
							{editing ? (
								<input
									className="input"
									value={draft.assignee}
									onChange={(e) => setDraft((d) => ({ ...d, assignee: e.target.value }))}
									placeholder="unassigned"
								/>
							) : (
								<div className="pill-value">
									<Avatar name={task.assignee} size={18} />
									<span>
										{task.assignee ? (
											`@${task.assignee}`
										) : (
											<span style={{ color: "var(--text-4)" }}>unassigned</span>
										)}
									</span>
								</div>
							)}
						</div>
						<div>
							<span className="side-field-label">Depends on</span>
							{editing ? (
								<TagInput
									id="tf-depends-on"
									values={draft.depends_on}
									onChange={(next) => setDraft((d) => ({ ...d, depends_on: next }))}
									placeholder="e.g. T-001"
									chipClassName="chip dep"
								/>
							) : task.depends_on.length === 0 ? (
								<div style={{ color: "var(--text-4)", fontSize: 12 }}>—</div>
							) : (
								task.depends_on.map((d) => (
									<div key={d} className="dep-pill" title={d}>
										<span className="dot" style={{ background: "var(--accent)" }} />
										<span className="dep-id">{d}</span>
									</div>
								))
							)}
						</div>
					</div>
				</div>

				{editing ? (
					<div
						style={{
							display: "flex",
							justifyContent: "flex-end",
							gap: 8,
							padding: "0 24px 20px",
						}}
					>
						<button
							type="button"
							className="btn"
							onClick={() => {
								setDraft(toDraft(task));
								setError(null);
								if (closeAfterEdit.current) {
									onClose();
								} else {
									setEditing(false);
								}
							}}
						>
							Cancel
						</button>
						<button
							type="button"
							className="btn btn-primary"
							onClick={() => void onSave()}
							disabled={saving}
						>
							{saving ? "Saving…" : "Save"}
						</button>
					</div>
				) : null}
			</div>
			{pendingExit !== null ? (
				<ConfirmDialog
					title="Unsaved changes"
					message="You have unsaved changes to this task. Save them, discard them, or keep editing?"
					confirmLabel="Save"
					secondaryLabel="Don't save"
					cancelLabel="Cancel"
					onCancel={() => setPendingExit(null)}
					onSecondary={() => {
						const intent = pendingExit;
						setPendingExit(null);
						setDraft(toDraft(task));
						setError(null);
						if (intent === "close") {
							onClose();
						} else if (closeAfterEdit.current) {
							onClose();
						} else {
							setEditing(false);
						}
					}}
					onConfirm={() => {
						const intent = pendingExit;
						setPendingExit(null);
						if (intent === "close") closeAfterEdit.current = true;
						void onSave();
					}}
				/>
			) : null}
		</div>
	);
}
