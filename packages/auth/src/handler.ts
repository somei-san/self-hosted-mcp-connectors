/**
 * /authorize と /callback を受け持つ Hono アプリ。
 * Cloudflare 公式ひな形（cloudflare/ai の remote-mcp-github-oauth）をもとに、
 * 上流プロバイダーを差し替えられるようにしたもの。各コネクタで共通。
 */
import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { type AuthEnv, buildAuthorizeUrl, exchangeCode, type Props, type UpstreamProvider } from "./upstream";
import {
	addApprovedClient,
	bindStateToSession,
	createOAuthState,
	generateCSRFProtection,
	isClientApproved,
	OAuthError,
	renderApprovalDialog,
	sanitizeText,
	validateCSRFToken,
	validateOAuthState,
} from "./workers-oauth-utils";

export type AuthHandlerOptions = {
	/** 許可されていないアカウントのときに出す、設定の直し方の一言 */
	notAllowedHint?: string;
};

export function createAuthHandler<E extends AuthEnv>(
	provider: UpstreamProvider<E>,
	options: AuthHandlerOptions = {},
) {
	const app = new Hono<{ Bindings: E & { OAUTH_PROVIDER: OAuthHelpers } }>();

	const redirectToUpstream = (
		request: Request,
		env: E,
		stateToken: string,
		headers: Headers = new Headers(),
	) => {
		headers.set(
			"Location",
			buildAuthorizeUrl(provider, env, new URL("/callback", request.url).href, stateToken),
		);
		return new Response(null, { status: 302, headers });
	};

	app.get("/authorize", async (c) => {
		const oauthReqInfo = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
		const { clientId } = oauthReqInfo;
		if (!clientId) return c.text("Invalid request", 400);

		// 一度承認したクライアントは承認画面を飛ばす
		if (await isClientApproved(c.req.raw, clientId, c.env.COOKIE_ENCRYPTION_KEY)) {
			const { stateToken } = await createOAuthState(oauthReqInfo, c.env.OAUTH_KV);
			const { setCookie } = await bindStateToSession(stateToken);
			return redirectToUpstream(c.req.raw, c.env, stateToken, new Headers({ "Set-Cookie": setCookie }));
		}

		const { token: csrfToken, setCookie } = generateCSRFProtection();
		return renderApprovalDialog(c.req.raw, {
			client: await c.env.OAUTH_PROVIDER.lookupClient(clientId),
			csrfToken,
			server: { name: provider.displayName, description: provider.description },
			setCookie,
			state: { oauthReqInfo },
		});
	});

	app.post("/authorize", async (c) => {
		try {
			const formData = await c.req.raw.formData();
			validateCSRFToken(formData, c.req.raw);

			const encodedState = formData.get("state");
			if (!encodedState || typeof encodedState !== "string") {
				return c.text("Missing state in form data", 400);
			}
			let state: { oauthReqInfo?: AuthRequest };
			try {
				state = JSON.parse(atob(encodedState));
			} catch {
				return c.text("Invalid state data", 400);
			}
			if (!state.oauthReqInfo?.clientId) return c.text("Invalid request", 400);

			const approvedClientCookie = await addApprovedClient(
				c.req.raw,
				state.oauthReqInfo.clientId,
				c.env.COOKIE_ENCRYPTION_KEY,
			);
			const { stateToken } = await createOAuthState(state.oauthReqInfo, c.env.OAUTH_KV);
			const { setCookie: sessionBindingCookie } = await bindStateToSession(stateToken);

			const headers = new Headers();
			headers.append("Set-Cookie", approvedClientCookie);
			headers.append("Set-Cookie", sessionBindingCookie);
			return redirectToUpstream(c.req.raw, c.env, stateToken, headers);
		} catch (error) {
			console.error("POST /authorize error:", error);
			if (error instanceof OAuthError) return error.toResponse();
			return c.text("Internal server error", 500);
		}
	});

	/**
	 * 上流からのコールバック。state が KV と Cookie の両方に一致するかを確かめてから
	 * コードをトークンに換え、MCPクライアント向けのトークンを発行して戻す。
	 */
	app.get("/callback", async (c) => {
		let oauthReqInfo: AuthRequest;
		let clearSessionCookie: string;
		try {
			const result = await validateOAuthState(c.req.raw, c.env.OAUTH_KV);
			oauthReqInfo = result.oauthReqInfo;
			clearSessionCookie = result.clearCookie;
		} catch (error) {
			if (error instanceof OAuthError) return error.toResponse();
			return c.text("Internal server error", 500);
		}
		if (!oauthReqInfo.clientId) return c.text("Invalid OAuth request data", 400);

		const upstreamError = c.req.query("error");
		if (upstreamError) {
			return c.text(`Login was cancelled or failed: ${upstreamError}`, 400);
		}
		const code = c.req.query("code");
		if (!code) return c.text("Missing code", 400);

		let props: Props;
		try {
			const upstream = await exchangeCode(
				provider,
				c.env,
				code,
				new URL("/callback", c.req.url).href,
			);
			const user = await provider.fetchUser(upstream.accessToken);
			if (!provider.isAllowed(user, c.env)) {
				return c.html(
					`<p>このアカウント（${sanitizeText(user.login)}）はこのサーバーの利用を許可されていません。</p>` +
						`<p>${sanitizeText(options.notAllowedHint ?? "使う場合は Worker のシークレット ALLOWED_USERS にこのアカウントを足してください。")}</p>`,
					403,
				);
			}
			props = { user, upstream };
		} catch (error) {
			console.error("callback error:", error);
			return c.text("Failed to sign in with the upstream provider", 502);
		}

		const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
			metadata: { label: props.user.name },
			props,
			request: oauthReqInfo,
			scope: oauthReqInfo.scope,
			userId: props.user.id,
		});

		const headers = new Headers({ Location: redirectTo });
		if (clearSessionCookie) headers.set("Set-Cookie", clearSessionCookie);
		return new Response(null, { status: 302, headers });
	});

	return app;
}
