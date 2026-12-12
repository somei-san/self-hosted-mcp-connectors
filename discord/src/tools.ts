/**
 * Discord のツール：list_channels、read_messages、post_message。
 * どれも許可したサーバー・チャンネル（ALLOWED_GUILD_IDS・ALLOWED_CHANNEL_IDS）の中だけで動く。
 * どちらも空なら、ツールは何も返さず断る。投稿は Bot の名前で行われ、メンションの通知は飛ばさない。
 */
import type { Props } from "@mcp-connectors/auth";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	type Channel,
	createMessage,
	DiscordApiError,
	getChannel,
	getGuild,
	listGuildChannels,
	listMessages,
	TEXT_CHANNEL_TYPES,
} from "./discord-api";
import { isChannelAllowed, isEmpty, MAX_CONTENT, parseAllowlist, summarizeMessages, validateContent } from "./rules";

/** ツールが使う設定（Env のうち必要なものだけ） */
export type ToolConfig = {
	DISCORD_BOT_TOKEN: string;
	ALLOWED_GUILD_IDS?: string;
	ALLOWED_CHANNEL_IDS?: string;
};

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (v: unknown) => text(JSON.stringify(v, null, 2));

async function run<T>(fn: () => Promise<T>) {
	try {
		return await fn();
	} catch (e) {
		const msg =
			e instanceof DiscordApiError && (e.status === 401 || e.status === 403)
				? `Discord に断られました（${e.status}）。Bot のトークン、Bot がそのサーバーに入っているか、チャンネルの権限（チャンネルを見る・メッセージ履歴を読む・メッセージを送信）を確かめてください。`
				: e instanceof Error
					? e.message
					: String(e);
		return { ...text(msg), isError: true };
	}
}

const snowflake = z.string().regex(/^\d{5,25}$/, "Discord の id（数字）");

export function registerDiscordTools(server: McpServer, _props: Props, config: ToolConfig) {
	const bot = config.DISCORD_BOT_TOKEN;
	const allow = parseAllowlist(config);

	const loadAllowedChannel = async (channelId: string): Promise<Channel> => {
		if (isEmpty(allow)) throw new Error("使えるサーバー・チャンネルが設定されていません（ALLOWED_GUILD_IDS・ALLOWED_CHANNEL_IDS）。");
		const ch = await getChannel(bot, channelId);
		if (!isChannelAllowed(allow, ch)) {
			throw new Error(`このチャンネル（${ch.name ?? channelId}）は使えるように設定されていません。`);
		}
		return ch;
	};

	server.registerTool(
		"list_channels",
		{
			description:
				"List the Discord text channels this connector may read and post in (only the servers/channels the owner allowed). " +
				"Returns server name, channel id, name and topic.",
			inputSchema: z.object({}),
		},
		async () =>
			run(async () => {
				if (isEmpty(allow)) throw new Error("使えるサーバー・チャンネルが設定されていません（ALLOWED_GUILD_IDS・ALLOWED_CHANNEL_IDS）。");
				const channels = new Map<string, Channel>();
				for (const guildId of allow.guilds) {
					for (const ch of await listGuildChannels(bot, guildId)) channels.set(ch.id, ch);
				}
				for (const id of allow.channels) {
					if (!channels.has(id)) channels.set(id, await getChannel(bot, id));
				}
				const guildNames = new Map<string, string>();
				for (const ch of channels.values()) {
					if (ch.guild_id && !guildNames.has(ch.guild_id)) {
						guildNames.set(ch.guild_id, (await getGuild(bot, ch.guild_id)).name);
					}
				}
				return json(
					[...channels.values()]
						.filter((ch) => TEXT_CHANNEL_TYPES.has(ch.type) && isChannelAllowed(allow, ch))
						.sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
						.map((ch) => ({
							server: guildNames.get(ch.guild_id ?? "") ?? ch.guild_id,
							id: ch.id,
							name: ch.name,
							...(ch.topic ? { topic: ch.topic } : {}),
						})),
				);
			}),
	);

	server.registerTool(
		"read_messages",
		{
			description:
				"Read recent messages in an allowed Discord channel, oldest first. Use 'before' (a message id) to page further back, " +
				"or 'after' to get only newer messages.",
			inputSchema: z.object({
				channelId: snowflake.describe("Channel id from list_channels"),
				limit: z.number().int().min(1).max(100).default(30),
				before: snowflake.optional().describe("Only messages older than this message id"),
				after: snowflake.optional().describe("Only messages newer than this message id"),
			}),
		},
		async ({ channelId, limit, before, after }) =>
			run(async () => {
				const ch = await loadAllowedChannel(channelId);
				const messages = await listMessages(bot, channelId, { limit, before, after });
				return json({ channel: ch.name, messages: summarizeMessages(messages) });
			}),
	);

	server.registerTool(
		"post_message",
		{
			description:
				`Post a message to an allowed Discord channel. It is posted by the connector's bot, not by the user. Max ${MAX_CONTENT} characters. ` +
				"Mentions (@everyone, @here, users, roles) are not notified. Confirm the exact text with the user before posting. " +
				"Pass replyToMessageId to reply to a message.",
			inputSchema: z.object({
				channelId: snowflake.describe("Channel id from list_channels"),
				content: z.string().min(1).max(MAX_CONTENT),
				replyToMessageId: snowflake.optional(),
			}),
		},
		async ({ channelId, content, replyToMessageId }) =>
			run(async () => {
				const ch = await loadAllowedChannel(channelId);
				const msg = await createMessage(bot, channelId, { content: validateContent(content), replyToMessageId });
				return text(`#${ch.name} に投稿しました（message id: ${msg.id}）。`);
			}),
	);
}
