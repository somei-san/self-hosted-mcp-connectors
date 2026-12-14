import { describe, expect, it } from "vitest";
import {
	type Change,
	formatPreview,
	pageTitleFromHtml,
	pageVersion,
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
			{ action: "replace", targetId: "li:{aaa}{5}", html: "<li>りんご 5個 × 120円</li>" },
			{ action: "append", html: "<p>次回はインクライン</p>" },
		];
		const planned = planChanges(PAGE_HTML, changes);
		expect(planned[0].before).toContain("3個");
		expect(planned[0].after).toContain("5個");
		const preview = formatPreview(planned);
		expect(preview).toContain("- 前:");
		expect(preview).toContain("+ 後: - りんご 5個");
		expect(preview).toContain("追記（ページ末尾）");
	});

	it("箇条書きへの追記を受け付ける", () => {
		expect(() =>
			planChanges(PAGE_HTML, [{ action: "append", targetId: "ul:{aaa}{4}", html: "<li>腕立て</li>" }]),
		).not.toThrow();
	});

	it("段落・項目の前後への挿入と、div・リストの先頭への追加を受け付ける", () => {
		const planned = planChanges(PAGE_HTML, [
			{ action: "insert", targetId: "p:{aaa}{3}", position: "before", html: "<p>ウォームアップ</p>" },
			{ action: "insert", targetId: "li:{aaa}{5}", html: "<li>バナナ</li>" },
			{ action: "prepend", targetId: "ul:{aaa}{4}", html: "<li>水</li>" },
			{ action: "prepend", targetId: "div:{aaa}{1}", html: "<p>今週のメモ</p>" },
		]);
		const preview = formatPreview(planned);
		expect(preview).toContain("挿入（p:{aaa}{3} の前）");
		expect(preview).toContain("基準: 準備 5分");
		expect(preview).toContain("挿入（li:{aaa}{5} の後）");
		expect(preview).toContain("先頭に追加（ul:{aaa}{4}）");
	});

	it("タイトルの設定を受け付け、前後を出す", () => {
		const planned = planChanges(PAGE_HTML, [{ action: "set_title", title: " 来週の予定 " }]);
		expect(formatPreview(planned)).toContain("- 前: 週の予定");
		expect(formatPreview(planned)).toContain("+ 後: 来週の予定");
		const untitled = PAGE_HTML.replace("<title>週の予定</title>", "<title></title>");
		expect(planChanges(untitled, [{ action: "set_title", title: "x" }])[0].before).toBe("(タイトルなし)");
	});

	it("replace の targetId に title を指定しても、タイトルの設定として扱う", () => {
		const change: Change = { action: "replace", targetId: "title", html: "<p>テスト</p>" };
		const planned = planChanges(PAGE_HTML, [change]);
		expect(formatPreview(planned)).toContain("タイトルの設定");
		expect(formatPreview(planned)).toContain("+ 後: テスト");
		expect(toPatchCommands([change])).toEqual([{ target: "title", action: "replace", content: "テスト" }]);
		expect(() => planChanges(PAGE_HTML, [{ action: "replace", targetId: "title", html: "<p> </p>" }])).toThrow(/消す/);
	});

	it.each<[string, Change, RegExp]>([
		["表の中への挿入", { action: "insert", targetId: "p:{aaa}{10}", html: "<p>x</p>" }, /表の中/],
		["div の前後への挿入", { action: "insert", targetId: "div:{aaa}{11}", html: "<p>x</p>" }, /div の前後/],
		["項目の隣に段落", { action: "insert", targetId: "li:{aaa}{5}", html: "<p>x</p>" }, /<li>/],
		["段落の隣に項目", { action: "insert", targetId: "p:{aaa}{3}", html: "<li>x</li>" }, /<li>/],
		["段落の先頭へ追加", { action: "prepend", targetId: "p:{aaa}{3}", html: "<p>x</p>" }, /先頭には入れられません/],
		["空のタイトル", { action: "set_title", title: "  " }, /消す/],
		["HTMLのタイトル", { action: "set_title", title: "<b>x</b>" }, /1行の文字/],
		["改行のあるタイトル", { action: "set_title", title: "a\nb" }, /1行の文字/],
	])("断る: %s", (_name, change, message) => {
		expect(() => planChanges(PAGE_HTML, [change])).toThrow(message);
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

	it("挿入・先頭への追加・タイトルを Graph の形にする", () => {
		expect(
			toPatchCommands([
				{ action: "insert", targetId: "p:{aaa}{3}", position: "before", html: "<p>a</p>" },
				{ action: "insert", targetId: "p:{aaa}{3}", html: "<p>b</p>" },
				{ action: "prepend", targetId: "ul:{aaa}{4}", html: "<li>c</li>" },
				{ action: "set_title", title: " d " },
			]),
		).toEqual([
			{ target: "p:{aaa}{3}", action: "insert", position: "before", content: "<p>a</p>" },
			{ target: "p:{aaa}{3}", action: "insert", position: "after", content: "<p>b</p>" },
			{ target: "ul:{aaa}{4}", action: "prepend", content: "<li>c</li>" },
			{ target: "title", action: "replace", content: "d" },
		]);
	});
});

describe("ページのタイトルと版", () => {
	it("HTML の <title> を本当のタイトルとして読む", () => {
		expect(pageTitleFromHtml(PAGE_HTML)).toBe("週の予定");
		expect(pageTitleFromHtml("<html><head><title></title></head></html>")).toBe("");
		expect(pageTitleFromHtml("<title>A &amp; B</title>")).toBe("A & B");
	});

	it("更新日時が同じでも、本文が変われば版が変わる", async () => {
		const a = await pageVersion("2026-12-13T00:00:00Z", PAGE_HTML);
		expect(await pageVersion("2026-12-13T00:00:00Z", PAGE_HTML)).toBe(a);
		expect(await pageVersion("2026-12-13T00:00:00Z", PAGE_HTML.replace("3個", "4個"))).not.toBe(a);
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

	it("挿入の位置が違うと断る", async () => {
		const after: Change[] = [{ action: "insert", targetId: "p:1", position: "after", html: "<p>a</p>" }];
		const before: Change[] = [{ action: "insert", targetId: "p:1", position: "before", html: "<p>a</p>" }];
		const t = await signPreview(key, "page1", after, "v", now);
		expect((await verifyPreview(key, t, "page1", after, "v", now)).ok).toBe(true);
		expect((await verifyPreview(key, t, "page1", before, "v", now)).ok).toBe(false);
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
