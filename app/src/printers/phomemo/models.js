// Phomemo D-series models, as data.
import { dSeries } from "./driver.js";

const label = (heightMm, widths) => widths.map((widthMm) => ({ widthMm, heightMm }));
// The D-series label sizes. The D30 itself takes the 12 mm ones; which of the wider ones each
// relative takes isn't known, so the A30 and P15 offer them all.
// Phomemo's cable labels: a 74 mm flag and a 35 mm tail, as sold (12.5 mm × 74 mm + 35 mm). Which end of the roll the tail comes
// out first isn't known, so the label panel lets it be swapped.
const CABLE = {
	widthMm: 109,
	heightMm: 12.5,
	cable: { tailMm: 35, tailHeightMm: 6, tail: /** @type {"left"} */ ("left") },
};
const D_SERIES_12 = [...label(12, [40, 30, 50]), CABLE];
const D_SERIES_ALL = [...D_SERIES_12, ...label(14, [25, 28, 30, 40, 50]), ...label(15, [30, 50])];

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
	presets: D_SERIES_12,
	continuousHeightMm: 12,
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
	model("A30", { feedLines: 12, feedAfter: "last", presets: D_SERIES_ALL }),
	model("P15", { feedLines: 0, presets: D_SERIES_ALL }),
];
