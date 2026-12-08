import {
	ALIGN,
	ARROWS,
	DASHES,
	FILLS,
	IMAGE_MODES,
	IMAGE_FITS,
	FIRST_LINE_SCALES,
	LIMITS,
	QR_LEVELS,
	normalAngle,
	SHAPE_SIDES,
	SHAPES,
	upgradeLabel,
	VALIGN,
	WEIGHTS,
	createText,
	createShape,
	createBarcode,
	createQr,
	createImage,
	normalizeText,
} from "./model.js";
import { STORAGE_ID, REPO_URL } from "./app-info.js";
import { STYLE_PROPS } from "./text/richtext.js";
import { QR_KIND_NAMES, detectKind } from "./codes/qrcontent.js";
import { SYMBOLOGIES } from "./codes/barcode.js";

// Formats are listed where they're encoded, so a new one is added in one place.
const SYMBOLOGY_NAMES = Object.keys(SYMBOLOGIES);

const FORMAT_ID = `${STORAGE_ID}-label`;
// 2: a cable label's `cable` became `fold` and a signed `tail`.
export const CURRENT_VERSION = 2;
export const FILE_EXTENSION = ".label";

export class LabelFileError extends Error {}

/**
 * @param {import("./model.js").Doc} doc
 * @param {{selectedIds?: string[]}} [editor]
 * @returns {string} pretty JSON, so files diff and hand-edit nicely
 */
export const serialize = (doc, editor = {}) =>
	JSON.stringify(
		{
			format: FORMAT_ID,
			// Says what made the file, for anyone who finds one; never read back.
			app: REPO_URL,
			version: CURRENT_VERSION,
			label: doc.label,
			elements: doc.elements,
			editor: { selectedIds: editor.selectedIds ?? [] },
		},
		null,
		"\t",
	);

export const TOO_LARGE = `This is bigger than any label can be (over ${LIMITS.fileChars / 1e6} MB).`;

/**
 * Validates and normalizes a .label file.
 * @returns {{doc: import("./model.js").Doc, editor: {selectedIds: string[]}}}
 */
export const parse = (text) => {
	if (text.length > LIMITS.fileChars) throw new LabelFileError(TOO_LARGE);
	let raw;
	try {
		raw = JSON.parse(text);
	} catch {
		throw new LabelFileError("This file isn't valid JSON, so it can't be a .label file.");
	}
	if (!isObject(raw) || raw.format !== FORMAT_ID) {
		throw new LabelFileError("This doesn't look like a label file (missing format marker).");
	}
	if (!Number.isInteger(raw.version) || raw.version < 1) {
		throw new LabelFileError("The label file has no valid version number.");
	}
	if (raw.version > CURRENT_VERSION) {
		throw new LabelFileError(
			`This label was saved by a newer version of the app (file v${raw.version}, app supports v${CURRENT_VERSION}).`,
		);
	}
	// Files from older versions are migrated here, one step per version.
	const label = checkLabel(raw.version < 2 ? upgradeLabel(raw.label) : raw.label);
	const elements = checkElements(raw.elements);
	const ids = new Set(elements.map((e) => e.id));

	const ed = isObject(raw.editor) ? raw.editor : {};
	const selectedIds = Array.isArray(ed.selectedIds)
		? [...new Set(ed.selectedIds.filter((id) => typeof id === "string" && ids.has(id)))]
		: [];
	return { doc: { label, elements }, editor: { selectedIds } };
};

/** @returns {import("./model.js").Element[]} */
const checkElements = (list) => {
	if (!Array.isArray(list)) throw new LabelFileError("“elements” must be a list.");
	const elements = list.map((e, i) => checkElement(e, `element ${i + 1}`));
	const ids = new Set();
	for (const e of elements) {
		if (ids.has(e.id)) throw new LabelFileError(`Two elements share the id “${e.id}”.`);
		ids.add(e.id);
	}
	return elements;
};

// Copied elements on the clipboard, so they can be pasted into another label or tab.
const ELEMENTS_FORMAT = `${STORAGE_ID}-elements`;

/** @param {import("./model.js").Element[]} elements */
export const serializeElements = (elements) =>
	JSON.stringify({ format: ELEMENTS_FORMAT, version: CURRENT_VERSION, elements });

/**
 * Elements copied from this app, validated like a file's; null if the text is anything else
 * (so it can be pasted as plain text instead).
 * @returns {import("./model.js").Element[] | null}
 */
export const parseElements = (text) => {
	let raw;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	if (!isObject(raw) || raw.format !== ELEMENTS_FORMAT) return null;
	if (!Number.isInteger(raw.version) || raw.version < 1 || raw.version > CURRENT_VERSION) {
		throw new LabelFileError("These elements were copied from a newer version of the app.");
	}
	return checkElements(raw.elements);
};

