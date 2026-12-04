import { test } from "node:test";
import assert from "node:assert/strict";
import { snapTargets, snapMove, snapResize, catchPoint } from "../src/snap.js";

const label = { widthMm: 40, heightMm: 12 };
const area = { x: 1, y: 1.5, w: 38, h: 9 };

test("centre of a box snaps to the label centre within threshold", () => {
	const t = snapTargets(label, area, []);
	const r = snapMove({ x: 15.3, y: 4, w: 10, h: 4 }, t, 0.5);
	assert.equal(r.x, 15); // centre 20.3 → 20
	assert.equal(r.y, 4); // centre 6 is already the label's middle
	assert.deepEqual(
		r.guides.map((g) => [g.axis, g.pos, g.kind]),
		[
			["x", 20, "center"],
			["y", 6, "center"],
		],
	);
});

test("nothing snaps outside the threshold", () => {
	const t = snapTargets(label, area, []);
	const r = snapMove({ x: 13, y: 3.2, w: 10, h: 2 }, t, 0.25);
	assert.deepEqual([r.x, r.y, r.guides.length], [13, 3.2, 0]);
});

test("edges snap to other elements and margins", () => {
	const other = { x: 5, y: 2, w: 8, h: 3 };
	const t = snapTargets(label, area, [other]);
	const r = snapMove({ x: 13.2, y: 7.9, w: 6, h: 2.5 }, t, 0.5);
	assert.equal(r.x, 13); // left edge onto other's right edge
	assert.equal(r.y, 8); // bottom edge 10.4 onto the bottom margin 10.5
});

test("resize snaps only the moving edges and respects minimum size", () => {
	const t = snapTargets(label, area, []);
	const r = snapResize({ x: 10, y: 3, w: 28.8, h: 4 }, "e", t, 0.5, 1);
	assert.equal(r.w, 29); // right edge 38.8 → printable edge 39
	assert.equal(r.x, 10);
	const tiny = snapResize({ x: 19.6, y: 3, w: 0.6, h: 4 }, "w", t, 0.5, 1);
	assert.equal(tiny.x, 19.6, "snapping left edge to 20 would leave 0.2 mm; skipped");
	const nw = snapResize({ x: 1.3, y: 1.2, w: 10, h: 5 }, "nw", t, 0.5, 1);
	assert.deepEqual([nw.x, nw.y, nw.w, nw.h], [1, 1.5, 10.3, 4.7]);
});

test("a line's end catches on a corner, a middle or a centre, else on a side", () => {
	const box = [
		{ x: 10, y: 10 },
		{ x: 30, y: 10 },
		{ x: 30, y: 20 },
		{ x: 10, y: 20 },
	];
	const line = [
		{ x: 40, y: 0 },
		{ x: 40, y: 10 },
	];
	const at = (x, y, ray) => catchPoint({ x, y }, [box, line], 1, ray);
	assert.deepEqual(at(30.5, 9.6), { x: 30, y: 10 }, "a corner");
	assert.deepEqual(at(20.4, 20.3), { x: 20, y: 20 }, "a side's middle");
	assert.deepEqual(at(19.5, 15.5), { x: 20, y: 15 }, "the centre");
	assert.deepEqual(at(40.2, 5.3), { x: 40, y: 5 }, "a line's middle");
	assert.deepEqual(at(25.5, 9.4), { x: 25.5, y: 10 }, "anywhere along a side");
	assert.equal(at(25, 7), null, "nothing near");
	// On a step of angle, it stays on the line's angle: where that crosses the side.
	const ray = { from: { x: 0, y: 0 }, angle: 45, reach: Math.hypot(10, 10.5) };
	assert.deepEqual(at(10.5, 10.5, ray), { x: 10, y: 10 }, "a corner still wins");
	const flat = { from: { x: 0, y: 14 }, angle: 0, reach: 9.4 };
	assert.deepEqual(at(9.4, 13.2, flat), { x: 10, y: 14 }, "the side, level with the start");
});
