/**
 * Google ToDo（Google Tasks）のツール。
 *   読み取り：list_tasklists、list_tasks
 *   書き込み：add_task、update_task、complete_task（未完了に戻すのも可）
 * 削除のツールは置かない。ALLOWED_TASKLIST_IDS を入れると、そのリストだけを読み書きできる。
 */
import type { Props } from "@mcp-connectors/auth";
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
};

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

	server.registerTool(
		"list_tasklists",
		{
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
			description:
				"Change a task's title, notes or due date. Only the fields you pass are changed. " +
				"Pass an empty string for notes or due to clear them. Use complete_task to mark done or reopen.",
			inputSchema: z.object({
				tasklistId: tasklistIdSchema,
				taskId: z.string(),
				title: z.string().min(1).max(1024).optional(),
				notes: z.string().max(8192).optional(),
				due: z.union([dateSchema, z.literal("")]).optional(),
			}),
		},
		async ({ tasklistId, taskId, title, notes, due }) =>
			run(async () => {
				assertAllowed(tasklistId);
				const patch: TaskPatch = {};
				if (title !== undefined) patch.title = title;
				if (notes !== undefined) patch.notes = notes === "" ? null : notes;
				if (due !== undefined) patch.due = due === "" ? null : normalizeDue(due);
				if (Object.keys(patch).length === 0) throw new Error("変える項目（title・notes・due）を1つ以上指定してください。");
				const before = summarizeTask(await getTask(token(), tasklistId, taskId));
				const after = summarizeTask(await patchTask(token(), tasklistId, taskId, patch));
				return json({ before, after });
			}),
	);

	server.registerTool(
		"complete_task",
		{
			description: "Mark a task as completed, or reopen it with completed=false.",
			inputSchema: z.object({
				tasklistId: tasklistIdSchema,
				taskId: z.string(),
				completed: z.boolean().default(true),
			}),
		},
		async ({ tasklistId, taskId, completed }) =>
			run(async () => {
				assertAllowed(tasklistId);
				const patch: TaskPatch = completed
					? { status: "completed" }
					: { status: "needsAction", completed: null };
				const task = await patchTask(token(), tasklistId, taskId, patch);
				return json({ updated: summarizeTask(task) });
			}),
	);
}
