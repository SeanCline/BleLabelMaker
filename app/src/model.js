import { clamp, round } from "./units.js";
import { DEFAULT_PRINTER } from "./printers/index.js";
import { plainText } from "./text/layout.js";
import { FIELD } from "./fields.js";
import { mapText, normalize } from "./text/richtext.js";

/**
 * The document model, as saved in .label files (see DESIGN.md). Units are mm and pt.
 * @typedef {{widthMm: number, heightMm: number, continuous: boolean, autoLength?: boolean,
 *   fold?: boolean, tail?: Tail, endMarginMm?: number}} Label
 *   autoLength (continuous only, and only present when set): the length follows the content
 *   fold (pre-cut only, and only present when set): the label, less any tail, folds in half so
 *   its two halves stick back to back. One half is designed: the one next to the tail, or the
 *   left one. The other prints the same design turned half a turn, as the vendor's own app
 *   does, so after the fold each side reads the same way up.
 *   tail (pre-cut only, and only present when set): see Tail. A cable flag has both.
 *   endMarginMm (pre-cut only, and only present when set): how far in from each end of its
 *   length things are meant to go, for a paper that wants more than MARGIN.x. It guides where
 *   new things go and what snaps; nothing stops a design going past it.
 * @typedef {{lengthMm: number, heightMm: number}} Tail A narrow tail at one end of the label,
 *   to wrap round a cable. Nothing on it prints. lengthMm is signed for the end it's at:
 *   negative at the left, positive at the right. heightMm is centred on the label's height.
 * @typedef {{id: string, x: number, y: number, w: number, h: number}} Rect
 * @typedef {Rect & {rotation: number}} Box rotation: degrees clockwise, 0 up to 360. The box
 *   is the element turned to the nearest quarter turn, which lays it across or along the label
 *   with no slant; whatever's left over (under 45° either way, see tiltOf) slants that box
 *   about its centre.
 * @typedef {Box & {type: "text", text: import("./text/richtext.js").RichText, fontFamily: string,
 *   fontSizePt: number,
 *   fontWeight: number, italic: boolean, align: "left"|"center"|"right",
 *   vAlign: "top"|"middle"|"bottom", fit: boolean, invert: boolean, letterSpacingPt: number,
 *   underline: boolean, outline: boolean, stacked: boolean, firstLineScale: 1|1.5|2,
 *   ditherEmoji: boolean}} TextElement
 * @typedef {Box & {type: "shape", shape: "rect"|"star"|"ellipse"|"line", strokeMm: number,
 *   fill: "none"|"solid"|"stripes"|"dots"|"hatch", dash: "solid"|"dashed"|"dotted",
 *   arrows: "none"|"end"|"start"|"both", radiusMm: number, sides: number, valley: number}}
 *   ShapeElement sides: a "rect" is a regular polygon of this many sides (SHAPE_SIDES)
 *   stretched to fill its box, as an ellipse is a circle; 4 is a plain box. A "star" has this
 *   many points, and its valleys between them `valley` % of the way out to them. fill: what's
 *   inside an outline (FILLS); dash: how the outline or line is drawn; arrows: which ends of
 *   a line have heads, its start being where it was drawn from.
 * @typedef {Box & {type: "barcode", data: string,
 *   symbology: keyof typeof import("./codes/barcode.js").SYMBOLOGIES, showText: boolean,
 *   textFont: string}} BarcodeElement
 * @typedef {Box & {type: "qr", kind: import("./codes/qrcontent.js").QrKind, data: string,
 *   level: "auto"|"L"|"M"|"Q"|"H"}} QrElement kind: what the data is written as (qrcontent.js)
 * @typedef {Box & {type: "image", src: string, mode: "dither"|"threshold", level: number,
 *   invert: boolean, fit: "contain"|"cover"|"stretch", zoom: number, panX: number, panY: number}} ImageElement
 *   panX, panY: where the picture sits in its box, 0–1 across and down: 0 lines its left
 *   (top) edge up with the box's, 1 its right (bottom). On a cropped picture they pick
 *   which part shows.
 * @typedef {TextElement | ShapeElement | BarcodeElement | QrElement | ImageElement} Element
 * @typedef {{label: Label, elements: Element[]}} Doc
 * @typedef {{label: Label, elements: [TextElement, ...Element[]]}} TextFirstDoc a new or
 *   simple-mode document, which always starts with its text
 */

