import { env } from "cloudflare:workers";
import { createConnectorWorker } from "@mcp-connectors/auth/worker";
import { McpServer } from "@modelcontextprotocol/server";
import { microsoft } from "./microsoft";
import { registerOneNoteTools } from "./onenote/tools";

export default createConnectorWorker<Env>({
	provider: microsoft,
	// MCPクライアントの接続先URL。発行するトークンはこれに結び付く
	resource: env.MCP_RESOURCE,
	createServer: (props) => {
		const server = new McpServer({ name: "onenote-mcp", version: "0.1.0" });
		registerOneNoteTools(server, props, env);
		return server;
	},
	authHandler: {
		notAllowedHint: "使う場合は Worker のシークレット ALLOWED_USERS にこのアドレスを足してください。",
	},
});
