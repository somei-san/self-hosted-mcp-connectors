import { describe, expect, it } from "vitest";
import { htmlToText } from "../src/onenote/html-to-text";
import { PAGE_HTML } from "./fixtures";

describe("htmlToText", () => {
	it("見出し・段落・箇条書き・表を読みやすくする", () => {
		const t = htmlToText(PAGE_HTML);
		expect(t).toContain("# 週の予定");
		expect(t).toContain("準備 5分");
		expect(t).toContain("- りんご 3個 × 120円");
		expect(t).toContain("- パン & バター (朝食用)");
		expect(t).toContain("| 品目");
		expect(t).not.toContain("<");
	});

	it("数値の文字参照を戻す", () => {
		expect(htmlToText("<p>&#x1F4AA;&#26413;</p>")).toBe("💪札");
	});
});
