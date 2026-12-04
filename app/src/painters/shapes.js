// Polygons, stars, ellipses and lines: their outlines, fills and shading, dashes and arrowheads.
import { arrowHeadMm } from "../model.js";

/**
 * The corners of a regular polygon of `n` sides, or given a `valley`, a star of `n` points,
 * stretched to fill a box `w` by `h`. A polygon stands on a flat side, as a triangle or a house
 * would, and with 4 sides it's the box. A star points up, with its valleys between its points
 * `valley` (0–1) of the way out to them: a star is a polygon of twice the corners, every other
 * one pulled in.
 * @param {number} n
 * @param {number} w
 * @param {number} h
 * @param {number | null} [valley]
 * @returns {[number, number][]}
 */
export const polygonCorners = (n, w, h, valley = null) => {
	const star = valley !== null;
	const count = star ? 2 * n : n;
	const start = star ? -Math.PI / 2 : Math.PI / 2 + Math.PI / n;
	const unit = Array.from({ length: count }, (_, i) => {
		const a = start + (2 * Math.PI * i) / count;
		const r = star && i % 2 ? valley : 1;
		return [r * Math.cos(a), r * Math.sin(a)];
	});
	const xs = unit.map(([x]) => x);
	const ys = unit.map(([, y]) => y);
	const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
	return unit.map(([x, y]) => [((x - x0) / (x1 - x0)) * w, ((y - y0) / (y1 - y0)) * h]);
};

const signedArea = (pts) =>
	pts.reduce((s, [x, y], i) => {
		const [x2, y2] = pts[(i + 1) % pts.length];
		return s + x * y2 - x2 * y;
	}, 0);

/**
 * The same polygon with each side moved `t` inwards: where a dotted outline's dots go. Null
 * when there's no inside that far in.
 * @param {[number, number][]} pts a simple polygon (a star's fine), in either direction round
 */
const insetCorners = (pts, t) => {
	const n = pts.length;
	const area = signedArea(pts);
	const inward = area > 0 ? 1 : -1;
	// Each side as a point on it and its direction, moved inwards.
	const sides = pts.map(([x, y], i) => {
		const [x2, y2] = pts[(i + 1) % n];
		const len = Math.hypot(x2 - x, y2 - y);
		const [dx, dy] = [(x2 - x) / len, (y2 - y) / len];
		return { x: x - inward * dy * t, y: y + inward * dx * t, dx, dy };
	});
	// Where each side meets the next, at the corner after it.
	const inner = sides.map((a, i) => {
		const b = sides[(i + 1) % n];
		const cross = a.dx * b.dy - a.dy * b.dx;
		// Sides in a straight line (a 3-point star's valleys at 50%): the corner just moves in.
		if (Math.abs(cross) < 1e-9) return /** @type {[number, number]} */ ([b.x, b.y]);
		const s = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / cross;
		return /** @type {[number, number]} */ ([a.x + a.dx * s, a.y + a.dy * s]);
	});
	// Too thick for the shape: a side comes out running backwards, as at a sharp star's point,
	// and the inside turns inside out.
	const backwards = sides.some((s, i) => {
		const [[x0, y0], [x1, y1]] = [inner[(i - 1 + n) % n], inner[i]];
		return (x1 - x0) * s.dx + (y1 - y0) * s.dy <= 0;
	});
	const innerArea = signedArea(inner);
	return !backwards && Math.sign(innerArea) === Math.sign(area) && Math.abs(innerArea) > 1
		? inner
		: null;
};

/**
 * @typedef {{sides: number[], lead: number, corners?: boolean}} Trace a closed path's length
 *   side by side, each from the middle of one corner to the middle of the next, and how far
 *   along it the first corner's middle is; corners: false, a smooth path, one "side" round.
 */

/**
 * A polygon's outline, each corner rounded by up to `r`, as far as its sides allow.
 * @returns {Trace}
 */
const polygonPath = (ctx, pts, r) => {
	const n = pts.length;
	const at = (i) => pts[(i + n) % n];
	const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
	const span = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
	ctx.moveTo(...mid(at(-1), at(0)));
	// Each corner's round cuts its sides short by `cut`, and goes `arc` round it instead.
	const corners = pts.map((c, i) => {
		const [p, q] = [at(i - 1), at(i + 1)];
		const [before, after] = [span(p, c), span(q, c)];
		const cos = ((p[0] - c[0]) * (q[0] - c[0]) + (p[1] - c[1]) * (q[1] - c[1])) / (before * after);
		const turn = Math.acos(Math.min(1, Math.max(-1, cos)));
		// The round meets each side half way along it at most.
		const most = (Math.min(before, after) / 2) * Math.tan(turn / 2);
		const round = Math.max(0, Math.min(r, most));
		ctx.arcTo(c[0], c[1], q[0], q[1], round);
		return { cut: round / Math.tan(turn / 2), arc: round * (Math.PI - turn) };
	});
	ctx.closePath();
	const sides = corners.map((c, i) => {
		const next = corners[(i + 1) % n];
		return span(at(i), at(i + 1)) - c.cut - next.cut + (c.arc + next.arc) / 2;
	});
	return { sides, lead: span(at(-1), at(0)) / 2 - corners[0].cut + corners[0].arc / 2 };
};

