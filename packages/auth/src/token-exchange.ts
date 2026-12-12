/**
 * workers-oauth-provider の tokenExchangeCallback。
 *
 * MCPクライアントに発行するアクセストークンの寿命を上流（Microsoft・Googleは約1時間）に合わせ、
 * クライアントがリフレッシュしに来たタイミングで上流のトークンも取り直す。
 * こうしておくと、ツール実行中に上流トークンが切れることがほぼ無くなる。
 */
import type {
	TokenExchangeCallbackOptions,
	TokenExchangeCallbackResult,
} from "@cloudflare/workers-oauth-provider";
import { type AuthEnv, type Props, refreshUpstream, type UpstreamProvider } from "./upstream";

/** 上流の期限より少し早めに切らせるための余裕（秒） */
const MARGIN_SECONDS = 300;

export function makeTokenExchangeCallback<E extends AuthEnv>(provider: UpstreamProvider<E>) {
	return async (
		options: TokenExchangeCallbackOptions<E>,
	): Promise<TokenExchangeCallbackResult | void> => {
		const props = options.props as Props;
		const now = Math.floor(Date.now() / 1000);

		if (options.grantType === "authorization_code") {
			return { accessTokenTTL: Math.max(60, props.upstream.expiresAt - now - MARGIN_SECONDS) };
		}

		if (options.grantType === "refresh_token") {
			const upstream = await refreshUpstream(provider, options.env, props.upstream);
			const newProps: Props = { ...props, upstream };
			return {
				newProps,
				accessTokenTTL: Math.max(60, upstream.expiresAt - now - MARGIN_SECONDS),
			};
		}
	};
}
