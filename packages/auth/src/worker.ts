/**
 * コネクタの Worker 本体を組み立てる。
 *
 * どのコネクタも「claude.ai に対しては OAuth サーバー、上流に対しては OAuth クライアント、
 * /mcp で MCP サーバー」という同じ形なので、違うのは上流の設定とツールだけにしてある。
 *
 * 使い方（各コネクタの src/index.ts）:
 *   import { env } from "cloudflare:workers";
 *   export default createConnectorWorker({
 *     provider: google,
 *     resource: env.MCP_RESOURCE,
 *     createServer: (props) => { const s = new McpServer(...); registerTools(s, props, env); return s; },
 *   });
 */
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import type { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { type AuthHandlerOptions, createAuthHandler } from "./handler";
import { makeTokenExchangeCallback } from "./token-exchange";
import type { AuthEnv, Props, UpstreamProvider } from "./upstream";

export type ConnectorWorkerOptions<E extends AuthEnv> = {
	provider: UpstreamProvider<E>;
	/** MCPクライアントの接続先URL（MCP_RESOURCE）。発行するトークンはこれに結び付く */
	resource: string;
	/** ログイン済みのユーザー情報からMCPサーバーを作る（リクエストごとに呼ばれる） */
	createServer: (props: Props) => McpServer;
	/** ログインしていないとき用のサーバー（ふつうは来ない。省略時はツール無し） */
	createAnonymousServer?: () => McpServer;
	authHandler?: AuthHandlerOptions;
};

export function createConnectorWorker<E extends AuthEnv>(options: ConnectorWorkerOptions<E>) {
	const mcpHandler = createMcpHandler(() => {
		const props = getMcpAuthContext()?.props as Props | undefined;
		if (props) return options.createServer(props);
		if (options.createAnonymousServer) return options.createAnonymousServer();
		throw new Error("unauthenticated MCP request");
	});

	return new OAuthProvider<E>({
		apiHandler: {
			fetch(request: Request, bindings: E, ctx: ExecutionContext) {
				return mcpHandler(request, bindings, ctx);
			},
		},
		apiRoute: "/mcp",
		authorizeEndpoint: "/authorize",
		clientRegistrationEndpoint: "/register",
		tokenEndpoint: "/token",
		// Hono アプリは ExportedHandler と同じ形だが、型がそのままでは合わない
		defaultHandler: createAuthHandler(options.provider, options.authHandler) as any,
		tokenExchangeCallback: makeTokenExchangeCallback(options.provider),
		resourceMetadata: { resource: options.resource },
	});
}
