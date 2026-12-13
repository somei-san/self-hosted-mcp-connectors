// POST_CONFIRMATION=require のとき、post_message が人の確認（elicitation）を経ないと投稿しないことを、
// 実際の MCP ハンドラーとクライアント（プロトコル 2026-07-28 / 2025-11-25）でつないで確かめる
import type { Props } from "@mcp-connectors/auth";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerDiscordTools, type ToolConfig } from "../src/tools";

type ElicitAnswer = { action: "accept" | "decline" | "cancel"; content?: Record<string, string> };

const CHANNEL = "11111";
const props = { user: { id: "u", name: "n", login: "me" }, upstream: { accessToken: "t", expiresAt: 0 } } as Props;

let posts: unknown[] = [];

beforeEach(() => {
	posts = [];
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
		if (init?.method === "POST") {
			posts.push(JSON.parse(String(init.body)));
			return Response.json({ id: "77777", channel_id: CHANNEL });
		}
		if (url.endsWith(`/channels/${CHANNEL}`)) {
			return Response.json({ id: CHANNEL, type: 0, guild_id: "90000", name: "general" });
		}
		return new Response("not found", { status: 404 });
	});
});
afterEach(() => vi.unstubAllGlobals());

async function connect(opts: { mode?: string; modern: boolean; elicit?: (msg: string) => ElicitAnswer }) {
	const config: ToolConfig = {
		DISCORD_BOT_TOKEN: "BOT",
		ALLOWED_CHANNEL_IDS: CHANNEL,
		POST_CONFIRMATION: opts.mode ?? "require",
	};
	const handler = createMcpHandler(() => {
		const s = new McpServer({ name: "discord-mcp", version: "test" });
		registerDiscordTools(s, props, config);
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
		new StreamableHTTPClientTransport(new URL("https://discord.example/mcp"), { fetch: fetchImpl as typeof fetch }),
	);
	return { client, asked };
}

async function post(client: Client) {
	const result = await client.callTool({
		name: "post_message",
		arguments: { channelId: CHANNEL, content: "こんにちは" },
	});
	return { isError: Boolean(result.isError), text: (result.content as { text: string }[])[0].text };
}

describe("post_message の人の確認", () => {
	it("確認フォームで「投稿する」を選んだときだけ投稿する", async () => {
		const { client, asked } = await connect({
			modern: true,
			elicit: () => ({ action: "accept", content: { decision: "投稿する" } }),
		});
		const r = await post(client);
		expect(r.text).toContain("投稿しました");
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain("#general");
		expect(asked[0]).toContain("こんにちは");
		expect(posts).toHaveLength(1);
	});

	it("「やめる」や、断った・閉じたなら投稿しない", async () => {
		for (const answer of [
			{ action: "accept", content: { decision: "やめる" } },
			{ action: "decline" },
		] as ElicitAnswer[]) {
			const { client } = await connect({ modern: true, elicit: () => answer });
			const r = await post(client);
			expect(r.text).toContain("投稿しませんでした");
		}
		expect(posts).toHaveLength(0);
	});

	it("確認フォームを出せないクライアントからは投稿しない", async () => {
		for (const modern of [true, false]) {
			const { client } = await connect({ modern });
			const r = await post(client);
			expect(r.isError).toBe(true);
			expect(r.text).toContain("確認フォームを出せない");
		}
		expect(posts).toHaveLength(0);
	});

	it("POST_CONFIRMATION=off（既定）なら、確認フォームを出せるクライアントでも確認なしで投稿する", async () => {
		for (const mode of ["off", ""]) {
			const { client, asked } = await connect({
				modern: true,
				mode,
				elicit: () => ({ action: "accept", content: { decision: "やめる" } }),
			});
			const r = await post(client);
			expect(r.text).toContain("投稿しました");
			expect(asked).toHaveLength(0);
		}
		expect(posts).toHaveLength(2);
	});

	it("読み取り系と投稿のツールに annotations が付いている", async () => {
		const { client } = await connect({ modern: true });
		const { tools } = await client.listTools();
		const byName = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
		expect(byName.list_channels?.readOnlyHint).toBe(true);
		expect(byName.read_messages?.readOnlyHint).toBe(true);
		expect(byName.post_message?.readOnlyHint).toBe(false);
	});
});
