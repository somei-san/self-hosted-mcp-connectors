import { describe, expect, it } from "vitest";
import { dueMaxInclusive, isTaskListAllowed, normalizeDue, parseIdList, summarizeTask } from "../src/rules";

describe("normalizeDue", () => {
	it("日付を 00:00 UTC の RFC 3339 にする", () => {
		expect(normalizeDue("2026-12-24")).toBe("2026-12-24T00:00:00.000Z");
	});
	it("時刻つきや存在しない日付は断る", () => {
		expect(() => normalizeDue("2026-12-24T10:00:00Z")).toThrow("YYYY-MM-DD");
		expect(() => normalizeDue("2026-02-30")).toThrow("存在しない");
	});
});

describe("dueMaxInclusive", () => {
	it("指定した日を含むよう翌日の 00:00 にする（月またぎ・年またぎ）", () => {
		expect(dueMaxInclusive("2026-12-31")).toBe("2027-01-01T00:00:00.000Z");
		expect(dueMaxInclusive("2028-02-28")).toBe("2028-02-29T00:00:00.000Z");
	});
});

describe("リストの許可", () => {
	it("空ならすべて許可、指定があればそれだけ", () => {
		expect(isTaskListAllowed(parseIdList(""), "a")).toBe(true);
		expect(isTaskListAllowed(parseIdList(" a , b "), "b")).toBe(true);
		expect(isTaskListAllowed(parseIdList("a,b"), "c")).toBe(false);
	});
});

describe("summarizeTask", () => {
	it("期限は日付だけ、状態は open/completed に", () => {
		expect(
			summarizeTask({ id: "1", title: "t", status: "needsAction", due: "2026-12-24T00:00:00.000Z" }),
		).toEqual({ id: "1", title: "t", status: "open", due: "2026-12-24" });
		expect(summarizeTask({ id: "2", status: "completed", completed: "x" })).toEqual({
			id: "2",
			title: "",
			status: "completed",
			completedAt: "x",
		});
	});
});