/** @returns {Trace | null} null when it's too small to be anything */
const ellipsePath = (ctx, x, y, w, h) => {
	if (w <= 0 || h <= 0) return null;
	ctx.moveTo(x + w, y + h / 2);
	ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
	const [a, b] = [w / 2, h / 2];
	// Ramanujan's, close enough to fit a whole number of dashes round it.
	return {
		sides: [Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)))],
		lead: 0,
		corners: false,
	};
};

/**
 * Traces a shape's outline as a closed path, moved `inset` in from its edge: its edge (0), or
 * the middle of its line. One tracer for every shape, so its outline, dashes, dots and
 * shading all follow the same path.
 * @returns {(ctx: CanvasRenderingContext2D, inset: number) => Trace | null} null (and nothing
 *   traced) when there's no inside that far in
 */
const outlineOf = (e, box, dots) => {
	if (e.shape === "ellipse")
		return (ctx, inset) => ellipsePath(ctx, inset, inset, box.w - 2 * inset, box.h - 2 * inset);
	const corners =
		e.shape === "star"
			? polygonCorners(e.sides, box.w, box.h, e.valley / 100)
			: polygonCorners(e.sides ?? 4, box.w, box.h);
	const r = dots.mm(e.radiusMm);
	return (ctx, inset) => {
		const pts = inset ? insetCorners(corners, inset) : corners;
		return pts && polygonPath(ctx, pts, Math.max(0, r - inset));
	};
};

// How a dashed or dotted line is drawn, as near as it fits: dashes as long as a few times its
// thickness, dots round and as wide as it, with gaps that read as gaps on a small label.
const dashLengths = (t, dots) => ({
	on: Math.max(3 * t, dots.mm(1.5)),
	off: Math.max(2 * t, dots.mm(1)),
	gap: Math.max(2 * t, dots.mm(0.8)),
});

/**
 * A line's dash pattern (dots, for setLineDash), stretched a little so there's a dash at each
 * end of it: dotted, a dot at each, `length` being from the first one's centre to the last's.
 */
const lineDashes = (style, t, length, dots) => {
	const { on, off, gap } = dashLengths(t, dots);
	if (style === "dotted") return [0, length / Math.max(1, Math.round(length / gap))];
	const n = Math.max(1, Math.round((length + off) / (on + off)));
	const k = length / (n * on + (n - 1) * off);
	return [on * k, off * k];
};

/**
 * An outline's dash pattern, fitted side by side as a pen would draw it: a dash centred on
 * each corner, or a dot on it, and the rest spaced evenly along each side between.
 * @param {Trace} along the path the dashes go along
 * @returns {{pattern: number[], offset: number}} offset: for lineDashOffset, as the path
 *   starts part way along a side
 */
const outlineDashes = (style, t, along, dots) => {
	const { sides, lead, corners = true } = along;
	const { on, off, gap } = dashLengths(t, dots);
	const fits = sides.map((length) => {
		if (style === "dotted") {
			const n = Math.max(1, Math.round(length / gap));
			return { n, on: 0, off: length / n };
		}
		// A corner's dash runs a whole dash along each side, so even a sharp point is drawn
		// round; on a smooth outline (an ellipse's) where the path closes, half, as anywhere.
		const arm = corners ? 1 : 0.5;
		const n = Math.max(1, Math.round((length - (2 * arm - 1) * on) / (on + off)));
		const k = length / ((n - 1 + 2 * arm) * on + n * off);
		return { n, on: on * k, off: off * k, arm: arm * on * k };
	});
	// Each side from its corner's dash on, which is part the last side's and part this one's.
	const pattern = fits.flatMap((f, i) => [
		(fits.at(i - 1).arm ?? 0) + (f.arm ?? 0),
		f.off,
		...Array.from({ length: f.n - 1 }, () => [f.on, f.off]).flat(),
	]);
	const total = pattern.reduce((a, b) => a + b, 0);
	return { pattern, offset: total - lead + (fits.at(-1).arm ?? 0) };
};

/** Diagonal lines over the box, `period` dots apart: rising (1) or falling (-1). */
const diagonals = (ctx, box, period, width, slope) => {
	ctx.lineWidth = Math.max(1, width);
	ctx.beginPath();
	for (let c = 0; c <= box.w + box.h; c += period) {
		const x = slope > 0 ? c : box.w - c;
		ctx.moveTo(x, 0);
		ctx.lineTo(x - slope * box.h, box.h);
	}
	ctx.stroke();
};

