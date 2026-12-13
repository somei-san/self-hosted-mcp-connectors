/**
 * 書き込みを許す範囲（書き込み許可リスト）。
 *
 * 以前は Worker の変数 WRITABLE_SECTION_IDS だけで決めていたので、変えるたびに
 * terraform.tfvars → apply → 再デプロイが必要だった。いまは KV に置き、
 * claude.ai から set_write_access ツールで（人の確認を通して）切り替えられる。
 *
 * 決まり
 *   - ノートブック単位で許可できる。そのノートブックの中で書かせたくないセクションは「除外」にできる
 *   - セクション単位でも許可できる（ノートブックを許可していなくても書ける）
 *   - 書けるかどうか：セクションが許可されている、または
 *     ノートブックが許可されていてセクションが除外されていない
 *   - KV にまだ何も無いときは WRITABLE_SECTION_IDS（セクションのid）を初期値として使う。
 *     一度でも切り替えると KV の内容だけを見る（WRITABLE_SECTION_IDS は使わない）
 *   - 許可リストは Microsoft のアカウントごとに持つ（id はアカウントごとに違うため）
 */
import { parseWritableSections } from "./write";

export type Named = { id: string; name?: string };
export type ExcludedSection = Named & { notebookId: string };

export type WriteAccess = {
	notebooks: Named[];
	sections: Named[];
	excludedSections: ExcludedSection[];
};

/** KV のうち、ここで使う部分（KVNamespace はこれを満たす） */
export type AccessStore = {
	get(key: string): Promise<string | null>;
	put(key: string, value: string): Promise<void>;
};

const EMPTY: WriteAccess = { notebooks: [], sections: [], excludedSections: [] };

export const accessKey = (userId: string) => `onenote:write-access:${userId}`;

export async function loadAccess(
	store: AccessStore | undefined,
	userId: string,
	fallbackSectionIds: string | undefined,
): Promise<{ access: WriteAccess; source: "kv" | "env" }> {
	const raw = store ? await store.get(accessKey(userId)) : null;
	if (raw) {
		const parsed = JSON.parse(raw) as Partial<WriteAccess>;
		return {
			access: {
				notebooks: parsed.notebooks ?? [],
				sections: parsed.sections ?? [],
				excludedSections: parsed.excludedSections ?? [],
			},
			source: "kv",
		};
	}
	return {
		access: { ...EMPTY, sections: parseWritableSections(fallbackSectionIds).map((id) => ({ id })) },
		source: "env",
	};
}

export async function saveAccess(store: AccessStore, userId: string, access: WriteAccess): Promise<void> {
	await store.put(accessKey(userId), JSON.stringify(access));
}

export function isWritable(access: WriteAccess, sectionId: string, notebookId: string | undefined): boolean {
	if (access.sections.some((s) => s.id === sectionId)) return true;
	if (!notebookId || !access.notebooks.some((n) => n.id === notebookId)) return false;
	return !access.excludedSections.some((s) => s.id === sectionId);
}

export function isEmpty(access: WriteAccess): boolean {
	return access.notebooks.length === 0 && access.sections.length === 0;
}

export type AccessChange =
	| { kind: "allow"; target: "notebook"; notebook: Named }
	| { kind: "disallow"; target: "notebook"; notebook: Named }
	| { kind: "allow"; target: "section"; section: Named; notebook: Named }
	| { kind: "disallow"; target: "section"; section: Named; notebook: Named };

const without = <T extends Named>(list: T[], id: string) => list.filter((x) => x.id !== id);

/** 許可リストに変更を当てた結果を返す（元は変えない） */
export function applyAccessChange(access: WriteAccess, change: AccessChange): WriteAccess {
	const next: WriteAccess = {
		notebooks: [...access.notebooks],
		sections: [...access.sections],
		excludedSections: [...access.excludedSections],
	};
	if (change.target === "notebook") {
		const nb = change.notebook;
		if (change.kind === "allow") {
			next.notebooks = [...without(next.notebooks, nb.id), nb];
		} else {
			next.notebooks = without(next.notebooks, nb.id);
			// ノートブックの許可が無くなれば、その中の除外は意味が無いので消す
			next.excludedSections = next.excludedSections.filter((s) => s.notebookId !== nb.id);
		}
		return next;
	}
	const { section, notebook } = change;
	const notebookAllowed = next.notebooks.some((n) => n.id === notebook.id);
	next.sections = without(next.sections, section.id);
	next.excludedSections = without(next.excludedSections, section.id);
	if (change.kind === "allow") {
		// ノートブックごと許可されていれば、除外を外すだけでよい
		if (!notebookAllowed) next.sections.push(section);
	} else if (notebookAllowed) {
		next.excludedSections.push({ ...section, notebookId: notebook.id });
	}
	return next;
}

const label = (x: Named) => (x.name ? `${x.name}（${x.id}）` : x.id);

export function describeAccess(access: WriteAccess, source: "kv" | "env"): string {
	if (isEmpty(access)) return "書き込みを許可している場所はありません（読み取りだけ）。";
	const lines: string[] = [];
	if (access.notebooks.length) {
		lines.push("ノートブックごと許可：");
		for (const n of access.notebooks) {
			lines.push(`- ${label(n)}`);
			for (const s of access.excludedSections.filter((s) => s.notebookId === n.id)) {
				lines.push(`  - 除外：${label(s)}`);
			}
		}
	}
	if (access.sections.length) {
		lines.push("セクション単位で許可：");
		for (const s of access.sections) lines.push(`- ${label(s)}`);
	}
	if (source === "env") lines.push("", "（Worker の変数 WRITABLE_SECTION_IDS の初期値です。切り替えると以後はこのコネクタ内の保存先を使います）");
	return lines.join("\n");
}
