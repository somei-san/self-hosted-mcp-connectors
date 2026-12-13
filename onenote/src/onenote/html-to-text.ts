/**
 * OneNote ページのHTMLを、Claude が読みやすい簡単なテキストにする。
 * 完全な変換ではなく、見出し・段落・箇条書き・表の形が分かる程度にとどめる。
 */
const ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
};

export function decodeEntities(s: string): string {
	return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
		if (e[0] === "#") {
			const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
			return Number.isFinite(code) ? String.fromCodePoint(code) : m;
		}
		return ENTITIES[e.toLowerCase()] ?? m;
	});
}

export function htmlToText(html: string): string {
	let s = html;
	s = s.replace(/<head[\s\S]*?<\/head>/gi, "");
	s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "");
	s = s.replace(/<h([1-6])[^>]*>/gi, (_m, n: string) => `\n${"#".repeat(Number(n))} `);
	s = s.replace(/<\/h[1-6]>/gi, "\n");
	s = s.replace(/<li[^>]*>/gi, "\n- ");
	s = s.replace(/<tr[^>]*>/gi, "\n|");
	s = s.replace(/<t[dh][^>]*>/gi, " ");
	s = s.replace(/<\/t[dh]>/gi, " |");
	s = s.replace(/<br\s*\/?>/gi, "\n");
	s = s.replace(/<\/(p|div|ul|ol|table)>/gi, "\n");
	s = s.replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, "[画像: $1]");
	s = s.replace(/<img[^>]*>/gi, "[画像]");
	s = s.replace(/<[^>]+>/g, "");
	s = decodeEntities(s);
	s = s
		.split("\n")
		.map((l) => l.replace(/[ \t]+/g, " ").trimEnd())
		.join("\n");
	return s.replace(/\n{3,}/g, "\n\n").trim();
}
