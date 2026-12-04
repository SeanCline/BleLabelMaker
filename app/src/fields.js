import { mapText, textOf } from "./text/richtext.js";

// Fields in text, barcode and QR data: {date}, {date+30d:iso}, {date:ddd d mmm}, {time},
// {n}, {n:000}, {n*10+5}, {n:A}, {x} / {X} (hex), {1}, {Column name} (or {$Column name},
// which is never anything else), and {0} for a batch row's whole line. The document keeps the template; each
// printed label gets its own values. {{ and }} stand for literal braces.

/**
 * @typedef {object} FieldContext
 * @property {Date} now
 * @property {number} n counter value for this label
 * @property {string[] | null} row batch row, or null when not printing a batch
 * @property {string} [line] the batch row's line as typed, for {0}; else its values joined
 * @property {string[] | null} columns column names (first row of the batch), if any
 */

export const FIELD = /\{\{|\}\}|\{([^{}]+)\}/g;
const DATE = /^date(?:([+-])(\d+)([dwmy]))?(?::(.+))?$/i;
// A pattern is made only of d, m and y runs and non-letters, so a mistyped letter leaves the
// field as typed. No minutes: m is always the month, however it's capitalised.
const DATE_PART = /d{1,4}|m{1,4}|yyyy|yy|[^a-z]+/gi;
const DATE_PATTERN = /^(?:d{1,4}|m{1,4}|yyyy|yy|[^a-z])+$/i;
// x is hex in its own case, as in printf. Letters (A, B … Z, AA) only make sense for n.
const COUNTER = /^(n|x)(?:\*(\d+))?(?:([+-])(\d+))?(?::(0+|a))?$/i;

/** Calendar arithmetic, so "+1m" on 31 January lands on the last day of February. */
const shiftDate = (date, sign, amount, unit) => {
	const d = new Date(date);
	const k = sign === "-" ? -amount : amount;
	if (unit === "d") d.setDate(d.getDate() + k);
	else if (unit === "w") d.setDate(d.getDate() + 7 * k);
	else {
		const day = d.getDate();
		d.setDate(1);
		if (unit === "m") d.setMonth(d.getMonth() + k);
		else d.setFullYear(d.getFullYear() + k);
		const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
		d.setDate(Math.min(day, last));
	}
	return d;
};

const pad = (v) => String(v).padStart(2, "0");
// Names come from the browser's language, so a French label says "jeu." and "déc.".
const name = (d, part, width) => d.toLocaleDateString(undefined, { [part]: width });
const DATE_TOKENS = {
	d: (d) => String(d.getDate()),
	dd: (d) => pad(d.getDate()),
	ddd: (d) => name(d, "weekday", "short"),
	dddd: (d) => name(d, "weekday", "long"),
	m: (d) => String(d.getMonth() + 1),
	mm: (d) => pad(d.getMonth() + 1),
	mmm: (d) => name(d, "month", "short"),
	mmmm: (d) => name(d, "month", "long"),
	yy: (d) => pad(d.getFullYear() % 100),
	yyyy: (d) => String(d.getFullYear()),
};
/** @returns {string|null} null for a format that isn't one */
const formatDate = (d, format) => {
	if (!format)
		return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
	const named = format.toLowerCase();
	if (named === "iso") return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	if (named === "num") return d.toLocaleDateString();
	if (!DATE_PATTERN.test(format)) return null;
	return format.replace(DATE_PART, (part) => DATE_TOKENS[part.toLowerCase()]?.(d) ?? part);
};

/** 1 → A, 26 → Z, 27 → AA, like spreadsheet columns; nothing below 1. */
const letters = (v) => {
	let out = "";
	for (; v > 0; v = Math.floor((v - 1) / 26)) out = String.fromCharCode(65 + ((v - 1) % 26)) + out;
	return out;
};

/**
 * The counter as one field shows it: scaled, shifted, then written in its style.
 * @param {number} n
 * @param {RegExpExecArray} match COUNTER's
 */