// Shading inside an outline: thin black marks far enough apart to read as lighter than solid,
// and big enough for a thermal head to print cleanly. In the shape's own frame, so they turn
// with it.
const SHADING = {
	stripes: (ctx, box, dots) => diagonals(ctx, box, dots.mm(1.25), dots.mm(0.3), 1),
	hatch: (ctx, box, dots) => {
		diagonals(ctx, box, dots.mm(1.5), dots.mm(0.25), 1);
		diagonals(ctx, box, dots.mm(1.5), dots.mm(0.25), -1);
	},
	dots: (ctx, box, dots) => {
		const period = dots.mm(1);
		const radius = Math.max(1, dots.mm(0.22));
		const rise = (period * Math.sqrt(3)) / 2;
		ctx.beginPath();
		for (let row = 0, y = 0; y <= box.h + radius; row++, y += rise) {
			for (let x = (row % 2) * (period / 2); x <= box.w + radius; x += period) {
				ctx.moveTo(x + radius, y);
				ctx.arc(x, y, radius, 0, Math.PI * 2);
			}
		}
		ctx.fill();
	},
};

/**
 * A line along the middle of its box, from its start (left) to its end, with any arrowheads:
 * each as long as it's wide, but no more than its share of a short line.
 */
const drawLine = (ctx, e, box, dots, t) => {
	const y = Math.round((box.h - t) / 2) + t / 2;
	const atStart = e.arrows === "start" || e.arrows === "both";
	const atEnd = e.arrows === "end" || e.arrows === "both";
	const heads = Number(atStart) + Number(atEnd);
	const head = heads ? Math.min(dots.mm(arrowHeadMm(e.strokeMm)), box.h, box.w / heads) : 0;
	// Into each head as far as its middle, so no gap shows at its base.
	const x0 = atStart ? head / 2 : 0;
	const x1 = atEnd ? box.w - head / 2 : box.w;
	const dotted = e.dash === "dotted";
	// Dots are round, so the first and last are centred half a line in from the ends.
	const [from, to] = dotted ? [x0 + t / 2, Math.max(x0 + t / 2, x1 - t / 2)] : [x0, x1];
	ctx.lineWidth = t;
	ctx.lineCap = dotted ? "round" : "butt";
	if (e.dash === "dashed" || dotted) ctx.setLineDash(lineDashes(e.dash, t, to - from, dots));
	ctx.beginPath();
	ctx.moveTo(from, y);
	ctx.lineTo(to, y);
	ctx.stroke();
	ctx.setLineDash([]);
	const arrowhead = (tip, back) => {
		ctx.beginPath();
		ctx.moveTo(tip, y);
		ctx.lineTo(tip - back * head, y - head / 2);
		ctx.lineTo(tip - back * head, y + head / 2);
		ctx.closePath();
		ctx.fill();
	};
	if (atEnd) arrowhead(box.w, 1);
	if (atStart) arrowhead(0, -1);
};

/**
 * An outline is its edge stroked twice as thick as the line and clipped to the shape: the
 * half inside it, so the line sits entirely inside the box and its thickness is a whole
 * number of dots. Where a point is narrower than that, as a spiky star's are, the outline fills
 * it, as a pen would. Shading goes inside the outline; dashes are that stroke dashed, and dots
 * are round, along the line's middle.
 */
export const drawShape = (ctx, e, box, dots) => {
	const t = Math.max(1, Math.round(dots.mm(e.strokeMm)));
	ctx.fillStyle = "#000";
	ctx.strokeStyle = "#000";
	if (e.shape === "line") return drawLine(ctx, e, box, dots, t);
	const outline = outlineOf(e, box, dots);
	ctx.beginPath();
	const trace = outline(ctx, 0);
	if (e.fill === "solid") return ctx.fill();
	ctx.save();
	ctx.clip();
	const edge = () => {
		ctx.beginPath();
		outline(ctx, 0);
		ctx.lineWidth = 2 * t;
	};
	const shading = SHADING[e.fill];
	if (shading) {
		shading(ctx, box, dots);
		// Clear of the outline, so the dashes have gaps between them.
		ctx.globalCompositeOperation = "destination-out";
		edge();
		ctx.stroke();
		ctx.globalCompositeOperation = "source-over";
	}
	let along = trace;
	if (e.dash === "dotted") {
		ctx.beginPath();
		const middle = outline(ctx, t / 2);
		// Too thin for a middle, they're half dots on the edge.
		if (middle === null) edge();
		else ctx.lineWidth = t;
		along = middle ?? trace;
		ctx.lineCap = "round";
	} else edge();
	if (e.dash === "dashed" || e.dash === "dotted") {
		const { pattern, offset } = outlineDashes(e.dash, t, along, dots);
		ctx.setLineDash(pattern);
		ctx.lineDashOffset = offset;
	}
	ctx.stroke();
	ctx.restore();
};
