import { describe, expect, it } from "vitest";
import { createUpload, deleteUpload, handleUpload, MAX_UPLOAD_BYTES, takeUpload } from "../src/uploads";
import { fakeKv } from "./fake-kv";

const BASE = "https://discord-mcp.example.workers.dev";
const put = (url: string, body: BodyInit, headers: Record<string, string> = {}) =>
	new Request(url, { method: "PUT", body, headers });
const idOf = (url: string) => url.split("/upload/")[1];

describe("アップロード", () => {
	it("発行 → 送る → 取り出す → 消す", async () => {
		const { kv, store } = fakeKv();
		const up = await createUpload(kv, "u1", `${BASE}/`, "chart.png");
		expect(up.url).toMatch(/^https:\/\/discord-mcp\.example\.workers\.dev\/upload\/[A-Za-z0-9_-]{43}$/);
		expect(up.expiresInSeconds).toBe(900);
		const res = await handleUpload(put(up.url, new Uint8Array([1, 2, 3]), { "Content-Type": "image/png" }), kv, idOf(up.url));
		expect(res.status).toBe(200);
		expect([...store.values()].every((e) => e.ttl === 900)).toBe(true);
		const got = await takeUpload(kv, "u1", up.uploadId);
		expect([...got.data]).toEqual([1, 2, 3]);
		expect(got).toMatchObject({ contentType: "image/png", filename: "chart.png" });
		await deleteUpload(kv, up.uploadId);
		expect(store.size).toBe(0);
	});

	it("multipart（curl -F file=@...）でも受け、ファイル名を拾う", async () => {
		const { kv } = fakeKv();
		const up = await createUpload(kv, "u1", BASE);
		const form = new FormData();
		form.append("file", new Blob([new Uint8Array([9])], { type: "image/jpeg" }), "photo.jpg");
		const res = await handleUpload(new Request(up.url, { method: "POST", body: form }), kv, up.uploadId);
		expect(res.status).toBe(200);
		expect(await takeUpload(kv, "u1", up.uploadId)).toMatchObject({ contentType: "image/jpeg", filename: "photo.jpg" });
	});

	it("1回しか受けない。知らない id・空・大きすぎ・GET は断る", async () => {
		const { kv } = fakeKv();
		const up = await createUpload(kv, "u1", BASE);
		expect((await handleUpload(put(up.url, "x"), kv, up.uploadId)).status).toBe(200);
		expect((await handleUpload(put(up.url, "y"), kv, up.uploadId)).status).toBe(409);
		const other = await createUpload(kv, "u1", BASE);
		expect((await handleUpload(put(other.url, ""), kv, other.uploadId)).status).toBe(400);
		expect(
			(await handleUpload(put(other.url, "x", { "Content-Length": String(MAX_UPLOAD_BYTES * 2) }), kv, other.uploadId)).status,
		).toBe(413);
		expect((await handleUpload(new Request(other.url), kv, other.uploadId)).status).toBe(405);
		expect((await handleUpload(put(`${BASE}/upload/nope`, "x"), kv, "nope")).status).toBe(404);
		expect((await handleUpload(put(`${BASE}/upload/x`, "x"), kv, "A".repeat(43))).status).toBe(404);
	});

	it("発行した人以外・送る前は取り出せない", async () => {
		const { kv } = fakeKv();
		const up = await createUpload(kv, "u1", BASE);
		await expect(takeUpload(kv, "u1", up.uploadId)).rejects.toThrow("まだ");
		await handleUpload(put(up.url, "x"), kv, up.uploadId);
		await expect(takeUpload(kv, "u2", up.uploadId)).rejects.toThrow("期限切れ");
	});
});
