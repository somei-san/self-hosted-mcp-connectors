import { describe, expect, it } from "vitest";
import type { Message } from "../src/discord-api";
import { isChannelAllowed, parseAllowlist, summarizeMessages, validateContent } from "../src/rules";

const allow = parseAllowlist({ ALLOWED_GUILD_IDS: "G1", ALLOWED_CHANNEL_IDS: " C1 , C2 " });

describe("isChannelAllowed", () => {
	it("許可したサーバーのテキストチャンネルはすべて可", () => {
		expect(isChannelAllowed(allow, { id: "X", type: 0, guild_id: "G1" })).toBe(true);
	});
	it("許可したチャンネルは別サーバーでも可、それ以外は不可", () => {
		expect(isChannelAllowed(allow, { id: "C2", type: 0, guild_id: "G9" })).toBe(true);
		expect(isChannelAllowed(allow, { id: "C3", type: 0, guild_id: "G9" })).toBe(false);
	});
	it("許可したチャンネルのスレッドは可", () => {
		expect(isChannelAllowed(allow, { id: "T1", type: 11, guild_id: "G9", parent_id: "C1" })).toBe(true);
	});
	it("ボイス・カテゴリ・DM は不可", () => {
		expect(isChannelAllowed(allow, { id: "C1", type: 2, guild_id: "G9" })).toBe(false);
		expect(isChannelAllowed(allow, { id: "C1", type: 4, guild_id: "G9" })).toBe(false);
		expect(isChannelAllowed(allow, { id: "C1", type: 1 })).toBe(false);
	});
	it("カテゴリの下のチャンネル（parent_id がカテゴリ）は、カテゴリの id では許可されない", () => {
		expect(isChannelAllowed(allow, { id: "X", type: 0, guild_id: "G9", parent_id: "C1" })).toBe(false);
	});
});

describe("validateContent", () => {
	it("空と長すぎるものは断る", () => {
		expect(() => validateContent("  ")).toThrow("空");
		expect(() => validateContent("あ".repeat(2001))).toThrow("長すぎ");
		expect(validateContent("ok")).toBe("ok");
	});
});

describe("summarizeMessages", () => {
	it("古い順に並べ、要るものだけにする", () => {
		const base = { channel_id: "C1", timestamp: "t", author: { id: "u", username: "alice" } };
		const msgs: Message[] = [
			{ ...base, id: "200", content: "2", message_reference: { message_id: "100" }, attachments: [{ filename: "a.png", url: "x" }] },
			{ ...base, id: "100", content: "1", author: { id: "b", username: "bot", bot: true } },
		];
		expect(summarizeMessages(msgs)).toEqual([
			{ id: "100", at: "t", author: "bot", authorId: "b", bot: true, content: "1" },
			{
				id: "200",
				at: "t",
				author: "alice",
				authorId: "u",
				content: "2",
				replyTo: "100",
				attachments: [{ filename: "a.png", url: "x" }],
			},
		]);
	});
});
