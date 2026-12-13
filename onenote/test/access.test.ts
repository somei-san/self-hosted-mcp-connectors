import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import type { Props } from "@mcp-connectors/auth";
import { createMcpHandler } from "agents/mcp/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type AccessStore,
	type WriteAccess,
	accessKey,
	applyAccessChange,
	isWritable,
	loadAccess,
} from "../src/onenote/access";
import { registerOneNoteTools } from "../src/onenote/tools";
import { PAGE_HTML } from "./fixtures";

const NB = { id: "0-NB!1", name: "メニュー" };
const NB2 = { id: "0-NB!2", name: "別" };
const SEC = { id: "0-SEC!1", name: "胸" };
const SEC2 = { id: "0-SEC!2", name: "脚" };
const empty: WriteAccess = { notebooks: [], sections: [], excludedSections: [] };

describe("許可リストの判定と変更", () => {
	it("ノートブック許可＋除外セクション", () => {
		let a = applyAccessChange(empty, { kind: "allow", target: "notebook", notebook: NB });
		expect(isWritable(a, SEC.id, NB.id)).toBe(true);
		expect(isWritable(a, SEC.id, NB2.id)).toBe(false);
		a = applyAccessChange(a, { kind: "disallow", target: "section", section: SEC, notebook: NB });
		expect(isWritable(a, SEC.id, NB.id)).toBe(false);
		expect(isWritable(a, SEC2.id, NB.id)).toBe(true);
		// 除外を外す
		a = applyAccessChange(a, { kind: "allow", target: "section", section: SEC, notebook: NB });
		expect(a.excludedSections).toHaveLength(0);
		expect(a.sections).toHaveLength(0);
		expect(isWritable(a, SEC.id, NB.id)).toBe(true);
	});

	it("ノートブックの許可を外すと、その中の除外も消える", () => {
		let a = applyAccessChange(empty, { kind: "allow", target: "notebook", notebook: NB });
		a = applyAccessChange(a, { kind: "disallow", target: "section", section: SEC, notebook: NB });
		a = applyAccessChange(a, { kind: "disallow", target: "notebook", notebook: NB });
		expect(a).toEqual(empty);
	});

	it("セクション単位の許可は、ノートブックが許可されていなくても効く", () => {
		const a = applyAccessChange(empty, { kind: "allow", target: "section", section: SEC, notebook: NB });
		expect(isWritable(a, SEC.id, NB.id)).toBe(true);
		const b = applyAccessChange(a, { kind: "disallow", target: "section", section: SEC, notebook: NB });
		expect(b).toEqual(empty);
	});

	it("KV に無ければ WRITABLE_SECTION_IDS を初期値にし、あれば KV だけを見る", async () => {
		const store = memoryStore();
		expect((await loadAccess(store, "u", "a, b")).access.sections.map((s) => s.id)).toEqual(["a", "b"]);
		await store.put(accessKey("u"), JSON.stringify({ notebooks: [NB] }));
		const r = await loadAccess(store, "u", "a, b");
		expect(r.source).toBe("kv");
		expect(r.access).toEqual({ notebooks: [NB], sections: [], excludedSections: [] });
	});
});

function memoryStore(): AccessStore & { data: Map<string, string> } {
	const data = new Map<string, string>();
	return { data, get: async (k) => data.get(k) ?? null, put: async (k, v) => void data.set(k, v) };
}

// --- MCP 経由で set_write_access と書き込みの判定を確かめる ---

const PAGE = "0-PAGE!9";
const props = { user: { id: "u1", email: "you@example.com" }, upstream: { accessToken: "t" } } as unknown as Props;
let patches: unknown[] = [];

