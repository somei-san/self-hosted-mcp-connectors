import { afterEach, describe, expect, it, vi } from "vitest";
import { discord } from "../src/discord";

afterEach(() => vi.unstubAllGlobals());

describe("discord.fetchUser", () => {
	it("id と小文字のユーザー名、表示名を返す", async () => {
		vi.stubGlobal("fetch", async () =>
			new Response(JSON.stringify({ id: "123456", username: "alice", global_name: "Alice" })),
		);
		expect(await discord.fetchUser("t")).toEqual({ id: "123456", name: "Alice", login: "alice" });
	});
});

describe("discord の設定", () => {
	it("ログインは identify だけ（メッセージは Bot で扱う）", () => {
		expect(discord.scope).toBe("identify");
	});
	it("ユーザー ID でもユーザー名でも許可できる", () => {
		const env = { ALLOWED_USERS: "123456" } as Env;
		expect(discord.isAllowed({ id: "123456", name: "", login: "x" }, env)).toBe(true);
		expect(discord.isAllowed({ id: "9", name: "", login: "x" }, env)).toBe(false);
	});
});
