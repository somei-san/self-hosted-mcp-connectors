/**
 * Discord の REST API を Bot のトークンで呼ぶ薄いラッパー。
 * 使うのはチャンネル・メッセージの読み取りと、メッセージの投稿だけ。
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
			...(init.body ? { "Content-Type": "application/json" } : {}),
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

export type NewMessage = { content: string; replyToMessageId?: string };

export function createMessage(botToken: string, channelId: string, msg: NewMessage): Promise<Message> {
	return call<Message>(botToken, `/channels/${enc(channelId)}/messages`, {
		method: "POST",
		body: JSON.stringify({
			content: msg.content,
			// @everyone・@here・ロールやユーザーへのメンションで誰かに通知が飛ばないようにする
			allowed_mentions: { parse: [] },
			...(msg.replyToMessageId
				? { message_reference: { message_id: msg.replyToMessageId, fail_if_not_exists: false } }
				: {}),
		}),
	});
}
