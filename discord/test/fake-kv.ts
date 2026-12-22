import type { Kv } from "../src/uploads";

/** KV の代役（期限は記録するだけ） */
export function fakeKv() {
	const store = new Map<string, { value: string | ArrayBuffer; metadata?: unknown; ttl?: number }>();
	const kv = {
		async get(key: string) {
			const v = store.get(key)?.value;
			return typeof v === "string" ? v : null;
		},
		async put(key: string, value: string | ArrayBuffer, opts?: { expirationTtl?: number; metadata?: unknown }) {
			store.set(key, { value, metadata: opts?.metadata, ttl: opts?.expirationTtl });
		},
		async delete(key: string) {
			store.delete(key);
		},
		async getWithMetadata(key: string) {
			const e = store.get(key);
			return { value: e?.value ?? null, metadata: e?.metadata ?? null };
		},
	} as unknown as Kv;
	return { kv, store };
}
