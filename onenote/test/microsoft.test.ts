import { afterEach, describe, expect, it, vi } from "vitest";
import { microsoft } from "../src/microsoft";

afterEach(() => vi.unstubAllGlobals());

const stubMe = (body: unknown) => vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body)));

describe("microsoft.fetchUser", () => {
	it("mail があれば小文字にして login にする", async () => {
		stubMe({ id: "abc", displayName: "Me", userPrincipalName: "upn@example.com", mail: "Me@Example.com" });
		expect(await microsoft.fetchUser("t")).toEqual({ id: "abc", name: "Me", login: "me@example.com" });
	});
	it("mail が無ければ userPrincipalName を使う", async () => {
		stubMe({ id: "abc", userPrincipalName: "UPN@Example.com", mail: null });
		expect((await microsoft.fetchUser("t")).login).toBe("upn@example.com");
	});
});

describe("microsoft の許可リスト", () => {
	const env = { ALLOWED_USERS: "me@example.com" } as Env;
	it("リストにあるアカウントだけ通す", () => {
		expect(microsoft.isAllowed({ id: "1", name: "", login: "me@example.com" }, env)).toBe(true);
		expect(microsoft.isAllowed({ id: "1", name: "", login: "other@example.com" }, env)).toBe(false);
	});
	it("リストが空なら誰も通さない", () => {
		expect(microsoft.isAllowed({ id: "1", name: "", login: "me@example.com" }, { ALLOWED_USERS: "" } as Env)).toBe(false);
	});
});
