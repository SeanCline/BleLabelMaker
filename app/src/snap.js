/**
 * Smart guides: while dragging, edges and centres snap to the label's edges and centre, the
 * printable margins, and other elements. Pure functions so the maths is unit-testable.
 */
import { round } from "./units.js";
import { labelParts } from "./model.js";

// Results are rounded to 1 µm so float noise (10.299999…) never reaches the document.
const r3 = (v) => round(v, 3);

/** Lines worth snapping to, in mm. */
export const snapTargets = (label, area, others) => {
	const face = labelParts(label)?.face ?? { x: 0, w: label.widthMm };
	const xs = [
		{ pos: 0, kind: "edge" },
		{ pos: label.widthMm, kind: "edge" },
		// The label's centre, except on a label with a fold or a tail, where it's the middle of
		// the part being designed. Not the printable area's: its margins needn't match.
		{ pos: round(face.x + face.w / 2, 3), kind: "center" },
		{ pos: area.x, kind: "margin" },
		{ pos: area.x + area.w, kind: "margin" },
	];
	const ys = [
		{ pos: 0, kind: "edge" },
		{ pos: label.heightMm, kind: "edge" },
		{ pos: label.heightMm / 2, kind: "center" },
		{ pos: area.y, kind: "margin" },
		{ pos: area.y + area.h, kind: "margin" },
	];
	for (const o of others) {
		xs.push(
			{ pos: o.x, kind: "element" },
			{ pos: o.x + o.w / 2, kind: "element" },
			{ pos: o.x + o.w, kind: "element" },
		);
		ys.push(
			{ pos: o.y, kind: "element" },
			{ pos: o.y + o.h / 2, kind: "element" },
			{ pos: o.y + o.h, kind: "element" },
		);
	}
	return { xs, ys };
};

/**
 * Finds the smallest shift (within threshold) that lines up any of `points` with a target.
 * @returns {{shift: number, guide: {pos, kind}|null}}
 */
const bestShift = (points, targets, threshold) => {
	let best = { shift: 0, guide: null, dist: threshold };
	for (const p of points) {
		for (const t of targets) {
			const d = Math.abs(t.pos - p);
			// Prefer exact centre/edge matches over margins and elements when equally close.
			if (d < best.dist || (d === best.dist && best.guide && rank(t) < rank(best.guide))) {
				best = { shift: t.pos - p, guide: t, dist: d };
			}
		}
	}
	return best;
};
const RANK = { center: 0, edge: 1, margin: 2, element: 3 };
const rank = (t) => RANK[t.kind];

/**
 * Snaps a moved box. Each axis snaps independently: a box can align its centre to the label
 * centre horizontally while its top lines up with another element.
 * @returns {{x: number, y: number, snappedX: boolean, snappedY: boolean,
 *   guides: Array<{axis: "x"|"y", pos: number, kind: string}>}}
 */
export const snapMove = (box, targets, threshold) => {
	const sx = bestShift([box.x, box.x + box.w / 2, box.x + box.w], targets.xs, threshold);
	const sy = bestShift([box.y, box.y + box.h / 2, box.y + box.h], targets.ys, threshold);
	const guides = [];
	if (sx.guide) guides.push({ axis: "x", pos: sx.guide.pos, kind: sx.guide.kind });
	if (sy.guide) guides.push({ axis: "y", pos: sy.guide.pos, kind: sy.guide.kind });
	return {
		x: r3(box.x + sx.shift),
		y: r3(box.y + sy.shift),
		guides,
		snappedX: !!sx.guide,
		snappedY: !!sy.guide,
	};
};

/**
 * Snaps only the edges a resize handle moves (e.g. "se" moves right and bottom). An edge
 * snap that would shrink the box below minSize is skipped.
 * @returns {{x, y, w, h, guides, snappedX, snappedY}}
 */
