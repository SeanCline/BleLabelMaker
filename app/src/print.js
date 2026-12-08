// A print from start to finish, without any UI: plan the labels, connect, check the printer,
// render and encode each label, send, and say what came of it. The page decides what to ask
// and what to tell; anything else that prints (a script, a test) can use this as it is.
import { planLabels, rasterize, sentPart } from "./printjob.js";
import { printedColumns, renderLabel, withAutoLength } from "./render.js";
import { ensureFontsFor } from "./text/fonts.js";
import { PartialPrintError } from "./transport.js";
import { dotScale } from "./units.js";

/**
 * What's worth knowing about the printer: problems ("cover open · out of labels") and its
 * battery. Loaded labels are the normal case, so they go unmentioned.
 * @param {{coverOpen?: boolean | null, paper?: boolean | null, battery?: number | null,
 *   charging?: boolean | null}} st
 */
export const describeStatus = (st, { battery = true } = {}) => {
	const parts = [];
	if (st.coverOpen) parts.push("cover open");
	if (st.paper === false) parts.push("out of labels");
	if (battery && typeof st.battery === "number")
		parts.push(`battery ${st.battery}%${st.charging ? " (charging)" : ""}`);
	return parts.join(" · ");
};

/** Whether the printer has said something that would stop it printing. */
export const hasProblem = (st) => st.coverOpen === true || st.paper === false;

/**
 * One label's pixels at the printer's resolution, the same way the preview draws them. With
 * auto length, each label is as long as its own text, so batch rows can differ.
 * @param {import("./model.js").Doc} doc with its fields filled in
 * @param {import("./units.js").DotScale} dots
 */
const renderForPrint = async (doc, dots) => {
	await ensureFontsFor(doc);
	const canvas = document.createElement("canvas");
	await renderLabel(withAutoLength(doc, dots), canvas, { dots });
	const flag = printedColumns(doc.label, dots);
	// A label with a tail sends only its flag. A printer cancelled a whole 109 mm cable label
	// at once; the guess being tested is that its gap sensor takes the narrow tail for a gap,
	// so it thinks the label is the flag and refuses a longer picture.
	return flag
		? canvas.getContext("2d").getImageData(flag.x, 0, flag.w, canvas.height)
		: canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
};

/**
 * @typedef {object} PrintOutcome
 * @property {"printed" | "partial" | "declined"} result declined: a question was answered no
 * @property {number} labels how many labels went out
 * @property {number} total how many were asked for
 * @property {number} nextCounter where {n} continues
 * @property {number | null} [firstUnsentRow] a partial batch's first row that didn't go out
 * @property {Error} [error] why a partial print stopped
 * @property {any} [image] the first label's pixels, for the history
 * @property {any} [decoded] what the virtual printer made of the job
 * @property {import("./model.js").Doc} [doc] the design as it was when printed, for the history
 */

/**
 * Prints a document: each batch row, each copy, with its fields filled in.
 * @param {import("./model.js").Doc} doc
 * @param {object} o
 * @param {import("./transport.js").Connection} o.connection the job is for the model it's
 *   talking to, known once it has connected: a printer's name can say it's another model
 * @param {number} o.copies per batch row
 * @param {{columns: string[] | null, rows: string[][], lines?: string[]} | null} o.batch
 * @param {number} o.counterStart the value {n} starts at
 * @param {{density: "light"|"normal"|"dark", flip180: boolean, feedLines: number,
 *   showAllDevices: boolean}} o.settings
 * @param {(question: string) => boolean} [o.confirm] asked before a long batch, or a print
 *   to a printer reporting a problem; no answer is yes
 * @param {(done: number, total: number) => void} [o.onProgress]
 * @param {() => void} [o.onStart] once it's under way: connected, nothing declined
 * @param {(doc: import("./model.js").Doc, dots: import("./units.js").DotScale) =>
 *   Promise<{width: number, height: number, data: Uint8ClampedArray}>} [o.render] a label's
 *   pixels; renderForPrint, unless something else draws them (tests, without a browser)
 * @returns {Promise<PrintOutcome>} throws when nothing could be printed
 */
export const printDocument = async (doc, o) => {
	const { connection: t, settings, confirm = () => true, render = renderForPrint } = o;
	const plan = planLabels(doc, {
		copies: o.copies,
		batch: o.batch,
		counterStart: o.counterStart,
		now: new Date(),
	});
	const outcome = { labels: 0, total: plan.total, nextCounter: o.counterStart };
	// Ask for the device first: the picker needs the click's user activation, which lasts a few
	// seconds, and awaiting fonts and rendering, or a question, could outlast it.
	if (!t.connected) await t.connect({ showAllDevices: settings.showAllDevices });
	const printer = t.model;
	// A long batch uses a lot of labels; make sure it's meant.
	if (plan.total > 20 && !confirm(`Print ${plan.total} labels?`))
		return { ...outcome, result: "declined" };
	// The status mapping is reverse-engineered, so a reported problem asks rather than blocks.
	// It's asked again first: a cover closed just before printing can still read as a problem.
	if (hasProblem(t.status)) await t.recheckStatus((s) => !hasProblem(s));
	if (
		hasProblem(t.status) &&
		!confirm(`The printer reports: ${describeStatus(t.status)}. Print anyway?`)
	)
		return { ...outcome, result: "declined" };
	o.onStart?.();
	const dots = dotScale(printer.dotsPerMm);
	const { labels, firstImage: image } = await rasterize(plan, {
		render: (d) => render(d, dots),
		printer,
		flip180: settings.flip180,
	});
	/** @type {PrintOutcome} */
	const printed = { ...outcome, result: "printed", labels: plan.total, image, doc };
	let decoded;
	try {
		({ decoded } = await t.print(labels, {
			paper: doc.label.continuous ? "continuous" : "gaps",
			density: printer.driver.densities[settings.density],
			feedLines: settings.feedLines,
			onProgress: o.onProgress,
		}));
	} catch (err) {
		if (!(err instanceof PartialPrintError)) throw err;
		// The labels that did go out are printed: their serials are used and they're history.
		const part = sentPart(plan, err.labelsSent, o.counterStart);
		return { ...printed, ...part, result: "partial", error: err };
	}
	t.refreshStatus();
	return { ...printed, nextCounter: plan.nextCounter, decoded };
};
