import type { Props } from "@mcp-connectors/auth";
import type { McpServer } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerDiscordTools, type ToolConfig } from "../src/tools";
import { handleUpload } from "../src/uploads";
import { fakeKv } from "./fake-kv";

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

type Req = {
	path: string;
	method: string;
	body?: Record<string, unknown>;
	files?: { field: string; name: string; type: string; text: string }[];
	auth: string | null;
	contentType: string | null;
};
let requests: Req[];

beforeEach(() => {
	requests = [];
	vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
		const u = new URL(url);
		if (u.hostname === "example.com") {
			if (u.pathname === "/big.png") return new Response("x", { headers: { "Content-Length": String(30 * 1024 * 1024) } });
			if (u.pathname === "/missing.png") return new Response("no", { status: 404 });
			return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { "Content-Type": "image/png" } });
		}
		const pathname = u.pathname.replace("/api/v10", "");
		let body: Record<string, unknown> | undefined;
		let files: Req["files"];
		if (init.body instanceof FormData) {
			body = JSON.parse(String(init.body.get("payload_json")));
			files = [];
			for (const [field, v] of init.body.entries()) {
				if (typeof v !== "string") files.push({ field, name: v.name, type: v.type, text: await v.text() });
			}
		} else if (init.body) {
			body = JSON.parse(init.body as string);
		}
		const headers = new Headers(init.headers);
		const req: Req = {
			path: pathname + u.search,
			method: init.method ?? "GET",
			body,
			files,
			auth: headers.get("Authorization"),
			contentType: headers.get("Content-Type"),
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
		if (m && req.method === "POST") return j({ id: "301", channel_id: m[1], attachments: files });
		if (pathname === "/guilds/90000/roles")
			return j([
				{ id: "90000", name: "@everyone" },
				{ id: "70001", name: "お知らせ係" },
				{ id: "70002", name: "管理" },
			]);
		if (pathname === "/guilds/90000/members/search")
			return u.searchParams.get("query") === "forbidden"
				? new Response("Missing Access", { status: 403 })
				: j([{ user: { id: "50001", username: "bob", global_name: "ボブ" }, nick: "ぼぶ" }]);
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
	it("既定では確認なしで、メンションを通知して投稿し、返信も付けられる", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		const res = await call("post_message", { channelId: "11111", content: "@everyone 今日は脚の日", replyToMessageId: "30000" });
		expect(res.isError).toBeUndefined();
		const post = requests.find((r) => r.method === "POST");
		expect(post?.body).toEqual({
			content: "@everyone 今日は脚の日",
			allowed_mentions: { parse: ["everyone", "roles", "users"], replied_user: true },
			message_reference: { message_id: "30000", fail_if_not_exists: false },
		});
	});

	it("POST_CONFIRMATION=require なら、確認フォームを出せないクライアントからは投稿しない", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, { ...config, POST_CONFIRMATION: "require" });
		const res = await call("post_message", { channelId: "11111", content: "x" });
		expect(res.isError).toBe(true);
		expect(res.content[0].text).toContain("確認フォームを出せない");
		expect(requests.some((r) => r.method === "POST")).toBe(false);
	});

	it("許可していないチャンネルには投稿しない", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		const res = await call("post_message", { channelId: "22222", content: "x" });
		expect(res.isError).toBe(true);
		expect(requests.some((r) => r.method === "POST")).toBe(false);
	});

	it("URL・base64・テキストのファイルを multipart で添付する（本文なしでもよい）", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		const res = await call("post_message", {
			channelId: "11111",
			attachments: [
				{ url: "https://example.com/photos/sample.png", description: "サンプル" },
				{ base64: "data:image/png;base64,aGVsbG8=", filename: "b" },
				{ text: "# 今日", filename: "memo.md" },
			],
		});
		expect(res.isError).toBeUndefined();
		expect(res.content[0].text).toContain("ファイル 3 個");
		const post = requests.find((r) => r.method === "POST");
		expect(post?.contentType).toBeNull();
		expect(post?.body).toEqual({
			allowed_mentions: { parse: ["everyone", "roles", "users"], replied_user: true },
			attachments: [
				{ id: 0, filename: "sample.png", description: "サンプル" },
				{ id: 1, filename: "b.png" },
				{ id: 2, filename: "memo.md" },
			],
		});
		expect(post?.files?.map((f) => [f.field, f.name, f.type])).toEqual([
			["files[0]", "sample.png", "image/png"],
			["files[1]", "b.png", "image/png"],
			["files[2]", "memo.md", "text/markdown; charset=utf-8"],
		]);
		expect(post?.files?.[1].text).toBe("hello");
		expect(post?.files?.[2].text).toBe("# 今日");
	});

	it("SVG は画像（PNG）にして添付する", async () => {
		const { server, call } = fakeServer();
		const rendered: { svg: string; width?: number }[] = [];
		registerDiscordTools(server, props, config, {
			renderSvg: async (svg, opts) => {
				rendered.push({ svg, width: opts?.width });
				return new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
			},
		});
		const res = await call("post_message", {
			channelId: "11111",
			content: "グラフです",
			attachments: [{ svg: "<svg></svg>", filename: "chart.svg", width: 800 }, { svg: "<svg></svg>" }],
		});
		expect(res.isError).toBeUndefined();
		expect(rendered).toEqual([
			{ svg: "<svg></svg>", width: 800 },
			{ svg: "<svg></svg>", width: undefined },
		]);
		const post = requests.find((r) => r.method === "POST");
		expect(post?.files?.map((f) => [f.name, f.type])).toEqual([
			["chart.png", "image/png"],
			["image.png", "image/png"],
		]);
	});

	it("create_upload_url で送ったファイルを添付し、投稿したら消す", async () => {
		const { server, call } = fakeServer();
		const { kv, store } = fakeKv();
		registerDiscordTools(server, props, { ...config, OAUTH_KV: kv, MCP_RESOURCE: "https://d.example.dev/mcp" });
		const up = JSON.parse((await call("create_upload_url", { filename: "chart.png" })).content[0].text);
		expect(up.url).toBe(`https://d.example.dev/upload/${up.uploadId}`);
		expect(up.howTo).toContain(up.url);
		await handleUpload(
			new Request(up.url, { method: "PUT", body: new Uint8Array([7, 7]), headers: { "Content-Type": "image/png" } }),
			kv,
			up.uploadId,
		);
		const res = await call("post_message", { channelId: "11111", attachments: [{ uploadId: up.uploadId }] });
		expect(res.isError).toBeUndefined();
		const post = requests.find((r) => r.method === "POST");
		expect(post?.files?.map((f) => [f.name, f.type])).toEqual([["chart.png", "image/png"]]);
		expect(store.size).toBe(0);
	});

	it("ほかの人のアップロードは使えない", async () => {
		const { server, call } = fakeServer();
		const { kv } = fakeKv();
		const cfg = { ...config, OAUTH_KV: kv, MCP_RESOURCE: "https://d.example.dev/mcp" };
		registerDiscordTools(server, props, cfg);
		const up = JSON.parse((await call("create_upload_url", {})).content[0].text);
		await handleUpload(new Request(up.url, { method: "PUT", body: "x" }), kv, up.uploadId);
		const other = fakeServer();
		registerDiscordTools(other.server, { ...props, user: { id: "2", name: "x", login: "x" } }, cfg);
		const res = await other.call("post_message", { channelId: "11111", attachments: [{ uploadId: up.uploadId }] });
		expect(res.isError).toBe(true);
		expect(requests.some((r) => r.method === "POST")).toBe(false);
	});

	it("ファイルが取れない・大きすぎる・指定があいまいなら投稿しない", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		for (const a of [
			{ url: "https://example.com/missing.png" },
			{ url: "https://example.com/big.png" },
			{ url: "ftp://example.com/a.png" },
			{ text: "a", base64: "YQ==" },
			{ filename: "x" },
		]) {
			const res = await call("post_message", { channelId: "11111", attachments: [a] });
			expect(res.isError).toBe(true);
		}
		expect(requests.some((r) => r.method === "POST")).toBe(false);
	});

	it("本文もファイルも無ければ断る", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		const res = await call("post_message", { channelId: "11111" });
		expect(res.isError).toBe(true);
		expect(requests.some((r) => r.method === "POST")).toBe(false);
	});

	it("2000文字を超えると入力の時点で断る", () => {
		const { server, tools } = fakeServer();
		registerDiscordTools(server, props, config);
		expect(() => tools.get("post_message")?.schema.parse({ channelId: "11111", content: "a".repeat(2001) })).toThrow();
	});
});

