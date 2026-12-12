/**
 * 上流のOAuthプロバイダー（Microsoft・Google・Discord など）を表す共通の型と処理。
 *
 * このWorkerは2つの顔を持つ:
 *   - claude.ai などのMCPクライアントに対しては OAuth サーバー（workers-oauth-provider）
 *   - Microsoft などに対しては OAuth クライアント
 * 上流ごとに違うのは UpstreamProvider の中身だけにして、
 * handler.ts / token-exchange.ts は使い回せるようにしている。
 */
import { OAuthError } from "@cloudflare/workers-oauth-provider";

/** 上流のログインで得たユーザー情報 */
export type UpstreamUser = {
	id: string;
	name: string;
	/** 許可リストとの照合に使う（メールアドレスなど） */
	login: string;
};

/** 上流のトークン一式 */
export type UpstreamTokens = {
	accessToken: string;
	refreshToken?: string;
	/** アクセストークンの期限（UNIX秒） */
	expiresAt: number;
};

/**
 * MCPクライアントに発行するトークンに暗号化して埋め込む情報。
 * ツールからは getMcpAuthContext().props で読める。
 */
export type Props = {
	user: UpstreamUser;
	upstream: UpstreamTokens;
};

/**
 * 認証まわりが Worker の環境に求める最低限の項目。
 * 各コネクタの Env（wrangler types が作る型）はこれを満たしていればよい。
 */
export type AuthEnv = {
	OAUTH_KV: KVNamespace;
	COOKIE_ENCRYPTION_KEY: string;
};

export type UpstreamProvider<E extends AuthEnv = AuthEnv> = {
	/** 承認画面などに出す名前 */
	displayName: string;
	description: string;
	authorizeUrl: (env: E) => string;
	tokenUrl: (env: E) => string;
	clientId: (env: E) => string;
	clientSecret: (env: E) => string;
	scope: string;
	/** 認可URLに足すパラメーター（prompt など） */
	extraAuthorizeParams?: Record<string, string>;
	/** トークン要求・更新時にも scope を送るか（Microsoftは送る） */
	sendScopeOnTokenRequest?: boolean;
	fetchUser: (accessToken: string) => Promise<UpstreamUser>;
	/** ログインを許すユーザーか */
	isAllowed: (user: UpstreamUser, env: E) => boolean;
};

export function buildAuthorizeUrl<E extends AuthEnv>(
	provider: UpstreamProvider<E>,
	env: E,
	redirectUri: string,
	state: string,
): string {
	const url = new URL(provider.authorizeUrl(env));
	url.searchParams.set("client_id", provider.clientId(env));
	url.searchParams.set("redirect_uri", redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", provider.scope);
	url.searchParams.set("state", state);
	for (const [k, v] of Object.entries(provider.extraAuthorizeParams ?? {})) {
		url.searchParams.set(k, v);
	}
	return url.href;
}

type TokenResponse = {
	access_token?: string;
	refresh_token?: string;
	expires_in?: number;
	error?: string;
	error_description?: string;
};

async function requestToken<E extends AuthEnv>(
	provider: UpstreamProvider<E>,
	env: E,
	params: Record<string, string>,
): Promise<{ ok: true; tokens: UpstreamTokens } | { ok: false; status: number; error: string }> {
	const body = new URLSearchParams({
		client_id: provider.clientId(env),
		client_secret: provider.clientSecret(env),
		...params,
	});
	if (provider.sendScopeOnTokenRequest) body.set("scope", provider.scope);

	const resp = await fetch(provider.tokenUrl(env), {
		method: "POST",
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
			Accept: "application/json",
		},
		body: body.toString(),
	});
	const json = (await resp.json().catch(() => ({}))) as TokenResponse;
	if (!resp.ok || !json.access_token) {
		const error = json.error ?? `http_${resp.status}`;
		console.error("upstream token error", resp.status, error, json.error_description);
		return { ok: false, status: resp.status, error };
	}
	return {
		ok: true,
		tokens: {
			accessToken: json.access_token,
			refreshToken: json.refresh_token,
			expiresAt: Math.floor(Date.now() / 1000) + (json.expires_in ?? 3600),
		},
	};
}

/** 認可コードを上流のトークンに交換する */
export async function exchangeCode<E extends AuthEnv>(
	provider: UpstreamProvider<E>,
	env: E,
	code: string,
	redirectUri: string,
): Promise<UpstreamTokens> {
	const result = await requestToken(provider, env, {
		grant_type: "authorization_code",
		code,
		redirect_uri: redirectUri,
	});
	if (!result.ok) throw new Error(`token exchange failed: ${result.error}`);
	return result.tokens;
}

/**
 * 上流のリフレッシュトークンでアクセストークンを取り直す。
 * 回復しようがない失敗は invalid_grant にして、クライアントに再ログインさせる。
 */
export async function refreshUpstream<E extends AuthEnv>(
	provider: UpstreamProvider<E>,
	env: E,
	current: UpstreamTokens,
): Promise<UpstreamTokens> {
	if (!current.refreshToken) {
		throw new OAuthError("invalid_grant", { description: "no upstream refresh token" });
	}
	const result = await requestToken(provider, env, {
		grant_type: "refresh_token",
		refresh_token: current.refreshToken,
	});
	if (!result.ok) {
		if (result.status === 400 || result.status === 401) {
			throw new OAuthError("invalid_grant", { description: `upstream refresh failed: ${result.error}` });
		}
		throw new OAuthError("temporarily_unavailable", {
			description: `upstream refresh failed: ${result.error}`,
			statusCode: 503,
		});
	}
	// 上流がリフレッシュトークンを回さなかった場合は前のものを使い続ける
	return { ...result.tokens, refreshToken: result.tokens.refreshToken ?? current.refreshToken };
}

/**
 * カンマ区切りの許可リスト（ALLOWED_USERS など）に、ユーザーの login か id が入っているか。
 * 大文字・小文字は区別しない。空のリストなら誰も通さない。
 */
export function isInAllowList(user: UpstreamUser, csv: string | undefined): boolean {
	const allowed = (csv || "")
		.split(",")
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);
	return allowed.includes(user.login.toLowerCase()) || allowed.includes(user.id.toLowerCase());
}
