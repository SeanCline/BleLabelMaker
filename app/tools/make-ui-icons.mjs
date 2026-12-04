// Builds icons/ui.svg, one sprite of the Lucide icons the page uses, from the pinned
// lucide-static package: npm run ui-icons. The page shows one with
// <svg class="icon"><use href="icons/ui.svg#name" /></svg>; .icon in styles.css draws it.
import { copyFile, readFile, writeFile } from "node:fs/promises";

const ICONS = [
	// File menu, undo and print
	"file",
	"file-plus",
	"folder-open",
	"download",
	"share-2",
	"history",
	"undo-2",
	"redo-2",
	"printer",
	"chevron-down",
	"chevron-left",
	"chevron-right",
	// The label size, and the batch list
	"tag",
	"table",
	// Adding elements, and the list of them
	"type",
	"shapes",
	"square",
	"star",
	"circle",
	"minus",
	"move-right",
	"move-left",
	"barcode",
	"qr-code",
	"image",
	"layers",
	// Zoom and ruler
	"zoom-in",
	"zoom-out",
	"ruler",
	// The bar over the label
	"bold",
	"italic",
	"underline",
	"align-left",
	"align-center",
	"align-right",
	"smile",
	"pencil",
	"check",
	"copy",
	"trash-2",
	"sliders-horizontal",
	"align-start-vertical",
	"align-center-vertical",
	"align-end-vertical",
	"align-start-horizontal",
	"align-center-horizontal",
	"align-end-horizontal",
	"align-horizontal-distribute-center",
	"align-vertical-distribute-center",
	"x",
	"grip-vertical",
	"braces",
	// The settings under More
	"contrast",
	"scaling",
	"square-dimensions",
	"type-outline",
	"pen-tool",
	"captions",
	"image-up",
	"crop",
	"maximize-2",
	"circle-dot",
	// The printer menu
	"monitor",
	"bluetooth",
	"bluetooth-searching",
	"cable",
	"plug",
	"unplug",
	"rotate-cw",
	"unlink",
	"clipboard-copy",
	"battery-low",
	"battery-medium",
	"battery-full",
	"battery-charging",
	// The label size, the batch list, history and dialogs
	"move-horizontal",
	"heading",
	"search",
	"bug",
	// What a QR code holds, and a Wi-Fi network's visibility
	"text",
	"link",
	"wifi",
	"phone",
	"message-square-text",
	"mail",
	"contact-round",
	"eye",
	"eye-off",
	// Request a font, in the font list
	"message-square-share",
];

// Drawn here, in Lucide's style (24 grid, 2 px round strokes), where it has nothing that fits.
const BOX = '<rect width="18" height="18" x="3" y="3" rx="2" />';
/** Two centred lines of text in a box, at its top, middle or bottom. */
const textIn = (y) => `${BOX}<path d="M7 ${y}h10" /><path d="M9 ${y + 4}h6" />`;
// Lucide's "letters" A, with its B under it rather than beside it.
const A = '<path d="m8 10 3.453-7.648a.6.6 0 0 1 1.094 0L16 10" /><path d="M15 8H9" />';
const B =
	'<path d="M9 18h4a2 2 0 0 1 0 4H9.5a.5.5 0 0 1-.5-.5v-7a.5.5 0 0 1 .5-.5H12a2 2 0 0 1 0 4" />';
