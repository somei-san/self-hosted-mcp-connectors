import { describe, expect, it } from "vitest";
import {
	type Change,
	formatPreview,
	parseWritableSections,
	planChanges,
	signPreview,
	toPatchCommands,
	verifyPreview,
} from "../src/onenote/write";
import { PAGE_HTML } from "./fixtures";

describe("planChanges", () => {
	it("段落の置き換えとページ末尾への追記を受け付ける", () => {
		const changes: Change[] = [
			{ action: "replace", targetId: "li:{aaa}{5}", html: "<li>ベンチプレス 62.5kg × 10 × 3</li>" },
			{ action: "append", html: "<p>次回はインクライン</p>" },
		];
		const planned = planChanges(PAGE_HTML, changes);
		expect(planned[0].before).toContain("60kg");
		expect(planned[0].after).toContain("62.5kg");
		const preview = formatPreview(planned);
		expect(preview).toContain("- 前:");
		expect(preview).toContain("+ 後: - ベンチプレス 62.5kg");
		expect(preview).toContain("追記（ページ末尾）");
	});

	it("箇条書きへの追記を受け付ける", () => {
		expect(() =>
			planChanges(PAGE_HTML, [{ action: "append", targetId: "ul:{aaa}{4}", html: "<li>腕立て</li>" }]),
		).not.toThrow();
	});

	it.each<[string, Change, RegExp]>([
		["表の中", { action: "replace", targetId: "p:{aaa}{10}", html: "<p>x</p>" }, /表の中/],
		["表そのもの", { action: "replace", targetId: "table:{aaa}{7}", html: "<p>x</p>" }, /表の中/],
		["表を含むHTML", { action: "append", html: "<table><tr><td>x</td></tr></table>" }, /表・画像/],
		["画像", { action: "append", html: '<img src="x">' }, /表・画像/],
		["空にする（＝削除）", { action: "replace", targetId: "p:{aaa}{3}", html: "<p> </p>" }, /削除/],
		["無い id", { action: "replace", targetId: "p:{nope}", html: "<p>x</p>" }, /見つかりません/],
		["段落への追記", { action: "append", targetId: "p:{aaa}{3}", html: "<p>x</p>" }, /追記できません/],
		["div ごとの置き換え", { action: "replace", targetId: "div:{aaa}{11}", html: "<p>x</p>" }, /div ごと/],
	])("断る: %s", (_name, change, message) => {
		expect(() => planChanges(PAGE_HTML, [change])).toThrow(message);
	});

	it("空と多すぎる変更を断る", () => {
		expect(() => planChanges(PAGE_HTML, [])).toThrow();
		const many = Array.from({ length: 21 }, () => ({ action: "append" as const, html: "<p>x</p>" }));
		expect(() => planChanges(PAGE_HTML, many)).toThrow(/20件/);
	});
});

describe("toPatchCommands", () => {
	it("Graph の PATCH 形式にする", () => {
		expect(
			toPatchCommands([
				{ action: "append", html: "<p>a</p>" },
				{ action: "replace", targetId: "p:{aaa}{3}", html: "<p>b</p>" },
			]),
		).toEqual([
			{ target: "body", action: "append", content: "<p>a</p>" },
			{ target: "p:{aaa}{3}", action: "replace", content: "<p>b</p>" },
		]);
	});
});

describe("確認トークン", () => {
	const key = "k".repeat(64);
	const changes: Change[] = [{ action: "append", html: "<p>a</p>" }];
	const now = 1_800_000_000;

	it("同じ内容なら通る", async () => {
		const t = await signPreview(key, "page1", changes, "2026-12-12T00:00:00Z", now);
		expect(await verifyPreview(key, t, "page1", changes, "2026-12-12T00:00:00Z", now + 60)).toEqual({ ok: true });
	});

	it("中身・ページ・更新日時・鍵が違うと断る", async () => {
		const t = await signPreview(key, "page1", changes, "2026-12-12T00:00:00Z", now);
		const other: Change[] = [{ action: "append", html: "<p>b</p>" }];
		expect((await verifyPreview(key, t, "page1", other, "2026-12-12T00:00:00Z", now)).ok).toBe(false);
		expect((await verifyPreview(key, t, "page2", changes, "2026-12-12T00:00:00Z", now)).ok).toBe(false);
		expect((await verifyPreview(key, t, "page1", changes, "2026-12-12T00:05:00Z", now)).ok).toBe(false);
		expect((await verifyPreview("x".repeat(64), t, "page1", changes, "2026-12-12T00:00:00Z", now)).ok).toBe(false);
	});

	it("期限切れと壊れたトークンを断る", async () => {
		const t = await signPreview(key, "page1", changes, "x", now);
		expect(await verifyPreview(key, t, "page1", changes, "x", now + 16 * 60)).toMatchObject({ ok: false, reason: /期限/ });
		expect((await verifyPreview(key, "garbage", "page1", changes, "x", now)).ok).toBe(false);
	});
});

describe("parseWritableSections", () => {
	it("カンマ区切りを読む", () => {
		expect(parseWritableSections(" a, b ,,")).toEqual(["a", "b"]);
		expect(parseWritableSections("")).toEqual([]);
		expect(parseWritableSections(undefined)).toEqual([]);
	});
});
