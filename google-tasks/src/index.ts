import { env } from "cloudflare:workers";
import { createConnectorWorker } from "@mcp-connectors/auth/worker";
import { McpServer } from "@modelcontextprotocol/server";
import { google } from "./google";
import { registerTasksTools } from "./tools";

export default createConnectorWorker<Env>({
	provider: google,
	// MCPクライアントの接続先URL。発行するトークンはこれに結び付く
	resource: env.MCP_RESOURCE,
	createServer: (props) => {
		const server = new McpServer({ name: "google-tasks-mcp", version: "0.1.0" });
		registerTasksTools(server, props, env);
		return server;
	},
	authHandler: {
		notAllowedHint: "使う場合は Worker のシークレット ALLOWED_USERS にこの Google アカウントのメールアドレスを足してください。",
	},
});