const checkLabel = (l) => {
	if (!isObject(l)) throw new LabelFileError("The label size is missing.");
	return {
		widthMm: num(l.widthMm, "label width", LIMITS.labelWidthMm),
		heightMm: num(l.heightMm, "label height", LIMITS.labelHeightMm),
		continuous: bool(l.continuous ?? false, "continuous label"),
		// Only present when on, and only on continuous rolls.
		...(l.continuous && bool(l.autoLength ?? false, "auto length") ? { autoLength: true } : {}),
		// Only on pre-cut labels: a roll neither folds nor has a tail.
		...(!l.continuous && bool(l.fold ?? false, "fold") ? { fold: true } : {}),
		...(l.tail != null && !l.continuous ? checkTail(l.tail, l.widthMm, l.heightMm) : {}),
		...(l.endMarginMm != null && !l.continuous
			? { endMarginMm: num(l.endMarginMm, "end margin", [0, 10]) }
			: {}),
	};
};

/** @returns {{tail?: import("./model.js").Tail}} nothing for a tail 0 long, which is none */
const checkTail = (t, widthMm, heightMm) => {
	if (!isObject(t)) throw new LabelFileError("The label's tail is missing.");
	// What's left of the label needs room for a margin each side.
	const most = widthMm - 10;
	const lengthMm = num(t.lengthMm, "tail length", [-most, most]);
	if (lengthMm === 0) return {};
	if (Math.abs(lengthMm) < 1) throw new LabelFileError("The tail is too short to be one.");
	return { tail: { lengthMm, heightMm: num(t.heightMm, "tail height", [1, heightMm]) } };
};

/**
 * What an element may leave out, and what it means then: the value a new element gets. A
 * property added in a later version then needs no migration, and hand-written files can stay
 * short. Where an element is, how big, and what it shows have to be there.
 */
const OPTIONAL = Object.fromEntries(
	[createText, createShape, createBarcode, createQr, createImage].map((make) => {
		const element = /** @type {Record<string, unknown>} */ (make({ label: null, elements: [] }));
		const { id, type, x, y, w, h, text, data, src, ...rest } = element;
		return [type, rest];
	}),
);

const EDGE = { left: 0, center: 0.5, right: 1, top: 0, middle: 0.5, bottom: 1 };

/** @returns {import("./model.js").Element} */
const checkElement = (raw, where) => {
	if (!isObject(raw)) throw new LabelFileError(`${where} is not an object.`);
	const e = { ...OPTIONAL[raw.type], ...raw };
	if (typeof e.id !== "string" || !e.id) throw new LabelFileError(`${where} has no id.`);
	// Key order mirrors model.js so a save → load → save round trip is byte-identical.
	const box = {
		id: e.id,
		type: e.type,
		x: num(e.x, `${where} x`, [-1000, 1000]),
		y: num(e.y, `${where} y`, [-1000, 1000]),
		w: num(e.w, `${where} width`, [LIMITS.elementMinMm, 1000]),
		h: num(e.h, `${where} height`, [LIMITS.elementMinMm, 1000]),
		rotation: normalAngle(num(e.rotation, `${where} rotation`, [-360, 360])),
	};
	if (e.type === "text") {
		const element = /** @type {import("./model.js").TextElement} */ ({
			...box,
			type: "text",
			text: richText(e.text, `${where} text`),
			fontFamily: str(e.fontFamily, `${where} font`) || "sans-serif",
			fontSizePt: num(e.fontSizePt, `${where} font size`, LIMITS.fontSizePt),
			fontWeight: oneOf(e.fontWeight, WEIGHTS, `${where} weight`),
			italic: bool(e.italic, `${where} italic`),
			align: oneOf(e.align, ALIGN, `${where} alignment`),
			vAlign: oneOf(e.vAlign, VALIGN, `${where} vertical alignment`),
			fit: bool(e.fit, `${where} fit`),
			invert: bool(e.invert, `${where} invert`),
			letterSpacingPt: num(e.letterSpacingPt, `${where} letter spacing`, LIMITS.letterSpacingPt),
			underline: bool(e.underline, `${where} underline`),
			outline: bool(e.outline, `${where} outline`),
			stacked: bool(e.stacked, `${where} stacked`),
			firstLineScale: oneOf(e.firstLineScale, FIRST_LINE_SCALES, `${where} first line size`),
			ditherEmoji: bool(e.ditherEmoji, `${where} dithered emoji`),
		});
		// Hand-written runs needn't be in their one written form; saving puts them in it.
		return { ...element, text: normalizeText(element) };
	}
	if (e.type === "shape") {
		return {
			...box,
			shape: oneOf(e.shape, SHAPES, `${where} shape`),
			strokeMm: num(e.strokeMm, `${where} line thickness`, LIMITS.strokeMm),
			// Before shading, a shape was either filled or not.
			fill:
				typeof e.fill === "boolean"
					? e.fill
						? "solid"
						: "none"
					: oneOf(e.fill, FILLS, `${where} fill`),
			dash: oneOf(e.dash, DASHES, `${where} line style`),
			arrows: oneOf(e.arrows, ARROWS, `${where} arrows`),
			radiusMm: num(e.radiusMm, `${where} corner radius`, LIMITS.radiusMm),
			sides: whole(e.sides, `${where} sides`, [SHAPE_SIDES[0], SHAPE_SIDES.at(-1)]),
			valley: num(e.valley, `${where} valley`, LIMITS.valley),
		};
	}
	// Code content isn't validated here: a half-typed EAN is a normal editing state, and the
	// renderer shows why it can't be drawn yet.
	if (e.type === "barcode") {
		return {
			...box,
			data: str(e.data, `${where} barcode data`),
			symbology: oneOf(e.symbology, SYMBOLOGY_NAMES, `${where} barcode type`),
			showText: bool(e.showText, `${where} show text`),
			textFont: str(e.textFont, `${where} caption font`) || "Roboto Condensed",
		};
	}
	if (e.type === "qr") {
		const data = str(e.data, `${where} QR data`);
		return {
			...box,
			// Codes saved before they had kinds: the kind that would have written the data.
			kind:
				raw.kind === undefined
					? detectKind(data)
					: oneOf(raw.kind, QR_KIND_NAMES, `${where} QR content type`),
			data,
			level: oneOf(e.level, QR_LEVELS, `${where} error correction`),
		};
	}
	if (e.type === "image") {
		const src = str(e.src, `${where} image`);
		// Embedded data only: a URL would break offline use and could leak when a file is opened.
		if (!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(src)) {
			throw new LabelFileError(`${where} must contain an embedded PNG, JPEG, WebP or GIF image.`);
		}
		if (src.length > LIMITS.imageSrcChars)
			throw new LabelFileError(`${where} has an image that's too large.`);
		const level = num(e.level, `${where} darkness`, [0, 255]);
		return {
			...box,
			src,
			mode: oneOf(e.mode, IMAGE_MODES, `${where} image mode`),
			level: Math.round(level),
			invert: bool(e.invert, `${where} invert`),
			fit: oneOf(e.fit, IMAGE_FITS, `${where} fit`),
			zoom: "zoom" in raw ? num(raw.zoom, `${where} zoom`, LIMITS.imageZoom) : 1,
			// Earlier files could only put a picture against an edge or in the middle.
			panX: "panX" in raw ? num(raw.panX, `${where} position`, [0, 1]) : (EDGE[raw.align] ?? 0.5),
			panY: "panY" in raw ? num(raw.panY, `${where} position`, [0, 1]) : (EDGE[raw.vAlign] ?? 0.5),
		};
	}
	throw new LabelFileError(`${where} has unknown type “${e.type}”.`);
};

