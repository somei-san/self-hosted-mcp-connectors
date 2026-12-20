import { env } from "cloudflare:workers";
import { createConnectorWorker } from "@mcp-connectors/auth/worker";
import { McpServer } from "@modelcontextprotocol/server";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import { discord } from "./discord";
import { createSvgRenderer } from "./svg";
import { registerDiscordTools } from "./tools";

const renderSvg = createSvgRenderer(() => resvgWasm);

export default createConnectorWorker<Env>({
	provider: discord,
	// MCPクライアントの接続先URL。発行するトークンはこれに結び付く
	resource: env.MCP_RESOURCE,
	createServer: (props) => {
		const server = new McpServer({ name: "discord-mcp", version: "0.3.0" });
		registerDiscordTools(server, props, env, { renderSvg });
		return server;
	},
	authHandler: {
		notAllowedHint: "使う場合は Worker のシークレット ALLOWED_USERS にこの Discord のユーザー ID かユーザー名を足してください。",
	},
});
