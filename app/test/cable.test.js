import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
	createDocument,
	createText,
	labelParts,
	printableArea,
	tailEnd,
	textFillsLabel,
	upgradeLabel,
	withTailAt,
} from "../src/model.js";
import { copyTurned, foldHalves, printedColumns } from "../src/render.js";
import { parse, serialize, LabelFileError, CURRENT_VERSION } from "../src/fileformat.js";
import { snapTargets } from "../src/snap.js";
import { dotScale } from "../src/units.js";

/** @type {import("../src/model.js").Label} */
const CABLE = {
	widthMm: 106,
	heightMm: 12.5,
	continuous: false,
	fold: true,
	tail: { lengthMm: -34, heightMm: 7 },
	endMarginMm: 2,
};
const right = { ...CABLE, tail: { ...CABLE.tail, lengthMm: 34 } };
/** @type {import("../src/model.js").Label} */
const FOLD_OVER = { widthMm: 74, heightMm: 14, continuous: false, fold: true, endMarginMm: 2 };
/** @type {import("../src/model.js").Label} */
const TAILED = {
	widthMm: 80,
	heightMm: 12,
	continuous: false,
	tail: { lengthMm: 30, heightMm: 6 },
};

test("a tail's sign says which end it's at", () => {
	assert.equal(tailEnd(CABLE), "left");
	assert.equal(tailEnd(right), "right");
	assert.equal(tailEnd(FOLD_OVER), null);
});

test("a cable label's flag is split into the half designed, next to the tail, and its copy", () => {
	assert.deepEqual(labelParts(CABLE), {
		tail: { x: 0, w: 34 },
		flag: { x: 34, w: 72 },
		face: { x: 34, w: 36 },
		copy: { x: 70, w: 36 },
	});
	assert.deepEqual(labelParts(right), {
		tail: { x: 72, w: 34 },
		flag: { x: 0, w: 72 },
		face: { x: 36, w: 36 },
		copy: { x: 0, w: 36 },
	});
	assert.equal(labelParts({ widthMm: 40 }), null);
});

test("a fold and a tail stand alone: a fold-over label designs its left half, a tail is left off", () => {
	assert.deepEqual(labelParts(FOLD_OVER), {
		tail: null,
		flag: { x: 0, w: 74 },
		face: { x: 0, w: 37 },
		copy: { x: 37, w: 37 },
	});
	assert.deepEqual(labelParts(TAILED), {
		tail: { x: 50, w: 30 },
		flag: { x: 0, w: 50 },
		face: { x: 0, w: 50 },
		copy: null,
	});
	// 2 mm from the end, as the paper says, and the usual 1 mm from the fold.
	assert.deepEqual(printableArea(FOLD_OVER), { x: 2, y: 1.5, w: 34, h: 11 });
	assert.deepEqual(printableArea(TAILED), { x: 1, y: 1.5, w: 48, h: 9 });
	assert.deepEqual(printableArea({ ...TAILED, endMarginMm: 2 }), { x: 2, y: 1.5, w: 46, h: 9 });
});

test("a new cable label's text fills the half that's designed, its paper's margin from the end", () => {
	// The flag starts at 34: 2 mm in from there, and 1 mm short of the fold at 70.
	assert.deepEqual(printableArea(CABLE), { x: 36, y: 1.5, w: 33, h: 9.5 });
	assert.deepEqual(printableArea(right), { x: 37, y: 1.5, w: 33, h: 9.5 });
	const doc = createDocument(CABLE);
	assert.ok(textFillsLabel(doc));
	assert.equal(doc.elements[0].x, 36);
});

test("moving the tail to the other end takes the design with it", () => {
	const doc = createDocument(CABLE);
	doc.elements.push(createText(doc, { x: 40, y: 2, w: 10, h: 5 }));
	doc.elements.push(createText(doc, { text: "tail", x: 5, y: 3, w: 20, h: 5 }));
	const moved = withTailAt(doc, "right");
	assert.deepEqual(moved.label.tail, { lengthMm: 34, heightMm: 7 });
	assert.equal(moved.label.fold, true);
	// The face's things keep their place inside its margins, which swap ends with the tail.
	assert.deepEqual(
		moved.elements.map((e) => e.x),
		[37, 41, 77],
	);
	assert.ok(textFillsLabel(withTailAt(createDocument(CABLE), "right")));
	assert.deepEqual(withTailAt(moved, "left").elements, doc.elements);
});

