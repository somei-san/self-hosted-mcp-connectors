/**
 * OneNote の読み取りツール。書き込みは後の段階で足す
 * （対象セクション固定・削除なしの方針）。
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Props } from "../auth/upstream";
import {
	GraphError,
	getPageHtml,
	getPageMeta,
	listNotebooks,
	listPages,
	listSections,
} from "./graph";
import { htmlToText } from "./html-to-text";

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

export function registerOneNoteTools(server: McpServer, props: Props) {
	const token = () => props.upstream.accessToken;

	server.registerTool(
		"list_notebooks",
		{
			description: "List the user's OneNote notebooks (id, name, last modified).",
			inputSchema: z.object({}),
		},
		async () => run(async () => json(await listNotebooks(token()))),
	);

	server.registerTool(
		"list_sections",
		{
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
}
