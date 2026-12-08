// The label's overlay: the printable-area guide and a box over each element, and what the
// pointer does there: select, box-select, move, resize, rotate, draw a shape, pan and
// pinch-zoom a picture. The
// preview under it is canvas.js.
import {
	LIMITS,
	LINE_GRAB_MM,
	printableArea,
	boundsOf,
	boxCorners,
	labelParts,
	tailEnd,
	createShape,
	footprint,
	normalAngle,
	rotateTo,
	tiltOf,
} from "../model.js";
import { localSize, quarterOf, QUARTER } from "../render.js";
import { pictureFrame, pictureSize } from "../painters/image.js";
import { clamp, round } from "../units.js";
import { textOf } from "../text/richtext.js";
import { snapTargets, snapMove, snapResize, catchPoint } from "../snap.js";
import { $, el, announce, focusBarField, DRAG_SLACK_PX } from "./dom.js";
import { describeElement } from "./describe.js";
import { placeStyle, pct } from "./viewport.js";
import { relayoutInline, startInlineEdit, onEditingChange } from "./inline-editor.js";
import { onDrawn, scheduleCanvas } from "./canvas.js";
import {
	state,
	history,
	select,
	setSelection,
	toggleSelected,
	isSelected,
	selected,
	selectedElements,
	updateElement,
	updateElements,
	elementById,
	commit,
	subscribe,
} from "./store.js";

export const SNAP_MM = 0.25;
// Guides grab within this many screen pixels, whatever the zoom.
const GUIDE_PX = 6;

const paper = $("#paper");
const overlay = $("#overlay");

// ---------------------------------------------------------------------------
// Overlay: printable-area guide, selection boxes, handles

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

// Overlay layers are created once. Boxes are updated in place, keyed by id: replacing the
// element under the pointer mid-gesture makes Chrome drop the click/dblclick that follows.
let activeGuides = []; // the snap lines shown while dragging
const guideEl = el("div", { className: "guide", title: "Printable area" });
const snapLayer = el("div", { className: "layer" });
const boxLayer = el("div", { className: "layer boxes" });
// A label with a tail is clipped to its die-cut outline, so the stage shows round the narrow
// tail. On a folding label the half that prints a copy is greyed, with the fold between.
const foldLayer = el("div", { className: "layer folding" });
overlay.append(foldLayer, guideEl, snapLayer, boxLayer);
const SVG = "http://www.w3.org/2000/svg";
const tailOutline = document.createElementNS(SVG, "path");
{
	const svg = document.createElementNS(SVG, "svg");
	const clip = document.createElementNS(SVG, "clipPath");
	clip.id = "tailClip";
	// In fractions of the preview's box, so it follows the zoom without being redrawn.
	clip.setAttribute("clipPathUnits", "objectBoundingBox");
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("defs");
	clip.append(tailOutline);
	svg.append(clip);
	document.body.append(svg);
}
// Die-cut corners, as on other labels (8 dots), and a smaller round where the tail meets
// the flag.
const CORNER_MM = 1;
const INNER_CORNER_MM = 0.5;

/**
 * A closed outline through `points` ([x, y, radius] in mm), each corner rounded, as a path
 * in fractions of the label's width and height.
 * @param {number[][]} points
 * @param {{widthMm: number, heightMm: number}} label
 */
const roundedOutline = (points, { widthMm, heightMm }) => {
	/** @param {number[]} p */
	const xy = ([x, y]) => `${x / widthMm} ${y / heightMm}`;
	const toward = (p, q, r) => {
		const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
		const t = Math.min(r, len / 2) / len;
		return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
	};
	return (
		points
			.map((p, i) => {
				const before = points.at(i - 1);
				const after = points[(i + 1) % points.length];
				const [, , r] = p;
				return `${i ? "L" : "M"}${xy(toward(p, before, r))}Q${xy(p)} ${xy(toward(p, after, r))}`;
			})
			.join("") + "Z"
	);
};

const renderFoldAndTail = (label) => {
	const parts = labelParts(label);
	paper.classList.toggle("tailed", !!parts?.tail);
	if (parts?.tail) tailOutline.setAttribute("d", tailedOutline(label, parts.tail));
	const { copy } = parts ?? {};
	if (!copy) {
		foldLayer.replaceChildren();
		return;
	}
	const { widthMm: w, heightMm: h } = label;
	const R = CORNER_MM;
	// The copy is at the flag's far end, so its outer corners are the label's.
	const copyOnRight = tailEnd(label) !== "right";
	const fold = copyOnRight ? copy.x : copy.x + copy.w;
	const rx = `${(R / copy.w) * 100}%`;
	const ry = `${(R / h) * 100}%`;
	const radius = copyOnRight
		? `0 ${rx} ${rx} 0 / 0 ${ry} ${ry} 0`
		: `${rx} 0 0 ${rx} / ${ry} 0 0 ${ry}`;
	foldLayer.replaceChildren(
		el(
			"div",
			{
				className: "copy",
				style: { ...placeStyle({ y: 0, h, ...copy }, label), borderRadius: radius },
			},
			el("span", {}, "Copy"),
		),
		el("div", { className: "fold", style: { left: pct(fold, w) } }),
	);
};

/**
 * The die-cut outline of a label with a tail, as a clip path.
 * @param {import("../model.js").Label} label
 * @param {{x: number, w: number}} tail
 */
