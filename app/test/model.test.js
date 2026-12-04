import { test } from "node:test";
import assert from "node:assert/strict";
import {
	createDocument,
	createText,
	createShape,
	lineAcrossMm,
	LINE_GRAB_MM,
	resizeLabel,
	printableArea,
	rotateTo,
	quarterOf,
	tiltOf,
	footprint,
	normalAngle,
	alignPatches,
	distributePatches,
	placeCopies,
	boundsOf,
} from "../src/model.js";
import { History } from "../src/history.js";
import { polygonCorners } from "../src/painters/shapes.js";
import { typeName } from "../src/ui/describe.js";
import { threshold, toOneBit } from "../src/raster.js";

test("a text filling the label keeps filling it when the label changes size", () => {
	const doc = resizeLabel(createDocument(), { widthMm: 50, heightMm: 15, continuous: false });
	const { x, y, w, h } = doc.elements[0];
	assert.deepEqual({ x, y, w, h }, printableArea({ widthMm: 50, heightMm: 15 }));
});

test("resizing a design clamps elements back onto the label", () => {
	const doc = createDocument({ widthMm: 50, heightMm: 12, continuous: false });
	doc.elements.push(createText(doc, { x: 45, y: 0, w: 10, h: 4 }));
	const next = resizeLabel(doc, { widthMm: 30, heightMm: 12, continuous: false });
	const e = next.elements[1];
	assert.ok(e.x + e.w <= 30);
});

test("history groups, undoes and redoes", () => {
	const h = new History({ v: 0 });
	h.push({ v: 1 }, "typing");
	h.push({ v: 2 }, "typing");
	h.push({ v: 3 });
	assert.deepEqual(h.undo(), { v: 2 });
	assert.deepEqual(h.undo(), { v: 0 });
	assert.equal(h.canUndo, false);
	assert.deepEqual(h.redo(), { v: 2 });
	h.push({ v: 9 });
	assert.equal(h.canRedo, false);
});

test("history keeps a picture once however many steps have it, and lets go of it", () => {
	const picture = `data:image/png;base64,${"A".repeat(300_000)}`;
	const doc = (x, src = picture) => ({ elements: [{ x, src }, { text: "Salt" }] });
	const h = new History(doc(0));
	for (let x = 1; x <= 50; x++) h.push(doc(x));
	assert.equal(h.pooled, 1);
	const held = h.stack.reduce((n, s) => n + s.length, 0);
	assert.ok(held < 10_000, `${held} characters for 51 steps`);
	assert.deepEqual(h.undo(), doc(49), "undo gives the picture back");
	// Another picture, then enough steps that the first is out of undo's reach.
	const other = `data:image/png;base64,${"B".repeat(3000)}`;
	const small = new History(doc(0), 3);
	for (let x = 1; x <= 3; x++) small.push(doc(x, other));
	assert.equal(small.pooled, 1, "the first picture is gone with the steps that had it");
	assert.deepEqual(small.undo(), doc(2, other));
});

test("threshold and dither produce pure black/white", () => {
	const mk = () => {
		const data = new Uint8ClampedArray(16 * 16 * 4);
		for (let i = 0; i < data.length; i += 4) {
			data[i] = data[i + 1] = data[i + 2] = (i / 4) % 256;
			data[i + 3] = 255;
		}
		return { width: 16, height: 16, data };
	};
	const t = threshold(mk());
	for (let i = 0; i < t.data.length; i += 4) assert.ok(t.data[i] === 0 || t.data[i] === 255);
	const d = toOneBit(mk(), { mode: "dither" });
	let black = 0;
	for (let i = 0; i < d.data.length; i += 4) {
		assert.ok(d.data[i + 3] === 0 || (d.data[i] === 0 && d.data[i + 3] === 255));
		if (d.data[i + 3]) black++;
	}
	// A 0..255 ramp should dither to roughly half black.
	assert.ok(black > 96 && black < 160, `black=${black}`);
});

test("rotating a quarter turn swaps width and height around the centre", () => {
	const doc = createDocument();
	const e = createText(doc, { x: 10, y: 2, w: 20, h: 6 });
	const r = rotateTo(e, 90);
	assert.deepEqual([r.x, r.y, r.w, r.h, r.rotation], [17, -5, 6, 20, 90]);
	const half = rotateTo(e, 180);
	assert.deepEqual([half.x, half.y, half.w, half.h], [10, 2, 20, 6]);
	assert.deepEqual(rotateTo(r, 0), { ...e });
});