describe("find_mentions", () => {
	it("メンバーとロールを探し、メンションの書き方を返す", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		const res = await call("find_mentions", { channelId: "11111", query: "お知らせ" });
		expect(JSON.parse(res.content[0].text)).toEqual({
			users: [{ name: "ぼぶ", username: "bob", id: "50001", mention: "<@50001>" }],
			roles: [{ name: "お知らせ係", id: "70001", mention: "<@&70001>" }],
		});
		expect(requests.some((r) => r.path === "/guilds/90000/members/search?query=%E3%81%8A%E7%9F%A5%E3%82%89%E3%81%9B&limit=20")).toBe(true);
	});

	it("メンバーを探すのを断られても、ロールは返し、直し方を伝える", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		const res = await call("find_mentions", { channelId: "11111", query: "forbidden" });
		const out = JSON.parse(res.content[0].text);
		expect(out.users).toEqual([]);
		expect(out.usersNote).toContain("Server Members Intent");
	});

	it("許可していないチャンネルのサーバーは探さない", async () => {
		const { server, call } = fakeServer();
		registerDiscordTools(server, props, config);
		const res = await call("find_mentions", { channelId: "22222", query: "a" });
		expect(res.isError).toBe(true);
		expect(requests.some((r) => r.path.startsWith("/guilds/"))).toBe(false);
	});
});
