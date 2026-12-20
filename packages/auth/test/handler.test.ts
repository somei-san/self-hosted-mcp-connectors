import type { AuthRequest, ClientInfo } from "@cloudflare/workers-oauth-provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuthHandler } from "../src/handler";
import { type AuthEnv, isInAllowList, type UpstreamProvider, type UpstreamUser } from "../src/upstream";
import { addApprovedClient, sanitizeText } from "../src/workers-oauth-utils";

// ログインの流れ（承認画面 → 上流へ → コールバック）を、KV と OAuthProvider を偽物にして通しで確かめる。
// 上流のトークンエンドポイントは fetch の差し替えで返す。

type TestEnv = AuthEnv & { ALLOWED_USERS: string };

const ORIGIN = "https://w.example";
const SECRET = "cookie-secret";

let upstreamUser: UpstreamUser;

const provider: UpstreamProvider<TestEnv> = {
	displayName: "Test",
	description: "test",
	authorizeUrl: () => "https://idp.example/authorize",
	tokenUrl: () => "https://idp.example/token",
	clientId: () => "cid",
	clientSecret: () => "csecret",
	scope: "a b",
	fetchUser: async () => upstreamUser,
	isAllowed: (user, e) => isInAllowList(user, e.ALLOWED_USERS),
};

const oauthReqInfo: AuthRequest = {
	responseType: "code",
	clientId: "client-1",
	redirectUri: "https://claude.example/cb",
	scope: ["mcp"],
	state: "client-state",
};

function makeKv() {
	const store = new Map<string, string>();
	const kv = {
		get: vi.fn(async (key: string) => store.get(key) ?? null),
		put: vi.fn(async (key: string, value: string) => {
			store.set(key, value);
		}),
		delete: vi.fn(async (key: string) => {
			store.delete(key);
		}),
	};
	return { kv: kv as unknown as KVNamespace, store };
}

let store: Map<string, string>;
let completeAuthorization: ReturnType<typeof vi.fn>;
let env: TestEnv & { OAUTH_PROVIDER: any };
const app = createAuthHandler(provider, { notAllowedHint: "ALLOWED_USERS に足してください" });

beforeEach(() => {
	const made = makeKv();
	store = made.store;
	completeAuthorization = vi.fn(async () => ({ redirectTo: "https://claude.example/cb?code=mcp-code" }));
	env = {
		OAUTH_KV: made.kv,
		COOKIE_ENCRYPTION_KEY: SECRET,
		ALLOWED_USERS: "alice@example.com",
		OAUTH_PROVIDER: {
			parseAuthRequest: vi.fn(async () => oauthReqInfo),
			lookupClient: vi.fn(async (): Promise<Partial<ClientInfo>> => ({ clientId: "client-1", clientName: "Claude" })),
			completeAuthorization,
		},
	};
	upstreamUser = { id: "u1", name: "Alice", login: "alice@example.com" };
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function request(path: string, init: RequestInit = {}) {
	return app.fetch(new Request(`${ORIGIN}${path}`, init), env);
}

/** Set-Cookie から「名前=値」だけを取り出す */
function cookiePair(res: Response, name: string) {
	const found = res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
	return found?.split(";")[0];
}

async function csrfFromDialog() {
	const res = await request("/authorize");
	const html = await res.text();
	const token = html.match(/name="csrf_token" value="([^"]+)"/)?.[1];
	const state = html.match(/name="state" value="([^"]+)"/)?.[1];
	return { res, token: token!, state: state!, cookie: cookiePair(res, "__Host-CSRF_TOKEN")! };
}

/** 承認画面で「許可」を押したところまで進め、上流へのリダイレクトを返す */
async function approve() {
	const { token, state, cookie } = await csrfFromDialog();
	const form = new FormData();
	form.set("csrf_token", token);
	form.set("state", state);
	return request("/authorize", { method: "POST", body: form, headers: { Cookie: cookie } });
}

function mockTokenEndpoint(status = 200) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () =>
			new Response(JSON.stringify({ access_token: "at", refresh_token: "rt", expires_in: 3600 }), { status }),
		),
	);
}