// Continuous rolls are one long label, cut or torn off after printing, so the length is
// whatever the design needs.
export const CONTINUOUS_LENGTH_MM = 60;
const DEFAULT_LABEL = { ...DEFAULT_PRINTER.presets[0], continuous: false };

// The unprintable edge of a label. Every model so far has the same
// one; a model that needs another would carry its own.
export const MARGIN = { x: 1, y: 1.5 };

export const LIMITS = {
	labelWidthMm: [10, 200],
	labelHeightMm: [6, 15],
	fontSizePt: [4, 200],
	letterSpacingPt: [-5, 50],
	elementMinMm: 1,
	strokeMm: [0.125, 5],
	radiusMm: [0, 20],
	// A star's valleys, % of the way out to its points: a spiky burst up to a near polygon.
	valley: [10, 90],
	// How far a picture zooms past its fit or fill: 8× is a small crop of a big picture.
	imageZoom: [1, 8],
	// Embedded images are downscaled on import; this only stops pathological files.
	imageSrcChars: 3_000_000,
	// A whole .label file, a few images' worth. Anything bigger is refused before it's read, so a
	// huge file or a crafted share link can't exhaust memory.
	fileChars: 20_000_000,
};

export const ALIGN = ["left", "center", "right"];
export const VALIGN = ["top", "middle", "bottom"];
export const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];
// The quarter turns, which the panel offers as buttons; any angle in between is allowed too.
export const ROTATIONS = [0, 90, 180, 270];
export const SHAPES = ["rect", "star", "ellipse", "line"];
// Past a dozen a polygon this small is hard to tell from a circle, but a starburst of two
// dozen points still reads as one.
export const SHAPE_SIDES = Array.from({ length: 22 }, (_, i) => i + 3);
// Shading rather than grey, which a printer of black dots can't do.
export const FILLS = ["none", "solid", "stripes", "dots", "hatch"];
export const DASHES = ["solid", "dashed", "dotted"];
export const ARROWS = ["none", "end", "start", "both"];

// A line's box is a little taller than the line, so it's easy to grab.
export const LINE_GRAB_MM = 2;

/** How wide (and long) an arrowhead is on a line this thick: big enough to see on a thin one. */
export const arrowHeadMm = (strokeMm) => Math.max(1.5, 3 * strokeMm);

/** How tall a line's box is across it: room for the line, and its arrowheads, to be grabbed. */
export const lineAcrossMm = (e) =>
	Math.max(LINE_GRAB_MM, e.arrows && e.arrows !== "none" ? arrowHeadMm(e.strokeMm) : e.strokeMm);
export const QR_LEVELS = ["auto", "L", "M", "Q", "H"];
export const IMAGE_MODES = ["dither", "threshold"];
export const FIRST_LINE_SCALES = [1, 1.5, 2];
// contain: the whole picture, letterboxed; cover: fills the box, cropping what sticks out.
export const IMAGE_FITS = ["contain", "cover", "stretch"];

/** @typedef {"left"|"right"} TailEnd */
/** @type {TailEnd[]} */
export const TAIL_ENDS = ["left", "right"];

/**
 * Which end a label's tail is at, or null if it has none.
 * @param {{tail?: Tail}} label
 * @returns {TailEnd | null}
 */
export const tailEnd = (label) => (!label.tail ? null : label.tail.lengthMm < 0 ? "left" : "right");

/**
 * A label as this version keeps it, from one saved before fold and tail were separate: then a
 * `cable` label was always both, `{tailMm, tailHeightMm, tail: "left"|"right"}`. There was
 * only one cable paper then, so it gets that paper's end margin too.
 * @param {any} l
 */
