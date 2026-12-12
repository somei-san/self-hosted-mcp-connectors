import { env } from "cloudflare:workers";
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { createAuthHandler } from "./auth/handler";
import { makeTokenExchangeCallback } from "./auth/token-exchange";
import type { Props } from "./auth/upstream";
import { microsoft } from "./microsoft";
import { registerOneNoteTools } from "./onenote/tools";

function createServer() {
	const server = new McpServer({ name: "onenote-mcp", version: "0.1.0" });
	const props = getMcpAuthContext()?.props as Props | undefined;
	if (props) registerOneNoteTools(server, props, env);
	return server;
}

const mcpHandler = createMcpHandler(createServer);

export default new OAuthProvider<Env>({
	apiHandler: {
		fetch(request: Request, bindings: Env, ctx: ExecutionContext) {
			return mcpHandler(request, bindings, ctx);
		},
	} satisfies ExportedHandler<Env>,
	apiRoute: "/mcp",
	authorizeEndpoint: "/authorize",
	clientRegistrationEndpoint: "/register",
	tokenEndpoint: "/token",
	defaultHandler: createAuthHandler(microsoft) as any,
	tokenExchangeCallback: makeTokenExchangeCallback(microsoft),
	// MCPクライアントの接続先URL。発行するトークンはこれに結び付く
	resourceMetadata: { resource: env.MCP_RESOURCE },
});
