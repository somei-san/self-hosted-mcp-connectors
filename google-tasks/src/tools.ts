/**
 * Google ToDo（Google Tasks）のツール。
 *   読み取り：list_tasklists、list_tasks
 *   書き込み：add_task、update_task、complete_task（未完了に戻すのも可）
 * 削除のツールは置かない。ALLOWED_TASKLIST_IDS を入れると、そのリストだけを読み書きできる。
 *
 * 既存のタスクを変える update_task と complete_task は、実行の前にクライアント（claude.ai）に確認フォームを
 * 出してもらい、人が「実行する」側を選んだときだけ書き込む（EDIT_CONFIRMATION=off で確認なし）。
 * add_task は新しいタスクを足すだけなので確認しない。
 */
import type { Props } from "@mcp-connectors/auth";
import { type ConfirmContext, confirmWithUser } from "@mcp-connectors/auth/confirm";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { dueMaxInclusive, isTaskListAllowed, normalizeDue, parseIdList, summarizeTask } from "./rules";
import {
	getTask,
	insertTask,
	listTaskLists,
	listTasks,
	patchTask,
	type TaskPatch,
	TasksApiError,
} from "./tasks-api";

/** ツールが使う設定（Env のうち必要なものだけ） */
export type ToolConfig = {
	ALLOWED_TASKLIST_IDS?: string;
	/**
	 * 既存のタスクを変える前（update_task・complete_task）に人の確認を取るか。
	 * "require"（既定）：確認フォームで同意されたときだけ書き込む。確認フォームを出せないクライアントからは書き込まない
	 * "off"：確認なしで書き込む
	 */
	EDIT_CONFIRMATION?: string;
};

const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
const EDIT = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true } as const;

type Summary = ReturnType<typeof summarizeTask>;
const describeTask = (t: Summary) =>
	[`タイトル：${t.title || "（なし）"}`, `メモ：${t.notes ?? "（なし）"}`, `期限：${t.due ?? "（なし）"}`].join("\n");

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (v: unknown) => text(JSON.stringify(v, null, 2));

async function run<T>(fn: () => Promise<T>) {
	try {
		return await fn();
	} catch (e) {
		const msg =
			e instanceof TasksApiError && e.status === 401
				? "Google のトークンが無効です。コネクタを接続し直してください。"
				: e instanceof Error
					? e.message
					: String(e);
		return { ...text(msg), isError: true };
	}
}

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const tasklistIdSchema = z.string().describe("Task list id from list_tasklists");

