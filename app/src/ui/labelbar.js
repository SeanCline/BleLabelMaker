// The label size (the chip in the label area): pre-cut sizes for the printer in use, a
// continuous roll, or a custom size.
import {
	LIMITS,
	CONTINUOUS_LENGTH_MM,
	resizeLabel,
	tailEnd,
	upgradeLabel,
	withLength,
	withTailAt,
} from "../model.js";
import { labelDots, contentLengthMm } from "../render.js";
import { storageKey } from "../app-info.js";
import { $, el, loadJson, storeJson } from "./dom.js";
import { state, history, commit, amend, subscribe } from "./store.js";
import { onDrawn, previewDocument } from "./canvas.js";
import { currentPrinter, currentScale, onModelChange } from "./settings.js";

/** What kind of pre-cut label it is: a cable flag has a tail, and a fold-over label only folds. */
const kindOf = (l) => (l.tail ? "cable" : l.fold ? "fold" : "precut");
// Each kind is its own label, whichever end a tail is at.
const presetKey = (l) =>
	`${l.widthMm}x${l.heightMm}${{ cable: "-cable", fold: "-fold" }[kindOf(l)] ?? ""}`;
const presetName = (p) =>
	`${{ cable: "Cable flag ", fold: "Fold-over " }[kindOf(p)] ?? ""}${p.widthMm} × ${p.heightMm} mm`;
// The sizes the printer being used takes; some models only take 12 mm labels, say.
const visiblePresets = () => currentPrinter().presets;

const KIND_TITLES = {
	precut: "Pre-cut labels: the printer stops at each gap",
	cable:
		"Cable flag: the tail wraps round the cable and the flag folds in half; you design one half and the other prints the same",
	fold: "Fold-over label: it folds in half; you design one half and the other prints the same",
	continuous: "Continuous tape: printed to length, then fed out to tear off",
};

const renderPresetOptions = () => {
	const sel = $("#labelPreset");
	const presets = visiblePresets();
	const key = presets.map(presetKey).join() + currentPrinter().continuousHeightMm;
	if (sel.dataset.key === key) return;
	sel.dataset.key = key;
	// Grouped by what the printer does at the end of a label, which matters more than the size.
	// Options repeat their group's tooltip, since an open dropdown may not show the group's.
	const option = (text, value, title) => Object.assign(new Option(text, value), { title });
	sel.replaceChildren(
		el(
			"optgroup",
			{ label: "Pre-cut labels", title: KIND_TITLES.precut },
			...presets.map((p) => option(presetName(p), presetKey(p), KIND_TITLES[kindOf(p)])),
			option("Custom size…", "custom", KIND_TITLES.precut),
		),
		el(
			"optgroup",
			{ label: "Continuous tape", title: KIND_TITLES.continuous },
			option(
				`Continuous roll (${currentPrinter().continuousHeightMm} mm)`,
				"continuous",
				KIND_TITLES.continuous,
			),
		),
	);
};

const renderLabelBar = () => {
	renderPresetOptions();
	const l = state.doc.label;
	const isPreset = visiblePresets().some((p) => presetKey(p) === presetKey(l));
	const sel = $("#labelPreset");
	if (document.activeElement !== sel) {
		sel.value = l.continuous
			? "continuous"
			: isPreset && !sel.dataset.forceCustom
				? presetKey(l)
				: "custom";
	}
	$("#customSize").hidden = sel.value !== "custom";
	$("#continuousSize").hidden = sel.value !== "continuous";
	$("#cableTail").hidden = !l.tail;
	for (const b of $("#cableTail").querySelectorAll("button"))
		b.setAttribute("aria-pressed", String(b.dataset.tail === tailEnd(l)));
	$("#labelAutoLength").setAttribute("aria-pressed", String(!!l.autoLength));
	// The length follows the content, so there's nothing to type.
	$("#labelLen").disabled = !!l.autoLength;
	for (const [id, v] of [
		["#labelW", l.widthMm],
		["#labelH", l.heightMm],
		["#labelLen", l.widthMm],
	]) {
		if (document.activeElement !== $(id)) $(id).value = v;
	}
	sel.title = KIND_TITLES[l.continuous ? "continuous" : kindOf(l)];
	const { width, height } = labelDots(l, currentScale());
	$("#labelInfo").textContent = `${width} × ${height} dots`;
	$("#labelChipText").textContent = l.continuous
		? `${l.heightMm} mm roll, ${l.autoLength ? "auto length" : `${l.widthMm} mm long`}`
		: presetName(l);
};

// The last label chosen for each printer model, so switching printers (or connecting one)
// brings back the roll that's usually in it.
const MEMORY_KEY = storageKey("labelByPrinter");
const remembered = () => loadJson(MEMORY_KEY) ?? {};
const remember = (label) =>
	storeJson(MEMORY_KEY, { ...remembered(), [currentPrinter().id]: label });