export const snapResize = (box, dir, targets, threshold, minSize) => {
	let { x, y, w, h } = box;
	const guides = [];
	let snappedX = false;
	let snappedY = false;
	const nearest = (value, list) => bestShift([value], list, threshold);

	if (dir.includes("e")) {
		const s = nearest(x + w, targets.xs);
		if (s.guide && w + s.shift >= minSize) {
			w += s.shift;
			guides.push({ axis: "x", pos: s.guide.pos, kind: s.guide.kind });
			snappedX = true;
		}
	} else if (dir.includes("w")) {
		const s = nearest(x, targets.xs);
		if (s.guide && w - s.shift >= minSize) {
			x += s.shift;
			w -= s.shift;
			guides.push({ axis: "x", pos: s.guide.pos, kind: s.guide.kind });
			snappedX = true;
		}
	}
	if (dir.includes("s")) {
		const s = nearest(y + h, targets.ys);
		if (s.guide && h + s.shift >= minSize) {
			h += s.shift;
			guides.push({ axis: "y", pos: s.guide.pos, kind: s.guide.kind });
			snappedY = true;
		}
	} else if (dir.includes("n")) {
		const s = nearest(y, targets.ys);
		if (s.guide && h - s.shift >= minSize) {
			y += s.shift;
			h -= s.shift;
			guides.push({ axis: "y", pos: s.guide.pos, kind: s.guide.kind });
			snappedY = true;
		}
	}
	return { x: r3(x), y: r3(y), w: r3(w), h: r3(h), guides, snappedX, snappedY };
};

/**
 * Where a line's end catches near the pointer `at` (mm), on the `outlines` of what's on the
 * label: on a corner, the middle of a side, or a centre first, as those are what a line is
 * usually drawn to; else on a side. While the line's angle has caught on a step (`ray`, from
 * its other end), on a side only where the line crosses it, so it keeps its angle.
 * @param {{x: number, y: number}} at
 * @param {{x: number, y: number}[][]} outlines each a closed outline, or a line's two ends
 * @param {number} threshold how near counts, in mm
 * @param {{from: {x: number, y: number}, angle: number, reach: number} | null} [ray] angle in
 *   degrees; reach, how far along it the pointer is
 * @returns {{x: number, y: number} | null}
 */
export const catchPoint = (at, outlines, threshold, ray = null) => {
	const sidesOf = (pts) =>
		(pts.length === 2 ? [0] : pts.map((_, i) => i)).map((i) => [pts[i], pts[(i + 1) % pts.length]]);
	const near = (p) => Math.hypot(p.x - at.x, p.y - at.y);
	let best = null;
	let bestDist = threshold;
	for (const pts of outlines) {
		const middles = sidesOf(pts).map(([a, b]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }));
		const centre = {
			x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
			y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
		};
		for (const p of [...pts, ...middles, centre]) {
			if (near(p) <= bestDist) [best, bestDist] = [p, near(p)];
		}
	}
	if (best) return { x: r3(best.x), y: r3(best.y) };
	const t = ray && (ray.angle * Math.PI) / 180;
	const dir = ray && { x: Math.cos(t), y: Math.sin(t) };
	for (const pts of outlines) {
		for (const [a, b] of sidesOf(pts)) {
			const side = { x: b.x - a.x, y: b.y - a.y };
			let p;
			let dist;
			if (ray) {
				// Where the ray crosses this side, if it does.
				const cross = dir.x * side.y - dir.y * side.x;
				if (Math.abs(cross) < 1e-9) continue;
				const ox = a.x - ray.from.x;
				const oy = a.y - ray.from.y;
				const s = (ox * side.y - oy * side.x) / cross;
				const u = (ox * dir.y - oy * dir.x) / cross;
				if (s <= 0 || u < 0 || u > 1) continue;
				p = { x: ray.from.x + dir.x * s, y: ray.from.y + dir.y * s };
				dist = Math.abs(s - ray.reach);
			} else {
				const len2 = side.x ** 2 + side.y ** 2;
				if (!len2) continue;
				const u = Math.max(0, Math.min(1, ((at.x - a.x) * side.x + (at.y - a.y) * side.y) / len2));
				p = { x: a.x + side.x * u, y: a.y + side.y * u };
				dist = near(p);
			}
			if (dist <= bestDist) [best, bestDist] = [p, dist];
		}
	}
	return best && { x: r3(best.x), y: r3(best.y) };
};
