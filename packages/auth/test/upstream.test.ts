import { OAuthError } from "@cloudflare/workers-oauth-provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTokenExchangeCallback } from "../src/token-exchange";
import {
	type AuthEnv,
	buildAuthorizeUrl,
	exchangeCode,
	isInAllowList,
	type Props,
	refreshUpstream,
	type UpstreamProvider,
} from "../src/upstream";

type TestEnv = AuthEnv & { CLIENT_ID: string; CLIENT_SECRET: string; ALLOWED_USERS: string };

const env = {
	OAUTH_KV: {} as KVNamespace,
	COOKIE_ENCRYPTION_KEY: "k",
	CLIENT_ID: "cid",
	CLIENT_SECRET: "secret",
	ALLOWED_USERS: "Alice@Example.com, 12345",
} satisfies TestEnv;

const provider: UpstreamProvider<TestEnv> = {
	displayName: "Test",
	description: "test",
	authorizeUrl: () => "https://idp.example/authorize",
	tokenUrl: () => "https://idp.example/token",
	clientId: (e) => e.CLIENT_ID,
	clientSecret: (e) => e.CLIENT_SECRET,
	scope: "a b",
	extraAuthorizeParams: { prompt: "consent" },
	fetchUser: async () => ({ id: "1", name: "n", login: "l" }),
	isAllowed: (user, e) => isInAllowList(user, e.ALLOWED_USERS),
};

function mockFetch(status: number, body: unknown) {
	const fn = vi.fn(async () => new Response(JSON.stringify(body), { status }));
	vi.stubGlobal("fetch", fn);
	return fn;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("buildAuthorizeUrl", () => {
	it("必要なパラメーターと追加パラメーターを付ける", () => {
		const url = new URL(buildAuthorizeUrl(provider, env, "https://w.example/callback", "st"));
		expect(url.origin + url.pathname).toBe("https://idp.example/authorize");
		expect(Object.fromEntries(url.searchParams)).toEqual({
			client_id: "cid",
			redirect_uri: "https://w.example/callback",
			response_type: "code",
			scope: "a b",
			state: "st",
			prompt: "consent",
		});
	});
});

describe("isInAllowList", () => {
	it("login・id のどちらでも、大文字小文字を無視して照合する", () => {
		expect(isInAllowList({ id: "x", name: "", login: "alice@example.com" }, env.ALLOWED_USERS)).toBe(true);
		expect(isInAllowList({ id: "12345", name: "", login: "bob" }, env.ALLOWED_USERS)).toBe(true);
		expect(isInAllowList({ id: "x", name: "", login: "bob" }, env.ALLOWED_USERS)).toBe(false);
	});
	it("空なら誰も通さない", () => {
		expect(isInAllowList({ id: "", name: "", login: "" }, "")).toBe(false);
		expect(isInAllowList({ id: "a", name: "", login: "a" }, undefined)).toBe(false);
	});
});

describe("exchangeCode", () => {
	it("コードをトークンに換え、期限を計算する", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
		const fetch = mockFetch(200, { access_token: "at", refresh_token: "rt", expires_in: 3600 });
		const tokens = await exchangeCode(provider, env, "code1", "https://w.example/callback");
		expect(tokens).toEqual({
			accessToken: "at",
			refreshToken: "rt",
			expiresAt: Date.parse("2026-01-01T01:00:00Z") / 1000,
		});
		const body = new URLSearchParams((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
		expect(body.get("grant_type")).toBe("authorization_code");
		expect(body.get("client_secret")).toBe("secret");
		expect(body.has("scope")).toBe(false);
	});
	it("失敗したら例外", async () => {
		mockFetch(400, { error: "invalid_grant" });
		await expect(exchangeCode(provider, env, "c", "r")).rejects.toThrow("invalid_grant");
	});
});

describe("refreshUpstream", () => {
	const current = { accessToken: "old", refreshToken: "rt-old", expiresAt: 0 };

	it("リフレッシュトークンが回らなければ前のものを使い続ける", async () => {
		mockFetch(200, { access_token: "new", expires_in: 60 });
		const tokens = await refreshUpstream(provider, env, current);
		expect(tokens.accessToken).toBe("new");
		expect(tokens.refreshToken).toBe("rt-old");
	});
	it("400 は invalid_grant（再ログインさせる）", async () => {
		mockFetch(400, { error: "invalid_grant" });
		await expect(refreshUpstream(provider, env, current)).rejects.toMatchObject({ code: "invalid_grant" });
	});
	it("500 は一時的な失敗", async () => {
		mockFetch(500, {});
		await expect(refreshUpstream(provider, env, current)).rejects.toMatchObject({
			code: "temporarily_unavailable",
		});
	});
	it("リフレッシュトークンが無ければ invalid_grant", async () => {
		await expect(refreshUpstream(provider, env, { accessToken: "a", expiresAt: 0 })).rejects.toBeInstanceOf(
			OAuthError,
		);
	});
});

describe("makeTokenExchangeCallback", () => {
	const props: Props = {
		user: { id: "1", name: "n", login: "l" },
		upstream: { accessToken: "a", refreshToken: "r", expiresAt: 0 },
	};

	it("初回は上流の期限より5分早く切れるようにする", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
		const now = Date.now() / 1000;
		const cb = makeTokenExchangeCallback(provider);
		const result = await cb({
			grantType: "authorization_code",
			props: { ...props, upstream: { ...props.upstream, expiresAt: now + 3600 } },
			env,
		} as never);
		expect(result).toEqual({ accessTokenTTL: 3300 });
	});
	it("リフレッシュ時は上流も更新して props を差し替える", async () => {
		mockFetch(200, { access_token: "new", refresh_token: "r2", expires_in: 3600 });
		const cb = makeTokenExchangeCallback(provider);
		const result = await cb({ grantType: "refresh_token", props, env } as never);
		expect(result && "newProps" in result && (result.newProps as Props).upstream.accessToken).toBe("new");
	});
});
