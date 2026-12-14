/**
 * OneNote ページへの書き込み（控えめ版）。
 *
 * 方針
 *   - 書けるのは WRITABLE_SECTION_IDS に挙げたセクションのページだけ
 *   - 削除はしない。できるのは「追記（append / prepend）」「挿入（insert）」「要素の置き換え（replace）」
 *     「タイトルの設定（set_title）」だけ。Graph に移動の操作は無く、移動は挿入＋削除になるので扱わない
 *   - 置き換え後の中身が空になる変更は削除とみなして断る
 *   - 表（table）は Graph でセル単位に更新できず、個人アカウントでは表の書き込みが
 *     壊れる報告もあるので、表の中の要素や表を含むHTMLは扱わない
 *   - 書く前に必ずプレビューを返し、そのとき発行した確認トークンが無いと書かない。
 *     トークンには変更内容とページの版（最終更新日時と本文の要約値）を含めるので、
 *     プレビュー後に中身を変えたり、ページが他で更新されたりすると書き込みは断られる
 */
import { findElementById } from "./page-elements";
import { decodeEntities, htmlToText } from "./html-to-text";

export type InsertPosition = "before" | "after";

export type Change =
	| { action: "append"; html: string; targetId?: string }
	| { action: "prepend"; html: string; targetId: string }
	| { action: "insert"; html: string; targetId: string; position?: InsertPosition }
	| { action: "replace"; targetId: string; html: string }
	| { action: "set_title"; title: string };

/** Graph の PATCH /pages/{id}/content に送るコマンド */
export type PatchCommand = {
	target: string;
	action: "append" | "prepend" | "insert" | "replace";
	content: string;
	position?: InsertPosition;
};

export type PlannedChange = {
	change: Change;
	before: string;
	after: string;
};

/** 追記先にしてよい要素（子要素を持てるもの） */
const APPEND_TARGET_TAGS = new Set(["div", "ul", "ol"]);
const TITLE_MAX_LENGTH = 200;

/** ページHTMLの <title>（本当のタイトル）。空なら ""。
 *  Graph の一覧やページ情報の title は、タイトルが空だと本文の先頭の行を返すので、そちらは当てにしない（#26） */
export function pageTitleFromHtml(pageHtml: string): string {
	const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(pageHtml);
	return m ? decodeEntities(m[1]).trim() : "";
}

/** Graph の書き方にならって replace の targetId に "title" を指定したものも、タイトルの設定として扱う */
function isTitleReplace(c: Change): boolean {
	return c.action === "replace" && c.targetId === "title";
}

function titleOf(c: Change): string {
	if (c.action === "set_title") return c.title.trim();
	return "html" in c ? htmlToText(c.html).trim() : "";
}

/** 挿入する中身の先頭の要素が li か */
function startsWithLi(html: string): boolean {
	return /^\s*<li\b/i.test(html);
}
/** 渡されたHTMLに含めてはいけないもの */
const FORBIDDEN_CONTENT = /<\s*(table|tr|td|th|img|object|iframe|script|style|input)\b/i;