/** 承認から上流のコールバックまで進める */
async function callback(query: Record<string, string>, cookieOverride?: string) {
	const approved = await approve();
	const location = new URL(approved.headers.get("Location")!);
	const stateToken = location.searchParams.get("state")!;
	const params = new URLSearchParams({ state: stateToken, ...query });
	const cookie = cookieOverride ?? cookiePair(approved, "__Host-CONSENTED_STATE")!;
	const res = await request(`/callback?${params}`, { headers: { Cookie: cookie } });
	return { res, stateToken, cookie };
}

describe("GET /authorize", () => {
	it("初めてのクライアントには承認画面を出し、CSRF の Cookie を付ける", async () => {
		const { res, token, cookie } = await csrfFromDialog();
		expect(res.status).toBe(200);
		expect(token).toBeTruthy();
		expect(cookie).toBe(`__Host-CSRF_TOKEN=${token}`);
		expect(res.headers.get("X-Frame-Options")).toBe("DENY");
	});

	it("クライアント名などは HTML としてエスケープして出す", async () => {
		env.OAUTH_PROVIDER.lookupClient = vi.fn(async () => ({
			clientId: "client-1",
			clientName: '<script>alert("x")</script>',
		}));
		const html = await (await request("/authorize")).text();
		expect(html).not.toContain('<script>alert("x")</script>');
		expect(html).toContain("&lt;script&gt;");
	});

	it("一度承認したクライアントは、承認画面を飛ばして上流へ送る", async () => {
		const approvedCookie = (await addApprovedClient(new Request(ORIGIN), "client-1", SECRET)).split(";")[0];
		const res = await request("/authorize", { headers: { Cookie: approvedCookie } });
		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toMatch(/^https:\/\/idp\.example\/authorize\?/);
		expect(cookiePair(res, "__Host-CONSENTED_STATE")).toBeTruthy();
	});

	it("別の鍵で署名した・書き換えた承認済みの Cookie は信じない", async () => {
		const other = (await addApprovedClient(new Request(ORIGIN), "client-1", "other-secret")).split(";")[0];
		expect((await request("/authorize", { headers: { Cookie: other } })).status).toBe(200);

		// 署名はそのままで、中身だけ別のクライアントに差し替える
		const mine = (await addApprovedClient(new Request(ORIGIN), "client-2", SECRET)).split(";")[0];
		const [sig] = mine.substring("__Host-APPROVED_CLIENTS=".length).split(".");
		const forged = `__Host-APPROVED_CLIENTS=${sig}.${btoa(JSON.stringify(["client-1"]))}`;
		expect((await request("/authorize", { headers: { Cookie: forged } })).status).toBe(200);
	});

	it("clientId が無ければ 400", async () => {
		env.OAUTH_PROVIDER.parseAuthRequest = vi.fn(async () => ({ ...oauthReqInfo, clientId: "" }));
		expect((await request("/authorize")).status).toBe(400);
	});
});