test("any angle: the box lies at the nearest quarter turn, and the rest slants it", () => {
	const doc = createDocument();
	const e = createText(doc, { x: 10, y: 2, w: 20, h: 6 });
	const slight = rotateTo(e, 30);
	assert.deepEqual([slight.x, slight.w, quarterOf(slight), tiltOf(slight)], [10, 20, 0, 30]);
	// Past the diagonal the box swaps, as a quarter turn does, and slants back the other way:
	// the same place on the label.
	const steep = rotateTo(e, 60);
	assert.deepEqual([steep.x, steep.y, steep.w, steep.h], [17, -5, 6, 20]);
	assert.deepEqual([quarterOf(steep), tiltOf(steep)], [1, -30]);
	assert.deepEqual(rotateTo(steep, 30), slight);
	assert.deepEqual([rotateTo(e, -15).rotation, quarterOf(rotateTo(e, -15))], [345, 0]);
	assert.deepEqual([normalAngle(-0.04), normalAngle(720.26), normalAngle(359.96)], [0, 0.3, 0]);
	// The upright box round a slanted one, for lining things up by what shows.
	const f = footprint(rotateTo(createText(doc, { x: 0, y: 0, w: 10, h: 10 }), 45));
	assert.deepEqual(
		[f.x, f.y, f.w, f.h].map((v) => Math.round(v * 1000) / 1000),
		[-2.071, -2.071, 14.142, 14.142],
	);
	assert.deepEqual(footprint(e), { x: 10, y: 2, w: 20, h: 6 });
});

test("a box is a regular polygon stretched to fill it, standing on a side", () => {
	const near = (pts) => pts.map((p) => p.map((v) => Math.round(v * 1000) / 1000 + 0));
	// Four sides: the box itself.
	assert.deepEqual(
		near(polygonCorners(4, 20, 10)).sort(),
		[
			[0, 0],
			[0, 10],
			[20, 0],
			[20, 10],
		].sort(),
	);
	// Three: a point at the top middle, the base along the bottom.
	const tri = near(polygonCorners(3, 12, 9));
	assert.deepEqual(
		tri.find(([, y]) => y === 0),
		[6, 0],
	);
	assert.deepEqual(
		tri
			.filter(([, y]) => y === 9)
			.map(([x]) => x)
			.sort((a, b) => a - b),
		[0, 12],
	);
	// Each touches every side of its box.
	for (let n = 3; n <= 12; n++) {
		const pts = polygonCorners(n, 30, 12);
		const xs = pts.map(([x]) => x);
		const ys = pts.map(([, y]) => y);
		assert.deepEqual(
			near([[Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]])[0],
			[0, 30, 0, 12],
			`${n} sides`,
		);
	}
	const shape = { type: "shape", shape: "rect" };
	assert.deepEqual(
		[3, 4, 6, 20].map((sides) => typeName({ ...shape, sides })),
		["Triangle", "Box", "Hexagon", "20-sided polygon"],
	);
});

