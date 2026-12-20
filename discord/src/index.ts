import { env } from "cloudflare:workers";
import { createConnectorWorker } from "@mcp-connectors/auth/worker";
import { McpServer } from "@modelcontextprotocol/server";
import { discord } from "./discord";
import { registerDiscordTools } from "./tools";

export default createConnectorWorker<Env>({
	provider: discord,
	// MCPクライアントの接続先URL。発行するトークンはこれに結び付く
	resource: env.MCP_RESOURCE,
	createServer: (props) => {
		const server = new McpServer({ name: "discord-mcp", version: "0.2.0" });
		registerDiscordTools(server, props, env);
		return server;
	},
	authHandler: {
		notAllowedHint: "使う場合は Worker のシークレット ALLOWED_USERS にこの Discord のユーザー ID かユーザー名を足してください。",
	},
});
