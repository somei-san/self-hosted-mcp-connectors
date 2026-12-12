/**
 * ツールの入力の決まり（API を呼ばずに確かめられる部分）。
 */

/** カンマ区切りの id リスト。空なら制限なし（すべてのリスト） */
export function parseIdList(csv: string | undefined): string[] {
	return (csv || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

/** 許可されたリストか。allowed が空ならすべて許可 */
export function isTaskListAllowed(allowed: string[], tasklistId: string): boolean {
	return allowed.length === 0 || allowed.includes(tasklistId);
}

/**
 * 期限の指定を Google Tasks の形（RFC 3339、時刻は 00:00 UTC）にそろえる。
 * Google Tasks は期限の日付だけを持ち、時刻は捨てるので、日付だけを受け付ける。
 *   "2026-12-24" → "2026-12-24T00:00:00.000Z"
 */
export function normalizeDue(due: string): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due.trim());
	if (!m) throw new Error(`期限は YYYY-MM-DD の形で指定してください（受け取った値：${due}）`);
	const [, y, mo, d] = m;
	const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
	if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(mo) - 1 || date.getUTCDate() !== Number(d)) {
		throw new Error(`存在しない日付です：${due}`);
	}
	return date.toISOString();
}

/** dueMax は「この時刻より前」なので、指定した日を含めるために翌日の 00:00 にする */
export function dueMaxInclusive(day: string): string {
	const d = new Date(normalizeDue(day));
	d.setUTCDate(d.getUTCDate() + 1);
	return d.toISOString();
}

/** Claude に返す形。期限は日付だけにして読みやすく */
export function summarizeTask(t: {
	id: string;
	title?: string;
	notes?: string;
	status?: string;
	due?: string;
	completed?: string;
	parent?: string;
}) {
	return {
		id: t.id,
		title: t.title ?? "",
		...(t.notes ? { notes: t.notes } : {}),
		status: t.status === "completed" ? "completed" : "open",
		...(t.due ? { due: t.due.slice(0, 10) } : {}),
		...(t.completed ? { completedAt: t.completed } : {}),
		...(t.parent ? { parent: t.parent } : {}),
	};
}