export function registerTasksTools(server: McpServer, props: Props, config: ToolConfig) {
	const token = () => props.upstream.accessToken;
	const allowed = parseIdList(config.ALLOWED_TASKLIST_IDS);
	const assertAllowed = (tasklistId: string) => {
		if (!isTaskListAllowed(allowed, tasklistId)) {
			throw new Error("このリストは使えるように設定されていません（ALLOWED_TASKLIST_IDS）。");
		}
	};
	const requireConfirmation = config.EDIT_CONFIRMATION?.trim() !== "off";

	/**
	 * 既存のタスクを変える前に人の確認を取る。null なら書き込んでよい。
	 * それ以外はツールがそのまま返す結果（確認フォームの依頼、断られた、確認できない）
	 */
	const confirmEdit = (ctx: ConfirmContext | undefined, message: string, approve: string) => {
		if (!requireConfirmation) return null;
		const confirm = confirmWithUser(ctx, message, { question: "この内容で Google ToDo を変更しますか", approve });
		if (confirm.kind === "approved") return null;
		if (confirm.kind === "ask") return confirm.result;
		if (confirm.kind === "rejected") return text(`変更しませんでした。${confirm.reason}`);
		return {
			...text(
				"このクライアントは変更前の確認フォームを出せないため、変更しませんでした。" +
					"（Worker の変数 EDIT_CONFIRMATION を off にすると、確認なしで変更できます）",
			),
			isError: true,
		};
	};

	server.registerTool(
		"list_tasklists",
		{
			annotations: READ_ONLY,
			description: "List the user's Google Tasks task lists (id, title, last updated).",
			inputSchema: z.object({}),
		},
		async () =>
			run(async () => {
				const lists = await listTaskLists(token());
				return json(
					lists
						.filter((l) => isTaskListAllowed(allowed, l.id))
						.map((l) => ({ id: l.id, title: l.title, updated: l.updated })),
				);
			}),
	);

	server.registerTool(
		"list_tasks",
		{
			annotations: READ_ONLY,
			description:
				"List tasks in one Google Tasks list. By default only open (not completed) tasks are returned. " +
				"Optionally filter by due date range (inclusive, YYYY-MM-DD). Subtasks have a 'parent' id.",
			inputSchema: z.object({
				tasklistId: tasklistIdSchema,
				includeCompleted: z.boolean().default(false).describe("Also return completed tasks"),
				dueFrom: dateSchema.optional().describe("Only tasks due on or after this date"),
				dueTo: dateSchema.optional().describe("Only tasks due on or before this date"),
			}),
		},
		async ({ tasklistId, includeCompleted, dueFrom, dueTo }) =>
			run(async () => {
				assertAllowed(tasklistId);
				const tasks = await listTasks(token(), tasklistId, {
					showCompleted: includeCompleted,
					dueMin: dueFrom ? normalizeDue(dueFrom) : undefined,
					dueMax: dueTo ? dueMaxInclusive(dueTo) : undefined,
				});
				return json(tasks.map(summarizeTask));
			}),
	);

	server.registerTool(
		"add_task",
		{
			annotations: WRITE,
			description:
				"Add a task to a Google Tasks list. due is a date only (YYYY-MM-DD); Google Tasks ignores times. " +
				"Pass parentTaskId to add it as a subtask.",
			inputSchema: z.object({
				tasklistId: tasklistIdSchema,
				title: z.string().min(1).max(1024),
				notes: z.string().max(8192).optional(),
				due: dateSchema.optional(),
				parentTaskId: z.string().optional().describe("Make this a subtask of that task"),
			}),
		},
		async ({ tasklistId, title, notes, due, parentTaskId }) =>
			run(async () => {
				assertAllowed(tasklistId);
				const created = await insertTask(
					token(),
					tasklistId,
					{ title, ...(notes ? { notes } : {}), ...(due ? { due: normalizeDue(due) } : {}) },
					parentTaskId,
				);
				return json({ added: summarizeTask(created) });
			}),
	);

	server.registerTool(
		"update_task",
		{
			annotations: EDIT,
			description:
				"Change a task's title, notes or due date. Only the fields you pass are changed. " +
				"Pass an empty string for notes or due to clear them. Use complete_task to mark done or reopen. " +
				"The server asks the user to confirm in a form; nothing is changed unless they approve.",
			inputSchema: z.object({
				tasklistId: tasklistIdSchema,
				taskId: z.string(),
				title: z.string().min(1).max(1024).optional(),
				notes: z.string().max(8192).optional(),
				due: z.union([dateSchema, z.literal("")]).optional(),
			}),
		},
		async ({ tasklistId, taskId, title, notes, due }, ctx) =>
			run(async () => {
				assertAllowed(tasklistId);
				const patch: TaskPatch = {};
				if (title !== undefined) patch.title = title;
				if (notes !== undefined) patch.notes = notes === "" ? null : notes;
				if (due !== undefined) patch.due = due === "" ? null : normalizeDue(due);
				if (Object.keys(patch).length === 0) throw new Error("変える項目（title・notes・due）を1つ以上指定してください。");
				const before = summarizeTask(await getTask(token(), tasklistId, taskId));
				const planned: Summary = {
					...before,
					...(title !== undefined ? { title } : {}),
					...(notes !== undefined ? { notes: notes === "" ? undefined : notes } : {}),
					...(due !== undefined ? { due: due === "" ? undefined : due } : {}),
				};
				const stop = confirmEdit(
					ctx as ConfirmContext,
					`Google ToDo のタスクを次のように変更します。\n\n【変更前】\n${describeTask(before)}\n\n【変更後】\n${describeTask(planned)}`,
					"変更する",
				);
				if (stop) return stop;
				const after = summarizeTask(await patchTask(token(), tasklistId, taskId, patch));
				return json({ before, after });
			}),
	);

	server.registerTool(
		"complete_task",
		{
			annotations: EDIT,
			description:
				"Mark a task as completed, or reopen it with completed=false. " +
				"The server asks the user to confirm in a form; nothing is changed unless they approve.",
			inputSchema: z.object({
				tasklistId: tasklistIdSchema,
				taskId: z.string(),
				completed: z.boolean().default(true),
			}),
		},
		async ({ tasklistId, taskId, completed }, ctx) =>
			run(async () => {
				assertAllowed(tasklistId);
				const current = summarizeTask(await getTask(token(), tasklistId, taskId));
				const stop = confirmEdit(
					ctx as ConfirmContext,
					`Google ToDo のタスク「${current.title || "（タイトルなし）"}」を${completed ? "完了にします" : "未完了に戻します"}。`,
					completed ? "完了にする" : "未完了に戻す",
				);
				if (stop) return stop;
				const patch: TaskPatch = completed
					? { status: "completed" }
					: { status: "needsAction", completed: null };
				const task = await patchTask(token(), tasklistId, taskId, patch);
				return json({ updated: summarizeTask(task) });
			}),
	);
}