const tailedOutline = (label, tail) => {
	const { widthMm: w, heightMm: h } = label;
	const gap = (h - label.tail.heightMm) / 2;
	const left = tailEnd(label) === "left";
	const R = CORNER_MM;
	const r = INNER_CORNER_MM;
	// Clockwise round the outline; the flag's corners are the die-cut's, where the tail meets
	// the flag is a smaller round.
	const joint = left ? tail.w : tail.x;
	const points = left
		? [
				[joint, 0, R],
				[w, 0, R],
				[w, h, R],
				[joint, h, R],
				[joint, h - gap, r],
				[0, h - gap, R],
				[0, gap, R],
				[joint, gap, r],
			]
		: [
				[0, 0, R],
				[joint, 0, R],
				[joint, gap, r],
				[w, gap, R],
				[w, h - gap, R],
				[joint, h - gap, r],
				[joint, h, R],
				[0, h, R],
			];
	return roundedOutline(points, label);
};
const boxEls = new Map();

/**
 * A point on the label (mm) in an element's box, measured from its corner as if it weren't
 * slanted: where it is on what's drawn.
 */
const inBox = (e, p) => {
	const t = (-tiltOf(e) * Math.PI) / 180;
	const dx = p.x - e.x - e.w / 2;
	const dy = p.y - e.y - e.h / 2;
	return {
		x: e.w / 2 + dx * Math.cos(t) - dy * Math.sin(t),
		y: e.h / 2 + dx * Math.sin(t) + dy * Math.cos(t),
	};
};

/**
 * Where a picture's pan handle goes: on the picture's centre, kept inside the box, in mm from
 * the box's corner. Null when there's no room to pan it, or its size isn't known yet. `slack`
 * is the room in the picture's own frame (negative when it's cropped), and `turn` maps a
 * movement on the label into that frame.
 */
const panSpot = (e) => {
	const size = e.type === "image" && e.fit !== "stretch" && pictureSize(e.src);
	if (!size) return null;
	const quarter = quarterOf(e);
	const local = localSize(quarter, e);
	const f = pictureFrame(e, local, size);
	const slack = { x: local.w - f.w, y: local.h - f.h };
	if (Math.abs(slack.x) < 0.05 && Math.abs(slack.y) < 0.05) return null;
	const cx = clamp(f.x + f.w / 2, 0, local.w);
	const cy = clamp(f.y + f.h / 2, 0, local.h);
	const [a, b, c, d, tx, ty] = QUARTER[quarter](e.w, e.h);
	return { x: a * cx + c * cy + tx, y: b * cx + d * cy + ty, slack, turn: [a, b, c, d] };
};

const SNAP_TIPS = "Shift: steps of 22.5°. Alt: no snapping.";
const HANDLE_SETS = {
	box: () => [
		...HANDLES.map((dir) => el("div", { className: "handle", dataset: { dir } })),
		el("div", {
			className: "handle turn",
			title: `Drag to rotate. ${SNAP_TIPS}`,
			dataset: { dir: "rotate" },
		}),
	],
	line: () =>
		["end-a", "end-b"].map((dir) =>
			el("div", {
				className: "handle end",
				title: `Drag to move this end. ${SNAP_TIPS}`,
				dataset: { dir },
			}),
		),
};
// Where a line's start and end are on its box, by its quarter turn: the line runs along the
// middle of what's drawn, from its left to its right.
const LINE_END_SPOTS = [
	[
		["0", "50%"],
		["100%", "50%"],
	],
	[
		["50%", "0"],
		["50%", "100%"],
	],
	[
		["100%", "50%"],
		["0", "50%"],
	],
	[
		["50%", "100%"],
		["50%", "0"],
	],
];

/**
 * A line's two ends on the label (mm), from its start to its end, and how tall its box is
 * across it.
 * @param {import("../model.js").Element} e
 */
const lineEnds = (e) => {
	const across = quarterOf(e) % 2 === 1;
	const half = (across ? e.h : e.w) / 2;
	const t = (e.rotation * Math.PI) / 180;
	const cx = e.x + e.w / 2;
	const cy = e.y + e.h / 2;
	return {
		a: { x: cx - half * Math.cos(t), y: cy - half * Math.sin(t) },
		b: { x: cx + half * Math.cos(t), y: cy + half * Math.sin(t) },
		grab: across ? e.w : e.h,
	};
};

const syncBox = (e, label) => {
	let box = boxEls.get(e.id);
	if (!box) {
		box = el("div", { className: "box", dataset: { id: e.id } });
		boxEls.set(e.id, box);
	}
	const isSel = isSelected(e.id);
	box.classList.toggle("selected", isSel);
	const tilt = tiltOf(e);
	Object.assign(box.style, placeStyle(e, label), { rotate: tilt ? `${tilt}deg` : "" });
	// Handles only on a lone selection; a group moves but doesn't resize. A line has one on
	// each end instead, which is how it's drawn.
	const wantHandles = e.id === state.selectedId;
	const kind = !wantHandles ? "" : e.type === "shape" && e.shape === "line" ? "line" : "box";
	if ((box.dataset.handles ?? "") !== kind) {
		box.replaceChildren(...(HANDLE_SETS[kind]?.() ?? []));
		box.dataset.handles = kind;
	}
	// Off the side that's the top of what's drawn, so it goes round with it while turning.
	if (kind === "box") $(".turn", box).dataset.q = String(quarterOf(e));
	if (kind === "line") {
		const [a, b] = LINE_END_SPOTS[quarterOf(e)];
		Object.assign($('[data-dir="end-a"]', box).style, { left: a[0], top: a[1] });
		Object.assign($('[data-dir="end-b"]', box).style, { left: b[0], top: b[1] });
	}
	const spot = wantHandles && panSpot(e);
	let pan = box.querySelector(".pan");
	if (spot && !pan) {
		pan = el("div", {
			className: "pan",
			title: "Drag to move the picture in its box",
			dataset: { dir: "pan" },
		});
		box.append(pan);
	}
	if (spot) Object.assign(pan.style, { left: pct(spot.x, e.w), top: pct(spot.y, e.h) });
	else pan?.remove();
	return box;
};

