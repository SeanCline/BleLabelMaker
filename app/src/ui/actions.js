// What can be done to the label's elements: add them (the rail's buttons, an image file),
// delete, duplicate, rotate and arrange them. Each is one undo step, said aloud for screen
// readers. The clipboard, keyboard shortcuts and the bar call these too.
import {
	createBarcode,
	createImage,
	createShape,
	LINE_GRAB_MM,
	createQr,
	createText,
	rotateTo,
	printableArea,
	clampToLabel,
	alignPatches,
	distributePatches,
	placeCopies,
} from "../model.js";
import { clamp, round } from "../units.js";
import { encodeBarcode } from "../codes/barcode.js";
import { $, $$, el, toast, announce, focusBarField, DRAG_SLACK_PX } from "./dom.js";
import { describeElement } from "./describe.js";
import { importImageFile, fitBox } from "./images.js";
import { currentScale } from "./settings.js";
import {
	state,
	history,
	commit,
	updateElement,
	updateElements,
	selected,
	selectedElements,
	elementById,
} from "./store.js";
import { startInlineEdit } from "./inline-editor.js";
import { armShapeTool, labelPointAt } from "./stage.js";
import { rovingToolbar } from "./toolbar.js";

/**
 * The last turn: the elements before it, how far they've turned since, and what they became.
 * A turn that doesn't fit the label is cut down to it, and the next turn in a row starts again
 * from before that, so two quarter turns are a half turn and four give back what was there.
 * @type {{from: import("../model.js").Element[], turned: number,
 *   to: import("../model.js").Element[]} | null}
 */
let lastTurn = null;

/** Turns each element by `deltaDeg` about its own centre, as one undo step. */
export const rotateElements = (els, deltaDeg) => {
	// Any other change since makes new element objects, which ends the run of turns.
	const inRow = lastTurn?.to.length === els.length && els.every((e, i) => e === lastTurn.to[i]);
	const from = inRow ? lastTurn.from : els;
	const turned = ((((inRow ? lastTurn.turned : 0) + deltaDeg) % 360) + 360) % 360;
	const patches = {};
	for (const e of from) {
		const { rotation, x, y, w, h } = clampToLabel(
			rotateTo(e, e.rotation + turned),
			state.doc.label,
		);
		patches[e.id] = { rotation, x, y, w, h };
	}
	updateElements(patches);
	history.seal();
	lastTurn = { from, turned, to: from.map((e) => elementById(e.id)) };
	announce(
		els.length === 1
			? `Rotated to ${patches[els[0].id].rotation}°`
			: `Rotated ${els.length} elements`,
	);
};

/** Rotation reshapes the box (see rotateTo), so it can't be a plain property patch. */
export const rotateElement = (e, rotation) => rotateElements([e], rotation - e.rotation);

export const addElement = (element) => {
	commit(
		{ ...state.doc, elements: [...state.doc.elements, clampToLabel(element, state.doc.label)] },
		{ selectedIds: [element.id] },
	);
	history.seal();
	announce(`Added ${describeElement(element)}`);
};

/**
 * New elements go to the centre of the printable area so they're never off-screen on small
 * labels. One dragged from the rail is centred on where it was dropped (`at`, in mm), kept
 * inside the printable area.
 */
export const centred = (w, h, at = null) => {
	const a = printableArea(state.doc.label);
	const cw = Math.min(w, a.w);
	const ch = Math.min(h, a.h);
	if (at)
		return {
			x: round(clamp(at.x - cw / 2, a.x, a.x + a.w - cw)),
			y: round(clamp(at.y - ch / 2, a.y, a.y + a.h - ch)),
			w: cw,
			h: ch,
		};
	return { x: round(a.x + (a.w - cw) / 2), y: round(a.y + (a.h - ch) / 2), w: cw, h: ch };
};

/** A new text's box: half the printable area, centred, or on `at` when dropped there. */
export const halfBox = (at = null) => {
	const a = printableArea(state.doc.label);
	return centred(a.w / 2, a.h / 2, at);
};

