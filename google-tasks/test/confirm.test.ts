// update_task が人の確認（elicitation）を経ないと書き込まず、add_task・complete_task は確認しないことを、
// 実際の MCP ハンドラーとクライアント（プロトコル 2026-07-28 / 2025-11-25）でつないで確かめる
import type { Props } from "@mcp-connectors/auth";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerTasksTools, type ToolConfig } from "../src/tools";

type ElicitAnswer = { action: "accept" | "decline" | "cancel"; content?: Record<string, string> };

const props = { user: { id: "u", name: "n", login: "me" }, upstream: { accessToken: "t", expiresAt: 0 } } as Props;

let writes: { method: string; body: unknown }[] = [];

beforeEach(() => {
	writes = [];
	vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		if (method === "GET") return Response.json({ id: "t1", title: "牛乳を買う", notes: "2本", status: "needsAction" });
		const body = JSON.parse(String(init?.body));
		writes.push({ method, body });
		return Response.json({ id: "t1", title: "牛乳を買う", ...body });
	});
});
afterEach(() => vi.unstubAllGlobals());

async function connect(opts: { mode?: string; modern: boolean; elicit?: (msg: string) => ElicitAnswer }) {
	const config: ToolConfig = { ...(opts.mode !== undefined ? { EDIT_CONFIRMATION: opts.mode } : {}) };
	const handler = createMcpHandler(() => {
		const s = new McpServer({ name: "google-tasks-mcp", version: "test" });
		registerTasksTools(s, props, config);
		return s;
	});
	const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
	const fetchImpl = (url: string | URL, init?: RequestInit) => handler(new Request(url, init), {}, ctx);
	const client = new Client(
		{ name: "test", version: "1" },
		{ capabilities: opts.elicit ? { elicitation: { form: {} } } : {} },
	);
	if (opts.modern) client.setVersionNegotiation({ mode: { pin: "2026-07-28" } });
	const asked: string[] = [];
	if (opts.elicit) {
		const elicit = opts.elicit;
		client.setRequestHandler("elicitation/create", async (req: { params: { message: string } }) => {
			asked.push(req.params.message);
			return elicit(req.params.message);
		});
	}
	await client.connect(
		new StreamableHTTPClientTransport(new URL("https://tasks.example/mcp"), { fetch: fetchImpl as typeof fetch }),
	);
	return { client, asked };
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
	const result = await client.callTool({ name, arguments: { tasklistId: "L1", ...args } });
	return { isError: Boolean(result.isError), text: (result.content as { text: string }[])[0].text };
}

const approve = (decision: string) => () => ({ action: "accept" as const, content: { decision } });

describe("既存のタスクを変える前の人の確認", () => {
	it("update_task は確認フォームに変更前後を出し、「変更する」を選んだときだけ書き込む", async () => {
		const { client, asked } = await connect({ modern: true, elicit: approve("変更する") });
		const r = await call(client, "update_task", { taskId: "t1", title: "豆乳を買う", notes: "" });
		expect(r.isError).toBe(false);
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain("牛乳を買う");
		expect(asked[0]).toContain("豆乳を買う");
		expect(writes).toEqual([{ method: "PATCH", body: { title: "豆乳を買う", notes: null } }]);
	});

	it("complete_task は確認なしで完了にする・未完了に戻す", async () => {
		const { client, asked } = await connect({ modern: true, elicit: approve("やめる") });
		await call(client, "complete_task", { taskId: "t1" });
		await call(client, "complete_task", { taskId: "t1", completed: false });
		expect(asked).toHaveLength(0);
		expect(writes).toEqual([
			{ method: "PATCH", body: { status: "completed" } },
			{ method: "PATCH", body: { status: "needsAction", completed: null } },
		]);
	});

	it("「やめる」や、断った・閉じたなら書き込まない", async () => {
		for (const answer of [
			{ action: "accept", content: { decision: "やめる" } },
			{ action: "decline" },
		] as ElicitAnswer[]) {
			const { client } = await connect({ modern: true, elicit: () => answer });
			expect((await call(client, "update_task", { taskId: "t1", title: "x" })).text).toContain("変更しませんでした");
		}
		expect(writes).toHaveLength(0);
	});

	it("確認フォームを出せないクライアントからは書き込まない", async () => {
		for (const modern of [true, false]) {
			const { client } = await connect({ modern });
			const r = await call(client, "update_task", { taskId: "t1", title: "x" });
			expect(r.isError).toBe(true);
			expect(r.text).toContain("確認フォームを出せない");
		}
		expect(writes).toHaveLength(0);
	});

	it("EDIT_CONFIRMATION=off なら確認なしで書き込む", async () => {
		const { client, asked } = await connect({ modern: true, mode: "off", elicit: approve("やめる") });
		await call(client, "update_task", { taskId: "t1", title: "x" });
		expect(asked).toHaveLength(0);
		expect(writes).toHaveLength(1);
	});

	it("add_task は確認なしで追加する", async () => {
		const { client, asked } = await connect({ modern: true, elicit: approve("やめる") });
		const r = await call(client, "add_task", { title: "卵を買う" });
		expect(r.isError).toBe(false);
		expect(asked).toHaveLength(0);
		expect(writes).toEqual([{ method: "POST", body: { title: "卵を買う" } }]);
	});

	it("読み取り・追加・変更のツールに annotations が付いている", async () => {
		const { client } = await connect({ modern: true });
		const { tools } = await client.listTools();
		const byName = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
		expect(byName.list_tasklists?.readOnlyHint).toBe(true);
		expect(byName.list_tasks?.readOnlyHint).toBe(true);
		expect(byName.add_task?.destructiveHint).toBe(false);
		expect(byName.update_task?.destructiveHint).toBe(true);
		expect(byName.complete_task?.destructiveHint).toBe(false);
	});
});