export const upgradeLabel = (l) => {
	if (l?.cable == null) return l;
	const { cable, ...rest } = l;
	return {
		...rest,
		fold: true,
		tail: {
			lengthMm: cable.tail === "left" ? -cable.tailMm : cable.tailMm,
			heightMm: cable.tailHeightMm,
		},
		endMarginMm: 2,
	};
};

/**
 * A label's parts along its length, in mm from its left edge: its tail (or null); its flag,
 * everything but the tail, which is what prints; the part that's designed (`face`), which on
 * a folding label is one half of the flag; and the half that prints its copy (or null). Null
 * for a label with neither a fold nor a tail.
 * @param {{widthMm: number, fold?: boolean, tail?: Tail}} label
 */
export const labelParts = (label) => {
	const end = tailEnd(label);
	if (!end && !label.fold) return null;
	const tailW = Math.abs(label.tail?.lengthMm ?? 0);
	const flag = { x: end === "left" ? tailW : 0, w: label.widthMm - tailW };
	const tail = end && { x: end === "left" ? 0 : flag.w, w: tailW };
	if (!label.fold) return { tail, flag, face: flag, copy: null };
	const half = flag.w / 2;
	const leftHalf = { x: flag.x, w: half };
	const rightHalf = { x: flag.x + half, w: half };
	return end === "right"
		? { tail, flag, face: rightHalf, copy: leftHalf }
		: { tail, flag, face: leftHalf, copy: rightHalf };
};

/**
 * The document with its label's tail at the other end. What's on the face and the tail moves
 * with them, so the design reads the same.
 * @param {Doc} doc on a label with a tail
 * @param {TailEnd} end
 * @returns {Doc}
 */
export const withTailAt = (doc, end) => {
	const { tail } = doc.label;
	const lengthMm = Math.abs(tail.lengthMm) * (end === "left" ? -1 : 1);
	const label = { ...doc.label, tail: { ...tail, lengthMm } };
	const was = labelParts(doc.label);
	const now = labelParts(label);
	const inTail = (e) => {
		const cx = e.x + e.w / 2;
		return cx >= was.tail.x && cx <= was.tail.x + was.tail.w;
	};
	// By the printable area rather than the face: an end margin wider than the fold's swaps
	// sides with the tail, and what fills the area should still fill it.
	const faceBy = printableArea(label).x - printableArea(doc.label).x;
	return resizeLabel(
		{
			label: doc.label,
			elements: doc.elements.map((e) => ({
				...e,
				x: round(e.x + (inTail(e) ? now.tail.x - was.tail.x : faceBy), 3),
			})),
		},
		label,
	);
};

/**
 * Where things are meant to go: the label inside its unprintable edge, or its paper's own end
 * margin. With a tail, that's only the flag, and on a folding label, only the half that's
 * designed, kept clear of the fold by MARGIN.x: the end margin is for where the printer may
 * start or stop a little out, which the fold isn't.
 * @param {{widthMm: number, heightMm: number, fold?: boolean, tail?: Tail,
 *   endMarginMm?: number}} label
 */
export const printableArea = (label) => {
	const parts = labelParts(label);
	const face = parts?.face ?? { x: 0, w: label.widthMm };
	const end = label.endMarginMm ?? MARGIN.x;
	const left = parts?.copy && parts.copy.x < face.x ? MARGIN.x : end;
	const right = parts?.copy && parts.copy.x > face.x ? MARGIN.x : end;
	return {
		x: round(face.x + left),
		y: MARGIN.y,
		w: round(face.w - left - right),
		h: round(label.heightMm - MARGIN.y * 2),
	};
};

let idCounter = 0;
const newId = (doc) => {
	const taken = new Set(doc?.elements.map((e) => e.id) ?? []);
	let id;
	do id = `e${++idCounter}`;
	while (taken.has(id));
	return id;
};