const formatCounter = (n, [, kind, times, sign, offset, style]) => {
	const v = n * Number(times ?? 1) + (sign === "-" ? -1 : 1) * Number(offset ?? 0);
	if (style && /a/i.test(style)) {
		if (kind.toLowerCase() !== "n") return null;
		return style === "a" ? letters(v).toLowerCase() : letters(v);
	}
	const digits = Math.abs(v).toString(kind.toLowerCase() === "x" ? 16 : 10);
	const text = (v < 0 ? "-" : "") + digits.padStart(style?.length ?? 0, "0");
	return kind === "X" ? text.toUpperCase() : text;
};

/**
 * Looks up one field. Returns null for anything unknown, which is left as typed so a
 * misspelled field shows up on the preview instead of silently vanishing.
 * @param {string} name what's inside the braces
 * @param {FieldContext} ctx
 */
const valueOf = (name, ctx) => {
	const key = name.trim();
	if (key.startsWith("$")) return byHeading(key.slice(1).trim(), ctx);
	const date = DATE.exec(key);
	if (date) {
		const [, sign, amount, unit, format] = date;
		const d = sign ? shiftDate(ctx.now, sign, Number(amount), unit.toLowerCase()) : ctx.now;
		return formatDate(d, format?.trim());
	}
	if (/^time$/i.test(key))
		return ctx.now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	const counter = COUNTER.exec(key);
	if (counter) return formatCounter(ctx.n, counter);
	if (!ctx.row) return null;
	if (key === "0") return ctx.line ?? ctx.row.join(", ");
	if (/^\d+$/.test(key)) return ctx.row[Number(key) - 1] ?? "";
	return byHeading(key, ctx);
};

/** @param {string} heading @param {FieldContext} ctx */
const byHeading = (heading, ctx) => {
	if (!ctx.row) return null;
	const col = ctx.columns?.findIndex((c) => c.trim().toLowerCase() === heading.toLowerCase()) ?? -1;
	return col >= 0 ? (ctx.row[col] ?? "") : null;
};

/** Whether a bare {key} means something other than a column with that heading. */
const isBuiltIn = (key) =>
	DATE.test(key) || /^time$/i.test(key) || COUNTER.test(key) || /^\d+$/.test(key);

/**
 * The field for a batch column's heading: {Spice}, or {$x} when {x} already means something
 * (the hex counter here). A bare heading reads better, so $ only appears where it's needed.
 * @param {string} heading
 */
export const columnField = (heading) =>
	isBuiltIn(heading.trim()) ? `{$${heading}}` : `{${heading}}`;

/** @param {string} text @param {FieldContext} ctx */
export const fillFields = (text, ctx) =>
	text.replace(FIELD, (m, name) => {
		if (m === "{{") return "{";
		if (m === "}}") return "}";
		return valueOf(name, ctx) ?? m;
	});

// The element properties that can hold fields.
const TEMPLATED = { text: "text", barcode: "data", qr: "data" };

/**
 * The document as it prints for one label.
 * @param {import("./model.js").Doc} doc
 * @param {FieldContext} ctx
 * @param {{except?: string|null}} [options] an element to leave as typed (the one being edited)
 * @returns {import("./model.js").Doc}
 */
export const fillDocument = (doc, ctx, { except = null } = {}) => ({
	...doc,
	elements: doc.elements.map((e) => {
		const prop = TEMPLATED[e.type];
		// Text with no braces has nothing to fill, or unescape.
		if (!prop || e.id === except || !/[{}]/.test(textOf(e[prop]))) return e;
		// Run by run: a field never spans two (see normalizeText).
		return { ...e, [prop]: mapText(e[prop], (s) => fillFields(s, ctx)) };
	}),
});

/**
 * Which kinds of field a document uses, to decide what the print bar offers: a counter start,
 * per-label rendering, batch columns.
 * @param {import("./model.js").Doc} doc
 */
export const fieldsUsed = (doc) => {
	const used = { counter: false, date: false, columns: false, any: false };
	for (const e of doc.elements) {
		const prop = TEMPLATED[e.type];
		if (!prop) continue;
		for (const [, name] of textOf(e[prop]).matchAll(FIELD)) {
			if (!name) continue; // {{ or }}
			const key = name.trim();
			used.any = true;
			if (COUNTER.test(key)) used.counter = true;
			else if (DATE.test(key) || /^time$/i.test(key)) used.date = true;
			else used.columns = true;
		}
	}
	return used;
};
