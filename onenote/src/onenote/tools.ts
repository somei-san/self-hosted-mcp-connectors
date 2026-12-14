/**
 * OneNote のツール。読み取り4つと、控えめな書き込み2つ（プレビュー → 適用）。
 * 書き込みの方針は write.ts の先頭を参照。
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Props } from "@mcp-connectors/auth";
import {
	GraphError,
	getNotebook,
	getPageHtml,
	getPageMeta,
	getSection,
	listNotebooks,
	listPages,
	listSections,
	patchPage,
} from "./graph";
import { confirmWithUser, parseConfirmMode } from "@mcp-connectors/auth/confirm";
import { htmlToText } from "./html-to-text";
import {
	type AccessChange,
	type AccessStore,
	applyAccessChange,
	describeAccess,
	isWritable,
	loadAccess,
	saveAccess,
} from "./access";
import {
	type Change,
	formatPreview,
	pageTitleFromHtml,
	pageVersion,
	planChanges,
	signPreview,
	toPatchCommands,
	verifyPreview,
} from "./write";

/** ツールが使う設定（Env のうち必要なものだけ） */
export type ToolConfig = {
	/** 書き込み許可リストの初期値（KV にまだ何も無いとき使う）。access.ts を参照 */
	WRITABLE_SECTION_IDS?: string;
	/** 書き込み許可リストの保存先（OAuth と同じ KV を使う） */
	OAUTH_KV?: AccessStore;
	COOKIE_ENCRYPTION_KEY: string;
	/** "require"（既定）か "token"。packages/auth/src/confirm.ts を参照 */
	WRITE_CONFIRMATION?: string;
};

const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;

const changeSchema = z.discriminatedUnion("action", [
	z.object({
		action: z.literal("append"),
		html: z.string().describe("HTML to add, e.g. <p>...</p> or <li>...</li> when appending to a list"),
		targetId: z
			.string()
			.optional()
			.describe("id of a div/ul/ol to append into (from get_page html). Omit to append at the end of the page."),
	}),
	z.object({
		action: z.literal("prepend"),
		html: z.string().describe("HTML to add as the first child, e.g. <p>...</p> or <li>...</li> for a list"),
		targetId: z.string().describe("id of a div/ul/ol to add into, at its start (from get_page html)"),
	}),
	z.object({
		action: z.literal("insert"),
		html: z
			.string()
			.describe("HTML to insert as a sibling, e.g. <p>...</p>; use <li>...</li> when the target is a list item"),
		targetId: z
			.string()
			.describe("id of the element (paragraph, heading, list item, list) to insert next to (from get_page html)"),
		position: z.enum(["before", "after"]).default("after").describe("Insert before or after the target"),
	}),
	z.object({
		action: z.literal("set_title"),
		title: z.string().describe("New page title (plain text, one line). Use this to rename or add a title to a page"),
	}),
	z.object({
		action: z.literal("replace"),
		targetId: z.string().describe("id attribute of the element to replace (from get_page with format 'html')"),
		html: z.string().describe("Replacement HTML for that element, e.g. <p>...</p>"),
	}),
]);

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (v: unknown) => text(JSON.stringify(v, null, 2));

async function run<T>(fn: () => Promise<T>) {
	try {
		return await fn();
	} catch (e) {
		const msg =
			e instanceof GraphError && e.status === 401
				? "Microsoft のトークンが無効です。コネクタを接続し直してください。"
				: e instanceof Error
					? e.message
					: String(e);
		return { ...text(msg), isError: true };
	}
}