/**
 * A label as stored: auto length only on a continuous roll, a fold, a tail and an end margin
 * only on a pre-cut label, and each only when set. One remembered before fold and tail were
 * separate is brought up to date.
 * @param {{widthMm: number, heightMm: number, continuous?: boolean, autoLength?: boolean,
 *   fold?: boolean, tail?: import("../model.js").Tail, endMarginMm?: number}} l
 */
const labelOf = (l) => {
	const { widthMm, heightMm, continuous, autoLength, fold, tail, endMarginMm } = upgradeLabel(l);
	return {
		widthMm,
		heightMm,
		continuous: continuous === true,
		...(continuous === true && autoLength === true ? { autoLength: true } : {}),
		...(continuous !== true && fold === true ? { fold: true } : {}),
		...(continuous !== true && tail ? { tail: { ...tail } } : {}),
		...(continuous !== true && endMarginMm != null ? { endMarginMm } : {}),
	};
};

// Each model remembers the label last used on it.
onModelChange((model) => {
	const l = remembered()[model.id];
	if (l) {
		setLabel(l);
		history.seal();
	}
	renderLabelBar();
});

const setLabel = (wanted) => {
	const label = labelOf(wanted);
	const within = (v, /** @type {number[]} */ [lo, hi]) => Number.isFinite(v) && v >= lo && v <= hi;
	if (!within(label.widthMm, LIMITS.labelWidthMm) || !within(label.heightMm, LIMITS.labelHeightMm))
		return;
	remember(label);
	const l = state.doc.label;
	if (JSON.stringify(labelOf(l)) === JSON.stringify(label)) return;
	commit(resizeLabel(state.doc, label), { group: "label-size" });
};

$("#labelPreset").addEventListener("change", (ev) => {
	const v = ev.target.value;
	delete ev.target.dataset.forceCustom;
	if (v === "continuous") {
		// A roll starts out as long as what's on it, as the printer's own app does; a length can
		// be set instead.
		const l = state.doc.label;
		setLabel({
			widthMm: l.continuous ? l.widthMm : CONTINUOUS_LENGTH_MM,
			heightMm: currentPrinter().continuousHeightMm,
			continuous: true,
			autoLength: l.continuous ? l.autoLength : true,
		});
		history.seal();
		$("#labelAutoLength").focus();
		return;
	}
	if (v === "custom") {
		ev.target.dataset.forceCustom = "1";
		// Custom sizes are pre-cut labels; only the continuous entry makes one long label.
		if (state.doc.label.continuous) setLabel({ ...state.doc.label, continuous: false });
		renderLabelBar();
		$("#labelW").focus();
		return;
	}
	const preset = visiblePresets().find((p) => presetKey(p) === v);
	if (!preset) return;
	// Swapping between labels with tails keeps the end the tail was set to.
	const end = tailEnd(state.doc.label);
	const length = Math.abs(preset.tail?.lengthMm ?? 0);
	setLabel({
		...preset,
		continuous: false,
		...(preset.tail && end
			? { tail: { ...preset.tail, lengthMm: end === "left" ? -length : length } }
			: {}),
	});
	history.seal();
});
for (const b of $("#cableTail").querySelectorAll("button")) {
	b.addEventListener("click", () => {
		const l = state.doc.label;
		if (!l.tail || tailEnd(l) === b.dataset.tail) return;
		const doc = withTailAt(
			state.doc,
			/** @type {import("../model.js").TailEnd} */ (b.dataset.tail),
		);
		remember(labelOf(doc.label));
		commit(doc, { group: "label-size" });
		history.seal();
	});
}
for (const id of ["#labelW", "#labelH"]) {
	$(id).addEventListener("input", () =>
		setLabel({
			widthMm: $("#labelW").valueAsNumber,
			heightMm: $("#labelH").valueAsNumber,
			continuous: false,
		}),
	);
	$(id).addEventListener("change", () => history.seal());
}
$("#labelLen").addEventListener("input", () =>
	setLabel({ ...state.doc.label, widthMm: $("#labelLen").valueAsNumber }),
);
$("#labelLen").addEventListener("change", () => history.seal());
$("#labelAutoLength").addEventListener("click", () => {
	setLabel({ ...state.doc.label, autoLength: !state.doc.label.autoLength });
	history.seal();
});

// Auto length: after each redraw (which has the fonts loaded and the fields filled in as
// previewed), the label takes the length its content needs. It's part of the edit that
// changed the content, so one undo takes back both.
onDrawn(() => {
	const l = state.doc.label;
	if (!l.continuous || !l.autoLength) return;
	const mm = contentLengthMm(previewDocument(), currentScale());
	if (mm !== l.widthMm) amend(withLength(state.doc, mm));
});

subscribe(renderLabelBar);
