/**
 * 使い切りのアップロード URL。
 *
 * claude.ai のチャットのサンドボックスで作ったファイル（グラフの PNG など）は、大きすぎてツールの引数に書けない。
 * そこで、ツール（create_upload_url）で短い間だけ使える URL を発行し、サンドボックスから curl でファイルを直接送ってもらう。
 * post_message では、その uploadId を指定して添付する。
 *
 * - URL の id は推測できない乱数（32バイト）で、発行したユーザーにだけ結び付く。1回だけ受け付ける
 * - ファイルは KV（OAUTH_KV）に置き、UPLOAD_TTL_SECONDS で自動的に消える。投稿したらすぐ消す
 * - ファイルを公開することはない（読み出す URL は無い）
 */

export const UPLOAD_TTL_SECONDS = 15 * 60;
/** KV の1つの値の上限（25MiB）に合わせる */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const PREFIX = "discord:upload:";
const metaKey = (id: string) => `${PREFIX}${id}`;
const dataKey = (id: string) => `${PREFIX}${id}:data`;

type UploadMeta = { user: string; filename?: string; state: "pending" | "uploaded" };
type DataMeta = { contentType?: string; filename?: string; size: number };

export type Kv = Pick<KVNamespace, "get" | "put" | "delete" | "getWithMetadata">;

function randomId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

const ID_RE = /^[A-Za-z0-9_-]{43}$/;

export function isUploadId(id: string): boolean {
	return ID_RE.test(id);
}

/** アップロード URL を発行する */
export async function createUpload(kv: Kv, user: string, baseUrl: string, filename?: string) {
	const id = randomId();
	const meta: UploadMeta = { user, state: "pending", ...(filename ? { filename } : {}) };
	await kv.put(metaKey(id), JSON.stringify(meta), { expirationTtl: UPLOAD_TTL_SECONDS });
	return { uploadId: id, url: `${baseUrl.replace(/\/+$/, "")}/upload/${id}`, expiresInSeconds: UPLOAD_TTL_SECONDS };
}

const jsonResponse = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

/**
 * PUT/POST /upload/<id> を受ける。本文はファイルそのもの（curl --data-binary @file）か、
 * multipart/form-data の file 欄（curl -F file=@file）。
 */
export async function handleUpload(request: Request, kv: Kv, id: string): Promise<Response> {
	if (request.method !== "PUT" && request.method !== "POST") {
		return jsonResponse(405, { error: "PUT か POST でファイルを送ってください。" });
	}
	if (!isUploadId(id)) return jsonResponse(404, { error: "このアップロード URL はありません。" });
	const raw = await kv.get(metaKey(id));
	if (!raw) return jsonResponse(404, { error: "このアップロード URL は無いか、期限切れです。create_upload_url で作り直してください。" });
	const meta = JSON.parse(raw) as UploadMeta;
	if (meta.state !== "pending") return jsonResponse(409, { error: "このアップロード URL はもう使われました。" });

	const len = Number(request.headers.get("Content-Length") ?? "0");
	if (len > MAX_UPLOAD_BYTES + 64 * 1024) return jsonResponse(413, { error: "ファイルが大きすぎます（25MB まで）。" });

	let data: ArrayBuffer;
	let contentType = request.headers.get("Content-Type")?.split(";")[0].trim() || undefined;
	let filename = new URL(request.url).searchParams.get("filename") || meta.filename;
	if (contentType === "multipart/form-data") {
		const form = await request.formData();
		const file = form.get("file") ?? [...form.values()].find((v) => typeof v !== "string");
		if (!file || typeof file === "string") return jsonResponse(400, { error: "multipart の file 欄にファイルを入れてください。" });
		data = await file.arrayBuffer();
		contentType = file.type || undefined;
		filename ||= file.name || undefined;
	} else {
		data = await request.arrayBuffer();
		if (contentType === "application/x-www-form-urlencoded") contentType = undefined; // curl --data-binary の既定
	}
	if (data.byteLength === 0) return jsonResponse(400, { error: "ファイルが空です。" });
	if (data.byteLength > MAX_UPLOAD_BYTES) return jsonResponse(413, { error: "ファイルが大きすぎます（25MB まで）。" });

	const dataMeta: DataMeta = { size: data.byteLength, ...(contentType ? { contentType } : {}), ...(filename ? { filename } : {}) };
	await kv.put(dataKey(id), data, { expirationTtl: UPLOAD_TTL_SECONDS, metadata: dataMeta });
	await kv.put(metaKey(id), JSON.stringify({ ...meta, state: "uploaded" } satisfies UploadMeta), {
		expirationTtl: UPLOAD_TTL_SECONDS,
	});
	return jsonResponse(200, { ok: true, uploadId: id, size: data.byteLength, next: "post_message の attachments に { uploadId } を入れて投稿してください。" });
}

/** 送られたファイルを取り出す。発行したユーザー以外には渡さない */
export async function takeUpload(
	kv: Kv,
	user: string,
	id: string,
): Promise<{ data: Uint8Array; contentType?: string; filename?: string }> {
	const missing = new Error("このアップロードは無いか、期限切れです（create_upload_url で作り直してください）。");
	if (!isUploadId(id)) throw missing;
	const raw = await kv.get(metaKey(id));
	if (!raw) throw missing;
	const meta = JSON.parse(raw) as UploadMeta;
	if (meta.user !== user) throw missing;
	if (meta.state !== "uploaded") throw new Error("まだファイルが送られていません。アップロード URL へ先にファイルを送ってください。");
	const got = await kv.getWithMetadata<DataMeta>(dataKey(id), "arrayBuffer");
	if (!got.value) throw missing;
	return { data: new Uint8Array(got.value), contentType: got.metadata?.contentType, filename: got.metadata?.filename };
}

/** 投稿が済んだら消す */
export async function deleteUpload(kv: Kv, id: string): Promise<void> {
	await Promise.all([kv.delete(metaKey(id)), kv.delete(dataKey(id))]);
}
