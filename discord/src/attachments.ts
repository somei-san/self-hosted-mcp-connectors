/**
 * 投稿に付けるファイルを、ツールの入力（URL・base64・テキスト）から作る。
 * claude.ai からコネクタへ渡せるのは文字だけなので、ファイルの中身は次のどれかで受け取る。
 *   - url：Worker がその URL から取ってくる（画像の URL など）
 *   - base64：中身を base64 で（data: URL の形でもよい）
 *   - text：テキストのファイル（.md・.csv・.svg など）
 *   - svg：SVG を Worker の中で PNG の画像にして付ける（グラフや図を画像で貼るため。svg.ts）
 *   - uploadId：使い切りのアップロード URL へ先に送ってもらったファイル（uploads.ts）
 */
import type { NewAttachment } from "./discord-api";
import type { SvgRenderer } from "./svg";

/** Discord が1つのメッセージに付けられるファイルの数 */
export const MAX_ATTACHMENTS = 10;
/**
 * Worker が受け取る合計の大きさの上限。
 * 実際に送れる大きさは Discord 側の上限（サーバーのブーストなどで変わる）で決まり、超えると Discord が断る。
 */
export const MAX_TOTAL_BYTES = 25 * 1024 * 1024;

export type AttachmentInput = {
	filename?: string;
	url?: string;
	base64?: string;
	text?: string;
	svg?: string;
	uploadId?: string;
	/** svg のときの画像の幅（px） */
	width?: number;
	contentType?: string;
	description?: string;
};

const EXT_TYPES: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	svg: "image/svg+xml",
	pdf: "application/pdf",
	txt: "text/plain; charset=utf-8",
	md: "text/markdown; charset=utf-8",
	csv: "text/csv; charset=utf-8",
	json: "application/json",
	html: "text/html; charset=utf-8",
};

const TYPE_EXTS: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/gif": "gif",
	"image/webp": "webp",
	"image/svg+xml": "svg",
	"application/pdf": "pdf",
	"text/plain": "txt",
	"text/markdown": "md",
	"text/csv": "csv",
	"application/json": "json",
};

/** Discord が扱えるファイル名にする（パスの区切りや制御文字を除く） */
export function sanitizeFilename(name: string): string {
	const base = name.split(/[\\/]/).pop() ?? "";
	const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, "_").trim();
	return cleaned.slice(0, 100) || "file";
}

function guessType(filename: string): string | undefined {
	const ext = filename.split(".").pop()?.toLowerCase();
	return ext ? EXT_TYPES[ext] : undefined;
}

function withExtension(filename: string, contentType: string | undefined): string {
	if (/\.[a-z0-9]{1,5}$/i.test(filename)) return filename;
	const ext = contentType ? TYPE_EXTS[contentType.split(";")[0].trim().toLowerCase()] : undefined;
	return ext ? `${filename}.${ext}` : filename;
}

export function decodeBase64(input: string): { data: Uint8Array; contentType?: string } {
	let s = input.trim();
	let contentType: string | undefined;
	const m = /^data:([^;,]+)?(?:;[^,]*)?;base64,/i.exec(s);
	if (m) {
		contentType = m[1];
		s = s.slice(m[0].length);
	}
	s = s.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
	let bin: string;
	try {
		bin = atob(s);
	} catch {
		throw new Error("base64 として読めませんでした。");
	}
	const data = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
	return { data, contentType };
}

async function fetchUrl(
	url: string,
	fetchFn: typeof fetch,
	remaining: number,
): Promise<{ data: Uint8Array; contentType?: string; filename?: string }> {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		throw new Error(`URL として読めませんでした：${url}`);
	}
	if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`http(s) の URL だけ使えます：${url}`);
	const resp = await fetchFn(u.toString(), { redirect: "follow" });
	if (!resp.ok) throw new Error(`ファイルを取ってこられませんでした（${resp.status}）：${url}`);
	const len = Number(resp.headers.get("Content-Length") ?? "0");
	if (len > remaining) throw new Error(`ファイルが大きすぎます（${url}）。合計 ${MAX_TOTAL_BYTES / 1024 / 1024}MB までです。`);
	const data = new Uint8Array(await resp.arrayBuffer());
	const contentType = resp.headers.get("Content-Type")?.split(";")[0].trim() || undefined;
	const fromPath = decodeURIComponent(u.pathname.split("/").pop() ?? "");
	return { data, contentType, filename: fromPath || undefined };
}

/** 入力からファイルを作る。どれか1つ（url・base64・text）だけを指定する */
export type ResolveDeps = {
	fetchFn?: typeof fetch;
	renderSvg?: SvgRenderer;
	takeUpload?: (id: string) => Promise<{ data: Uint8Array; contentType?: string; filename?: string }>;
};

export async function resolveAttachments(inputs: AttachmentInput[], deps: ResolveDeps = {}): Promise<NewAttachment[]> {
	const fetchFn = deps.fetchFn ?? fetch;
	if (inputs.length > MAX_ATTACHMENTS) throw new Error(`ファイルは1回に ${MAX_ATTACHMENTS} 個までです。`);
	const out: NewAttachment[] = [];
	let total = 0;
	for (const [i, input] of inputs.entries()) {
		const sources = [input.url, input.base64, input.text, input.svg, input.uploadId].filter((v) => v !== undefined);
		if (sources.length !== 1) {
			throw new Error(`ファイル ${i + 1} つ目：url・base64・text・svg・uploadId のどれか1つだけを指定してください。`);
		}
		let data: Uint8Array;
		let contentType = input.contentType;
		let filename = input.filename;
		if (input.url !== undefined) {
			const got = await fetchUrl(input.url, fetchFn, MAX_TOTAL_BYTES - total);
			data = got.data;
			contentType ??= got.contentType;
			filename ??= got.filename;
		} else if (input.base64 !== undefined) {
			const got = decodeBase64(input.base64);
			data = got.data;
			contentType ??= got.contentType;
		} else if (input.uploadId !== undefined) {
			if (!deps.takeUpload) throw new Error("アップロードしたファイルを使う機能が使えません。");
			const got = await deps.takeUpload(input.uploadId);
			data = got.data;
			contentType ??= got.contentType;
			filename ??= got.filename;
		} else if (input.svg !== undefined) {
			if (!deps.renderSvg) throw new Error("SVG を画像にする機能が使えません。");
			data = await deps.renderSvg(input.svg, { width: input.width });
			contentType = "image/png";
			filename = (filename ?? "image").replace(/\.svg$/i, "").replace(/\.png$/i, "") + ".png";
		} else {
			data = new TextEncoder().encode(input.text ?? "");
		}
		if (data.byteLength === 0) throw new Error(`ファイル ${i + 1} つ目が空です。`);
		total += data.byteLength;
		if (total > MAX_TOTAL_BYTES) throw new Error(`ファイルが大きすぎます。合計 ${MAX_TOTAL_BYTES / 1024 / 1024}MB までです。`);
		let name = sanitizeFilename(filename ?? (input.text !== undefined ? "note.txt" : `file${i + 1}`));
		name = withExtension(name, contentType);
		contentType ??= guessType(name) ?? (input.text !== undefined ? "text/plain; charset=utf-8" : undefined);
		out.push({ filename: name, data, contentType, ...(input.description ? { description: input.description } : {}) });
	}
	return out;
}