const renderOverlay = () => {
	const label = state.doc.label;
	paper.classList.toggle("continuous", label.continuous);
	renderFoldAndTail(label);
	Object.assign(guideEl.style, placeStyle(printableArea(label), label));

	snapLayer.replaceChildren(
		...activeGuides.map((g) =>
			el("div", {
				className: `snapline ${g.axis}`,
				style:
					g.axis === "x"
						? { left: pct(g.pos, label.widthMm) }
						: { top: pct(g.pos, label.heightMm) },
			}),
		),
	);

	const elements = state.doc.elements;
	const live = new Set(elements.map((e) => e.id));
	for (const [id, box] of boxEls) {
		if (!live.has(id)) {
			box.remove();
			boxEls.delete(id);
		}
	}
	// Re-appending existing nodes in z-order moves them without recreating them.
	elements.forEach((e, i) => {
		const box = syncBox(e, label);
		if (boxLayer.children[i] !== box) boxLayer.insertBefore(box, boxLayer.children[i] ?? null);
	});

	relayoutInline(overlay);
};

// ---------------------------------------------------------------------------
// Drag / resize

let drag = null;
let dragSeq = 0;
const marqueeEl = el("div", { className: "marquee", hidden: true });
// The angle, by the pointer, while turning something by its handle.
const angleEl = el("div", { className: "angle-badge", hidden: true });
// Where a line's end has caught on something.
const catchEl = el("div", { className: "catch-point", hidden: true });
overlay.append(marqueeEl, angleEl, catchEl);

// The shape picked from the Shapes menu: the next drag on the label draws one.
/** @type {"rect"|"star"|"ellipse"|"line"|null} */
let tool = null;
/**
 * Arms drawing a shape with the next drag on the label, or with null, puts the tool down.
 * @param {"rect"|"star"|"ellipse"|"line"|null} shape
 */
export const armShapeTool = (shape) => {
	tool = shape;
	overlay.classList.toggle("drawing", !!shape);
	$("#shapesMenu").classList.toggle("drawing", !!shape);
	if (shape) overlay.focus({ preventScroll: true });
};
// Before the page's own Esc, which would clear the selection too.
document.addEventListener(
	"keydown",
	(ev) => {
		if (ev.key !== "Escape" || !tool) return;
		ev.stopPropagation();
		armShapeTool(null);
		if (drag?.kind === "draw") drag = null;
	},
	true,
);

const overlayMm = (ev) => {
	const rect = overlay.getBoundingClientRect();
	const mmPerPx = state.doc.label.widthMm / rect.width;
	return { x: (ev.clientX - rect.left) * mmPerPx, y: (ev.clientY - rect.top) * mmPerPx, mmPerPx };
};

/** Where a point on the screen falls on the label, in mm, or null when the label isn't there. */
export const labelPointAt = (clientX, clientY) => {
	// Hit-tested, so a part of the label scrolled out of view, or under the bar, doesn't count.
	if (!overlay.contains(document.elementFromPoint(clientX, clientY))) return null;
	return overlayMm({ clientX, clientY });
};

