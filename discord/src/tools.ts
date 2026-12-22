/**
 * Discord のツール：list_channels、read_messages、find_mentions、post_message。
 * どれも許可したサーバー・チャンネル（ALLOWED_GUILD_IDS・ALLOWED_CHANNEL_IDS）の中だけで動く。
 * どちらも空なら、ツールは何も返さず断る。投稿は Bot の名前で行われ、メンション（@everyone・@here・ロール・ユーザー）は通知する。
 * 投稿にはファイル（画像など）を付けられる。中身は URL・base64・テキストで受け取る（attachments.ts）。
 * 投稿は新しいメッセージを足すだけ（既存のメッセージの編集・削除はしない）なので、既定では確認なしで投稿する。
 * POST_CONFIRMATION=require にすると、投稿の前にクライアント（claude.ai）に確認フォームを出してもらい、
 * 人が「投稿する」を選んだときだけ投稿する。
 */
import type { Props } from "@mcp-connectors/auth";
import { confirmWithUser } from "@mcp-connectors/auth/confirm";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type AttachmentInput, MAX_ATTACHMENTS, resolveAttachments } from "./attachments";
import {
	type Channel,
	createMessage,
	DiscordApiError,
	getChannel,
	getGuild,
	listGuildChannels,
	listGuildRoles,
	listMessages,
	searchGuildMembers,
	TEXT_CHANNEL_TYPES,
} from "./discord-api";
import type { SvgRenderer } from "./svg";
import { createUpload, deleteUpload, type Kv, MAX_UPLOAD_BYTES, takeUpload, UPLOAD_TTL_SECONDS } from "./uploads";
import { isChannelAllowed, isEmpty, MAX_CONTENT, parseAllowlist, summarizeMessages, validateContent } from "./rules";

/** ツールが使う設定（Env のうち必要なものだけ） */
export type ToolConfig = {
	DISCORD_BOT_TOKEN: string;
	ALLOWED_GUILD_IDS?: string;
	ALLOWED_CHANNEL_IDS?: string;
	/**
	 * 投稿の前に人の確認を取るか。
	 * "off"（既定）：確認なしで投稿する（定期実行のタスクなど、人が答えられない場面でも投稿できる）
	 * "require"：確認フォームで「投稿する」が選ばれたときだけ投稿する。確認フォームを出せないクライアントからは投稿しない
	 */
	POST_CONFIRMATION?: string;
	/** アップロードしたファイルの置き場（create_upload_url）。無ければアップロードは使えない */
	OAUTH_KV?: Kv;
	/** MCP の URL（https://<ホスト>/mcp）。アップロード URL のホストに使う */
	MCP_RESOURCE?: string;
};

const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (v: unknown) => text(JSON.stringify(v, null, 2));

async function run<T>(fn: () => Promise<T>) {
	try {
		return await fn();
	} catch (e) {
		const msg =
			e instanceof DiscordApiError && (e.status === 401 || e.status === 403)
				? `Discord に断られました（${e.status}）。Bot のトークン、Bot がそのサーバーに入っているか、チャンネルの権限（チャンネルを見る・メッセージ履歴を読む・メッセージを送信・ファイルを添付・@everyone・@here・すべてのロールにメンション）を確かめてください。` +
					(e.message ? `\n${e.message}` : "")
				: e instanceof Error
					? e.message
					: String(e);
		return { ...text(msg), isError: true };
	}
}

const snowflake = z.string().regex(/^\d{5,25}$/, "Discord の id（数字）");

/** ツールが使う外の機能（テストで差し替える） */
export type ToolDeps = { renderSvg?: SvgRenderer };

