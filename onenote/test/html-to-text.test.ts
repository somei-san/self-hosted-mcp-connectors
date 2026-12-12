import { describe, expect, it } from "vitest";
import { htmlToText } from "../src/onenote/html-to-text";
import { PAGE_HTML } from "./fixtures";

describe("htmlToText", () => {
	it("見出し・段落・箇条書き・表を読みやすくする", () => {
		const t = htmlToText(PAGE_HTML);
		expect(t).toContain("# Day A 胸・三頭");
		expect(t).toContain("ウォームアップ 5分");
		expect(t).toContain("- ベンチプレス 60kg × 10 × 3");
		expect(t).toContain("- ディップス & ケーブル (軽め)");
		expect(t).toContain("| 種目");
		expect(t).not.toContain("<");
	});

	it("数値の文字参照を戻す", () => {
		expect(htmlToText("<p>&#x1F4AA;&#26413;</p>")).toBe("💪札");
	});
});
