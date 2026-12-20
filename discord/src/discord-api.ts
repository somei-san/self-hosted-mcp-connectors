/**
 * Discord の REST API を Bot のトークンで呼ぶ薄いラッパー。
 * 使うのはチャンネル・メッセージ・メンバー・ロールの読み取りと、メッセージの投稿（添付ファイル付きも）だけ。
 * https://discord.com/developers/docs/resources/message
 */
import { DISCORD_API } from "./discord";

export class DiscordApiError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

export type Channel = {
	id: string;
	type: number;
	name?: string;
	guild_id?: string;
	parent_id?: string | null;
	topic?: string | null;
	position?: number;
};

export type Guild = { id: string; name: string };

export type Message = {
	id: string;
	channel_id: string;
	content: string;
	timestamp: string;
	edited_timestamp?: string | null;
	author: { id: string; username: string; global_name?: string | null; bot?: boolean };
	mentions?: { id: string; username: string; global_name?: string | null }[];
	attachments?: { filename: string; url: string }[];
	embeds?: { title?: string; description?: string }[];
	referenced_message?: Message | null;
	message_reference?: { message_id?: string };
};

/** テキストとして読み書きできるチャンネルの種類 */
export const TEXT_CHANNEL_TYPES = new Set([
	0, // GUILD_TEXT
	5, // GUILD_ANNOUNCEMENT
	10, // ANNOUNCEMENT_THREAD
	11, // PUBLIC_THREAD
	12, // PRIVATE_THREAD
]);

async function call<T>(botToken: string, path: string, init: RequestInit = {}): Promise<T> {
	const resp = await fetch(`${DISCORD_API}${path}`, {
		...init,
		headers: {
			...(init.headers as Record<string, string>),
			Authorization: `Bot ${botToken}`,
			// FormData のときは fetch が multipart の境界つきで Content-Type を付ける
			...(typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
		},
	});
	if (!resp.ok) {
		const text = await resp.text().catch(() => "");
		if (resp.status === 429) {
			const retry = resp.headers.get("Retry-After");
			throw new DiscordApiError(429, `Discord の回数制限にかかりました。${retry ? `${retry}秒後に` : "少し待ってから"}やり直してください。`);
		}
		throw new DiscordApiError(resp.status, `Discord ${resp.status}: ${text.slice(0, 500)}`);
	}
	return (await resp.json()) as T;
}

const enc = encodeURIComponent;

export function getChannel(botToken: string, channelId: string): Promise<Channel> {
	return call<Channel>(botToken, `/channels/${enc(channelId)}`);
}

export function getGuild(botToken: string, guildId: string): Promise<Guild> {
	return call<Guild>(botToken, `/guilds/${enc(guildId)}`);
}

export function listGuildChannels(botToken: string, guildId: string): Promise<Channel[]> {
	return call<Channel[]>(botToken, `/guilds/${enc(guildId)}/channels`);
}

export type ListMessagesOptions = { limit?: number; before?: string; after?: string };

/** 新しい順で返る（Discord の仕様） */
export function listMessages(botToken: string, channelId: string, opts: ListMessagesOptions = {}): Promise<Message[]> {
	const q = new URLSearchParams({ limit: String(opts.limit ?? 50) });
	if (opts.before) q.set("before", opts.before);
	if (opts.after) q.set("after", opts.after);
	return call<Message[]>(botToken, `/channels/${enc(channelId)}/messages?${q}`);
}

export type Member = {
	user: { id: string; username: string; global_name?: string | null; bot?: boolean };
	nick?: string | null;
};

export type Role = { id: string; name: string; managed?: boolean };

/** ユーザー名・ニックネームの前方一致で探す */
export function searchGuildMembers(botToken: string, guildId: string, query: string, limit = 20): Promise<Member[]> {
	const q = new URLSearchParams({ query, limit: String(limit) });
	return call<Member[]>(botToken, `/guilds/${enc(guildId)}/members/search?${q}`);
}

export function listGuildRoles(botToken: string, guildId: string): Promise<Role[]> {
	return call<Role[]>(botToken, `/guilds/${enc(guildId)}/roles`);
}

export type NewAttachment = { filename: string; data: Uint8Array; contentType?: string; description?: string };

export type NewMessage = { content?: string; replyToMessageId?: string; attachments?: NewAttachment[] };

/** 投稿の本文（JSON）。添付があるときは payload_json として multipart で送る */
export function messagePayload(msg: NewMessage) {
	return {
		...(msg.content ? { content: msg.content } : {}),
		// @everyone・@here・ロール・ユーザーへのメンションも、返信先の人も、通知する
		allowed_mentions: { parse: ["everyone", "roles", "users"], replied_user: true },
		...(msg.replyToMessageId
			? { message_reference: { message_id: msg.replyToMessageId, fail_if_not_exists: false } }
			: {}),
		...(msg.attachments?.length
			? {
					attachments: msg.attachments.map((a, i) => ({
						id: i,
						filename: a.filename,
						...(a.description ? { description: a.description } : {}),
					})),
				}
			: {}),
	};
}

export function createMessage(botToken: string, channelId: string, msg: NewMessage): Promise<Message> {
	const payload = messagePayload(msg);
	let body: string | FormData;
	if (msg.attachments?.length) {
		const form = new FormData();
		form.append("payload_json", JSON.stringify(payload));
		msg.attachments.forEach((a, i) => {
			form.append(`files[${i}]`, new Blob([a.data], { type: a.contentType || "application/octet-stream" }), a.filename);
		});
		body = form;
	} else {
		body = JSON.stringify(payload);
	}
	return call<Message>(botToken, `/channels/${enc(channelId)}/messages`, { method: "POST", body });
}
