// Plain-language names for elements, shared by the Elements list, the canvas description
// for screen readers, and announcements.
import { textOf } from "../text/richtext.js";
import { summarise } from "../codes/qrcontent.js";

const SHAPE_NAMES = { rect: "Box", star: "Star", ellipse: "Circle", line: "Line" };
const TYPE_NAMES = {
	text: "Text",
	shape: "Shape",
	barcode: "Barcode",
	qr: "QR code",
	image: "Image",
};

// A box with other than 4 sides, by its number of them.
const POLYGON_NAMES = {
	3: "Triangle",
	5: "Pentagon",
	6: "Hexagon",
	7: "Heptagon",
	8: "Octagon",
	9: "Nonagon",
	10: "Decagon",
	11: "Hendecagon",
	12: "Dodecagon",
};

export const typeName = (e) => {
	if (e.type !== "shape") return TYPE_NAMES[e.type] ?? e.type;
	if (e.shape === "rect" && e.sides && e.sides !== 4)
		return POLYGON_NAMES[e.sides] ?? `${e.sides}-sided polygon`;
	if (e.shape === "star" && e.sides) return `${e.sides}-point star`;
	return SHAPE_NAMES[e.shape];
};

/** Short content summary, e.g. the first line of text or the encoded data. */
export const contentOf = (e) => {
	if (e.type === "text") return textOf(e.text).split("\n")[0] || "(empty text)";
	if (e.type === "barcode") return e.data || "(empty)";
	if (e.type === "qr") return summarise(e.kind, e.data) || "(empty)";
	return "";
};

export const describeElement = (e) => {
	const content = contentOf(e);
	const turned = e.rotation ? `, rotated ${e.rotation}°` : "";
	return `${typeName(e)}${content ? ` “${content}”` : ""}${turned}`;
};

export const describeLabel = (doc) => {
	const { widthMm, heightMm, continuous } = doc.label;
	const parts = doc.elements.map(describeElement);
	return `Label preview, ${widthMm} by ${heightMm} mm${continuous ? " continuous" : ""}${doc.label.cable ? ` cable flag, tail on the ${doc.label.cable.tail}, the flag's far half a copy of the near one` : ""}${parts.length ? `: ${parts.join("; ")}` : ", empty"}`;
};
