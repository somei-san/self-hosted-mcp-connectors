/**
 * Microsoft Graph の OneNote API を呼ぶ薄いラッパー。
 * https://learn.microsoft.com/graph/api/resources/onenote-api-overview
 */
const GRAPH = "https://graph.microsoft.com/v1.0/me/onenote";

export class GraphError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

async function graphFetch(accessToken: string, url: string, init: RequestInit = {}): Promise<Response> {
	const resp = await fetch(url.startsWith("https://") ? url : `${GRAPH}${url}`, {
		...init,
		headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${accessToken}` },
	});
	if (!resp.ok) {
		const text = await resp.text().catch(() => "");
		throw new GraphError(resp.status, `Graph ${resp.status}: ${text.slice(0, 500)}`);
	}
	return resp;
}

/** @odata.nextLink をたどって全件取る（上限つき） */
async function listAll<T>(accessToken: string, path: string, max = 500): Promise<T[]> {
	const items: T[] = [];
	let next: string | undefined = path;
	while (next && items.length < max) {
		const json = (await (await graphFetch(accessToken, next)).json()) as {
			value: T[];
			"@odata.nextLink"?: string;
		};
		items.push(...json.value);
		next = json["@odata.nextLink"];
	}
	return items.slice(0, max);
}

export type Notebook = { id: string; displayName: string; lastModifiedDateTime?: string };
export type Section = {
	id: string;
	displayName: string;
	lastModifiedDateTime?: string;
	parentNotebook?: { id: string; displayName: string };
};
export type Page = {
	id: string;
	title: string;
	lastModifiedDateTime?: string;
	createdDateTime?: string;
	parentSection?: { id: string; displayName: string };
	parentNotebook?: { id: string; displayName: string };
};

export const listNotebooks = (token: string) =>
	listAll<Notebook>(token, "/notebooks?$select=id,displayName,lastModifiedDateTime&$orderby=displayName");

export const listSections = (token: string, notebookId?: string) =>
	listAll<Section>(
		token,
		notebookId
			? `/notebooks/${encodeURIComponent(notebookId)}/sections?$select=id,displayName,lastModifiedDateTime`
			: "/sections?$select=id,displayName,lastModifiedDateTime&$expand=parentNotebook($select=id,displayName)",
	);

export const listPages = (token: string, sectionId: string) =>
	listAll<Page>(
		token,
		`/sections/${encodeURIComponent(sectionId)}/pages?$select=id,title,createdDateTime,lastModifiedDateTime&$orderby=lastModifiedDateTime desc&$top=100`,
	);

export async function getPageMeta(token: string, pageId: string): Promise<Page> {
	return (await (
		await graphFetch(
			token,
			`/pages/${encodeURIComponent(pageId)}?$select=id,title,createdDateTime,lastModifiedDateTime&$expand=parentSection($select=id,displayName),parentNotebook($select=id,displayName)`,
		)
	).json()) as Page;
}

export async function getNotebook(token: string, notebookId: string): Promise<Notebook> {
	return (await (
		await graphFetch(token, `/notebooks/${encodeURIComponent(notebookId)}?$select=id,displayName`)
	).json()) as Notebook;
}

export async function getSection(token: string, sectionId: string): Promise<Section> {
	return (await (
		await graphFetch(
			token,
			`/sections/${encodeURIComponent(sectionId)}?$select=id,displayName&$expand=parentNotebook($select=id,displayName)`,
		)
	).json()) as Section;
}

/**
 * ページ本文のHTML。includeIDs=true で各要素に data-id が付く
 * （後で部分更新（PATCH）するときの目印になる）。
 */
export async function getPageHtml(token: string, pageId: string): Promise<string> {
	return (await graphFetch(token, `/pages/${encodeURIComponent(pageId)}/content?includeIDs=true`)).text();
}

/**
 * ページを部分更新する。成功すると 204 が返る。
 * https://learn.microsoft.com/graph/onenote-update-page
 */
export async function patchPage(
	token: string,
	pageId: string,
	commands: { target: string; action: string; content: string }[],
): Promise<void> {
	await graphFetch(token, `/pages/${encodeURIComponent(pageId)}/content`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(commands),
	});
}
