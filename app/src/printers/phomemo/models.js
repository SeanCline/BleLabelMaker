// Phomemo D-series models, as data.
import { dSeries } from "./driver.js";

const label = (heightMm, widths) => widths.map((widthMm) => ({ widthMm, heightMm }));
// Phomemo's cable labels: a 74 mm flag and a 35 mm tail, as sold (12.5 mm × 74 mm + 35 mm).
// The tail is 7 mm tall (measured on a scan). Which end of the roll the tail comes out first
// isn't known, so the label panel lets it be swapped. Like Phomemo's app, things are kept 2 mm
// from the flag's ends: a D30 has been seen to start a flag about 1.5 mm early.
const CABLE = {
	widthMm: 109,
	heightMm: 12.5,
	fold: true,
	tail: { lengthMm: -35, heightMm: 7 },
	endMarginMm: 2,
};
// The same flag on 14 mm stock, with no tail ("白色无孔", white with no hole).
const FOLD_OVER = { widthMm: 74, heightMm: 14, fold: true, endMarginMm: 2 };
/**
 * The sizes Phomemo's app offers a D30, asked for by its serial number (see
 * reference/phomemo-api). Labels taller than the 12 mm head print centred on it. The first
 * is the size a new label starts at.
 */
const D_SERIES = [
	...label(12, [40, 22, 24, 30, 50]),
	CABLE,
	...label(13, [35]),
	...label(14, [25, 28, 30, 40, 50, 60, 74]),
	FOLD_OVER,
	...label(15, [26, 30, 40, 50]),
];

/** @returns {import("../index.js").PrinterModel} */
const model = (name, more = {}) => ({
	id: name.toLowerCase().replace(/\s+/g, "-"),
	name,
	prefixes: [name.replace(/\s+/g, "").toUpperCase()],
	vendor: "Phomemo",
	driver: dSeries,
	headDots: 96,
	// The head spans the tape's height, so a label goes through on its side.
	labelTurn: 90,
	dotsPerMm: 8,
	// Clears the tear bar after a continuous label (confirmed on a D30).
	feedLines: 23,
	feedAfter: "each",
	presets: D_SERIES,
	continuousHeightMm: 15,
	tested: false,
	...more,
});

/** @type {import("../index.js").PrinterModel[]} */
export const MODELS = [
	model("D30", { tested: true }),
	// These print exactly like the D30. What each calls itself over Bluetooth is a guess from
	// its name.
	...["D10", "D20", "D30 Pro", "D30s", "D35", "Q30", "V30D"].map((name) => model(name)),
	// The D30's print sequence with different continuous-paper feeds.
	model("A30", { feedLines: 12, feedAfter: "last" }),
	model("P15", { feedLines: 0 }),
];
