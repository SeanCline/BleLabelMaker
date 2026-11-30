import { test } from "node:test";
import assert from "node:assert/strict";
import {
	cableParts,
	createDocument,
	createText,
	printableArea,
	textFillsLabel,
	withCableTail,
} from "../src/model.js";
import { cableFlag, cableHalves, copyTurned } from "../src/render.js";
import { parse, serialize, LabelFileError } from "../src/fileformat.js";
import { snapTargets } from "../src/snap.js";
import { dotScale } from "../src/units.js";

const CABLE = {
	widthMm: 106,
	heightMm: 12.5,
	continuous: false,
	cable: { tailMm: 34, tailHeightMm: 7, tail: /** @type {"left"|"right"} */ ("left") },
};
const right = { ...CABLE, cable: { ...CABLE.cable, tail: /** @type {const} */ ("right") } };

test("a cable label's flag is split into the half designed, next to the tail, and its copy", () => {
	assert.deepEqual(cableParts(CABLE), {
		tail: { x: 0, w: 34 },
		face: { x: 34, w: 36 },
		copy: { x: 70, w: 36 },
	});
	assert.deepEqual(cableParts(right), {
		tail: { x: 72, w: 34 },
		face: { x: 36, w: 36 },
		copy: { x: 0, w: 36 },
	});
	assert.equal(cableParts({ widthMm: 40 }), null);
});

test("a new cable label's text fills the half that's designed", () => {
	assert.deepEqual(printableArea(CABLE), { x: 35, y: 1.5, w: 34, h: 9.5 });
	const doc = createDocument(CABLE);
	assert.ok(textFillsLabel(doc));
	assert.equal(doc.elements[0].x, 35);
});

test("moving the tail to the other end takes the design with it", () => {
	const doc = createDocument(CABLE);
	doc.elements.push(createText(doc, { x: 40, y: 2, w: 10, h: 5 }));
	doc.elements.push(createText(doc, { text: "tail", x: 5, y: 3, w: 20, h: 5 }));
	const moved = withCableTail(doc, "right");
	assert.equal(moved.label.cable.tail, "right");
	assert.deepEqual(
		moved.elements.map((e) => e.x),
		[37, 42, 77],
	);
	assert.ok(textFillsLabel(withCableTail(createDocument(CABLE), "right")));
	assert.deepEqual(withCableTail(moved, "left").elements, doc.elements);
});

test("the copy half is the designed half turned half a turn, dot for dot", () => {
	const dots = dotScale();
	for (const label of [CABLE, right]) {
		const h = cableHalves(label, dots);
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
	assert.deepEqual(cableHalves(CABLE, dots), { w: 288, face: 272, copy: 560 });
	assert.deepEqual(cableHalves(right, dots), { w: 288, face: 288, copy: 0 });
	// What's printed: the flag, without the tail.
	assert.deepEqual(cableFlag(CABLE, dots), { x: 272, w: 576 });
	assert.deepEqual(cableFlag(right, dots), { x: 0, w: 576 });
});

test("cable labels save and open, and a bad tail is refused", () => {
	const doc = createDocument(CABLE);
	assert.deepEqual(parse(serialize(doc)).doc, doc);
	const broken = (cable) =>
		serialize({
			...doc,
			label: /** @type {any} */ ({ ...CABLE, cable: { ...CABLE.cable, ...cable } }),
		});
	assert.throws(() => parse(broken({ tail: "top" })), LabelFileError);
	assert.throws(() => parse(broken({ tailMm: 100 })), LabelFileError);
	assert.throws(() => parse(broken({ tailHeightMm: 20 })), LabelFileError);
	// A roll has no tail, so a continuous label drops one.
	const roll = parse(serialize({ ...doc, label: { ...CABLE, continuous: true } })).doc.label;
	assert.equal(roll.cable, undefined);
});

test("things snap to the middle of the half being designed", () => {
	const { xs } = snapTargets(CABLE, printableArea(CABLE), []);
	assert.ok(xs.some((t) => t.kind === "center" && t.pos === 52));
});