/**
 * A text's `text`: a string, or runs, each a string or a [style, string] pair.
 * @returns {import("./text/richtext.js").RichText}
 */
const richText = (v, what) => {
	if (typeof v === "string") return v;
	if (!Array.isArray(v)) throw new LabelFileError(`${what} must be text, or a list of runs.`);
	return v.map((run, i) => {
		if (typeof run === "string") return run;
		const part = `${what} part ${i + 1}`;
		if (!Array.isArray(run) || run.length !== 2 || !isObject(run[0]))
			throw new LabelFileError(`${part} must be text, or a style and text.`);
		return /** @type {[import("./text/richtext.js").Style, string]} */ ([
			checkStyle(run[0], part),
			str(run[1], part),
		]);
	});
};

/** @returns {import("./text/richtext.js").Style} */
const checkStyle = (style, where) => {
	const known = /** @type {readonly string[]} */ (STYLE_PROPS);
	const unknown = Object.keys(style).find((k) => !known.includes(k));
	if (unknown) throw new LabelFileError(`${where} has an unknown style “${unknown}”.`);
	return {
		...("fontWeight" in style && {
			fontWeight: oneOf(style.fontWeight, WEIGHTS, `${where} weight`),
		}),
		...("italic" in style && { italic: bool(style.italic, `${where} italic`) }),
		...("underline" in style && { underline: bool(style.underline, `${where} underline`) }),
	};
};

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
/** @param {readonly number[]} range [min, max] */
const num = (v, what, range) => {
	const [lo, hi] = range;
	if (typeof v !== "number" || !Number.isFinite(v))
		throw new LabelFileError(`${what} must be a number.`);
	if (v < lo || v > hi)
		throw new LabelFileError(`${what} must be between ${lo} and ${hi} (got ${v}).`);
	return v;
};
const whole = (v, what, range) => {
	if (!Number.isInteger(num(v, what, range)))
		throw new LabelFileError(`${what} must be a whole number (got ${v}).`);
	return v;
};
const str = (v, what) => {
	if (typeof v !== "string") throw new LabelFileError(`${what} must be text.`);
	return v;
};
const bool = (v, what) => {
	if (typeof v !== "boolean") throw new LabelFileError(`${what} must be true or false.`);
	return v;
};
const oneOf = (v, options, what) => {
	if (!options.includes(v))
		throw new LabelFileError(`${what} must be one of ${options.join(", ")}.`);
	return v;
};
