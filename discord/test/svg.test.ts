import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createSvgRenderer, fontWeightsFor } from "../src/svg";

const wasm = readFileSync(fileURLToPath(new URL("../../node_modules/@resvg/resvg-wasm/index_bg.wasm", import.meta.url).href));

/** フォントの代役（Google Fonts には取りに行かない）。中身はフォントではないので文字は描かれない */
function fakeFonts() {
	const fetched: string[] = [];
	const fetchFn = async (url: string) => {
		fetched.push(url);
		if (url.startsWith("https://fonts.googleapis.com/")) {
			const w = /wght@(\d+)/.exec(url)?.[1];
			return new Response(`@font-face { src: url(https://fonts.gstatic.com/s/notosansjp/v1/w${w}.ttf) format('truetype'); }`);
		}
		return new Response(new Uint8Array([0, 1, 0, 0]));
	};
	return { fetched, fetchFn };
}

/** PNG の幅と高さ（IHDR） */
function pngSize(png: Uint8Array) {
	expect([...png.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
	const v = new DataView(png.buffer, png.byteOffset);
	return { width: v.getUint32(16), height: v.getUint32(20) };
}

const shapes = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect x="10" y="10" width="100" height="50" fill="#4e79a7"/></svg>`;

describe("fontWeightsFor", () => {
	it("文字が無ければフォントを読まず、太字があれば太字も読む", () => {
		expect(fontWeightsFor(shapes)).toEqual([]);
		expect(fontWeightsFor(`<svg><text>a</text></svg>`)).toEqual([400]);
		expect(fontWeightsFor(`<svg><text font-weight="bold">a</text></svg>`)).toEqual([400, 700]);
		expect(fontWeightsFor(`<svg><style>.t{font-weight: 700}</style><text class="t">a</text></svg>`)).toEqual([400, 700]);
	});
});

describe("createSvgRenderer", () => {
	it("SVG を PNG にする。既定は2倍の大きさで、文字が無ければフォントを取りに行かない", async () => {
		const { fetched, fetchFn } = fakeFonts();
		const render = createSvgRenderer(() => wasm, fetchFn);
		expect(pngSize(await render(shapes))).toEqual({ width: 600, height: 400 });
		expect(fetched).toEqual([]);
	});

	it("幅を指定できる。既定の幅は 1200px まで", async () => {
		const render = createSvgRenderer(() => wasm, fakeFonts().fetchFn);
		expect(pngSize(await render(shapes, { width: 150 }))).toEqual({ width: 150, height: 100 });
		const wide = shapes.replace('width="300" height="200"', 'width="1000" height="500"');
		expect(pngSize(await render(wide))).toEqual({ width: 1200, height: 600 });
	});

	it("文字があればフォントを Google Fonts から取ってくる（同じ Worker では使い回す）", async () => {
		const { fetched, fetchFn } = fakeFonts();
		const render = createSvgRenderer(() => wasm, fetchFn);
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><text x="10" y="50" font-weight="bold">合計</text></svg>`;
		pngSize(await render(svg));
		pngSize(await render(svg));
		expect(fetched.filter((u) => u.includes("googleapis")).map((u) => /wght@(\d+)/.exec(u)?.[1])).toEqual(["400", "700"]);
		expect(fetched.filter((u) => u.includes("gstatic"))).toHaveLength(2);
	});

	it("SVG でないもの・大きすぎるものは断る", async () => {
		const render = createSvgRenderer(() => wasm, fakeFonts().fetchFn);
		await expect(render("hello")).rejects.toThrow("SVG");
		await expect(render(shapes, { width: 5000 })).rejects.toThrow("大きすぎ");
		const tall = shapes.replace('width="300" height="200"', 'width="100" height="3000"');
		await expect(render(tall, { width: 200 })).rejects.toThrow("大きすぎ");
	});
});