export function registerOneNoteTools(server: McpServer, props: Props, config: ToolConfig) {
	const token = () => props.upstream.accessToken;

	server.registerTool(
		"list_notebooks",
		{
			annotations: READ_ONLY,
			description: "List the user's OneNote notebooks (id, name, last modified).",
			inputSchema: z.object({}),
		},
		async () => run(async () => json(await listNotebooks(token()))),
	);

	server.registerTool(
		"list_sections",
		{
			annotations: READ_ONLY,
			description:
				"List OneNote sections. Pass notebookId to limit to one notebook; omit it to list every section with its parent notebook.",
			inputSchema: z.object({
				notebookId: z.string().optional().describe("Notebook id from list_notebooks"),
			}),
		},
		async ({ notebookId }) => run(async () => json(await listSections(token(), notebookId))),
	);

	server.registerTool(
		"list_pages",
		{
			annotations: READ_ONLY,
			description: "List pages in a OneNote section, newest first (id, title, created, last modified).",
			inputSchema: z.object({
				sectionId: z.string().describe("Section id from list_sections"),
			}),
		},
		async ({ sectionId }) => run(async () => json(await listPages(token(), sectionId))),
	);

	server.registerTool(
		"get_page",
		{
			annotations: READ_ONLY,
			description:
				"Read one OneNote page. format 'text' (default) returns a readable plain-text rendering; 'html' returns the raw OneNote HTML including data-id attributes.",
			inputSchema: z.object({
				pageId: z.string().describe("Page id from list_pages"),
				format: z.enum(["text", "html"]).default("text"),
			}),
		},
		async ({ pageId, format }) =>
			run(async () => {
				const [meta, html] = await Promise.all([
					getPageMeta(token(), pageId),
					getPageHtml(token(), pageId),
				]);
				const title = pageTitleFromHtml(html);
				const header =
					`# ${title || "（タイトルなし）"}\n` +
					`section: ${meta.parentSection?.displayName ?? "?"} / last modified: ${meta.lastModifiedDateTime ?? "?"}\n\n`;
				return text(header + (format === "html" ? html : htmlToText(html)));
			}),
	);

	const userId = props.user.id;
	const currentAccess = () => loadAccess(config.OAUTH_KV, userId, config.WRITABLE_SECTION_IDS);

	/** 書き込み対象のページか確かめ、ページの情報とHTMLを返す */
	const loadWritablePage = async (pageId: string) => {
		const [meta, html, { access }] = await Promise.all([
			getPageMeta(token(), pageId),
			getPageHtml(token(), pageId),
			currentAccess(),
		]);
		const sectionId = meta.parentSection?.id;
		if (!sectionId || !isWritable(access, sectionId, meta.parentNotebook?.id)) {
			throw new Error(
				`このページのセクション（${meta.parentSection?.displayName ?? "不明"}）は書き込み対象ではありません。` +
					"set_write_access で許可できます（本人の確認が必要です）。",
			);
		}
		return { meta, html };
	};

	server.registerTool(
		"get_write_access",
		{
			annotations: READ_ONLY,
			description:
				"Show where OneNote writes are allowed: notebooks allowed as a whole (with excluded sections) and individually allowed sections.",
			inputSchema: z.object({}),
		},
		async () =>
			run(async () => {
				const { access, source } = await currentAccess();
				return text(describeAccess(access, source));
			}),
	);

	server.registerTool(
		"set_write_access",
		{
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			description:
				"Allow or disallow writes to a OneNote notebook or section. Pass exactly one of notebookId or sectionId. " +
				"Allowing a notebook covers all its sections; disallowing a section inside an allowed notebook excludes just that section. " +
				"The server asks the user to confirm in a form; nothing changes unless they agree. Only call this when the user asked for it.",
			inputSchema: z.object({
				action: z.enum(["allow", "disallow"]),
				notebookId: z.string().optional().describe("Notebook id from list_notebooks"),
				sectionId: z.string().optional().describe("Section id from list_sections"),
			}),
		},
		async ({ action, notebookId, sectionId }, ctx) =>
			run(async () => {
				if (!config.OAUTH_KV) throw new Error("許可リストの保存先（KV）が設定されていません。");
				if (Boolean(notebookId) === Boolean(sectionId)) {
					throw new Error("notebookId と sectionId のどちらか一方だけを指定してください。");
				}
				let change: AccessChange;
				let what: string;
				if (notebookId) {
					const nb = await getNotebook(token(), notebookId);
					change = { kind: action, target: "notebook", notebook: { id: nb.id, name: nb.displayName } };
					what = `ノートブック「${nb.displayName}」（中のすべてのセクション）`;
				} else {
					const sec = await getSection(token(), sectionId as string);
					if (!sec.parentNotebook) throw new Error("セクションのノートブックが分かりませんでした。");
					change = {
						kind: action,
						target: "section",
						section: { id: sec.id, name: sec.displayName },
						notebook: { id: sec.parentNotebook.id, name: sec.parentNotebook.displayName },
					};
					what = `セクション「${sec.parentNotebook.displayName} / ${sec.displayName}」`;
				}
				const { access } = await currentAccess();
				const next = applyAccessChange(access, change);
				const verb = action === "allow" ? "書き込みを許可" : "書き込みの許可を外";

				const confirm = confirmWithUser(
					ctx,
					`OneNote の${what}への${verb}します。\n\n変更後の許可リスト：\n${describeAccess(next, "kv")}`,
					{
						key: "confirm_access",
						question: "書き込み許可をこのように変えますか",
						approve: "変える",
						reject: "やめる",
					},
				);
				if (confirm.kind === "ask") return confirm.result;
				if (confirm.kind === "rejected") return text(`変えませんでした。${confirm.reason}`);
				// 許可を広げるのは、人が確認フォームで同意したときだけ（WRITE_CONFIRMATION に関係なく）。
				// 狭めるだけなら、確認フォームを出せないクライアントからでも受け付ける
				if (confirm.kind === "unsupported" && action === "allow") {
					throw new Error("このクライアントは確認フォームを出せないため、書き込み許可を広げられません。");
				}

				await saveAccess(config.OAUTH_KV, userId, next);
				return text(`${what}への${verb}しました。\n\n${describeAccess(next, "kv")}`);
			}),
	);

	server.registerTool(
		"preview_page_update",
		{
			annotations: READ_ONLY,
			description:
				"Preview edits to a OneNote page without writing. Only pages in writable notebooks/sections can be edited (see get_write_access). " +
				"Allowed: append (to end of page or end of a div/ul/ol), prepend (start of a div/ul/ol), insert (before/after a paragraph, heading or list item), " +
				"replace (one element by its id) and set_title. To change the page title use set_title (the title has no element id in get_page html). No deletes, no moves, no tables, no images. " +
				"Returns a before/after preview and a confirmToken. Show the preview to the user, and only after they agree call apply_page_update " +
				"with exactly the same pageId and changes plus the confirmToken.",
			inputSchema: z.object({
				pageId: z.string(),
				changes: z.array(changeSchema).min(1).max(20),
			}),
		},
		async ({ pageId, changes }) =>
			run(async () => {
				const { meta, html } = await loadWritablePage(pageId);
				const planned = planChanges(html, changes as Change[]);
				const confirmToken = await signPreview(
					config.COOKIE_ENCRYPTION_KEY,
					pageId,
					changes as Change[],
					await pageVersion(meta.lastModifiedDateTime, html),
				);
				return text(
					`ページ「${pageLabel(html, meta.title)}」への変更プレビュー（まだ書き込んでいません）\n\n${formatPreview(planned)}\n\n` +
						titleWarning(html, changes as Change[]) +
						`confirmToken: ${confirmToken}\n（15分以内に、同じ内容で apply_page_update を呼ぶと反映されます）`,
				);
			}),
	);

	const confirmMode = parseConfirmMode(config.WRITE_CONFIRMATION);

	server.registerTool(
		"apply_page_update",
		{
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
			description:
				"Apply edits previously shown by preview_page_update. pageId and changes must be identical to the preview, and confirmToken must come from it. " +
				"The server then asks the user to confirm in a form; nothing is written unless they choose to write. " +
				"Fails if the page changed since the preview.",
			inputSchema: z.object({
				pageId: z.string(),
				changes: z.array(changeSchema).min(1).max(20),
				confirmToken: z.string(),
			}),
		},
		async ({ pageId, changes, confirmToken }, ctx) =>
			run(async () => {
				const { meta, html } = await loadWritablePage(pageId);
				const verified = await verifyPreview(
					config.COOKIE_ENCRYPTION_KEY,
					confirmToken,
					pageId,
					changes as Change[],
					await pageVersion(meta.lastModifiedDateTime, html),
				);
				if (!verified.ok) throw new Error(verified.reason);
				// プレビュー時と同じ検証をもう一度かけてから書く
				const planned = planChanges(html, changes as Change[]);

				const confirm = confirmWithUser(
					ctx,
					`OneNote のページ「${pageLabel(html, meta.title)}」（${meta.parentSection?.displayName ?? "?"}）に次の変更を書き込みます。\n\n` +
						formatPreview(planned) +
						(titleWarning(html, changes as Change[]) ? `\n\n${titleWarning(html, changes as Change[]).trim()}` : ""),
					{ question: "この内容で OneNote に書き込みますか", approve: "書き込む" },
				);
				if (confirm.kind === "ask") return confirm.result;
				if (confirm.kind === "rejected") return text(`書き込みませんでした。${confirm.reason}`);
				if (confirm.kind === "unsupported" && confirmMode === "require") {
					throw new Error(
						"このクライアントは書き込み前の確認フォームを出せないため、書き込みませんでした。" +
							"（Worker の変数 WRITE_CONFIRMATION を token にすると、確認トークンだけで書き込めます）",
					);
				}

				await patchPage(token(), pageId, toPatchCommands(changes as Change[]));
				return text(`ページ「${pageLabel(html, meta.title)}」を更新しました（${changes.length}件）。`);
			}),
	);
}

/** 確認やプレビューに出すページ名。タイトルが空なら、一覧に出る名前（本文の先頭の行）を添える */
function pageLabel(html: string, listedTitle: string | undefined): string {
	const title = pageTitleFromHtml(html);
	if (title) return title;
	return listedTitle?.trim() ? `（タイトルなし。一覧では「${listedTitle.trim()}」と表示）` : "（タイトルなし）";
}

/**
 * タイトルが空のページは、Graph の一覧や OneNote アプリで本文の先頭の行がタイトルのように表示される。
 * 本当のタイトル（HTML の <title>）は空のままなので、タイトルを付けたいなら set_title を使うよう促す（#26）
 */
function titleWarning(html: string, changes: Change[]): string {
	if (pageTitleFromHtml(html)) return "";
	if (changes.some((c) => c.action === "set_title")) return "";
	return (
		"注意：このページはタイトルが空です。タイトルが空のページは、本文の先頭の行がタイトルのように一覧に表示されます" +
		"（本当のタイトルは空のまま）。タイトルを付けるなら、変更に set_title を加えてください。\n\n"
	);
}
