/**
 * 書き込みの前に、人に確認を求める（MCP の elicitation、プロトコル 2026-07-28 の input_required）。
 *
 * 確認トークン（write.ts）は「プレビューと同じ内容しか書けない」ことを保証するが、
 * トークンはモデルが持っているので「人が見て同意した」ことは保証しない。
 * そこで apply_page_update の中で、クライアント（claude.ai など）に確認フォームを出してもらい、
 * 人が「書き込む」を選んだときだけ書き込む。モデルはこの答えを作れない。
 */
import { CLIENT_CAPABILITIES_META_KEY, acceptedContent, inputRequired } from "@modelcontextprotocol/server";
import { z } from "zod";

export const CONFIRM_KEY = "confirm_write";
export const APPROVE = "書き込む";
export const REJECT = "やめる";

// 真偽値は required の扱いがクライアントで揺れるので、選択肢にする
const decisionSchema = (question: string, approve: string, reject: string) =>
	z.object({ decision: z.enum([approve, reject]).describe(question) });

/** 確認フォームの中身（既定はページへの書き込みの確認） */
export type ConfirmOptions = { key?: string; question?: string; approve?: string; reject?: string };

/**
 * 人の確認が取れないクライアントでどうするか（Worker の変数 WRITE_CONFIRMATION）
 * - "require"（既定）：書き込まない
 * - "token"：確認トークンだけで書き込む（以前の動き。確認フォームを出せないクライアント用）
 */
export type ConfirmMode = "require" | "token";
export function parseConfirmMode(value: string | undefined): ConfirmMode {
	return value?.trim() === "token" ? "token" : "require";
}

/** ツールのハンドラーが受け取る ctx のうち、ここで使う部分 */
export type ConfirmContext = {
	mcpReq?: { envelope?: Record<string, unknown>; inputResponses?: Record<string, unknown> };
};

/** この呼び出しで、クライアントが確認フォーム（form モードの elicitation）を出せると言っているか */
export function clientCanConfirm(ctx: ConfirmContext | undefined): boolean {
	const caps = ctx?.mcpReq?.envelope?.[CLIENT_CAPABILITIES_META_KEY] as
		| { elicitation?: { form?: unknown; url?: unknown } }
		| undefined;
	const e = caps?.elicitation;
	if (!e) return false;
	// 空のオブジェクトは form 対応の意味（仕様の後方互換）
	return e.form !== undefined || e.url === undefined;
}

const MAX_MESSAGE = 3800; // claude.ai は 4,000 文字まで

export type ConfirmOutcome =
	| { kind: "approved" }
	| { kind: "rejected"; reason: string }
	/** クライアントに確認フォームを出してもらう。ツールはこれをそのまま返す */
	| { kind: "ask"; result: ReturnType<typeof inputRequired> }
	/** クライアントが確認フォームを出せない */
	| { kind: "unsupported" };

/**
 * 人の確認を求める。最初の呼び出しでは "ask"（ツールはそれを返す）、
 * クライアントが答えを持ってもう一度呼んできたら "approved" か "rejected"。
 */
export function confirmWithUser(
	ctx: ConfirmContext | undefined,
	message: string,
	options: ConfirmOptions = {},
): ConfirmOutcome {
	const {
		key = CONFIRM_KEY,
		question = "この内容で OneNote に書き込みますか",
		approve = APPROVE,
		reject = REJECT,
	} = options;
	const schema = decisionSchema(question, approve, reject);
	if (!clientCanConfirm(ctx)) return { kind: "unsupported" };
	const responses = ctx?.mcpReq?.inputResponses;
	if (responses && key in responses) {
		const answer = acceptedContent(responses, key, schema);
		if (answer?.decision === approve) return { kind: "approved" };
		return {
			kind: "rejected",
			reason: answer ? `ユーザーが「${reject}」を選びました。` : "ユーザーが確認に答えなかったか、断りました。",
		};
	}
	const text = message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}\n…（長いので省略）` : message;
	return {
		kind: "ask",
		result: inputRequired({
			inputRequests: { [key]: inputRequired.elicit({ message: text, requestedSchema: schema }) },
		}),
	};
}