test("the copy half is the designed half turned half a turn, dot for dot", () => {
	const dots = dotScale();
	for (const label of [CABLE, right]) {
		const h = foldHalves(label, dots);
		assert.equal(h.w, 288);
		const width = 848;
		const height = 100;
		const data = new Uint8ClampedArray(width * height * 4).fill(255);
		const black = (x, y) => data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
		// A dot in the face's top-left corner, and one anywhere in the copy, which is replaced.
		black(h.face, 0);
		black(h.copy + 10, 50);
		copyTurned({ width, height, data }, h);
		const isBlack = (x, y) => data[(y * width + x) * 4] === 0;
		assert.ok(isBlack(h.face, 0));
		assert.ok(isBlack(h.copy + h.w - 1, height - 1), "turned to the copy's bottom-right corner");
		assert.ok(!isBlack(h.copy + 10, 50), "what was under the copy is gone");
	}
	assert.deepEqual(foldHalves(CABLE, dots), { w: 288, face: 272, copy: 560 });
	assert.deepEqual(foldHalves(right, dots), { w: 288, face: 288, copy: 0 });
	assert.deepEqual(foldHalves(FOLD_OVER, dots), { w: 296, face: 0, copy: 296 });
	assert.equal(foldHalves(TAILED, dots), null);
});

test("what prints: the flag without its tail, or the whole label", () => {
	const dots = dotScale();
	assert.deepEqual(printedColumns(CABLE, dots), { x: 272, w: 576 });
	assert.deepEqual(printedColumns(right, dots), { x: 0, w: 576 });
	assert.deepEqual(printedColumns(TAILED, dots), { x: 0, w: 400 });
	assert.equal(printedColumns(FOLD_OVER, dots), null);
	assert.equal(printedColumns({ ...CABLE, continuous: true }, dots), null);
});

test("folds and tails save and open, and a bad tail is refused", () => {
	for (const label of [CABLE, right, FOLD_OVER, TAILED]) {
		const doc = createDocument(label);
		assert.deepEqual(parse(serialize(doc)).doc, doc);
	}
	const doc = createDocument(CABLE);
	const broken = (tail) =>
		serialize({
			...doc,
			label: /** @type {any} */ ({ ...CABLE, tail: { ...CABLE.tail, ...tail } }),
		});
	assert.throws(() => parse(broken({ lengthMm: -100 })), LabelFileError);
	assert.throws(() => parse(broken({ lengthMm: 0.5 })), LabelFileError);
	assert.throws(() => parse(broken({ heightMm: 20 })), LabelFileError);
	assert.throws(() => parse(broken({ lengthMm: "left" })), LabelFileError);
	// A tail 0 long is none.
	assert.equal(parse(broken({ lengthMm: 0 })).doc.label.tail, undefined);
	// A roll neither folds nor has a tail.
	const roll = parse(serialize({ ...doc, label: { ...CABLE, continuous: true } })).doc.label;
	assert.equal(roll.tail, undefined);
	assert.equal(roll.fold, undefined);
	assert.equal(roll.endMarginMm, undefined);
	// The end margin saves with the label, and one too wide to leave room is refused.
	assert.equal(parse(serialize(doc)).doc.label.endMarginMm, 2);
	const margin = (endMarginMm) =>
		serialize({ ...doc, label: /** @type {any} */ ({ ...CABLE, endMarginMm }) });
	assert.throws(() => parse(margin(11)), LabelFileError);
	assert.throws(() => parse(margin("2")), LabelFileError);
});

test("a version 1 cable label opens with its fold and its signed tail", async () => {
	assert.equal(CURRENT_VERSION, 2);
	const text = await readFile(new URL("fixtures/v1-cable.label", import.meta.url), "utf8");
	const { doc, editor } = parse(text);
	assert.deepEqual(doc.label, {
		widthMm: 109,
		heightMm: 12.5,
		continuous: false,
		fold: true,
		tail: { lengthMm: 35, heightMm: 6 },
		endMarginMm: 2,
	});
	assert.equal(/** @type {any} */ (doc.elements[0]).text, "NAS port 3");
	assert.deepEqual(editor.selectedIds, ["e1"]);
	// Saved again, it's version 2, with no trace of the old shape.
	const saved = JSON.parse(serialize(doc));
	assert.equal(saved.version, 2);
	assert.equal(saved.label.cable, undefined);

	const raw = JSON.parse(text);
	raw.label.cable.tail = "left";
	assert.deepEqual(parse(JSON.stringify(raw)).doc.label.tail, { lengthMm: -35, heightMm: 6 });
	raw.label.cable = { tail: "left" };
	assert.throws(() => parse(JSON.stringify(raw)), LabelFileError);
	// A label remembered for a printer, which has no version, is brought up to date the same way.
	assert.deepEqual(upgradeLabel({ widthMm: 40, heightMm: 12 }), { widthMm: 40, heightMm: 12 });
});

test("things snap to the middle of the half being designed", () => {
	const { xs } = snapTargets(CABLE, printableArea(CABLE), []);
	assert.ok(xs.some((t) => t.kind === "center" && t.pos === 52));
});
