/**
 * Microsoft（Entra ID / 個人用Microsoftアカウント）を上流とする設定。
 */
import type { UpstreamProvider, UpstreamUser } from "./auth/upstream";

const loginBase = (env: Env) =>
	`https://login.microsoftonline.com/${encodeURIComponent(env.MS_TENANT || "consumers")}/oauth2/v2.0`;

export const microsoft: UpstreamProvider = {
	displayName: "OneNote MCP",
	description: "Claude から自分の OneNote を読み書きするための MCP サーバーです。",
	authorizeUrl: (env) => `${loginBase(env)}/authorize`,
	tokenUrl: (env) => `${loginBase(env)}/token`,
	clientId: (env) => env.MS_CLIENT_ID,
	clientSecret: (env) => env.MS_CLIENT_SECRET,
	// 書き込みは後で足すが、同意をやり直さずに済むよう最初から ReadWrite を求める
	scope: "openid profile offline_access User.Read Notes.ReadWrite",
	sendScopeOnTokenRequest: true,
	extraAuthorizeParams: { response_mode: "query" },
	fetchUser: async (accessToken): Promise<UpstreamUser> => {
		const resp = await fetch(
			"https://graph.microsoft.com/v1.0/me?$select=id,displayName,userPrincipalName,mail",
			{ headers: { Authorization: `Bearer ${accessToken}` } },
		);
		if (!resp.ok) throw new Error(`GET /me failed: ${resp.status}`);
		const me = (await resp.json()) as {
			id: string;
			displayName?: string;
			userPrincipalName?: string;
			mail?: string | null;
		};
		const login = (me.mail || me.userPrincipalName || me.id).toLowerCase();
		return { id: me.id, name: me.displayName || login, login };
	},
	isAllowed: (user, env) => {
		const allowed = (env.ALLOWED_USERS || "")
			.split(",")
			.map((s) => s.trim().toLowerCase())
			.filter(Boolean);
		return allowed.includes(user.login) || allowed.includes(user.id.toLowerCase());
	},
};