export function registerDiscordTools(server: McpServer, props: Props, config: ToolConfig, deps: ToolDeps = {}) {
	const bot = config.DISCORD_BOT_TOKEN;
	const requireConfirmation = config.POST_CONFIRMATION?.trim() === "require";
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
			annotations: READ_ONLY,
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
			annotations: READ_ONLY,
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
		"find_mentions",
		{
			annotations: READ_ONLY,
			description:
				"Find users and roles to mention in a post, in the server of an allowed channel. " +
				"Searches members by the start of their username or server nickname, and roles by name. " +
				"Returns the mention text to put in post_message content (<@userId> for a user, <@&roleId> for a role). " +
				"@everyone and @here need no lookup.",
			inputSchema: z.object({
				channelId: snowflake.describe("Channel id from list_channels (its server is searched)"),
				query: z.string().min(1).max(100).describe("Start of the username / nickname, or part of the role name"),
			}),
		},
		async ({ channelId, query }) =>
			run(async () => {
				const ch = await loadAllowedChannel(channelId);
				const guildId = ch.guild_id as string;
				const q = query.toLowerCase();
				const roles = (await listGuildRoles(bot, guildId))
					.filter((r) => r.name !== "@everyone" && r.name.toLowerCase().includes(q))
					.map((r) => ({ name: r.name, id: r.id, mention: `<@&${r.id}>` }));
				let users: { name: string; username: string; id: string; mention: string; bot?: true }[] = [];
				let usersNote: string | undefined;
				try {
					users = (await searchGuildMembers(bot, guildId, query)).map((m) => ({
						name: m.nick || m.user.global_name || m.user.username,
						username: m.user.username,
						id: m.user.id,
						mention: `<@${m.user.id}>`,
						...(m.user.bot ? { bot: true as const } : {}),
					}));
				} catch (e) {
					if (!(e instanceof DiscordApiError) || e.status !== 403) throw e;
					usersNote =
						"メンバーを探せませんでした（Discord に断られました）。Developer Portal の「Bot → Privileged Gateway Intents」で Server Members Intent をオンにしてください。" +
						"read_messages の authorId からも <@authorId> の形でメンションできます。";
				}
				return json({ users, roles, ...(usersNote ? { usersNote } : {}) });
			}),
	);

	server.registerTool(
		"create_upload_url",
		{
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
			description:
				"Create a one-time upload URL for attaching a file that is too big to pass inline (e.g. a PNG chart made in a code sandbox). " +
				`Send the file there from the sandbox: curl -sS --fail-with-body -X PUT -H 'Content-Type: image/png' --data-binary @chart.png '<url>'. ` +
				`Then call post_message with attachments: [{ uploadId }]. The URL accepts one file (up to ${MAX_UPLOAD_BYTES / 1024 / 1024}MB), ` +
				`expires in ${UPLOAD_TTL_SECONDS / 60} minutes, and the file is deleted after posting. Call once per file. The file is never made public.`,
			inputSchema: z.object({
				filename: z.string().max(100).optional().describe("File name to show in Discord, e.g. chart.png"),
			}),
		},
		async ({ filename }) =>
			run(async () => {
				const kv = config.OAUTH_KV;
				const base = config.MCP_RESOURCE?.replace(/\/mcp\/?$/, "");
				if (!kv || !base) throw new Error("アップロードの置き場が設定されていません。");
				const up = await createUpload(kv, props.user.id, base, filename);
				return json({
					...up,
					howTo: `curl -sS --fail-with-body -X PUT -H 'Content-Type: <MIME type>' --data-binary @<file> '${up.url}'`,
					then: "post_message の attachments に { uploadId } を入れる",
				});
			}),
	);

	const attachmentSchema = z.object({
		filename: z.string().max(100).optional().describe("File name with extension, e.g. photo.png. Taken from the URL if omitted"),
		url: z.string().url().optional().describe("Public http(s) URL the connector downloads the file from"),
		base64: z.string().optional().describe("File content in base64 (a data: URL is also accepted)"),
		text: z.string().optional().describe("Text file content (e.g. .md, .csv). Attached as is"),
		svg: z
			.string()
			.optional()
			.describe(
				"SVG markup to attach as a PNG image (converted inside the connector, nothing is sent to other services). " +
					"Use this to post charts or diagrams as images. Japanese text is drawn with Noto Sans JP. Give the <svg> a width/height or viewBox",
			),
		uploadId: z
			.string()
			.optional()
			.describe("A file sent beforehand to the URL from create_upload_url (for files too big to pass inline, e.g. a PNG made in a sandbox)"),
		width: z.number().int().min(16).max(4096).optional().describe("PNG width in px for svg (default: twice the SVG width)"),
		contentType: z.string().max(100).optional().describe("MIME type, e.g. image/png. Guessed if omitted"),
		description: z.string().max(1024).optional().describe("Alt text"),
	});

	server.registerTool(
		"post_message",
		{
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
			description:
				`Post a message to an allowed Discord channel. It is posted by the connector's bot, not by the user. Max ${MAX_CONTENT} characters. ` +
				"Mentions are notified: write @everyone, @here, <@userId> or <@&roleId> in content (use find_mentions to get ids). " +
				`Attach up to ${MAX_ATTACHMENTS} files (images etc.); give each one exactly one of url, base64, text, svg or uploadId. ` +
				"For a file you have on disk (e.g. a PNG made in a code sandbox), use create_upload_url first and pass its uploadId. " +
				"To post a chart or diagram as an image, draw it as SVG and pass it in svg (it is converted to PNG). " +
				"Only call this when the user asked to post. Pass replyToMessageId to reply to a message (the author is notified).",
			inputSchema: z.object({
				channelId: snowflake.describe("Channel id from list_channels"),
				content: z.string().max(MAX_CONTENT).optional(),
				replyToMessageId: snowflake.optional(),
				attachments: z.array(attachmentSchema).max(MAX_ATTACHMENTS).optional(),
			}),
		},
		async ({ channelId, content, replyToMessageId, attachments }, ctx) =>
			run(async () => {
				const ch = await loadAllowedChannel(channelId);
				const hasFiles = !!attachments?.length;
				if (!hasFiles) validateContent(content ?? "");
				const kv = config.OAUTH_KV;
				const files = hasFiles
					? await resolveAttachments(attachments as AttachmentInput[], {
							renderSvg: deps.renderSvg,
							takeUpload: kv ? (id) => takeUpload(kv, props.user.id, id) : undefined,
						})
					: [];
				if (requireConfirmation) {
					const fileList = files.length ? `\n\n添付：${files.map((f) => f.filename).join("、")}` : "";
					const confirm = confirmWithUser(
						ctx,
						`Discord の #${ch.name ?? channelId} に、Bot の名前で次の内容を投稿します` +
							`${replyToMessageId ? "（返信）" : ""}。\n\n${content ?? ""}${fileList}`,
						{ key: "confirm_post", question: "この内容で投稿しますか", approve: "投稿する", reject: "やめる" },
					);
					if (confirm.kind === "ask") return confirm.result;
					if (confirm.kind === "rejected") return text(`投稿しませんでした。${confirm.reason}`);
					if (confirm.kind === "unsupported") {
						throw new Error(
							"このクライアントは投稿前の確認フォームを出せないため、投稿しませんでした。" +
								"（Worker の変数 POST_CONFIRMATION を off にすると、確認なしで投稿できます）",
						);
					}
				}
				const msg = await createMessage(bot, channelId, { content, replyToMessageId, attachments: files });
				if (kv) {
					for (const a of attachments ?? []) if (a.uploadId) await deleteUpload(kv, a.uploadId);
				}
				const attached = msg.attachments?.length ? `、ファイル ${msg.attachments.length} 個` : "";
				return text(`#${ch.name} に投稿しました（message id: ${msg.id}${attached}）。`);
			}),
	);
}
