/**
 * Google（Google アカウント）を上流とする設定。
 * https://developers.google.com/identity/protocols/oauth2/web-server
 */
import { isInAllowList, type UpstreamProvider, type UpstreamUser } from "@mcp-connectors/auth";

/** Google Tasks の読み書き。削除もできる scope だが、このコネクタには削除のツールを置かない */
export const TASKS_SCOPE = "https://www.googleapis.com/auth/tasks";

export const google: UpstreamProvider<Env> = {
	displayName: "Google ToDo MCP",
	description: "Claude から自分の Google ToDo リスト（Google Tasks）を読み書きするための MCP サーバーです。",
	authorizeUrl: () => "https://accounts.google.com/o/oauth2/v2/auth",
	tokenUrl: () => "https://oauth2.googleapis.com/token",
	clientId: (env) => env.GOOGLE_CLIENT_ID,
	clientSecret: (env) => env.GOOGLE_CLIENT_SECRET,
	scope: `openid email profile ${TASKS_SCOPE}`,
	// リフレッシュトークンをもらうために offline、毎回確実にもらうために consent
	extraAuthorizeParams: { access_type: "offline", prompt: "consent", include_granted_scopes: "false" },
	fetchUser: async (accessToken): Promise<UpstreamUser> => {
		const resp = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
			headers: { Authorization: `Bearer ${accessToken}` },
		});
		if (!resp.ok) throw new Error(`GET userinfo failed: ${resp.status}`);
		const me = (await resp.json()) as { sub: string; email?: string; email_verified?: boolean; name?: string };
		// 確認されていないメールアドレスでは許可リストと照らさない（id で許可するのは可）
		const login = me.email && me.email_verified ? me.email.toLowerCase() : me.sub;
		return { id: me.sub, name: me.name || login, login };
	},
	isAllowed: (user, env) => isInAllowList(user, env.ALLOWED_USERS),
};
