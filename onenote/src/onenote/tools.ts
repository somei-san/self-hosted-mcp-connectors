/**
 * OneNote のツール。読み取り4つと、控えめな書き込み2つ（プレビュー → 適用）。
 * 書き込みの方針は write.ts の先頭を参照。
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Props } from "@mcp-connectors/auth";
import {
	GraphError,
	getPageHtml,
	getPageMeta,
	listNotebooks,
	listPages,
	listSections,
	patchPage,
} from "./graph";
import { confirmWithUser, parseConfirmMode } from "./confirm";
import { htmlToText } from "./html-to-text";
import {
	type Change,
	formatPreview,
	parseWritableSections,
	planChanges,
	signPreview,
	toPatchCommands,
	verifyPreview,
} from "./write";

/** ツールが使う設定（Env のうち必要なものだけ） */
export type ToolConfig = {
	WRITABLE_SECTION_IDS?: string;
	COOKIE_ENCRYPTION_KEY: string;
	/** "require"（既定）か "token"。confirm.ts を参照 */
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
				const header =
					`# ${meta.title}\n` +
					`section: ${meta.parentSection?.displayName ?? "?"} / last modified: ${meta.lastModifiedDateTime ?? "?"}\n\n`;
				return text(header + (format === "html" ? html : htmlToText(html)));
			}),
	);

	const writable = parseWritableSections(config.WRITABLE_SECTION_IDS);
	if (writable.length === 0) return;

	/** 書き込み対象のページか確かめ、ページの情報とHTMLを返す */
	const loadWritablePage = async (pageId: string) => {
		const [meta, html] = await Promise.all([getPageMeta(token(), pageId), getPageHtml(token(), pageId)]);
		const sectionId = meta.parentSection?.id;
		if (!sectionId || !writable.includes(sectionId)) {
			throw new Error(
				`このページのセクション（${meta.parentSection?.displayName ?? "不明"}）は書き込み対象ではありません。`,
			);
		}
		return { meta, html };
	};

	server.registerTool(
		"preview_page_update",
		{
			annotations: READ_ONLY,
			description:
				"Preview edits to a OneNote page without writing. Only pages in the configured writable sections can be edited. " +
				"Allowed: append (to end of page or into a div/ul/ol) and replace (one element by its id). No deletes, no tables, no images. " +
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
					meta.lastModifiedDateTime ?? "",
				);
				return text(
					`ページ「${meta.title}」への変更プレビュー（まだ書き込んでいません）\n\n${formatPreview(planned)}\n\n` +
						titleWarning(meta.title, changes as Change[]) +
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
					meta.lastModifiedDateTime ?? "",
				);
				if (!verified.ok) throw new Error(verified.reason);
				// プレビュー時と同じ検証をもう一度かけてから書く
				const planned = planChanges(html, changes as Change[]);

				const confirm = confirmWithUser(
					ctx,
					`OneNote のページ「${meta.title || "（タイトルなし）"}」（${meta.parentSection?.displayName ?? "?"}）に次の変更を書き込みます。\n\n` +
						formatPreview(planned) +
						(titleWarning(meta.title, changes as Change[]) ? `\n\n${titleWarning(meta.title, changes as Change[]).trim()}` : ""),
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
				return text(`ページ「${meta.title}」を更新しました（${changes.length}件）。`);
			}),
	);
}

/** タイトルが空のページの末尾に追記すると、OneNote がその内容をタイトルにすることがある（#26） */
function titleWarning(title: string | undefined, changes: Change[]): string {
	if (title?.trim()) return "";
	if (!changes.some((c) => c.action === "append" && !c.targetId)) return "";
	return "注意：このページはタイトルが空です。末尾への追記は、OneNote がページのタイトルとしても使うことがあります。\n\n";
}
