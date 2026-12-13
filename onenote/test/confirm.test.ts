// apply_page_update が人の確認（elicitation）を経ないと書き込まないことを、
// 実際の MCP ハンドラーとクライアント（プロトコル 2026-07-28 / 2025-11-25）でつないで確かめる
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import type { Props } from "@mcp-connectors/auth";
import { createMcpHandler } from "agents/mcp/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerOneNoteTools, type ToolConfig } from "../src/onenote/tools";
import { PAGE_HTML } from "./fixtures";

type ElicitAnswer = { action: "accept" | "decline" | "cancel"; content?: Record<string, string> };

const SECTION = "0-SECTION!1";
const PAGE = "0-PAGE!2";
const props = { user: { id: "u", email: "you@example.com" }, upstream: { accessToken: "t" } } as unknown as Props;

let patches: unknown[] = [];
let pageHtml = PAGE_HTML;

beforeEach(() => {
	patches = [];
	pageHtml = PAGE_HTML;
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
		if (init?.method === "PATCH") {
			patches.push(JSON.parse(String(init.body)));
			return new Response(null, { status: 204 });
		}
		if (url.includes("/content")) return new Response(pageHtml);
		return Response.json({
			id: PAGE,
			title: "週の予定",
			lastModifiedDateTime: "2026-12-13T00:00:00Z",
			parentSection: { id: SECTION, displayName: "テスト" },
		});
	});
});
afterEach(() => vi.unstubAllGlobals());

async function connect(opts: { mode?: string; modern: boolean; elicit?: (msg: string) => ElicitAnswer }) {
	const config: ToolConfig = {
		WRITABLE_SECTION_IDS: SECTION,
		COOKIE_ENCRYPTION_KEY: "k".repeat(64),
		WRITE_CONFIRMATION: opts.mode,
	};
	const handler = createMcpHandler(() => {
		const s = new McpServer({ name: "onenote-mcp", version: "test" });
		registerOneNoteTools(s, props, config);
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
		new StreamableHTTPClientTransport(new URL("https://onenote.example/mcp"), { fetch: fetchImpl as typeof fetch }),
	);
	return { client, asked };
}

const defaultChanges = [{ action: "append", html: "<p>テスト書き込み</p>" }];

async function previewThenApply(client: Client, changes: unknown[] = defaultChanges, beforeApply?: () => void) {
	const preview = await client.callTool({ name: "preview_page_update", arguments: { pageId: PAGE, changes } });
	const text = (preview.content as { text: string }[])[0].text;
	const confirmToken = /confirmToken: (\S+)/.exec(text)?.[1];
	expect(confirmToken).toBeTruthy();
	beforeApply?.();
	const result = await client.callTool({
		name: "apply_page_update",
		arguments: { pageId: PAGE, changes, confirmToken },
	});
	return { isError: Boolean(result.isError), text: (result.content as { text: string }[])[0].text };
}

describe("apply_page_update の人の確認", () => {
	it("確認フォームで「書き込む」を選んだときだけ書き込む", async () => {
		const { client, asked } = await connect({
			modern: true,
			elicit: () => ({ action: "accept", content: { decision: "書き込む" } }),
		});
		const r = await previewThenApply(client);
		expect(r.text).toContain("更新しました");
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain("週の予定");
		expect(asked[0]).toContain("テスト書き込み");
		expect(patches).toHaveLength(1);
	});

	it("「やめる」なら書き込まない", async () => {
		const { client } = await connect({
			modern: true,
			elicit: () => ({ action: "accept", content: { decision: "やめる" } }),
		});
		const r = await previewThenApply(client);
		expect(r.text).toContain("書き込みませんでした");
		expect(patches).toHaveLength(0);
	});

	it("断った・閉じたなら書き込まない", async () => {
		const { client } = await connect({ modern: true, elicit: () => ({ action: "decline" }) });
		const r = await previewThenApply(client);
		expect(r.text).toContain("書き込みませんでした");
		expect(patches).toHaveLength(0);
	});

	it("確認フォームを出せないクライアントからは、既定では書き込まない", async () => {
		for (const modern of [true, false]) {
			const { client } = await connect({ modern });
			const r = await previewThenApply(client);
			expect(r.isError).toBe(true);
			expect(r.text).toContain("確認フォームを出せない");
		}
		expect(patches).toHaveLength(0);
	});

	it("WRITE_CONFIRMATION=token なら、確認フォームを出せないクライアントでも書き込める", async () => {
		const { client } = await connect({ modern: false, mode: "token" });
		const r = await previewThenApply(client);
		expect(r.text).toContain("更新しました");
		expect(patches).toHaveLength(1);
	});

	it("読み取り系と書き込み系のツールに annotations が付いている", async () => {
		const { client } = await connect({ modern: true });
		const { tools } = await client.listTools();
		const byName = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
		expect(byName.get_page?.readOnlyHint).toBe(true);
		expect(byName.preview_page_update?.readOnlyHint).toBe(true);
		expect(byName.apply_page_update?.destructiveHint).toBe(true);
		expect(byName.apply_page_update?.readOnlyHint).toBe(false);
	});
});

describe("挿入とタイトル", () => {
	const accept = () => ({ action: "accept" as const, content: { decision: "書き込む" } });

	it("位置を省いた挿入も、プレビューと同じ内容で書き込める（既定は後ろ）", async () => {
		const { client, asked } = await connect({ modern: true, elicit: accept });
		const r = await previewThenApply(client, [{ action: "insert", targetId: "li:{aaa}{5}", html: "<li>バナナ</li>" }]);
		expect(r.text).toContain("更新しました");
		expect(asked[0]).toContain("挿入（li:{aaa}{5} の後）");
		expect(patches).toEqual([[{ target: "li:{aaa}{5}", action: "insert", position: "after", content: "<li>バナナ</li>" }]]);
	});

	it("タイトルが空のページでは注意を出し、set_title でタイトルを付けられる", async () => {
		pageHtml = PAGE_HTML.replace("<title>週の予定</title>", "<title></title>");
		const { client, asked } = await connect({ modern: true, elicit: accept });
		const preview = await client.callTool({
			name: "preview_page_update",
			arguments: { pageId: PAGE, changes: defaultChanges },
		});
		expect((preview.content as { text: string }[])[0].text).toContain("set_title");
		const r = await previewThenApply(client, [{ action: "set_title", title: "週の予定" }]);
		expect(r.text).toContain("更新しました");
		expect(asked[0]).toContain("タイトルなし");
		expect(patches).toEqual([[{ target: "title", action: "replace", content: "週の予定" }]]);
	});

	it("最終更新日時が同じでも、プレビュー後に本文が変わったら書き込まない", async () => {
		const { client } = await connect({ modern: true, elicit: accept });
		const r = await previewThenApply(client, defaultChanges, () => {
			pageHtml = PAGE_HTML.replace("3個", "4個");
		});
		expect(r.isError).toBe(true);
		expect(r.text).toContain("プレビューからやり直して");
		expect(patches).toHaveLength(0);
	});
});