overlay.addEventListener("pointerdown", (ev) => {
	if (ev.button !== 0 || startPinch(ev)) return;
	// So arrow keys, R and Delete act on what was just clicked, not on a panel field.
	overlay.focus({ preventScroll: true });
	// The preventDefault below keeps the browser from clearing a text selection elsewhere on
	// the page, and a selection left there would make Ctrl+C copy it instead of the elements.
	document.getSelection()?.removeAllRanges();
	// Handles only show on a lone selection, so Shift held on one is for snapping or keeping
	// the shape, not for adding to the selection.
	const onHandle = /** @type {Element} */ (ev.target).closest(".handle");
	const additive = !onHandle && (ev.shiftKey || ev.ctrlKey || ev.metaKey);
	const at = overlayMm(ev);
	if (tool) {
		const grid = (v) => (ev.altKey ? round(v, 3) : Math.round(v / SNAP_MM) * SNAP_MM);
		// A line starts where it's pressed on something, as it ends (see dragLineEnd).
		const caught =
			tool === "line" && !ev.altKey && catchPoint(at, catchOutlines(null), GUIDE_PX * at.mmPerPx);
		drag = {
			kind: "draw",
			shape: tool,
			fixed: caught || { x: grid(at.x), y: grid(at.y) },
			movingStart: false,
			grab: LINE_GRAB_MM,
			startX: ev.clientX,
			startY: ev.clientY,
			id: null,
			group: `drag-${++dragSeq}`,
			moved: false,
		};
		overlay.setPointerCapture(ev.pointerId);
		ev.preventDefault();
		return;
	}
	const boxEl = ev.target.closest(".box");
	if (!boxEl) {
		// Empty space: drag out a box to select what it touches.
		drag = { kind: "marquee", start: at, additive, base: additive ? state.selectedIds : [] };
		overlay.setPointerCapture(ev.pointerId);
		ev.preventDefault();
		return;
	}
	const id = boxEl.dataset.id;
	if (ev.target.dataset.dir?.startsWith("end-")) {
		const { a, b, grab } = lineEnds(elementById(id));
		const movingStart = ev.target.dataset.dir === "end-a";
		drag = {
			kind: "end",
			id,
			fixed: movingStart ? b : a,
			movingStart,
			grab,
			startX: ev.clientX,
			startY: ev.clientY,
			group: `drag-${++dragSeq}`,
			moved: false,
		};
		overlay.setPointerCapture(ev.pointerId);
		ev.preventDefault();
		return;
	}
	if (ev.target.dataset.dir === "rotate") {
		const e = elementById(id);
		const centre = { x: e.x + e.w / 2, y: e.y + e.h / 2 };
		drag = {
			kind: "rotate",
			id,
			startX: ev.clientX,
			startY: ev.clientY,
			centre,
			from: Math.atan2(at.y - centre.y, at.x - centre.x),
			orig: e,
			group: `drag-${++dragSeq}`,
			moved: false,
		};
		overlay.setPointerCapture(ev.pointerId);
		ev.preventDefault();
		return;
	}
	if (ev.target.dataset.dir === "pan" && !additive) {
		// The dot is only ever on a picture.
		const e = /** @type {import("../model.js").ImageElement} */ (elementById(id));
		const spot = panSpot(e);
		drag = {
			kind: "pan",
			id,
			startX: ev.clientX,
			startY: ev.clientY,
			mmPerPx: at.mmPerPx,
			orig: { panX: e.panX, panY: e.panY },
			slack: spot.slack,
			turn: spot.turn,
			tilt: tiltOf(e),
			group: `drag-${++dragSeq}`,
			moved: false,
		};
		overlay.setPointerCapture(ev.pointerId);
		ev.preventDefault();
		return;
	}
	// A finger can't double-click comfortably: tapping text that's already selected types on it.
	const tapToType =
		ev.pointerType !== "mouse" &&
		!additive &&
		state.selectedId === id &&
		elementById(id).type === "text";
	if (additive) {
		toggleSelected(id);
		if (!isSelected(id)) return; // just took it out of the selection
	} else if (!isSelected(id)) {
		select(id);
	}
	const dir = ev.target.dataset.dir ?? "move";
	// Handles only exist on a lone selection, so a resize is always one element.
	const moving = dir === "move" ? selectedElements() : [elementById(id)];
	const ids = moving.map((e) => e.id);
	drag = {
		kind: dir === "move" ? "move" : "resize",
		id,
		dir,
		startX: ev.clientX,
		startY: ev.clientY,
		mmPerPx: at.mmPerPx,
		orig: Object.fromEntries(moving.map((e) => [e.id, { x: e.x, y: e.y, w: e.w, h: e.h }])),
		tilt: tiltOf(elementById(id)),
		// What's slanted lines up by the upright box round it, which is what shows.
		bounds: boundsOf(moving.map(footprint)),
		group: `drag-${++dragSeq}`,
		tapToType,
		moved: false,
		targets: snapTargets(
			state.doc.label,
			printableArea(state.doc.label),
			state.doc.elements.filter((o) => !ids.includes(o.id)).map(footprint),
		),
	};
	overlay.setPointerCapture(ev.pointerId);
	ev.preventDefault();
});

const updateMarquee = (ev) => {
	const at = overlayMm(ev);
	const r = {
		x: Math.min(at.x, drag.start.x),
		y: Math.min(at.y, drag.start.y),
		w: Math.abs(at.x - drag.start.x),
		h: Math.abs(at.y - drag.start.y),
	};
	// Ignore jitter so a plain click on empty space still just clears the selection.
	if (r.w / at.mmPerPx < 3 && r.h / at.mmPerPx < 3) return;
	drag.moved = true;
	marqueeEl.hidden = false;
	Object.assign(marqueeEl.style, placeStyle(r, state.doc.label));
	const touched = state.doc.elements
		.filter((e) => {
			const f = footprint(e);
			return f.x < r.x + r.w && f.x + f.w > r.x && f.y < r.y + r.h && f.y + f.h > r.y;
		})
		.map((e) => e.id);
	setSelection([...new Set([...drag.base, ...touched])]);
};

/** Moves the whole selection; snapping and the grid apply to its combined bounds. */
const moveSelection = (dx, dy, free, grid, threshold) => {
	const b = drag.bounds;
	let x = b.x + dx;
	let y = b.y + dy;
	const s = free ? null : snapMove({ ...b, x, y }, drag.targets, threshold);
	x = s?.snappedX ? s.x : grid(x);
	y = s?.snappedY ? s.y : grid(y);
	// Allow hanging off the edge a little (bleed), but never so far it can't be grabbed again.
	const { widthMm, heightMm } = state.doc.label;
	x = clamp(x, -b.w + 1, widthMm - 1);
	y = clamp(y, -b.h + 1, heightMm - 1);
	activeGuides = s?.guides ?? [];
	const patches = {};
	for (const [id, o] of Object.entries(drag.orig)) {
		patches[id] = { x: round(o.x + x - b.x, 3), y: round(o.y + y - b.y, 3) };
	}
	updateElements(patches, drag.group);
};

