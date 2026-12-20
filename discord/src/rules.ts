/**
 * どのチャンネルを使ってよいかなど、API を呼ばずに決まること。
 */
import type { Channel, Message } from "./discord-api";
import { TEXT_CHANNEL_TYPES } from "./discord-api";

export function parseIdList(csv: string | undefined): string[] {
	return (csv || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

export type Allowlist = { guilds: string[]; channels: string[] };

export function parseAllowlist(env: { ALLOWED_GUILD_IDS?: string; ALLOWED_CHANNEL_IDS?: string }): Allowlist {
	return { guilds: parseIdList(env.ALLOWED_GUILD_IDS), channels: parseIdList(env.ALLOWED_CHANNEL_IDS) };
}

export function isEmpty(a: Allowlist): boolean {
	return a.guilds.length === 0 && a.channels.length === 0;
}

/**
 * 使ってよいチャンネルか。次のどれかに当てはまり、かつテキストのチャンネル（スレッドを含む）であること。
 *   - チャンネルの id が ALLOWED_CHANNEL_IDS にある
 *   - スレッドで、親チャンネルが ALLOWED_CHANNEL_IDS にある
 *   - サーバー（guild）が ALLOWED_GUILD_IDS にある（そのサーバーの、Bot が見えるチャンネルすべて）
 * DM（guild_id が無いもの）は使わない。
 */
export function isChannelAllowed(a: Allowlist, ch: Channel): boolean {
	if (!TEXT_CHANNEL_TYPES.has(ch.type) || !ch.guild_id) return false;
	if (a.guilds.includes(ch.guild_id)) return true;
	if (a.channels.includes(ch.id)) return true;
	return !!ch.parent_id && ch.type >= 10 && a.channels.includes(ch.parent_id);
}

/** Discord のメッセージの上限 */
export const MAX_CONTENT = 2000;

export function validateContent(content: string): string {
	const trimmed = content.trim();
	if (!trimmed) throw new Error("空のメッセージは投稿できません。");
	if (content.length > MAX_CONTENT) {
		throw new Error(`メッセージが長すぎます（${content.length}文字、上限 ${MAX_CONTENT}文字）。分けて投稿してください。`);
	}
	return content;
}

/** Claude に返す形。古い順に並べ、読むのに要るものだけにする */
export function summarizeMessages(messages: Message[]) {
	return [...messages]
		.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
		.map((m) => ({
			id: m.id,
			at: m.timestamp,
			author: m.author.global_name || m.author.username,
			authorId: m.author.id,
			...(m.author.bot ? { bot: true } : {}),
			content: m.content,
			...(m.message_reference?.message_id ? { replyTo: m.message_reference.message_id } : {}),
			...(m.mentions?.length
				? { mentions: m.mentions.map((u) => ({ name: u.global_name || u.username, id: u.id })) }
				: {}),
			...(m.attachments?.length ? { attachments: m.attachments.map((x) => ({ filename: x.filename, url: x.url })) } : {}),
			...(m.embeds?.length
				? { embeds: m.embeds.map((e) => [e.title, e.description].filter(Boolean).join(" — ")) }
				: {}),
			...(m.edited_timestamp ? { edited: true } : {}),
		}));
}
