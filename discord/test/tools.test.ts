import type { Props } from "@mcp-connectors/auth";
import type { McpServer } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerDiscordTools, type ToolConfig } from "../src/tools";

type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;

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
	user: { id: "1", name: "n", login: "me" },
	upstream: { accessToken: "USER_TOKEN", expiresAt: 0 },
};

const config: ToolConfig = { DISCORD_BOT_TOKEN: "BOT", ALLOWED_CHANNEL_IDS: "11111", ALLOWED_GUILD_IDS: "" };

/** Discord API の代役 */
const channels: Record<string, object> = {
	"11111": { id: "11111", type: 0, guild_id: "90000", name: "予定", position: 1 },
	"22222": { id: "22222", type: 0, guild_id: "90000", name: "雑談", position: 0 },
};

type Req = { path: string; method: string; body?: Record<string, unknown>; auth: string | null };
let requests: Req[];

beforeEach(() => {
	requests = [];
	vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
		const u = new URL(url);
		const pathname = u.pathname.replace("/api/v10", "");
		const req: Req = {
			path: pathname + u.search,
			method: init.method ?? "GET",
			body: init.body ? JSON.parse(init.body as string) : undefined,
			auth: new Headers(init.headers).get("Authorization"),
		};
		requests.push(req);
		const j = (v: unknown) => new Response(JSON.stringify(v));
		const m = /^\/channels\/(\d+)(\/messages)?$/.exec(pathname);
		if (m && !m[2]) return j(channels[m[1]] ?? {});
		if (m && req.method === "GET")
			return j([
				{ id: "300", channel_id: m[1], content: "新しい", timestamp: "t2", author: { id: "a", username: "alice" } },
				{ id: "299", channel_id: m[1], content: "古い", timestamp: "t1", author: { id: "a", username: "alice" } },
			]);
		if (m && req.method === "POST") return j({ id: "301", channel_id: m[1] });
		if (pathname === "/guilds/90000") return j({ id: "90000", name: "マイサーバー" });
		if (pathname === "/guilds/90000/channels") return j(Object.values(channels));
		return new Response("not found", { status: 404 });
	});
});
afterEach(() => vi.unstubAllGlobals());

describe("list_channels", () => {
	it("許可したチャンネルだけをサーバー名つきで返す（Bot のトークンで呼ぶ）", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		const res = await call("list_channels", {});
		expect(JSON.parse(res.content[0].text)).toEqual([{ server: "マイサーバー", id: "11111", name: "予定" }]);
		expect(requests.every((r) => r.auth === "Bot BOT")).toBe(true);
	});

	it("サーバーを許可すると、そのテキストチャンネルすべて", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, { DISCORD_BOT_TOKEN: "BOT", ALLOWED_GUILD_IDS: "90000" });
		const res = await call("list_channels", {});
		expect(JSON.parse(res.content[0].text).map((c: { name: string }) => c.name)).toEqual(["雑談", "予定"]);
	});

	it("何も許可していなければ断る", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, { DISCORD_BOT_TOKEN: "BOT" });
		const res = await call("list_channels", {});
		expect(res.isError).toBe(true);
		expect(requests).toHaveLength(0);
	});
});

describe("read_messages", () => {
	it("古い順に返す", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		const res = await call("read_messages", { channelId: "11111", limit: 10, before: "99999" });
		const out = JSON.parse(res.content[0].text);
		expect(out.messages.map((m: { content: string }) => m.content)).toEqual(["古い", "新しい"]);
		const get = requests.find((r) => r.path.includes("/messages"));
		expect(get?.path).toBe("/channels/11111/messages?limit=10&before=99999");
	});

	it("許可していないチャンネルは読まない", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		const res = await call("read_messages", { channelId: "22222" });
		expect(res.isError).toBe(true);
		expect(requests.some((r) => r.path.includes("/messages"))).toBe(false);
	});
});

describe("post_message", () => {
	// 確認フォームの流れは confirm.test.ts で、実際のクライアントとつないで確かめる
	it("メンションの通知を止めて投稿し、返信も付けられる（POST_CONFIRMATION=off）", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, { ...config, POST_CONFIRMATION: "off" });
		const res = await call("post_message", { channelId: "11111", content: "@everyone 今日は脚の日", replyToMessageId: "30000" });
		expect(res.isError).toBeUndefined();
		const post = requests.find((r) => r.method === "POST");
		expect(post?.body).toEqual({
			content: "@everyone 今日は脚の日",
			allowed_mentions: { parse: [] },
			message_reference: { message_id: "30000", fail_if_not_exists: false },
		});
	});

	it("確認フォームを出せないクライアントからは、既定では投稿しない", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		const res = await call("post_message", { channelId: "11111", content: "x" });
		expect(res.isError).toBe(true);
		expect(res.content[0].text).toContain("確認フォームを出せない");
		expect(requests.some((r) => r.method === "POST")).toBe(false);
	});

	it("許可していないチャンネルには投稿しない", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, { ...config, POST_CONFIRMATION: "off" });
		const res = await call("post_message", { channelId: "22222", content: "x" });
		expect(res.isError).toBe(true);
		expect(requests.some((r) => r.method === "POST")).toBe(false);
	});

	it("2000文字を超えると入力の時点で断る", () => {
		const { server, tools } = fakeServer();
		registerDiscordTools(server, props, config);
		expect(() => tools.get("post_message")?.schema.parse({ channelId: "11111", content: "a".repeat(2001) })).toThrow();
	});
});