/**
 * Moves a picture inside its box by as much as the pointer moved, as far as it goes, snapping
 * to the middle and the edges.
 */
const panPicture = (dx, dy, free, threshold) => {
	// Into the picture's own frame, which a slant and then a rotated box turn.
	const t = (-drag.tilt * Math.PI) / 180;
	[dx, dy] = [dx * Math.cos(t) - dy * Math.sin(t), dx * Math.sin(t) + dy * Math.cos(t)];
	const [a, b, c, d] = drag.turn;
	const along = (p, delta, slack) => {
		if (Math.abs(slack) < 0.05) return p;
		let to = clamp(p + delta / slack, 0, 1);
		if (!free) for (const t of [0, 0.5, 1]) if (Math.abs((to - t) * slack) < threshold) to = t;
		return round(to, 4);
	};
	updateElement(
		drag.id,
		{
			panX: along(drag.orig.panX, a * dx + b * dy, drag.slack.x),
			panY: along(drag.orig.panY, c * dx + d * dy, drag.slack.y),
		},
		drag.group,
	);
};

/** Angles a turn by the handle catches on: every 45°, within this many degrees. */
const CATCH_DEG = 4;

/** An angle as dragged: caught on every 45°, in steps of 22.5° with Shift, free with Alt. */
const snapAngle = (deg, ev) => {
	if (ev.shiftKey) return Math.round(deg / 22.5) * 22.5;
	if (ev.altKey) return deg;
	const diagonal = Math.round(deg / 45) * 45;
	return Math.abs(deg - diagonal) < CATCH_DEG ? diagonal : Math.round(deg);
};

/**
 * A line from `a` to `b` (mm): a box along it, `grab` mm across, turned to its angle about
 * its middle.
 * @returns {Partial<import("../model.js").ShapeElement>}
 */
const lineBetween = (a, b, grab = LINE_GRAB_MM) => {
	const length = Math.max(LIMITS.elementMinMm, Math.hypot(b.x - a.x, b.y - a.y));
	const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
	const mx = (a.x + b.x) / 2;
	const my = (a.y + b.y) / 2;
	const flat = {
		shape: /** @type {const} */ ("line"),
		x: round(mx - length / 2, 3),
		y: round(my - grab / 2, 3),
		w: round(length, 3),
		h: grab,
		rotation: 0,
	};
	const { x, y, w, h, rotation } = rotateTo(/** @type {any} */ (flat), angle);
	return { shape: "line", x, y, w, h, rotation };
};

/**
 * What a line's end can catch on: the label's edge and printable area, and the other elements,
 * slant and all; a line by its two ends.
 * @param {string | null} except the line being drawn or dragged
 */
const catchOutlines = (except) => {
	const { label, elements } = state.doc;
	const corners = ({ x, y, w, h }) => [
		{ x, y },
		{ x: x + w, y },
		{ x: x + w, y: y + h },
		{ x, y: y + h },
	];
	return [
		corners({ x: 0, y: 0, w: label.widthMm, h: label.heightMm }),
		corners(printableArea(label)),
		...elements
			.filter((e) => e.id !== except)
			.map((e) => {
				if (e.type !== "shape" || e.shape !== "line") return boxCorners(e);
				const { a, b } = lineEnds(e);
				return [a, b];
			}),
	];
};

/** Marks where a line's end caught (mm), or with null, that it didn't. */
const showCatch = (p) => {
	catchEl.hidden = !p;
	if (!p) return;
	const { widthMm, heightMm } = state.doc.label;
	Object.assign(catchEl.style, { left: pct(p.x, widthMm), top: pct(p.y, heightMm) });
};

/**
 * Moves one end of a line to the pointer, the other staying put: drawing one (from where the
 * drag started), or dragging an end of one. It catches on what's near (catchPoint): a
 * corner, a middle or a centre over its angle, else a side, where its angle crosses one
 * while that's on a step.
 */