describe("POST /authorize（承認画面の「許可」）", () => {
	it("CSRF が合えば、state を KV に置き、Cookie に結び付けて上流へ送る", async () => {
		const res = await approve();
		expect(res.status).toBe(302);
		const location = new URL(res.headers.get("Location")!);
		expect(location.origin + location.pathname).toBe("https://idp.example/authorize");
		expect(location.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/callback`);
		const stateToken = location.searchParams.get("state")!;
		expect(JSON.parse(store.get(`oauth:state:${stateToken}`)!)).toEqual(oauthReqInfo);
		expect(cookiePair(res, "__Host-APPROVED_CLIENTS")).toBeTruthy();
		expect(cookiePair(res, "__Host-CONSENTED_STATE")).toBeTruthy();
	});

	it("CSRF のトークンが無い・Cookie が無い・食い違うときは 400 で断る", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { token, state, cookie } = await csrfFromDialog();
		const post = (fields: Record<string, string>, cookieHeader?: string) => {
			const form = new FormData();
			for (const [k, v] of Object.entries(fields)) form.set(k, v);
			return request("/authorize", {
				method: "POST",
				body: form,
				headers: cookieHeader ? { Cookie: cookieHeader } : {},
			});
		};
		expect((await post({ state }, cookie)).status).toBe(400);
		expect((await post({ csrf_token: token, state })).status).toBe(400);
		expect((await post({ csrf_token: "other", state }, cookie)).status).toBe(400);
		expect(store.size).toBe(0);
	});

	it("state が壊れていれば 400", async () => {
		const { token, cookie } = await csrfFromDialog();
		const form = new FormData();
		form.set("csrf_token", token);
		form.set("state", "not-base64-json");
		const res = await request("/authorize", { method: "POST", body: form, headers: { Cookie: cookie } });
		expect(res.status).toBe(400);
	});
});

describe("GET /callback", () => {
	it("許可されたアカウントなら、トークンを発行して claude.ai へ戻し、state を使い捨てる", async () => {
		mockTokenEndpoint();
		const { res, stateToken, cookie } = await callback({ code: "upstream-code" });
		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe("https://claude.example/cb?code=mcp-code");
		expect(cookiePair(res, "__Host-CONSENTED_STATE")).toBe("__Host-CONSENTED_STATE=");
		expect(completeAuthorization).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: "u1",
				request: oauthReqInfo,
				props: expect.objectContaining({
					user: upstreamUser,
					upstream: expect.objectContaining({ accessToken: "at", refreshToken: "rt" }),
				}),
			}),
		);
		expect(store.has(`oauth:state:${stateToken}`)).toBe(false);

		// 同じ state をもう一度使っても通らない
		const replay = await request(`/callback?state=${stateToken}&code=upstream-code`, { headers: { Cookie: cookie } });
		expect(replay.status).toBe(400);
		expect(completeAuthorization).toHaveBeenCalledTimes(1);
	});

	it("許可されていないアカウントは 403 で断り、名前はエスケープして出す", async () => {
		mockTokenEndpoint();
		upstreamUser = { id: "u2", name: "Mallory", login: "<b>mallory</b>" };
		const { res } = await callback({ code: "upstream-code" });
		expect(res.status).toBe(403);
		const html = await res.text();
		expect(html).toContain("&lt;b&gt;mallory&lt;/b&gt;");
		expect(html).not.toContain("<b>mallory</b>");
		expect(html).toContain("ALLOWED_USERS に足してください");
		expect(completeAuthorization).not.toHaveBeenCalled();
	});

	it("セッションの Cookie が無い・別の state のものなら 400（CSRF 対策）", async () => {
		mockTokenEndpoint();
		const missing = await callback({ code: "c" }, "");
		expect(missing.res.status).toBe(400);
		const other = await callback({ code: "c" }, `__Host-CONSENTED_STATE=${"0".repeat(64)}`);
		expect(other.res.status).toBe(400);
		expect(completeAuthorization).not.toHaveBeenCalled();
	});

	it("KV に無い state は 400", async () => {
		const res = await request("/callback?state=unknown&code=c", {
			headers: { Cookie: `__Host-CONSENTED_STATE=${"0".repeat(64)}` },
		});
		expect(res.status).toBe(400);
		expect((await request("/callback?code=c")).status).toBe(400);
	});

	it("上流でキャンセルされた・コードが無いときは 400", async () => {
		mockTokenEndpoint();
		expect((await callback({ error: "access_denied" })).res.status).toBe(400);
		expect((await callback({})).res.status).toBe(400);
		expect(completeAuthorization).not.toHaveBeenCalled();
	});

	it("上流でトークンに換えられなければ 502", async () => {
		mockTokenEndpoint(400);
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { res } = await callback({ code: "bad" });
		expect(res.status).toBe(502);
		expect(completeAuthorization).not.toHaveBeenCalled();
	});
});

describe("sanitizeText", () => {
	it("HTML の特殊文字をエスケープする", () => {
		expect(sanitizeText(`<a href="x" onclick='y'>&</a>`)).toBe(
			"&lt;a href=&quot;x&quot; onclick=&#039;y&#039;&gt;&amp;&lt;/a&gt;",
		);
	});
});
