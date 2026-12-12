import { describe, expect, it } from "vitest";
import { findElementById } from "../src/onenote/page-elements";
import { PAGE_HTML } from "./fixtures";

describe("findElementById", () => {
	it("要素をそのまま切り出す", () => {
		const el = findElementById(PAGE_HTML, "li:{aaa}{6}");
		expect(el?.tag).toBe("li");
		expect(el?.outerHtml).toBe('<li id="li:{aaa}{6}">ディップス &amp; ケーブル <span>(軽め)</span></li>');
		expect(el?.insideTable).toBe(false);
	});

	it("同じタグの入れ子を数える", () => {
		const el = findElementById(PAGE_HTML, "div:{aaa}{11}");
		expect(el?.outerHtml).toBe('<div id="div:{aaa}{11}"><div id="div:{aaa}{12}"><p id="p:{aaa}{13}">メモ</p></div></div>');
	});

	it("表の中かどうかを見分ける", () => {
		expect(findElementById(PAGE_HTML, "p:{aaa}{10}")?.insideTable).toBe(true);
		expect(findElementById(PAGE_HTML, "p:{aaa}{13}")?.insideTable).toBe(false);
	});

	it("空要素と、見つからない場合", () => {
		expect(findElementById(PAGE_HTML, "br:{aaa}{14}")?.tag).toBe("br");
		expect(findElementById(PAGE_HTML, "p:{nope}")).toBeNull();
	});

	it("id の正規表現の特殊文字をそのまま扱う", () => {
		// {3} が繰り返し指定として解釈されないこと
		expect(findElementById(PAGE_HTML, "p:{aaa}{3}")?.outerHtml).toBe('<p id="p:{aaa}{3}">ウォームアップ&nbsp;5分</p>');
	});
});