/** @type {Omit<TextElement, keyof Box | "type">} */
const TEXT_DEFAULTS = {
	text: "Text",
	fontFamily: "Inter",
	fontSizePt: 12,
	fontWeight: 400,
	italic: false,
	align: "center",
	vAlign: "middle",
	fit: false,
	invert: false,
	letterSpacingPt: 0,
	underline: false,
	outline: false,
	// One letter per line, for a narrow label read top to bottom without turning your head.
	stacked: false,
	// A title: the first line larger than the rest.
	firstLineScale: 1,
	// Emoji in colour, dithered like a photo, instead of the monochrome outline font.
	ditherEmoji: false,
};

/**
 * @param {Doc} doc
 * @param {Partial<TextElement>} [props]
 * @returns {TextElement}
 */
export const createText = (doc, props = {}) => {
	/** @type {TextElement} */
	const e = {
		id: newId(doc),
		type: "text",
		x: 2,
		y: 2,
		w: 20,
		h: 6,
		rotation: 0,
		...TEXT_DEFAULTS,
		...props,
	};
	return { ...e, text: normalizeText(e) };
};

/**
 * A text element's text as it's kept: without emoji presentation selectors, and its runs in
 * their one written form (see normalize), measured against the box's own style. Fields keep
 * one style each, so they fill in run by run.
 * @param {Pick<TextElement, "text" | "fontWeight" | "italic" | "underline">} e
 */
export const normalizeText = (e) =>
	normalize(mapText(e.text, plainText), {
		base: { fontWeight: e.fontWeight, italic: e.italic, underline: e.underline },
		together: FIELD,
	});

/**
 * @param {Doc} doc
 * @param {Partial<ShapeElement>} [props]
 * @returns {ShapeElement}
 */
export const createShape = (doc, props = {}) => ({
	id: newId(doc),
	type: "shape",
	x: 2,
	y: 2,
	w: 20,
	h: 6,
	rotation: 0,
	shape: "rect",
	strokeMm: 0.5,
	fill: "none",
	dash: "solid",
	arrows: "none",
	// A star's rounded points would look blunt, and four of them isn't what "star" brings to
	// mind.
	radiusMm: props.shape === "star" ? 0 : 1,
	sides: props.shape === "star" ? 5 : 4,
	valley: 50,
	...props,
});

/**
 * @param {Doc} doc
 * @param {Partial<BarcodeElement>} [props]
 * @returns {BarcodeElement}
 */
export const createBarcode = (doc, props = {}) => ({
	id: newId(doc),
	type: "barcode",
	x: 2,
	y: 2,
	w: 30,
	h: 8,
	rotation: 0,
	data: "ABC-123",
	symbology: "CODE128",
	showText: true,
	textFont: "Roboto Condensed",
	...props,
});

/**
 * @param {Doc} doc
 * @param {Partial<QrElement>} [props]
 * @returns {QrElement}
 */
export const createQr = (doc, props = {}) => ({
	id: newId(doc),
	type: "qr",
	x: 2,
	y: 2,
	w: 9,
	h: 9,
	rotation: 0,
	kind: "link",
	data: "https://example.com",
	level: "auto",
	...props,
});

/**
 * @param {Doc} doc
 * @param {Partial<ImageElement>} [props]
 * @returns {ImageElement}
 */
export const createImage = (doc, props = {}) => ({
	id: newId(doc),
	type: "image",
	x: 2,
	y: 2,
	w: 10,
	h: 10,
	rotation: 0,
	src: "",
	mode: "dither",
	level: 128,
	invert: false,
	fit: "contain",
	zoom: 1,
	panX: 0.5,
	panY: 0.5,
	...props,
});

/** An angle in degrees as stored: 0 up to 360, to a tenth of a degree. */
export const normalAngle = (deg) => {
	const r = round(((deg % 360) + 360) % 360, 1);
	return r === 360 ? 0 : r;
};

/** The quarter turns, clockwise (0 to 3), nearest an element's rotation: how its box lies. */
export const quarterOf = (e) => Math.round((e.rotation ?? 0) / 90) % 4;

