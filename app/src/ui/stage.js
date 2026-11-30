// The label's overlay: the printable-area guide and a box over each element, and what the
// pointer does there: select, box-select, move, resize, pan and pinch-zoom a picture. The
// preview under it is canvas.js.
import { LIMITS, printableArea, boundsOf, cableParts } from "../model.js";
import { localSize, quarterOf, QUARTER } from "../render.js";
import { pictureFrame, pictureSize } from "../painters/image.js";
import { clamp, round } from "../units.js";
import { textOf } from "../text/richtext.js";
import { snapTargets, snapMove, snapResize } from "../snap.js";
import { $, el, focusBarField, DRAG_SLACK_PX } from "./dom.js";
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
// A cable label's shape: its preview is clipped to the die-cut outline, so the stage shows
// round the narrow tail, and the half that prints a copy is greyed, with the fold between.
const cableLayer = el("div", { className: "layer cable" });
overlay.append(cableLayer, guideEl, snapLayer, boxLayer);
const SVG = "http://www.w3.org/2000/svg";
const cableOutline = document.createElementNS(SVG, "path");
{
	const svg = document.createElementNS(SVG, "svg");
	const clip = document.createElementNS(SVG, "clipPath");
	clip.id = "cableClip";
	// In fractions of the preview's box, so it follows the zoom without being redrawn.
	clip.setAttribute("clipPathUnits", "objectBoundingBox");
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("defs");
	clip.append(cableOutline);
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

const renderCable = (label) => {
	const parts = cableParts(label);
	paper.classList.toggle("cable", !!parts);
	if (!parts) {
		cableLayer.replaceChildren();
		return;
	}
	const { tail, copy } = parts;
	const { widthMm: w, heightMm: h } = label;
	const gap = (h - label.cable.tailHeightMm) / 2;
	const left = label.cable.tail === "left";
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
	cableOutline.setAttribute("d", roundedOutline(points, label));
	const fold = left ? copy.x : copy.x + copy.w;
	// The copy is at the flag's far end, so its outer corners are the label's.
	const rx = `${(R / copy.w) * 100}%`;
	const ry = `${(R / h) * 100}%`;
	const radius = left ? `0 ${rx} ${rx} 0 / 0 ${ry} ${ry} 0` : `${rx} 0 0 ${rx} / ${ry} 0 0 ${ry}`;
	cableLayer.replaceChildren(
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
const boxEls = new Map();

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

const syncBox = (e, label) => {
	let box = boxEls.get(e.id);
	if (!box) {
		box = el("div", { className: "box", dataset: { id: e.id } });
		boxEls.set(e.id, box);
	}
	const isSel = isSelected(e.id);
	box.classList.toggle("selected", isSel);
	Object.assign(box.style, placeStyle(e, label));
	const hasHandles = box.firstChild !== null;
	// Resize handles only on a lone selection; a group moves but doesn't resize.
	const wantHandles = e.id === state.selectedId;
	if (wantHandles && !hasHandles)
		box.append(...HANDLES.map((dir) => el("div", { className: "handle", dataset: { dir } })));
	if (!wantHandles && hasHandles) box.replaceChildren();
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
	renderCable(label);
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
overlay.append(marqueeEl);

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
	const additive = ev.shiftKey || ev.ctrlKey || ev.metaKey;
	const at = overlayMm(ev);
	const boxEl = ev.target.closest(".box");
	if (!boxEl) {
		// Empty space: drag out a box to select what it touches.
		drag = { kind: "marquee", start: at, additive, base: additive ? state.selectedIds : [] };
		overlay.setPointerCapture(ev.pointerId);
		ev.preventDefault();
		return;
	}
	const id = boxEl.dataset.id;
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
		bounds: boundsOf(moving),
		group: `drag-${++dragSeq}`,
		tapToType,
		moved: false,
		targets: snapTargets(
			state.doc.label,
			printableArea(state.doc.label),
			state.doc.elements.filter((o) => !ids.includes(o.id)),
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
		.filter((e) => e.x < r.x + r.w && e.x + e.w > r.x && e.y < r.y + r.h && e.y + e.h > r.y)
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
	// Into the picture's own frame, which a rotated box turns.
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

/** Resizes the lone selection by its dragged handle, snapping each moved edge. */
const resizeElement = (dx, dy, free, grid, threshold) => {
	const o = drag.orig[drag.id];
	const min = LIMITS.elementMinMm;
	let { x, y, w, h } = o;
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
	if (drag.kind === "move") return moveSelection(dx, dy, free, grid, threshold);
	if (drag.kind === "pan") return panPicture(dx, dy, free, threshold);
	resizeElement(dx, dy, free, grid, threshold);
});

const endDrag = () => {
	if (!drag) return;
	const wasClick = drag.kind === "marquee" && !drag.moved;
	const tapped = drag.tapToType && !drag.moved ? drag.id : null;
	if (wasClick && !drag.additive) select(null);
	drag = null;
	marqueeEl.hidden = true;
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
	const at = overlayMm({ clientX, clientY });
	const lx = at.x - e.x - tx;
	const ly = at.y - e.y - ty;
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
