/**
 * Discord を上流とする設定。
 *
 * Discord へのログイン（scope は identify だけ）は「誰が使っているか」を確かめるためだけに使う。
 * メッセージの読み書きは、ユーザーのトークンではなく Bot のトークン（DISCORD_BOT_TOKEN）で行う
 * （Discord のユーザー向け OAuth にはメッセージを読み書きする scope が無いため）。
 * https://discord.com/developers/docs/topics/oauth2
 */
import { isInAllowList, type UpstreamProvider, type UpstreamUser } from "@mcp-connectors/auth";

export const DISCORD_API = "https://discord.com/api/v10";

export const discord: UpstreamProvider<Env> = {
	displayName: "Discord MCP",
	description: "Claude から、許可した Discord のチャンネルのメッセージを読んだり投稿したりするための MCP サーバーです。",
	authorizeUrl: () => "https://discord.com/oauth2/authorize",
	tokenUrl: () => `${DISCORD_API}/oauth2/token`,
	clientId: (env) => env.DISCORD_CLIENT_ID,
	clientSecret: (env) => env.DISCORD_CLIENT_SECRET,
	scope: "identify",
	extraAuthorizeParams: { prompt: "none" },
	fetchUser: async (accessToken): Promise<UpstreamUser> => {
		const resp = await fetch(`${DISCORD_API}/users/@me`, {
			headers: { Authorization: `Bearer ${accessToken}` },
		});
		if (!resp.ok) throw new Error(`GET /users/@me failed: ${resp.status}`);
		const me = (await resp.json()) as { id: string; username: string; global_name?: string | null };
		// ALLOWED_USERS には Discord のユーザー ID（変わらない）か、ユーザー名を入れる
		return { id: me.id, name: me.global_name || me.username, login: me.username.toLowerCase() };
	},
	isAllowed: (user, env) => isInAllowList(user, env.ALLOWED_USERS),
};