beforeEach(() => {
	patches = [];
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
		if (init?.method === "PATCH") {
			patches.push(JSON.parse(String(init.body)));
			return new Response(null, { status: 204 });
		}
		if (url.includes("/content")) return new Response(PAGE_HTML);
		if (url.includes("/notebooks/")) return Response.json({ id: NB.id, displayName: NB.name });
		if (url.includes("/sections/"))
			return Response.json({ id: SEC.id, displayName: SEC.name, parentNotebook: { id: NB.id, displayName: NB.name } });
		return Response.json({
			id: PAGE,
			title: "週の予定",
			lastModifiedDateTime: "2026-12-13T00:00:00Z",
			parentSection: { id: SEC.id, displayName: SEC.name },
			parentNotebook: { id: NB.id, displayName: NB.name },
		});
	});
});
afterEach(() => vi.unstubAllGlobals());

type Answer = { action: "accept" | "decline"; content?: Record<string, string> };

async function connect(store: AccessStore, answer?: Answer) {
	const handler = createMcpHandler(() => {
		const s = new McpServer({ name: "onenote-mcp", version: "test" });
		registerOneNoteTools(s, props, { OAUTH_KV: store, COOKIE_ENCRYPTION_KEY: "k".repeat(64) });
		return s;
	});
	const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
	const fetchImpl = (url: string | URL, init?: RequestInit) => handler(new Request(url, init), {}, ctx);
	const client = new Client({ name: "test", version: "1" }, { capabilities: answer ? { elicitation: { form: {} } } : {} });
	client.setVersionNegotiation({ mode: { pin: "2026-07-28" } });
	const asked: string[] = [];
	if (answer) {
		client.setRequestHandler("elicitation/create", async (req: { params: { message: string } }) => {
			asked.push(req.params.message);
			return answer;
		});
	}
	await client.connect(
		new StreamableHTTPClientTransport(new URL("https://onenote.example/mcp"), { fetch: fetchImpl as typeof fetch }),
	);
	const call = async (name: string, args: Record<string, unknown>) => {
		const r = await client.callTool({ name, arguments: args });
		return { isError: Boolean(r.isError), text: (r.content as { text: string }[])[0].text };
	};
	return { call, asked };
}

const preview = (call: (n: string, a: Record<string, unknown>) => Promise<{ isError: boolean; text: string }>) =>
	call("preview_page_update", { pageId: PAGE, changes: [{ action: "append", html: "<p>x</p>" }] });

describe("set_write_access", () => {
	it("確認フォームで「変える」を選ぶとノートブックが書き込み可になる", async () => {
		const store = memoryStore();
		const { call, asked } = await connect(store, { action: "accept", content: { decision: "変える" } });
		expect((await preview(call)).isError).toBe(true);
		const r = await call("set_write_access", { action: "allow", notebookId: NB.id });
		expect(r.text).toContain("許可しました");
		expect(asked[0]).toContain("メニュー");
		expect((await preview(call)).text).toContain("confirmToken");
		expect(store.data.has(accessKey("u1"))).toBe(true);
	});

	it("「やめる」なら変えない", async () => {
		const store = memoryStore();
		const { call } = await connect(store, { action: "accept", content: { decision: "やめる" } });
		const r = await call("set_write_access", { action: "allow", sectionId: SEC.id });
		expect(r.text).toContain("変えませんでした");
		expect(store.data.size).toBe(0);
	});

	it("確認フォームを出せないクライアントからは許可を広げられないが、狭めることはできる", async () => {
		const store = memoryStore();
		await store.put(accessKey("u1"), JSON.stringify({ notebooks: [NB] }));
		const { call } = await connect(store);
		const r = await call("set_write_access", { action: "allow", sectionId: "0-OTHER" });
		expect(r.isError).toBe(true);
		const d = await call("set_write_access", { action: "disallow", sectionId: SEC.id });
		expect(d.text).toContain("外しました");
		expect((await preview(call)).isError).toBe(true);
		expect(patches).toHaveLength(0);
	});

	it("get_write_access で今の許可が見える", async () => {
		const store = memoryStore();
		await store.put(accessKey("u1"), JSON.stringify({ notebooks: [NB], excludedSections: [{ ...SEC, notebookId: NB.id }] }));
		const { call } = await connect(store);
		const r = await call("get_write_access", {});
		expect(r.text).toContain("メニュー");
		expect(r.text).toContain("除外：胸");
	});
});