test("a star is a polygon of twice the corners, every other one pulled in to its valley", () => {
	const star = polygonCorners(5, 20, 20, 0.5);
	assert.equal(star.length, 10);
	// Its first point straight up, in the middle of the top.
	assert.deepEqual(
		star[0].map((v) => Math.round(v * 1000) / 1000),
		[10, 0],
	);
	// Peaks and valleys alternate: each valley nearer the middle than the points either side.
	const [cx, cy] = [10, (star[0][1] + star[5][1]) / 2];
	const out = star.map(([x, y]) => Math.hypot(x - cx, y - cy));
	for (let i = 1; i < 10; i += 2) assert.ok(out[i] < out[i - 1] && out[i] < out[(i + 1) % 10]);
	// It fills its box, like the polygon.
	const xs = star.map(([x]) => x);
	const ys = star.map(([, y]) => y);
	assert.deepEqual(
		[Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map((v) => Math.round(v)),
		[0, 20, 0, 20],
	);
	assert.equal(typeName({ type: "shape", shape: "star", sides: 6 }), "6-point star");
});

test("a line's box holds its arrowheads, and a star starts as one of five sharp points", () => {
	const line = { strokeMm: 0.5, arrows: "none" };
	assert.equal(lineAcrossMm(line), LINE_GRAB_MM);
	assert.equal(lineAcrossMm({ ...line, arrows: "end" }), 2);
	assert.equal(lineAcrossMm({ ...line, strokeMm: 1.5, arrows: "both" }), 4.5);
	assert.equal(lineAcrossMm({ ...line, strokeMm: 3 }), 3);
	const doc = createDocument({ widthMm: 40, heightMm: 12, continuous: false });
	const star = createShape(doc, { shape: "star" });
	assert.deepEqual([star.sides, star.radiusMm, star.valley], [5, 0, 50]);
	assert.equal(createShape(doc).sides, 4);
});

test("toOneBit: threshold level, brightness bias and invert", () => {
	const ramp = () => {
		const data = new Uint8ClampedArray(256 * 4);
		for (let i = 0; i < 256; i++) data.set([i, i, i, 255], i * 4);
		return { width: 256, height: 1, data };
	};
	const blackCount = (img) => {
		let n = 0;
		for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 3]) n++;
		return n;
	};
	assert.equal(blackCount(toOneBit(ramp(), { mode: "threshold", level: 64 })), 64);
	assert.equal(blackCount(toOneBit(ramp(), { mode: "threshold", level: 200 })), 200);
	assert.equal(
		blackCount(toOneBit(ramp(), { mode: "threshold", level: 64, invert: true })),
		256 - 64,
	);
	const light = blackCount(toOneBit(ramp(), { mode: "dither", level: 64 }));
	const dark = blackCount(toOneBit(ramp(), { mode: "dither", level: 192 }));
	assert.ok(light < 100 && dark > 156, `light=${light} dark=${dark}`);

	// Darkening is for the picture: the clear paper around it stays blank, beside it too.
	const framed = { width: 20, height: 20, data: new Uint8ClampedArray(20 * 20 * 4) };
	for (let i = 0; i < 20 * 10; i++) framed.data.set([60, 60, 60, 255], i * 4);
	toOneBit(framed, { mode: "dither", level: 200 });
	assert.equal(blackCount({ data: framed.data.subarray(20 * 10 * 4) }), 0, "paper stays blank");

	// Transparent pixels count as paper, and invert turns them black.
	const clear = { width: 2, height: 1, data: new Uint8ClampedArray(8) };
	assert.equal(blackCount(toOneBit(clear, { mode: "threshold" })), 0);
	assert.equal(
		blackCount(
			toOneBit(
				{ width: 2, height: 1, data: new Uint8ClampedArray(8) },
				{ mode: "threshold", invert: true },
			),
		),
		2,
	);
});

test("align lines elements up on an edge or centre of their combined bounds", () => {
	const boxes = [
		{ id: "a", x: 2, y: 1, w: 4, h: 2 },
		{ id: "b", x: 10, y: 3, w: 6, h: 4 },
	];
	assert.deepEqual(alignPatches(boxes, "left"), { a: { x: 2 }, b: { x: 2 } });
	assert.deepEqual(alignPatches(boxes, "right"), { a: { x: 12 }, b: { x: 10 } });
	assert.deepEqual(alignPatches(boxes, "center"), { a: { x: 7 }, b: { x: 6 } });
	assert.deepEqual(alignPatches(boxes, "bottom"), { a: { y: 5 }, b: { y: 3 } });
	assert.deepEqual(boundsOf(boxes), { x: 2, y: 1, w: 14, h: 6 });
});

test("distribute evens out the gaps and keeps the outer two in place", () => {
	const boxes = [
		{ id: "c", x: 30, y: 0, w: 2, h: 1 },
		{ id: "a", x: 0, y: 0, w: 4, h: 1 },
		{ id: "b", x: 5, y: 0, w: 6, h: 1 },
	];
	// Span 0..32, widths 12, so two gaps of 10.
	assert.deepEqual(distributePatches(boxes, "x"), { a: { x: 0 }, b: { x: 14 }, c: { x: 30 } });
	assert.deepEqual(distributePatches(boxes.slice(0, 2), "x"), {}, "needs three");
});

test("copies get fresh ids and step aside when they'd land on the original", () => {
	const doc = createDocument();
	const original = createText(doc, { x: 5, y: 2, w: 10, h: 4 });
	doc.elements.push(original);
	const [copy] = placeCopies(doc, [original]);
	assert.notEqual(copy.id, original.id);
	assert.equal(copy.x, original.x + 2);
	assert.equal(copy.y, original.y + 2);
	// Into a label that doesn't have the original (pasting elsewhere), it keeps its place.
	const other = { label: doc.label, elements: [] };
	const [kept] = placeCopies(other, [original]);
	assert.deepEqual([kept.x, kept.y], [original.x, original.y]);
	// Several copies never share an id.
	const many = placeCopies(doc, [original, { ...original, id: "zz", x: 20 }]);
	assert.equal(new Set([...doc.elements, ...many].map((e) => e.id)).size, 4);
});