const dragLineEnd = (ev) => {
	const at = overlayMm(ev);
	const { fixed: start } = drag;
	const free = ev.altKey;
	const grid = (v) => (free ? round(v, 3) : Math.round(v / SNAP_MM) * SNAP_MM);
	let end = { x: grid(at.x), y: grid(at.y) };
	const angle = (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI;
	let caught = null;
	if (!free) {
		// On the angle it catches on, as far along it as the pointer is.
		const stepped = snapAngle(angle, ev);
		const reach = Math.hypot(at.x - start.x, at.y - start.y);
		const t = (stepped * Math.PI) / 180;
		end = { x: start.x + reach * Math.cos(t), y: start.y + reach * Math.sin(t) };
		const onStep = ev.shiftKey || stepped % 45 === 0;
		caught = catchPoint(
			at,
			catchOutlines(drag.id),
			GUIDE_PX * at.mmPerPx,
			onStep ? { from: start, angle: stepped, reach } : null,
		);
		end = caught ?? end;
	}
	showCatch(caught);
	// The start stays the start, so the line keeps which way it runs.
	const line = drag.movingStart
		? lineBetween(end, start, drag.grab)
		: lineBetween(start, end, drag.grab);
	placeDrawn(line);
	const length = Math.hypot(end.x - start.x, end.y - start.y);
	showBadge(`${round(length, 1)} mm · ${normalAngle(line.rotation)}°`, at);
};

/**
 * The shape being drawn takes `props`: added, selected, on the drag's first move, and changed
 * after that, all one undo step.
 */
const placeDrawn = (props) => {
	if (drag.id) return updateElement(drag.id, props, drag.group);
	const e = createShape(state.doc, props);
	drag.id = e.id;
	commit(
		{ ...state.doc, elements: [...state.doc.elements, e] },
		{ group: drag.group, selectedIds: [e.id] },
	);
};

/** Says what a drag is doing, by the pointer (`at`, mm). */
const showBadge = (text, at) => {
	angleEl.hidden = false;
	angleEl.textContent = text;
	const { widthMm, heightMm } = state.doc.label;
	Object.assign(angleEl.style, { left: pct(at.x, widthMm), top: pct(at.y, heightMm) });
};

/**
 * Draws a box or circle from the corner where the drag started to the pointer. Shift makes it
 * a square or a round circle, as drawing programs do.
 */
const drawBox = (ev) => {
	const at = overlayMm(ev);
	const { fixed } = drag;
	const min = LIMITS.elementMinMm;
	const grid = (v) => (ev.altKey ? round(v, 3) : Math.round(v / SNAP_MM) * SNAP_MM);
	let dx = grid(at.x) - fixed.x;
	let dy = grid(at.y) - fixed.y;
	if (ev.shiftKey) {
		const side = Math.max(Math.abs(dx), Math.abs(dy));
		dx = Math.sign(dx || 1) * side;
		dy = Math.sign(dy || 1) * side;
	}
	const w = Math.max(min, Math.abs(dx));
	const h = Math.max(min, Math.abs(dy));
	placeDrawn({
		shape: drag.shape,
		x: round(dx < 0 ? fixed.x - w : fixed.x, 3),
		y: round(dy < 0 ? fixed.y - h : fixed.y, 3),
		w: round(w, 3),
		h: round(h, 3),
	});
	showBadge(`${round(w, 2)} × ${round(h, 2)} mm`, at);
};

/**
 * A click with a shape tool, rather than a drag, puts one there at a size to start from: a
 * box round the printable area (a border), a circle or star as tall as it, a line across
 * half of it.
 */
const clickShape = (shape, at) => {
	const a = printableArea(state.doc.label);
	const centredOn = (w, h) => ({
		x: round(clamp(at.x - w / 2, a.x, a.x + a.w - w), 3),
		y: round(clamp(at.y - h / 2, a.y, a.y + a.h - h), 3),
		w,
		h,
	});
	const side = Math.min(a.w, a.h);
	const half = a.w / 4;
	const y = clamp(at.y, a.y, a.y + a.h);
	const x = clamp(at.x, a.x + half, a.x + a.w - half);
	const props = {
		rect: () => ({ shape, ...a }),
		star: () => ({ shape, ...centredOn(side, side) }),
		ellipse: () => ({ shape, ...centredOn(side, side) }),
		line: () => lineBetween({ x: x - half, y }, { x: x + half, y }),
	}[shape]();
	const e = createShape(state.doc, props);
	commit({ ...state.doc, elements: [...state.doc.elements, e] }, { selectedIds: [e.id] });
	return e;
};

/**
 * Turns the lone selection by its round handle: by how far the pointer has gone round the
 * box's centre. It catches on quarter turns and diagonals; Shift steps by 22.5°, Alt is free.
 */
const turnElement = (ev) => {
	const at = overlayMm(ev);
	const { centre, orig } = drag;
	const swept = (Math.atan2(at.y - centre.y, at.x - centre.x) - drag.from) * (180 / Math.PI);
	const { rotation, x, y, w, h } = rotateTo(orig, snapAngle(orig.rotation + swept, ev));
	updateElement(drag.id, { rotation, x, y, w, h }, drag.group);
	showBadge(`${normalAngle(rotation)}°`, at);
};

/**
 * Resizes a slanted element along its own sides, keeping the opposite side where it was.
 * Guides are upright, so they don't apply; sizes still go by the grid.
 */
const resizeSlanted = (dx, dy, free, keep) => {
	const o = drag.orig[drag.id];
	const min = LIMITS.elementMinMm;
	const t = (drag.tilt * Math.PI) / 180;
	const cos = Math.cos(t);
	const sin = Math.sin(t);
	// The pointer's movement along the box's own sides.
	const lx = dx * cos + dy * sin;
	const ly = -dx * sin + dy * cos;
	const step = (v) => (free ? v : Math.round(v / SNAP_MM) * SNAP_MM);
	// The sides, from the box's centre.
	let [left, right, top, bottom] = [-o.w / 2, o.w / 2, -o.h / 2, o.h / 2];
	if (drag.dir.includes("e")) right = left + Math.max(min, step(o.w + lx));
	if (drag.dir.includes("w")) left = right - Math.max(min, step(o.w - lx));
	if (drag.dir.includes("s")) bottom = top + Math.max(min, step(o.h + ly));
	if (drag.dir.includes("n")) top = bottom - Math.max(min, step(o.h - ly));
	if (keep) {
		// The corner opposite stays put, and the box keeps its shape.
		const scale = keptScale(o, right - left, bottom - top);
		if (drag.dir.includes("e")) right = left + o.w * scale;
		else left = right - o.w * scale;
		if (drag.dir.includes("s")) bottom = top + o.h * scale;
		else top = bottom - o.h * scale;
	}
	const w = right - left;
	const h = bottom - top;
	// The box's centre moves along its slanted sides.
	const mx = (left + right) / 2;
	const my = (top + bottom) / 2;
	const cx = o.x + o.w / 2 + mx * cos - my * sin;
	const cy = o.y + o.h / 2 + mx * sin + my * cos;
	activeGuides = [];
	updateElement(
		drag.id,
		{ x: round(cx - w / 2, 3), y: round(cy - h / 2, 3), w: round(w, 3), h: round(h, 3) },
		drag.group,
	);
};

/**
 * How much a box keeping its shape grows (or shrinks) when a corner is pulled to `w` by `h`:
 * by whichever side was pulled further, and never below the smallest size.
 */
const keptScale = (o, w, h) => {
	const min = LIMITS.elementMinMm;
	return Math.max(w / o.w, h / o.h, min / o.w, min / o.h);
};

/**
 * Resizes the lone selection by its dragged handle, snapping each moved edge. With `keep`
 * (Shift) on a corner, it keeps its shape, as in drawing programs; guides and the grid would
 * pull it out of shape, so they wait.
 */
const resizeElement = (dx, dy, free, grid, threshold, keep) => {
	keep &&= drag.dir.length === 2;
	if (drag.tilt) return resizeSlanted(dx, dy, free, keep);
	const o = drag.orig[drag.id];
	const min = LIMITS.elementMinMm;
	let { x, y, w, h } = o;
	if (keep) {
		const scale = keptScale(
			o,
			o.w + (drag.dir.includes("e") ? dx : -dx),
			o.h + (drag.dir.includes("s") ? dy : -dy),
		);
		w = o.w * scale;
		h = o.h * scale;
		x = drag.dir.includes("w") ? o.x + o.w - w : o.x;
		y = drag.dir.includes("n") ? o.y + o.h - h : o.y;
		activeGuides = [];
		updateElement(
			drag.id,
			{ x: round(x, 3), y: round(y, 3), w: round(w, 3), h: round(h, 3) },
			drag.group,
		);
		return;
	}
	if (drag.dir.includes("e")) w = Math.max(min, o.w + dx);
	if (drag.dir.includes("s")) h = Math.max(min, o.h + dy);
	if (drag.dir.includes("w")) {
		x = Math.min(o.x + dx, o.x + o.w - min);
		w = o.x + o.w - x;
	}
	if (drag.dir.includes("n")) {
		y = Math.min(o.y + dy, o.y + o.h - min);
		h = o.y + o.h - y;
	}
	const s = free ? null : snapResize({ x, y, w, h }, drag.dir, drag.targets, threshold, min);
	if (s) ({ x, y, w, h } = s);
	// Edges that didn't land on a guide still snap to the grid.
	if (!s?.snappedX) {
		if (drag.dir.includes("w")) {
			const right = x + w;
			x = Math.min(grid(x), right - min);
			w = right - x;
		} else if (drag.dir.includes("e")) w = Math.max(min, grid(x + w) - x);
	}
	if (!s?.snappedY) {
		if (drag.dir.includes("n")) {
			const bottom = y + h;
			y = Math.min(grid(y), bottom - min);
			h = bottom - y;
		} else if (drag.dir.includes("s")) h = Math.max(min, grid(y + h) - y);
	}
	const { widthMm, heightMm } = state.doc.label;
	x = clamp(x, -w + 1, widthMm - 1);
	y = clamp(y, -h + 1, heightMm - 1);
	activeGuides = s?.guides ?? [];
	updateElement(
		drag.id,
		{ x: round(x, 3), y: round(y, 3), w: round(w, 3), h: round(h, 3) },
		drag.group,
	);
};

overlay.addEventListener("pointermove", (ev) => {
	if (movePinch(ev) || !drag) return;
	if (drag.kind === "marquee") return updateMarquee(ev);
	// A few pixels of slack, so a tap or click doesn't shift what it lands on.
	if (!drag.moved && Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) < DRAG_SLACK_PX)
		return;
	drag.moved = true;
	// Alt turns off all snapping, for fine placement.
	const free = ev.altKey;
	const grid = (v) => (free ? round(v, 3) : Math.round(v / SNAP_MM) * SNAP_MM);
	const dx = (ev.clientX - drag.startX) * drag.mmPerPx;
	const dy = (ev.clientY - drag.startY) * drag.mmPerPx;
	const threshold = GUIDE_PX * drag.mmPerPx;
	if (drag.kind === "rotate") return turnElement(ev);
	if (drag.kind === "draw" && drag.shape !== "line") return drawBox(ev);
	if (drag.kind === "draw" || drag.kind === "end") return dragLineEnd(ev);
	if (drag.kind === "move") return moveSelection(dx, dy, free, grid, threshold);
	if (drag.kind === "pan") return panPicture(dx, dy, free, threshold);
	resizeElement(dx, dy, free, grid, threshold, ev.shiftKey);
});