export function parseWritableSections(value: string | undefined): string[] {
	return (value ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

/**
 * 変更を検証し、ページのHTMLをもとに「前」と「後」を組み立てる。
 * 問題があれば理由を並べて投げる。
 */
export function planChanges(pageHtml: string, changes: Change[]): PlannedChange[] {
	if (changes.length === 0) throw new Error("変更が1つもありません。");
	if (changes.length > 20) throw new Error("一度に送れる変更は20件までです。");

	const errors: string[] = [];
	const planned: PlannedChange[] = [];

	changes.forEach((change, i) => {
		const n = `変更${i + 1}`;
		if (change.action === "set_title" || isTitleReplace(change)) {
			const title = titleOf(change);
			if (!title) {
				errors.push(`${n}: タイトルが空です（タイトルを消す変更はできません）。`);
			} else if (/[<>\r\n]/.test(title)) {
				errors.push(`${n}: タイトルは1行の文字だけにしてください（HTMLや改行は使えません）。`);
			} else if (title.length > TITLE_MAX_LENGTH) {
				errors.push(`${n}: タイトルが長すぎます（${TITLE_MAX_LENGTH}文字まで）。`);
			} else {
				planned.push({ change, before: pageTitleFromHtml(pageHtml) || "(タイトルなし)", after: title });
			}
			return;
		}
		if (FORBIDDEN_CONTENT.test(change.html)) {
			errors.push(`${n}: 表・画像・スクリプトなどを含むHTMLは書き込めません。`);
			return;
		}
		const afterText = htmlToText(change.html);
		if (!afterText) {
			errors.push(`${n}: 中身が空です（削除になる変更はできません）。`);
			return;
		}

		if (change.action === "append" && !change.targetId) {
			planned.push({ change, before: "(ページ末尾)", after: afterText });
			return;
		}

		const targetId = change.targetId as string;
		const el = findElementById(pageHtml, targetId);
		if (!el) {
			errors.push(`${n}: id "${targetId}" の要素がページに見つかりません（get_page の html 形式で id を確かめてください）。`);
			return;
		}
		if (el.insideTable || el.tag === "table") {
			errors.push(`${n}: 表の中の要素は書き換えられません。`);
			return;
		}
		if (change.action === "append" && !APPEND_TARGET_TAGS.has(el.tag)) {
			errors.push(`${n}: <${el.tag}> には追記できません（追記先は div・ul・ol か、ページ末尾）。`);
			return;
		}
		if (change.action === "prepend" && !APPEND_TARGET_TAGS.has(el.tag)) {
			errors.push(`${n}: <${el.tag}> の先頭には入れられません（先頭に入れられるのは div・ul・ol）。前に入れるなら insert を使ってください。`);
			return;
		}
		if (change.action === "replace" && (el.tag === "body" || el.tag === "div")) {
			errors.push(`${n}: ページ全体や div ごとの置き換えはできません。段落や箇条書きの項目を指定してください。`);
			return;
		}
		if (change.action === "insert") {
			if (el.tag === "body" || el.tag === "div") {
				errors.push(`${n}: div の前後には挿入できません。段落や箇条書きの項目の前後を指定するか、div への追記（append / prepend）を使ってください。`);
				return;
			}
			if (el.tag === "li" && !startsWithLi(change.html)) {
				errors.push(`${n}: 箇条書きの項目の前後に入れるときは <li>...</li> を渡してください。`);
				return;
			}
			if (el.tag !== "li" && startsWithLi(change.html)) {
				errors.push(`${n}: <li> は箇条書きの項目の前後にだけ入れられます（箇条書きの中に入れるなら ul・ol への append / prepend）。`);
				return;
			}
		}
		planned.push({ change, before: htmlToText(el.outerHtml) || "(空)", after: afterText });
	});

	if (errors.length) throw new Error(errors.join("\n"));
	return planned;
}

export function toPatchCommands(changes: Change[]): PatchCommand[] {
	return changes.map((c): PatchCommand => {
		if (isTitleReplace(c)) return { target: "title", action: "replace", content: titleOf(c) };
		switch (c.action) {
			case "set_title":
				return { target: "title", action: "replace", content: titleOf(c) };
			case "insert":
				return { target: c.targetId, action: "insert", position: c.position ?? "after", content: c.html };
			case "append":
				return { target: c.targetId ?? "body", action: "append", content: c.html };
			default:
				return { target: c.targetId, action: c.action, content: c.html };
		}
	});
}

function describeChange(c: Change): string {
	if (isTitleReplace(c)) return "タイトルの設定";
	switch (c.action) {
		case "append":
			return `追記（${c.targetId ?? "ページ末尾"}）`;
		case "prepend":
			return `先頭に追加（${c.targetId}）`;
		case "insert":
			return `挿入（${c.targetId} の${(c.position ?? "after") === "before" ? "前" : "後"}）`;
		case "replace":
			return `置き換え（${c.targetId}）`;
		case "set_title":
			return "タイトルの設定";
	}
}

export function formatPreview(planned: PlannedChange[]): string {
	return planned
		.map((p, i) => {
			const head = `変更${i + 1}: ${describeChange(p.change)}`;
			const indent = (t: string) => t.replace(/\n/g, "\n       ");
			const action = p.change.action;
			const before =
				action === "replace" || action === "set_title"
					? `- 前: ${indent(p.before)}\n`
					: action === "insert"
						? `  基準: ${indent(p.before)}\n`
						: "";
			return `${head}\n${before}+ 後: ${indent(p.after)}`;
		})
		.join("\n\n");
}

// ---- 確認トークン（HMAC） ----

/**
 * ページの版。Graph の lastModifiedDateTime は個人用アカウントで更新されないことがあるので、
 * 本文のテキストの要約値も合わせて、プレビュー後にページが変わったことを見分ける
 */
export async function pageVersion(lastModified: string | undefined, pageHtml: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", enc.encode(htmlToText(pageHtml)));
	return `${lastModified ?? ""}#${b64url(digest)}`;
}

const TOKEN_TTL_SECONDS = 15 * 60;

type TokenPayload = { pageId: string; changes: Change[]; lastModified: string; exp: number };

const enc = new TextEncoder();

function b64url(bytes: ArrayBuffer | Uint8Array): string {
	const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let s = "";
	for (const b of arr) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(key: string, data: string): Promise<string> {
	const k = await crypto.subtle.importKey(
		"raw",
		enc.encode(key),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return b64url(await crypto.subtle.sign("HMAC", k, enc.encode(`onenote-write:${data}`)));
}

/** 鍵の順番に左右されないよう、変更を正規化してから署名する */
function canonical(payload: TokenPayload): string {
	return JSON.stringify([
		payload.pageId,
		payload.lastModified,
		payload.exp,
		payload.changes.map((c) =>
			c.action === "set_title"
				? [c.action, c.title]
				: c.action === "insert"
					? [c.action, c.targetId, c.position ?? "after", c.html]
					: [c.action, c.targetId ?? "", c.html],
		),
	]);
}

export async function signPreview(
	key: string,
	pageId: string,
	changes: Change[],
	lastModified: string,
	now = Math.floor(Date.now() / 1000),
): Promise<string> {
	const exp = now + TOKEN_TTL_SECONDS;
	const sig = await hmac(key, canonical({ pageId, changes, lastModified, exp }));
	return `${exp}.${sig}`;
}

export async function verifyPreview(
	key: string,
	token: string,
	pageId: string,
	changes: Change[],
	lastModified: string,
	now = Math.floor(Date.now() / 1000),
): Promise<{ ok: true } | { ok: false; reason: string }> {
	const [expStr, sig] = token.split(".");
	const exp = Number(expStr);
	if (!sig || !Number.isInteger(exp)) return { ok: false, reason: "確認トークンの形式が正しくありません。" };
	if (now > exp) return { ok: false, reason: "確認トークンの期限が切れています。プレビューからやり直してください。" };
	const expected = await hmac(key, canonical({ pageId, changes, lastModified, exp }));
	if (!timingSafeEqual(expected, sig)) {
		return {
			ok: false,
			reason:
				"プレビューした内容と違うか、プレビューのあとにページが更新されています。プレビューからやり直してください。",
		};
	}
	return { ok: true };
}

function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let r = 0;
	for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return r === 0;
}
