import type { Props } from "@mcp-connectors/auth";
import type { McpServer } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerTasksTools } from "../src/tools";

type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;

/** registerTool で登録されたものを集めるだけの代役 */
function fakeServer() {
	const tools = new Map<string, { schema: { parse: (v: unknown) => unknown }; handler: Handler }>();
	const server = {
		registerTool(name: string, def: { inputSchema: { parse: (v: unknown) => unknown } }, handler: Handler) {
			tools.set(name, { schema: def.inputSchema, handler });
		},
	};
	const call = async (name: string, args: Record<string, unknown>) => {
		const tool = tools.get(name);
		if (!tool) throw new Error(`no tool ${name}`);
		return tool.handler(tool.schema.parse(args) as Record<string, unknown>);
	};
	return { server: server as unknown as McpServer, tools, call };
}

const props: Props = {
	user: { id: "1", name: "n", login: "me@example.com" },
	upstream: { accessToken: "AT", refreshToken: "RT", expiresAt: 0 },
};

type Req = { url: string; method: string; body?: unknown; auth: string | null };
let requests: Req[];
let responder: (req: Req) => Response;

beforeEach(() => {
	requests = [];
	responder = () => new Response("{}");
	vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
		const req: Req = {
			url,
			method: init.method ?? "GET",
			body: init.body ? JSON.parse(init.body as string) : undefined,
			auth: new Headers(init.headers).get("Authorization"),
		};
		requests.push(req);
		return responder(req);
	});
});
afterEach(() => vi.unstubAllGlobals());

const jsonResp = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

describe("ツールの一覧", () => {
	it("削除のツールは無い", () => {
		const { server, tools } = fakeServer();
		registerTasksTools(server, props, {});
		expect([...tools.keys()].sort()).toEqual([
			"add_task",
			"complete_task",
			"list_tasklists",
			"list_tasks",
			"update_task",
		]);
	});
});

describe("list_tasklists", () => {
	it("許可したリストだけを返す", async () => {
		const { server, call } = fakeServer();
		registerTasksTools(server, props, { ALLOWED_TASKLIST_IDS: "L1" });
		responder = () =>
			jsonResp({ items: [{ id: "L1", title: "仕事" }, { id: "L2", title: "買い物" }] });
		const res = await call("list_tasklists", {});
		expect(JSON.parse(res.content[0].text)).toEqual([{ id: "L1", title: "仕事" }]);
		expect(requests[0].auth).toBe("Bearer AT");
	});
});

describe("list_tasks", () => {
	it("ページをたどり、期限の範囲を両端含みで渡す", async () => {
		const { server, call } = fakeServer();
		registerTasksTools(server, props, {});
		responder = (req) =>
			new URL(req.url).searchParams.get("pageToken")
				? jsonResp({ items: [{ id: "t2", title: "b" }] })
				: jsonResp({ items: [{ id: "t1", title: "a", due: "2026-12-24T00:00:00.000Z" }], nextPageToken: "p2" });
		const res = await call("list_tasks", { tasklistId: "L1", dueFrom: "2026-12-01", dueTo: "2026-12-31" });
		expect(JSON.parse(res.content[0].text)).toEqual([
			{ id: "t1", title: "a", status: "open", due: "2026-12-24" },
			{ id: "t2", title: "b", status: "open" },
		]);
		const q = new URL(requests[0].url).searchParams;
		expect(q.get("showCompleted")).toBe("false");
		expect(q.get("dueMin")).toBe("2026-12-01T00:00:00.000Z");
		expect(q.get("dueMax")).toBe("2027-01-01T00:00:00.000Z");
	});

	it("許可していないリストは API を呼ばずに断る", async () => {
		const { server, call } = fakeServer();
		registerTasksTools(server, props, { ALLOWED_TASKLIST_IDS: "L1" });
		const res = await call("list_tasks", { tasklistId: "L2" });
		expect(res.isError).toBe(true);
		expect(requests).toHaveLength(0);
	});
});

describe("add_task", () => {
	it("期限を RFC 3339 にし、サブタスクは parent を付ける", async () => {
		const { server, call } = fakeServer();
		registerTasksTools(server, props, {});
		responder = (req) => jsonResp({ id: "new", ...(req.body as object), status: "needsAction" });
		await call("add_task", { tasklistId: "L1", title: "スクワット", due: "2026-12-24", parentTaskId: "P" });
		expect(requests[0].method).toBe("POST");
		expect(new URL(requests[0].url).searchParams.get("parent")).toBe("P");
		expect(requests[0].body).toEqual({ title: "スクワット", due: "2026-12-24T00:00:00.000Z" });
	});
});

// 確認フォームは test/confirm.test.ts で確かめる。ここでは確認なし（EDIT_CONFIRMATION=off）で API の呼び方を見る
const noConfirm = { EDIT_CONFIRMATION: "off" };

describe("update_task", () => {
	it("渡した項目だけを PATCH し、空文字は消す", async () => {
		const { server, call } = fakeServer();
		registerTasksTools(server, props, noConfirm);
		responder = (req) => jsonResp({ id: "t1", title: req.method === "PATCH" ? "new" : "old" });
		const res = await call("update_task", { tasklistId: "L1", taskId: "t1", title: "new", due: "" });
		const patch = requests.find((r) => r.method === "PATCH");
		expect(patch?.body).toEqual({ title: "new", due: null });
		const out = JSON.parse(res.content[0].text);
		expect(out.before.title).toBe("old");
		expect(out.after.title).toBe("new");
	});

	it("何も変えない呼び出しは断る", async () => {
		const { server, call } = fakeServer();
		registerTasksTools(server, props, noConfirm);
		const res = await call("update_task", { tasklistId: "L1", taskId: "t1" });
		expect(res.isError).toBe(true);
		expect(requests).toHaveLength(0);
	});
});

describe("complete_task", () => {
	it("完了と、未完了に戻す", async () => {
		const { server, call } = fakeServer();
		registerTasksTools(server, props, noConfirm);
		responder = () => jsonResp({ id: "t1", status: "completed" });
		await call("complete_task", { tasklistId: "L1", taskId: "t1" });
		await call("complete_task", { tasklistId: "L1", taskId: "t1", completed: false });
		expect(requests.filter((r) => r.method === "PATCH").map((r) => r.body)).toEqual([
			{ status: "completed" },
			{ status: "needsAction", completed: null },
		]);
	});
});

describe("エラー", () => {
	it("401 は接続し直しを案内する", async () => {
		const { server, call } = fakeServer();
		registerTasksTools(server, props, {});
		responder = () => new Response("unauthorized", { status: 401 });
		const res = await call("list_tasklists", {});
		expect(res.isError).toBe(true);
		expect(res.content[0].text).toContain("接続し直して");
	});
});