let replacing = null;
// Where a picture dragged from the rail was dropped, while its file is being picked.
let droppedAt = null;

// What a shape dragged from the Shapes menu starts as, centred on where it's dropped (a click
// draws one instead, see stage.js): half the printable area, a circle or star as tall as it, a line
// across half of it in a box a little taller, so it's easy to grab.
const SHAPE_DROPS = {
	rect: (a, at) => halfBox(at),
	star: (a, at) => centred(Math.min(a.w, a.h), Math.min(a.w, a.h), at),
	ellipse: (a, at) => centred(Math.min(a.w, a.h), Math.min(a.w, a.h), at),
	line: (a, at) => centred(a.w / 2, LINE_GRAB_MM, at),
};

/**
 * What each of the rail's buttons adds: centred, or at `at` (mm) when dragged there.
 * @type {Record<string, (at: {x: number, y: number} | null, button?: HTMLElement) => void>}
 */
const ADD = {
	shape: (at, button) => {
		const shape = button.dataset.tool;
		const a = printableArea(state.doc.label);
		addElement(createShape(state.doc, { shape, ...SHAPE_DROPS[shape](a, at) }));
		shapesMenu.open = false;
	},
	text: (at) => {
		const e = createText(state.doc, { ...halfBox(at), text: "Text", fit: true });
		addElement(e);
		// Straight to typing on it, with the placeholder selected to type over.
		startInlineEdit(e.id);
	},
	barcode: (at) => {
		const a = printableArea(state.doc.label);
		const e = createBarcode(state.doc);
		// Wide enough for 2-dot bars (the narrowest that scans reliably), if the label allows.
		const modules = encodeBarcode(e.symbology, e.data).modules.length;
		const width = Math.min(a.w, Math.ceil(currentScale().toMm(modules * 2) + 0.5));
		addElement({ ...e, ...centred(width, a.h, at) });
		focusBarField("barcode");
	},
	qr: (at) => {
		const a = printableArea(state.doc.label);
		const side = Math.min(a.h, a.w);
		addElement(createQr(state.doc, centred(side, side, at)));
		focusBarField("qr");
	},
	image: (at) => {
		replacing = null;
		droppedAt = at;
		$("#imageFile").click();
	},
};
const shapesMenu = /** @type {HTMLDetailsElement} */ ($("#shapesMenu"));
// The shapes' clicks arm drawing instead (below); only a drag of one adds it.
for (const button of $$(".rail [data-add]:not([data-tool])"))
	button.addEventListener("click", () => ADD[button.dataset.add](null, button));
// The Shapes menu's are drawn: picking one arms it for the next drag on the label (stage.js).
for (const button of $$("#shapesMenu [data-tool]"))
	button.addEventListener("click", () => {
		shapesMenu.open = false;
		armShapeTool(/** @type {any} */ (button.dataset.tool));
		announce(
			`Drag on the label to draw a ${button.textContent.trim().toLowerCase()}. Esc cancels.`,
		);
	});

/** Adds an image file as a new element, sized to fit the printable area. */
export const addImageFile = async (file, at = null) => {
	try {
		const img = await importImageFile(file);
		const { w, h } = fitBox(img, printableArea(state.doc.label));
		addElement(createImage(state.doc, { ...centred(w, h, at), src: img.src }));
	} catch (err) {
		toast(err.message, { error: true });
	}
};
$("#replaceImage").addEventListener("click", () => {
	replacing = selected()?.id ?? null;
	$("#imageFile").click();
});
$("#resetImageZoom").addEventListener("click", () => {
	const e = selected();
	if (e?.type !== "image") return;
	updateElement(e.id, { zoom: 1 });
	history.seal();
});
$("#centreImage").addEventListener("click", () => {
	const e = selected();
	if (e?.type !== "image") return;
	updateElement(e.id, { panX: 0.5, panY: 0.5 });
	history.seal();
});
$("#imageFile").addEventListener("change", async (ev) => {
	const file = ev.target.files[0];
	ev.target.value = "";
	if (!file) return;
	if (!replacing) return addImageFile(file, droppedAt);
	try {
		const { src } = await importImageFile(file);
		updateElement(replacing, { src });
		history.seal();
	} catch (err) {
		toast(err.message, { error: true });
	}
});