// Dither and Threshold are one gradient, black at the top left to white at the bottom right,
// each drawn as that way of printing it would. The dots are an ordered (2×2 Bayer) dither:
// real error diffusion at this size looks like noise rather than a fade.
const FILL = 'fill="currentColor" stroke="none"';
/** Black squares filling the box's inside, from rows of "#" (black) and "." (white). */
const pixels = (rows) => {
	const cell = 16 / rows.length;
	const at = (n) => +(4 + n * cell).toFixed(3);
	let d = "";
	rows.forEach((row, y) => {
		for (const run of row.matchAll(/#+/g))
			d += `M${at(run.index)} ${at(y)}H${at(run.index + run[0].length)}V${at(y + 1)}H${at(run.index)}z`;
	});
	return `${BOX}<path ${FILL} d="${d}" />`;
};
const SPLIT = "M4 20c5 0 6-3 8-8s3-8 8-8";
/** Diagonals across the box's inside: x + y = c rising (1), x − y = c falling (−1). */
const diagonals = (slope, cs) =>
	cs
		.map((c) => {
			const ends =
				slope > 0
					? [Math.max(3, c - 21), Math.min(21, c - 3)].map((x) => [x, c - x])
					: [Math.max(3, c + 3), Math.min(21, c + 21)].map((x) => [x, x - c]);
			return `<path d="M${ends[0].join(" ")}L${ends[1].join(" ")}" />`;
		})
		.join("");
const CUSTOM = {
	// A shape's fill: nothing, solid, or one of the shadings it prints.
	"fill-none": BOX,
	"fill-solid": `<rect ${FILL} width="18" height="18" x="3" y="3" rx="2" />`,
	"fill-stripes": BOX + diagonals(1, [15, 24, 33]),
	"fill-dots": `${BOX}<path ${FILL} d="${[8, 12, 16]
		.flatMap((y, row) =>
			(row % 2 ? [10, 14] : [8, 12, 16]).map(
				(x) => `M${x - 1.25} ${y}a1.25 1.25 0 1 0 2.5 0a1.25 1.25 0 1 0-2.5 0`,
			),
		)
		.join("")}" />`,
	"fill-hatch": BOX + diagonals(1, [15, 24, 33]) + diagonals(-1, [-9, 0, 9]),
	// A line's style, beside Lucide's minus for solid.
	"line-dashed": '<path d="M3 12h4" /><path d="M10 12h4" /><path d="M17 12h4" />',
	"line-dotted":
		'<path d="M4 12h.01" /><path d="M8 12h.01" /><path d="M12 12h.01" /><path d="M16 12h.01" /><path d="M20 12h.01" />',
	dither: pixels(["##.#.#.", "#####.#", ".#.#.#.", "###.#.#", ".#.#...", "#.#.#..", ".#....."]),
	threshold: `<path ${FILL} d="${SPLIT}L4 4z" />${BOX}<path d="${SPLIT}" />`,
	"text-valign-top": textIn(8),
	"text-valign-middle": textIn(10),
	"text-valign-bottom": textIn(12),
	"letters-stacked": A + B,
	// Darkness: the same dots as Dither, sparser or denser.
	"density-light": pixels([
		".......",
		".#...#.",
		".......",
		"...#...",
		".......",
		".#...#.",
		".......",
	]),
	"density-normal": pixels([
		"#.#.#.#",
		".#.#.#.",
		"#.#.#.#",
		".#.#.#.",
		"#.#.#.#",
		".#.#.#.",
		"#.#.#.#",
	]),
	"density-dark": pixels([
		"#######",
		"##.####",
		"#######",
		"####.##",
		"#######",
		"##.####",
		"#######",
	]),
};

const source = new URL("../node_modules/lucide-static/", import.meta.url);
const { version } = JSON.parse(await readFile(new URL("package.json", source), "utf8"));
const symbols = [];
for (const name of ICONS) {
	const svg = await readFile(new URL(`icons/${name}.svg`, source), "utf8");
	const body = svg
		.slice(svg.indexOf(">", svg.indexOf("<svg")) + 1, svg.lastIndexOf("</svg>"))
		.trim()
		.replace(/\s*\n\s*/g, "");
	symbols.push(`<symbol id="${name}" viewBox="0 0 24 24">${body}</symbol>`);
}
for (const [name, body] of Object.entries(CUSTOM))
	symbols.push(`<symbol id="${name}" viewBox="0 0 24 24">${body}</symbol>`);
await writeFile(
	new URL("../icons/ui.svg", import.meta.url),
	`<!-- Lucide v${version} (ISC; icons/LICENSE-lucide.txt), and a few drawn in its style. Made by tools/make-ui-icons.mjs. -->
<svg xmlns="http://www.w3.org/2000/svg">
${symbols.join("\n")}
</svg>
`,
);
await copyFile(new URL("LICENSE", source), new URL("../icons/LICENSE-lucide.txt", import.meta.url));
