import { afterEach, describe, expect, it, vi } from "vitest";
import { google } from "../src/google";

afterEach(() => vi.unstubAllGlobals());

const stubUserinfo = (body: unknown) =>
	vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body)));

describe("google.fetchUser", () => {
	it("確認済みのメールアドレスを login にする", async () => {
		stubUserinfo({ sub: "123", email: "Me@Example.com", email_verified: true, name: "Me" });
		expect(await google.fetchUser("t")).toEqual({ id: "123", name: "Me", login: "me@example.com" });
	});
	it("未確認のメールアドレスは使わず sub にする", async () => {
		stubUserinfo({ sub: "123", email: "me@example.com", email_verified: false });
		expect((await google.fetchUser("t")).login).toBe("123");
	});
});

describe("google の設定", () => {
	it("リフレッシュトークンをもらう設定と Tasks の scope", () => {
		expect(google.extraAuthorizeParams).toMatchObject({ access_type: "offline", prompt: "consent" });
		expect(google.scope.split(" ")).toContain("https://www.googleapis.com/auth/tasks");
	});
	it("許可リスト", () => {
		const env = { ALLOWED_USERS: "me@example.com" } as Env;
		expect(google.isAllowed({ id: "1", name: "", login: "me@example.com" }, env)).toBe(true);
		expect(google.isAllowed({ id: "1", name: "", login: "other@example.com" }, env)).toBe(false);
	});
});