const endDrag = () => {
	if (!drag) return;
	if (drag.kind === "draw") {
		armShapeTool(null);
		const e = drag.moved ? elementById(drag.id) : clickShape(drag.shape, drag.fixed);
		if (e) announce(`Added ${describeElement(e)}`);
	}
	const wasClick = drag.kind === "marquee" && !drag.moved;
	const tapped = drag.tapToType && !drag.moved ? drag.id : null;
	if (wasClick && !drag.additive) select(null);
	drag = null;
	marqueeEl.hidden = true;
	angleEl.hidden = true;
	catchEl.hidden = true;
	activeGuides = [];
	renderOverlay();
	history.seal();
	if (tapped) {
		const end = textOf(
			/** @type {import("../model.js").TextElement} */ (elementById(tapped)).text,
		).length;
		startInlineEdit(tapped, { start: end, end });
	}
};
overlay.addEventListener("pointerup", endDrag);
overlay.addEventListener("pointercancel", endDrag);

/**
 * Zooms a picture to `to`, keeping the spot under (clientX, clientY) where it is, as far as
 * the box's edges allow: the way photo apps zoom.
 */
const zoomPicture = (e, to, clientX, clientY) => {
	const size = pictureSize(e.src);
	if (!size) return;
	const zoom = round(clamp(to, ...LIMITS.imageZoom), 3);
	const quarter = quarterOf(e);
	const local = localSize(quarter, e);
	// Into the picture's own frame. A quarter turn's inverse is its transpose.
	const [a, b, c, d, tx, ty] = QUARTER[quarter](e.w, e.h);
	const at = inBox(e, overlayMm({ clientX, clientY }));
	const lx = at.x - tx;
	const ly = at.y - ty;
	const p = { x: a * lx + b * ly, y: c * lx + d * ly };
	const before = pictureFrame(e, local, size);
	const after = pictureFrame({ ...e, zoom }, local, size);
	const pan = (axis, extent, length, pan0) => {
		const slack = extent - after[length];
		if (Math.abs(slack) < 0.05) return pan0;
		const u = (p[axis] - before[axis]) / before[length];
		return round(clamp((p[axis] - u * after[length]) / slack, 0, 1), 4);
	};
	updateElement(
		e.id,
		{ zoom, panX: pan("x", local.w, "w", e.panX), panY: pan("y", local.h, "h", e.panY) },
		`${e.id}:zoom`,
	);
};

