/**
 * SVG を PNG の画像にする（グラフや図を Discord に画像で貼るため）。
 * 変換は Worker の中（resvg の wasm）で行い、SVG の中身を外のサービスへ送らない。
 * 文字を描くためのフォント（Noto Sans JP）だけは Google Fonts から取ってくる（フォントのファイルを取るだけで、SVG の中身は送らない）。
 */
import { initWasm, Resvg } from "@resvg/resvg-wasm";

/** 出力する画像の幅・高さの上限（px） */
export const MAX_PNG_SIDE = 4096;
/** 幅を指定しないときの、出力の幅の上限（px） */
export const DEFAULT_MAX_WIDTH = 1200;

/** Google Fonts の CSS。古い形式（TrueType）の URL を返してもらうため、User-Agent は付けない */
const fontCssUrl = (weight: number) => `https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@${weight}`;
export const FONT_FAMILY = "Noto Sans JP";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const fontCache = new Map<number, Promise<Uint8Array>>();

/** Noto Sans JP の1つの太さ（400 か 700）を取ってくる。同じ Worker の中では使い回す */
export function loadFont(weight: 400 | 700, fetchFn: FetchFn = fetch): Promise<Uint8Array> {
	let p = fontCache.get(weight);
	if (!p) {
		p = (async () => {
			const css = await fetchFn(fontCssUrl(weight), { cf: { cacheTtl: 86400, cacheEverything: true } } as RequestInit);
			if (!css.ok) throw new Error(`フォントを取ってこられませんでした（${css.status}）。`);
			const url = /url\((https:\/\/fonts\.gstatic\.com\/[^)]+\.(?:ttf|otf))\)/.exec(await css.text())?.[1];
			if (!url) throw new Error("フォントの URL が見つかりませんでした。");
			const r = await fetchFn(url, { cf: { cacheTtl: 2592000, cacheEverything: true } } as RequestInit);
			if (!r.ok) throw new Error(`フォントを取ってこられませんでした（${r.status}）。`);
			return new Uint8Array(await r.arrayBuffer());
		})();
		fontCache.set(weight, p);
		// 失敗したら次はやり直せるようにする
		p.catch(() => fontCache.delete(weight));
	}
	return p;
}

/** SVG が使う太さ。文字が無ければ空（フォントを読み込まない。読み込みは重いため） */
export function fontWeightsFor(svg: string): (400 | 700)[] {
	if (!/<text[\s>]/i.test(svg)) return [];
	const bold = /font-weight\s*[:=]\s*["']?\s*(bold|bolder|[6-9]00)/i.test(svg);
	return bold ? [400, 700] : [400];
}

let wasmReady: Promise<void> | undefined;

/** resvg の wasm を一度だけ読み込む（Worker では wasm のモジュール、テストではファイルの中身を渡す） */
export function initRenderer(wasm: WebAssembly.Module | BufferSource): Promise<void> {
	wasmReady ??= initWasm(wasm);
	return wasmReady;
}

export type RenderOptions = {
	/** 出力の幅（px）。省略すると SVG の幅の2倍（DEFAULT_MAX_WIDTH まで。SVG がそれより大きければそのまま） */
	width?: number;
	/** 背景色。省略すると白（Discord のダークテーマでも見えるように） */
	background?: string;
};

export type SvgRenderer = (svg: string, opts?: RenderOptions) => Promise<Uint8Array>;

/** SVG を PNG にする関数を作る。wasm は呼ばれたときに読み込む */
export function createSvgRenderer(loadWasm: () => WebAssembly.Module | BufferSource, fetchFn: FetchFn = fetch): SvgRenderer {
	return async (svg, opts = {}) => {
		if (!/<svg[\s>]/i.test(svg)) throw new Error("SVG として読めませんでした（<svg> がありません）。");
		await initRenderer(loadWasm());
		const fontBuffers = await Promise.all(fontWeightsFor(svg).map((w) => loadFont(w, fetchFn)));
		const font = {
			fontBuffers,
			defaultFontFamily: FONT_FAMILY,
			sansSerifFamily: FONT_FAMILY,
			serifFamily: FONT_FAMILY,
			monospaceFamily: FONT_FAMILY,
		};
		const background = opts.background ?? "white";
		let w: number;
		let h: number;
		try {
			// 大きさを知るだけなので、フォントは読み込まない（フォントの読み込みが重いため）
			const probe = new Resvg(svg, { font: { fontBuffers: [] } });
			w = probe.width;
			h = probe.height;
			probe.free();
		} catch (e) {
			throw new Error(`SVG を読めませんでした：${e instanceof Error ? e.message : String(e)}`);
		}
		if (!(w > 0 && h > 0)) throw new Error("SVG の大きさが分かりませんでした（width・height か viewBox を付けてください）。");
		// 既定は2倍（くっきり見えるように）。ただし幅 DEFAULT_MAX_WIDTH まで（変換の手間を抑えるため）
		const width = Math.round(opts.width ?? Math.min(w * 2, Math.max(w, DEFAULT_MAX_WIDTH), (w * MAX_PNG_SIDE) / Math.max(w, h)));
		if (width < 1 || width > MAX_PNG_SIDE || (h * width) / w > MAX_PNG_SIDE) {
			throw new Error(`画像が大きすぎます。幅・高さは ${MAX_PNG_SIDE}px までです。`);
		}
		const resvg = new Resvg(svg, { font, background, fitTo: { mode: "width", value: width } });
		try {
			const image = resvg.render();
			const png = image.asPng();
			image.free();
			return png;
		} finally {
			resvg.free();
		}
	};
}
