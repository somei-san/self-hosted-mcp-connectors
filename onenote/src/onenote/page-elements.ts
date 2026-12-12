/**
 * OneNote ページHTML（includeIDs=true で取ったもの）から、id で要素を探す。
 * Workers でもテストでも動くよう、DOM を使わず開始タグと終了タグを数えて切り出す。
 * OneNote が返すHTMLは整形済みなので、これで足りる。
 */
const VOID_TAGS = new Set(["br", "img", "hr", "input", "meta", "link", "col", "area", "base", "wbr", "object"]);

export type FoundElement = {
	tag: string;
	outerHtml: string;
	/** 表（table）の中にあるか。表の中は書き換えない方針 */
	insideTable: boolean;
};

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findElementById(html: string, id: string): FoundElement | null {
	const open = new RegExp(`<([a-zA-Z][a-zA-Z0-9]*)\\b[^>]*\\bid="${escapeRegExp(id)}"[^>]*>`);
	const m = open.exec(html);
	if (!m) return null;
	const tag = m[1].toLowerCase();
	const start = m.index;

	const before = html.slice(0, start);
	const tablesOpen = (before.match(/<table\b/gi) ?? []).length;
	const tablesClosed = (before.match(/<\/table>/gi) ?? []).length;
	const insideTable = tablesOpen > tablesClosed;

	if (VOID_TAGS.has(tag) || m[0].endsWith("/>")) {
		return { tag, outerHtml: m[0], insideTable };
	}

	// 同じタグの入れ子を数えて、対応する終了タグを探す
	const re = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, "gi");
	re.lastIndex = start + m[0].length;
	let depth = 1;
	let t: RegExpExecArray | null;
	while ((t = re.exec(html))) {
		if (t[1] === "/") depth--;
		else if (t[2] !== "/") depth++;
		if (depth === 0) {
			return { tag, outerHtml: html.slice(start, t.index + t[0].length), insideTable };
		}
	}
	return null;
}