/** The selected picture, when it's one zoom applies to. */
const zoomable = () => {
	const e = selected();
	return e?.type === "image" && e.fit !== "stretch" ? e : null;
};

// Alt+wheel over the selected picture zooms into it; Ctrl+wheel is the label's own zoom.
overlay.addEventListener(
	"wheel",
	(ev) => {
		const e = zoomable();
		if (!ev.altKey || !e) return;
		ev.preventDefault();
		// Smooth on a trackpad's small steps; about a fifth per mouse wheel notch.
		zoomPicture(e, e.zoom * Math.exp(-ev.deltaY / 500), ev.clientX, ev.clientY);
	},
	{ passive: false },
);

// Two fingers on the label pinch the selected picture, zooming it around the point between
// them as a phone's photo viewer does. The first finger's drag gives way to the pinch.
/** @type {Map<number, {x: number, y: number}>} */
const fingers = new Map();
/** @type {{id: string, zoom: number, spread: number} | null} */
let pinch = null;

const fingerSpread = () => {
	const [a, b] = fingers.values();
	return Math.hypot(a.x - b.x, a.y - b.y);
};

/** Notes a finger going down; true when it's a second one, and starts a pinch. */
const startPinch = (ev) => {
	if (ev.pointerType !== "touch") return false;
	fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
	const e = zoomable();
	if (fingers.size !== 2 || !e) return false;
	drag = null;
	marqueeEl.hidden = true;
	activeGuides = [];
	history.seal();
	pinch = { id: e.id, zoom: e.zoom, spread: fingerSpread() };
	overlay.setPointerCapture(ev.pointerId);
	ev.preventDefault();
	return true;
};

/** Follows the fingers; true while they're pinching. */
const movePinch = (ev) => {
	if (!fingers.has(ev.pointerId)) return false;
	fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
	const e = pinch && elementById(pinch.id);
	if (!e || e.type !== "image" || !pinch.spread) return !!pinch;
	const [a, b] = fingers.values();
	// Measured from where the pinch started, so small steps don't round away.
	zoomPicture(e, (pinch.zoom * fingerSpread()) / pinch.spread, (a.x + b.x) / 2, (a.y + b.y) / 2);
	return true;
};

const endPinch = (ev) => {
	fingers.delete(ev.pointerId);
	if (!pinch) return;
	pinch = null;
	renderOverlay();
	history.seal();
};
for (const type of ["pointerup", "pointercancel"]) overlay.addEventListener(type, endPinch);

overlay.addEventListener("dblclick", (ev) => {
	// The drag code captures the pointer, so the dblclick targets the overlay; the first click
	// selected the box.
	const id = ev.target.closest(".box")?.dataset.id ?? state.selectedId;
	const e = id && elementById(id);
	if (!e) return;
	if (e.type === "text") {
		startInlineEdit(id);
	} else {
		focusBarField(e.type);
	}
});

// A picture's size is known once it's drawn, and with it where its pan handle goes.
onDrawn(() => {
	const picked = selected();
	if (picked?.type === "image") syncBox(picked, state.doc.label);
});

const redraw = () => {
	renderOverlay();
	scheduleCanvas();
};
subscribe(redraw);
// Typing starts with the fields in that text shown as typed, and ends with them filled in.
onEditingChange(redraw);