/** How far an element is slanted past its nearest quarter turn, in degrees: −45 up to 45. */
export const tiltOf = (e) => round((e.rotation ?? 0) - 90 * Math.round((e.rotation ?? 0) / 90), 1);

/**
 * The box an element covers on the label: its own box, or for a slanted one, the upright box
 * round its corners.
 * @param {Box} e
 * @returns {Omit<Rect, "id">}
 */
export const footprint = (e) => {
	const t = (tiltOf(e) * Math.PI) / 180;
	if (!t) return { x: e.x, y: e.y, w: e.w, h: e.h };
	const cos = Math.abs(Math.cos(t));
	const sin = Math.abs(Math.sin(t));
	const w = e.w * cos + e.h * sin;
	const h = e.w * sin + e.h * cos;
	return { x: e.x + (e.w - w) / 2, y: e.y + (e.h - h) / 2, w, h };
};

/**
 * An element's corners on the label, slant and all, clockwise from its box's top left.
 * @param {Box} e
 * @returns {{x: number, y: number}[]}
 */
export const boxCorners = (e) => {
	const t = (tiltOf(e) * Math.PI) / 180;
	const [cos, sin] = [Math.cos(t), Math.sin(t)];
	const [cx, cy] = [e.x + e.w / 2, e.y + e.h / 2];
	return [
		[-1, -1],
		[1, -1],
		[1, 1],
		[-1, 1],
	].map(([sx, sy]) => {
		const [dx, dy] = [(sx * e.w) / 2, (sy * e.h) / 2];
		return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
	});
};

/**
 * Rotates an element to an absolute angle. Boxes lie at the nearest quarter turn, so crossing
 * a diagonal swaps width and height around the centre; the content keeps its shape instead of
 * squashing, and nothing moves on the label.
 * @template {Element} E
 * @param {E} e
 * @param {number} rotation degrees clockwise
 * @returns {E}
 */
export const rotateTo = (e, rotation) => {
	rotation = normalAngle(rotation);
	const quarterTurn = (quarterOf({ rotation }) - quarterOf(e) + 4) % 2 === 1;
	if (!quarterTurn) return { ...e, rotation };
	const cx = e.x + e.w / 2;
	const cy = e.y + e.h / 2;
	return { ...e, rotation, w: e.h, h: e.w, x: round(cx - e.h / 2, 3), y: round(cy - e.w / 2, 3) };
};

/**
 * @param {Label} [label]
 * @returns {TextFirstDoc}
 */
export const createDocument = (label = DEFAULT_LABEL) => {
	const empty = { label: { ...label }, elements: [] };
	const text = createText(empty, { ...printableArea(label), text: "Hello world", fit: true });
	return { label: empty.label, elements: [text] };
};

/**
 * One text box filling the printable area, as a new label has: it keeps filling the label
 * when the label changes size, and auto length sizes the label to its text.
 */
export const textFillsLabel = (doc) => {
	if (doc.elements.length !== 1) return false;
	const e = doc.elements[0];
	const area = printableArea(doc.label);
	return (
		e.type === "text" &&
		e.rotation === 0 &&
		e.x === area.x &&
		e.y === area.y &&
		e.w === area.w &&
		e.h === area.h
	);
};

/**
 * The document on a label `widthMm` long, as resizeLabel places it.
 * @param {Doc} doc
 * @param {number} widthMm
 * @returns {Doc}
 */
export const withLength = (doc, widthMm) => resizeLabel(doc, { ...doc.label, widthMm });

/**
 * The document on another label. A text box that filled the label still fills it; elements
 * keep their place in mm, clamped so nothing is stranded off the label.
 * @param {Doc} doc
 * @param {Label} label
 * @returns {Doc}
 */
export const resizeLabel = (doc, label) => {
	if (textFillsLabel(doc))
		return { label: { ...label }, elements: [{ ...doc.elements[0], ...printableArea(label) }] };
	return {
		label: { ...label },
		elements: doc.elements.map((e) => clampToLabel(e, label)),
	};
};