// ---------------------------------------------------------------------------
// Dragging from the rail onto the label, as in schematic editors, puts it where it's dropped.
// A press that doesn't move is still a click, so clicking works just as it always has.

let railDrag = null;
const rail = $(".rail");
rovingToolbar(rail, { vertical: true });

const endRailDrag = () => {
	railDrag?.ghost?.remove();
	railDrag = null;
};

rail.addEventListener("pointerdown", (ev) => {
	const button = ev.target.closest("[data-add]");
	if (!button || ev.button !== 0) return;
	railDrag = { button, startX: ev.clientX, startY: ev.clientY, ghost: null, cancelled: false };
	button.setPointerCapture(ev.pointerId);
});

rail.addEventListener("pointermove", (ev) => {
	if (!railDrag || railDrag.cancelled) return;
	if (!railDrag.ghost) {
		if (Math.hypot(ev.clientX - railDrag.startX, ev.clientY - railDrag.startY) < DRAG_SLACK_PX)
			return;
		railDrag.ghost = el("div", { className: "rail-ghost floating" });
		railDrag.ghost.append($("svg", railDrag.button).cloneNode(true));
		document.body.append(railDrag.ghost);
	}
	railDrag.ghost.style.translate = `${ev.clientX}px ${ev.clientY}px`;
	railDrag.ghost.classList.toggle("over", !!labelPointAt(ev.clientX, ev.clientY));
});

rail.addEventListener("pointerup", (ev) => {
	const drag = railDrag;
	endRailDrag();
	if (!drag || (!drag.ghost && !drag.cancelled)) return; // a click, which adds it centred
	// The click the browser sends after a drag isn't one.
	const swallow = (/** @type {Event} */ e) => e.stopImmediatePropagation();
	drag.button.addEventListener("click", swallow, { capture: true, once: true });
	setTimeout(() => drag.button.removeEventListener("click", swallow, { capture: true }));
	const at = drag.cancelled ? null : labelPointAt(ev.clientX, ev.clientY);
	if (at) ADD[drag.button.dataset.add](at, drag.button);
});

rail.addEventListener("pointercancel", endRailDrag);

// Escape mid-drag drops nothing, and letting go afterwards still isn't a click.
addEventListener("keydown", (ev) => {
	if (ev.key !== "Escape" || !railDrag?.ghost) return;
	railDrag.ghost.remove();
	railDrag.ghost = null;
	railDrag.cancelled = true;
});

const describeSelection = (els) =>
	els.length === 1 ? describeElement(els[0]) : `${els.length} elements`;

export const deleteSelected = () => {
	const doomed = selectedElements();
	if (!doomed.length) return;
	announce(`Deleted ${describeSelection(doomed)}`);
	commit({ ...state.doc, elements: state.doc.elements.filter((e) => !doomed.includes(e)) });
	history.seal();
};

/** Adds copies of elements (from the clipboard or a duplicate) and selects them. */
export const addCopies = (elements) => {
	if (!elements.length) return;
	const copies = placeCopies(state.doc, elements);
	commit(
		{ ...state.doc, elements: [...state.doc.elements, ...copies] },
		{ selectedIds: copies.map((c) => c.id) },
	);
	history.seal();
	announce(`Added ${describeSelection(copies)}`);
};

export const duplicateSelected = () => addCopies(selectedElements());

const arrange = (patches) => {
	updateElements(patches);
	history.seal();
};
for (const b of $$("[data-align]")) {
	b.addEventListener("click", () => arrange(alignPatches(selectedElements(), b.dataset.align)));
}
for (const b of $$("[data-distribute]")) {
	b.addEventListener("click", () =>
		arrange(distributePatches(selectedElements(), b.dataset.distribute)),
	);
}
