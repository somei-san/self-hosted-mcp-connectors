/**
 * Google Tasks API を呼ぶ薄いラッパー。削除系（tasks.delete・tasklists.delete・clear）は意図して用意しない。
 * https://developers.google.com/workspace/tasks/reference/rest
 */
const API = "https://tasks.googleapis.com/tasks/v1";

export class TasksApiError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

export type TaskList = { id: string; title: string; updated?: string };

export type Task = {
	id: string;
	title?: string;
	notes?: string;
	status?: "needsAction" | "completed";
	/** RFC 3339。日付の部分だけが意味を持つ（時刻は API が捨てる） */
	due?: string;
	completed?: string;
	parent?: string;
	position?: string;
	updated?: string;
	webViewLink?: string;
};

async function call<T>(accessToken: string, path: string, init: RequestInit = {}): Promise<T> {
	const resp = await fetch(`${API}${path}`, {
		...init,
		headers: {
			...(init.headers as Record<string, string>),
			Authorization: `Bearer ${accessToken}`,
			...(init.body ? { "Content-Type": "application/json" } : {}),
		},
	});
	if (!resp.ok) {
		const text = await resp.text().catch(() => "");
		throw new TasksApiError(resp.status, `Google Tasks ${resp.status}: ${text.slice(0, 500)}`);
	}
	return (await resp.json()) as T;
}

/** nextPageToken をたどって全件取る（上限つき） */
async function listAll<T>(accessToken: string, path: string, params: URLSearchParams, max: number): Promise<T[]> {
	const items: T[] = [];
	let pageToken: string | undefined;
	do {
		const q = new URLSearchParams(params);
		if (pageToken) q.set("pageToken", pageToken);
		const page = await call<{ items?: T[]; nextPageToken?: string }>(accessToken, `${path}?${q}`);
		items.push(...(page.items ?? []));
		pageToken = page.nextPageToken;
	} while (pageToken && items.length < max);
	return items.slice(0, max);
}

const enc = encodeURIComponent;

export function listTaskLists(accessToken: string): Promise<TaskList[]> {
	return listAll<TaskList>(accessToken, "/users/@me/lists", new URLSearchParams({ maxResults: "100" }), 500);
}

export function getTaskList(accessToken: string, tasklistId: string): Promise<TaskList> {
	return call<TaskList>(accessToken, `/users/@me/lists/${enc(tasklistId)}`);
}

export type ListTasksOptions = {
	showCompleted?: boolean;
	/** RFC 3339。この日以降が期限のものだけ */
	dueMin?: string;
	/** RFC 3339。この日より前が期限のものだけ */
	dueMax?: string;
	max?: number;
};

export function listTasks(accessToken: string, tasklistId: string, opts: ListTasksOptions = {}): Promise<Task[]> {
	const params = new URLSearchParams({
		maxResults: "100",
		showCompleted: String(opts.showCompleted ?? false),
		// 完了を出すときは、完了して非表示にしたものも含める
		showHidden: String(opts.showCompleted ?? false),
	});
	if (opts.dueMin) params.set("dueMin", opts.dueMin);
	if (opts.dueMax) params.set("dueMax", opts.dueMax);
	return listAll<Task>(accessToken, `/lists/${enc(tasklistId)}/tasks`, params, opts.max ?? 300);
}

export function getTask(accessToken: string, tasklistId: string, taskId: string): Promise<Task> {
	return call<Task>(accessToken, `/lists/${enc(tasklistId)}/tasks/${enc(taskId)}`);
}

export type NewTask = { title: string; notes?: string; due?: string };

export function insertTask(
	accessToken: string,
	tasklistId: string,
	task: NewTask,
	parent?: string,
): Promise<Task> {
	const q = parent ? `?${new URLSearchParams({ parent })}` : "";
	return call<Task>(accessToken, `/lists/${enc(tasklistId)}/tasks${q}`, {
		method: "POST",
		body: JSON.stringify(task),
	});
}

/** 送った項目だけを変える。null を送るとその項目を消す（notes・due） */
export type TaskPatch = {
	title?: string;
	notes?: string | null;
	due?: string | null;
	status?: "needsAction" | "completed";
	/** 未完了に戻すときは null にする */
	completed?: null;
};

export function patchTask(accessToken: string, tasklistId: string, taskId: string, patch: TaskPatch): Promise<Task> {
	return call<Task>(accessToken, `/lists/${enc(tasklistId)}/tasks/${enc(taskId)}`, {
		method: "PATCH",
		body: JSON.stringify(patch),
	});
}
