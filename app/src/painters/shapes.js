// Rectangles, ellipses and lines.

const roundRectPath = (ctx, x, y, w, h, r) => {
	r = Math.max(0, Math.min(r, w / 2, h / 2));
	ctx.moveTo(x + r, y);
	ctx.arcTo(x + w, y, x + w, y + h, r);
	ctx.arcTo(x + w, y + h, x, y + h, r);
	ctx.arcTo(x, y + h, x, y, r);
	ctx.arcTo(x, y, x + w, y, r);
	ctx.closePath();
};

/**
 * The corners of a regular polygon of `n` sides, stretched to fill a box `w` by `h`. It
 * stands on a flat side, as a triangle or a house would, and with 4 sides it's the box.
 * @returns {[number, number][]}
 */
export const polygonCorners = (n, w, h) => {
	const start = Math.PI / 2 + Math.PI / n;
	const unit = Array.from({ length: n }, (_, i) => {
		const a = start + (2 * Math.PI * i) / n;
		return [Math.cos(a), Math.sin(a)];
	});
	const xs = unit.map(([x]) => x);
	const ys = unit.map(([, y]) => y);
	const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
	return unit.map(([x, y]) => [((x - x0) / (x1 - x0)) * w, ((y - y0) / (y1 - y0)) * h]);
};

/**
 * The same polygon with each side moved `t` inwards: the inside edge of an outline `t` thick.
 * Null when the outline would fill it.
 * @param {[number, number][]} pts convex, in either direction round
 */
const insetCorners = (pts, t) => {
	const n = pts.length;
	const area = pts.reduce(
		(s, [x, y], i) => s + x * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * y,
		0,
	);
	const inward = area > 0 ? 1 : -1;
	// Each side as a point on it and its direction, moved inwards.
	const sides = pts.map(([x, y], i) => {
		const [x2, y2] = pts[(i + 1) % n];
		const len = Math.hypot(x2 - x, y2 - y);
		const [dx, dy] = [(x2 - x) / len, (y2 - y) / len];
		return { x: x - inward * dy * t, y: y + inward * dx * t, dx, dy };
	});
	const inner = sides.map((a, i) => {
		const b = sides[(i + 1) % n];
		const cross = a.dx * b.dy - a.dy * b.dx;
		const s = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / cross;
		return /** @type {[number, number]} */ ([a.x + a.dx * s, a.y + a.dy * s]);
	});
	const innerArea = inner.reduce(
		(s, [x, y], i) => s + x * inner[(i + 1) % n][1] - inner[(i + 1) % n][0] * y,
		0,
	);
	// Too thick for the shape, and the sides cross over: the inside turns inside out.
	return Math.sign(innerArea) === Math.sign(area) && Math.abs(innerArea) > 1 ? inner : null;
};

/** A polygon's outline, each corner rounded by up to `r`, as far as its sides allow. */
const polygonPath = (ctx, pts, r) => {
	const n = pts.length;
	const at = (i) => pts[(i + n) % n];
	const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
	ctx.moveTo(...mid(at(-1), at(0)));
	for (let i = 0; i < n; i++) {
		const [p, c, q] = [at(i - 1), at(i), at(i + 1)];
		const before = Math.hypot(p[0] - c[0], p[1] - c[1]);
		const after = Math.hypot(q[0] - c[0], q[1] - c[1]);
		const cos = ((p[0] - c[0]) * (q[0] - c[0]) + (p[1] - c[1]) * (q[1] - c[1])) / (before * after);
		const turn = Math.acos(Math.min(1, Math.max(-1, cos)));
		// The round meets each side half way along it at most.
		const most = (Math.min(before, after) / 2) * Math.tan(turn / 2);
		ctx.arcTo(c[0], c[1], q[0], q[1], Math.max(0, Math.min(r, most)));
	}
	ctx.closePath();
};

const ellipsePath = (ctx, x, y, w, h) => {
	if (w <= 0 || h <= 0) return;
	ctx.moveTo(x + w, y + h / 2);
	ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
};

/**
 * Outlines are filled rings (outer path minus inner path, even-odd) rather than strokes, so
 * the line sits entirely inside the box and its thickness is a whole number of dots.
 */
export const drawShape = (ctx, e, box, dots) => {
	const t = Math.max(1, Math.round(dots.mm(e.strokeMm)));
	ctx.fillStyle = "#000";
	if (e.shape === "line") {
		ctx.fillRect(0, Math.round((box.h - t) / 2), box.w, t);
		return;
	}
	const r = dots.mm(e.radiusMm);
	ctx.beginPath();
	const sides = e.sides ?? 4;
	if (e.shape === "rect" && sides === 4) {
		roundRectPath(ctx, 0, 0, box.w, box.h, r);
		if (!e.fill && box.w > 2 * t && box.h > 2 * t) {
			roundRectPath(ctx, t, t, box.w - 2 * t, box.h - 2 * t, Math.max(0, r - t));
		}
	} else if (e.shape === "rect") {
		const corners = polygonCorners(sides, box.w, box.h);
		polygonPath(ctx, corners, r);
		const inner = !e.fill && insetCorners(corners, t);
		if (inner) polygonPath(ctx, inner, Math.max(0, r - t));
	} else {
		ellipsePath(ctx, 0, 0, box.w, box.h);
		if (!e.fill) ellipsePath(ctx, t, t, box.w - 2 * t, box.h - 2 * t);
	}
	ctx.fill("evenodd");
};