/**
 * @template {Element} E
 * @param {E} e
 * @param {Label} label
 * @returns {E}
 */
export const clampToLabel = (e, label) => {
	const w = Math.min(e.w, label.widthMm);
	const h = Math.min(e.h, label.heightMm);
	return {
		...e,
		w,
		h,
		x: round(clamp(e.x, 0, label.widthMm - w), 3),
		y: round(clamp(e.y, 0, label.heightMm - h), 3),
	};
};

// ---------------------------------------------------------------------------
// Arranging several elements

/** @param {Omit<Rect, "id">[]} boxes */
export const boundsOf = (boxes) => {
	const x = Math.min(...boxes.map((b) => b.x));
	const y = Math.min(...boxes.map((b) => b.y));
	const right = Math.max(...boxes.map((b) => b.x + b.w));
	const bottom = Math.max(...boxes.map((b) => b.y + b.h));
	return { x, y, w: right - x, h: bottom - y };
};

/**
 * Lines elements up on one edge or centre of their combined bounds.
 * @param {Rect[]} boxes
 * @param {"left"|"center"|"right"|"top"|"middle"|"bottom"} edge
 * @returns {Record<string, {x?: number, y?: number}>} position patches by id
 */
export const alignPatches = (boxes, edge) => {
	const b = boundsOf(boxes);
	const place = {
		left: () => ({ x: b.x }),
		center: (e) => ({ x: b.x + (b.w - e.w) / 2 }),
		right: (e) => ({ x: b.x + b.w - e.w }),
		top: () => ({ y: b.y }),
		middle: (e) => ({ y: b.y + (b.h - e.h) / 2 }),
		bottom: (e) => ({ y: b.y + b.h - e.h }),
	}[edge];
	return Object.fromEntries(
		boxes.map((e) => [
			e.id,
			Object.fromEntries(Object.entries(place(e)).map(([k, v]) => [k, round(v, 3)])),
		]),
	);
};

/**
 * Spaces three or more elements so the gaps between them are equal. The outermost two stay
 * put; the rest move along the axis, keeping their order.
 * @param {Rect[]} boxes
 * @param {"x"|"y"} axis
 * @returns {Record<string, {x?: number, y?: number}>}
 */
export const distributePatches = (boxes, axis) => {
	if (boxes.length < 3) return {};
	const size = axis === "x" ? "w" : "h";
	const sorted = [...boxes].sort((a, b) => a[axis] + a[size] / 2 - (b[axis] + b[size] / 2));
	const first = sorted[0];
	const last = sorted.at(-1);
	const span = last[axis] + last[size] - first[axis];
	const gap = (span - sorted.reduce((n, b) => n + b[size], 0)) / (sorted.length - 1);
	let at = first[axis];
	const patches = {};
	for (const b of sorted) {
		patches[b.id] = { [axis]: round(at, 3) };
		at += b[size] + gap;
	}
	return patches;
};

/**
 * Copies of elements with fresh ids, for paste and duplicate, kept on the label. Copies that
 * would land exactly on an element already there are stepped down and right, so a paste
 * never hides under (or on top of) its original.
 * @template {Element} E
 * @param {Doc} doc where the copies will go
 * @param {E[]} elements
 * @returns {E[]}
 */
export const placeCopies = (doc, elements, stepMm = 2) => {
	const same = (a, b) =>
		a.type === b.type && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
	let offset = 0;
	const at = (e) =>
		clampToLabel({ ...e, x: round(e.x + offset, 3), y: round(e.y + offset, 3) }, doc.label);
	for (let i = 0; i < 20 && elements.some((e) => doc.elements.some((o) => same(at(e), o))); i++) {
		offset += stepMm;
	}
	const taken = { label: doc.label, elements: [...doc.elements] };
	return elements.map((e) => {
		const copy = { ...at(e), id: newId(taken) };
		taken.elements.push(copy);
		return copy;
	});
};
