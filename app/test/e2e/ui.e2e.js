import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
	setup,
	typeInto,
	appState,
	serialized,
	redraw,
	dragBy,
	labelPixels,
	openElements,
	openSettings,
	fromFileMenu,
	loaded,
	caretFromInk,
	printVirtual,
} from "./harness.js";

let env;
before(async () => (env = await setup()));
after(async () => env?.teardown());

const visible = (page, selector) =>
	page.$eval(selector, (n) => !n.closest("[hidden]") && n.getClientRects().length > 0);

/** Compares the editor canvas with the newest virtual print, pixel for pixel. */
const previewMatchesPrint = (page) =>
	page.evaluate(() => {
		const a = document.querySelector("#labelCanvas");
		const b = document.querySelector("#tape .printed canvas");
		if (a.width !== b.width || a.height !== b.height)
			return `size ${a.width}x${a.height} vs ${b.width}x${b.height}`;
		const da = a.getContext("2d").getImageData(0, 0, a.width, a.height).data;
		const db = b.getContext("2d").getImageData(0, 0, b.width, b.height).data;
		let diff = 0;
		let black = 0;
		for (let i = 0; i < da.length; i += 4) {
			if (da[i] !== db[i]) diff++;
			if (da[i] === 0) black++;
		}
		return diff === 0 && black > 100 ? true : `diff=${diff} black=${black}`;
	});

test("a new label: webfont, fit, and virtual print matches the preview", async () => {
	const page = await env.open();
	await typeInto(page, '#textProps [data-prop="text"]', "Spices\nCumin");
	await page.select('#quickbar [data-prop="fontFamily"]', "Oswald");
	await page.select('#textProps [data-prop="fontWeight"]', "700");
	await redraw(page);
	assert.ok(await page.evaluate(() => document.fonts.check('700 20px "Oswald"')), "Oswald loaded");
	await printVirtual(page);
	assert.equal(await previewMatchesPrint(page), true);

	await typeInto(page, "#copies", "3");
	await printVirtual(page);
	const meta = await page.$eval("#tape .printed .hint", (e) => e.textContent);
	assert.match(meta, /^3 of 3 labels decoded/);
	assert.deepEqual(page.errors, []);
});

test("drag from the rail to place an element; a click still centres it", async () => {
	const page = await env.open();
	const count = async () => (await appState(page)).doc.elements.length;
	const label = await (await page.$("#overlay")).boundingBox();
	const dragFrom = async (selector, x, y, { escape = false } = {}) => {
		const b = await (await page.$(selector)).boundingBox();
		await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
		await page.mouse.down();
		await page.mouse.move(x, y, { steps: 6 });
		if (escape) await page.keyboard.press("Escape");
		await page.mouse.up();
	};

	await page.click("#addQr");
	const clicked = (await appState(page)).doc.elements.at(-1);
	const widthMm = (await appState(page)).doc.label.widthMm;
	assert.ok(Math.abs(clicked.x + clicked.w / 2 - widthMm / 2) < 1, "a click centres it");

	await dragFrom("#addQr", label.x + label.width * 0.25, label.y + label.height / 2);
	const dropped = (await appState(page)).doc.elements.at(-1);
	assert.equal(await count(), 3, "a drag adds one, not a second from the click after it");
	assert.ok(
		dropped.x + dropped.w / 2 < widthMm / 2 - 1,
		`dropped left of centre: ${dropped.x} + ${dropped.w}`,
	);
	assert.deepEqual((await appState(page)).selectedIds, [dropped.id]);

	await dragFrom("#addQr", label.x + label.width / 2, label.y - 40);
	assert.equal(await count(), 3, "let go off the label adds nothing");
	await dragFrom("#addQr", label.x + label.width / 2, label.y + label.height / 2, {
		escape: true,
	});
	assert.equal(await count(), 3, "Escape drops nothing");
	assert.equal(await page.$(".rail-ghost"), null);

	// A shape dragged from the Shapes menu drops one there; only a click arms drawing.
	await page.click("#shapesMenu > summary");
	await dragFrom("#addCircle", label.x + label.width * 0.75, label.y + label.height / 2);
	const circle = (await appState(page)).doc.elements.at(-1);
	assert.equal(await count(), 4);
	assert.equal(circle.shape, "ellipse");
	assert.ok(circle.x + circle.w / 2 > widthMm / 2 + 1, "dropped right of centre");
	assert.equal(await page.$eval("#overlay", (o) => o.classList.contains("drawing")), false);
	assert.equal(await page.$eval("#shapesMenu", (d) => d.open), false);
	assert.deepEqual(page.errors, []);
});

test("add an element, drag, resize, undo as one step", async () => {
	const page = await env.open();
	assert.equal((await appState(page)).doc.elements.length, 1, "a new label has one text");

	await page.click("#addQr");
	let s = await appState(page);
	assert.equal(s.doc.elements.length, 2);
	const before = s.doc.elements[1];

	const listItem = await page.$("#layers li");
	await dragBy(page, ".box.selected", 120, 0);
	const moved = (await appState(page)).doc.elements[1];
	assert.ok(
		await listItem.evaluate((li) => li.isConnected),
		"moving an element doesn't rebuild the Elements list",
	);
	assert.ok(moved.x > before.x + 3, `moved ${before.x} → ${moved.x}`);

	await dragBy(page, '.box.selected .handle[data-dir="se"]', -30, -30);
	const resized = (await appState(page)).doc.elements[1];
	assert.ok(resized.w < moved.w, `resized ${moved.w} → ${resized.w}`);

	await page.evaluate(() => window.labelApp.undo());
	assert.equal((await appState(page)).doc.elements[1].w, moved.w, "one undo step per drag");
	assert.deepEqual(page.errors, []);
});

test("save → load restores exactly; bad files leave the label alone; autosave survives reload", async () => {
	const page = await env.open();
	await page.click("#addText");
	await typeInto(page, '#textProps [data-prop="text"]', "a long line that must wrap inside");
	const saved = await serialized(page);

	await fromFileMenu(page, "#btnNew");
	await page.click('#templateList [data-id="blank"]');
	assert.notEqual(await serialized(page), saved);
	await page.evaluate((t) => window.labelApp.loadText(t), saved);
	assert.equal(await serialized(page), saved);
	assert.equal(await page.$eval("#designPanel", (e) => e.hidden), false);

	await page.evaluate(() =>
		window.labelApp.loadText('{"format":"labelmaker-label","version":99}', "future.label"),
	);
	assert.match(await page.$eval("#toast", (e) => e.textContent), /newer version/);
	assert.equal(await serialized(page), saved);

	await page.reload({ waitUntil: "load" });
	await loaded(page);
	assert.equal(await serialized(page), saved);
});

test("emoji in text: the picker inserts at the cursor, and emoji print as crisp outlines", async () => {
	const page = await env.open();
	await page.click("#addText");
	const id = (await appState(page)).selectedId;
	const text = () => appState(page).then((s) => s.doc.elements.find((e) => e.id === id).text);
	// The dialog's close event (which inserts the emoji) fires a task after the click.
	const pick = async (emoji) => {
		await page.click(`#emojiGrid button[value="${emoji}"]`);
		await page.waitForFunction(() => !document.querySelector("#emojiDialog").open);
		await page.evaluate(() => new Promise((r) => setTimeout(r)));
	};

	// From the settings' text field: the cursor sits between "Te" and "xt".
	await page.keyboard.press("Escape"); // a new text starts out being typed on the label
	await openSettings(page);
	await page.$eval("#designText", (t) => {
		t.focus();
		t.setSelectionRange(2, 2);
	});
	await page.click("#quickbar .insert-emoji");
	// The picker's emoji carry U+FE0F (it inserts them as listed); the text doesn't keep it.
	await pick("❄\uFE0F");
	assert.equal(await text(), "Te❄xt");
	assert.equal(
		await page.evaluate(() => document.activeElement.id),
		"designText",
		"back in the field",
	);
	assert.equal(
		await page.$eval("#designText", (t) => t.selectionStart),
		3,
		"cursor after the emoji",
	);

	// Searching by name; Enter takes the first match.
	await page.$eval("#designText", (t) => {
		t.focus();
		t.setSelectionRange(0, 0);
	});
	await page.click("#quickbar .insert-emoji");
	await page.type("#emojiSearch", "jar");
	assert.equal(await page.$$eval("#emojiGrid button", (b) => b.length), 1);
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => !document.querySelector("#emojiDialog").open);
	await page.evaluate(() => new Promise((r) => setTimeout(r)));
	assert.equal(await text(), "🫙Te❄xt");
	await page.$eval("#designText", (t) => t.select());
	await page.keyboard.press("Delete");
	await page.keyboard.type("Te❄xt");
	await page.keyboard.press("Escape");

	// From the bar while typing on the label: it reopens with the cursor after the emoji.
	const box = await (await page.$(".box.selected")).boundingBox();
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { count: 2 });
	await page.waitForSelector(".inline-edit");
	await page.keyboard.press("End");
	await page.click("#quickbar .insert-emoji");
	await pick("⭐");
	assert.equal(await text(), "Te❄xt⭐");
	assert.ok(await page.$(".inline-edit"), "inline editor reopened");

	// A light colour emoji would threshold to nothing; the outline font draws it.
	await page.evaluate(async () => {
		const { createDocument } = await import("/src/model.js");
		const { serialize } = await import("/src/fileformat.js");
		const doc = createDocument();
		doc.elements[0].text = "❄";
		await window.labelApp.loadText(serialize(doc, { selectedIds: [] }));
	});
	assert.equal((await appState(page)).doc.elements[0].text, "❄", "the file loaded");
	const { black } = await labelPixels(page);
	assert.ok(black > 300, `snowflake has ${black} black dots`);
	assert.deepEqual(page.errors, []);
});

test("icons: found by name in the picker, and drawn from the icon font, even in an opened file", async () => {
	const page = await env.open();
	// A file with an icon in it draws it on a fresh page, before the picker has ever been opened.
	const carrot = String.fromCodePoint(0xf010f);
	await page.evaluate(async (char) => {
		const { createDocument } = await import("/src/model.js");
		const { serialize } = await import("/src/fileformat.js");
		const doc = createDocument();
		doc.elements[0].text = char;
		await window.labelApp.loadText(serialize(doc, { selectedIds: [] }));
	}, carrot);
	const { black } = await labelPixels(page);
	assert.ok(black > 300, `the icon has ${black} black dots`);

	await page.click(".box");
	const id = (await appState(page)).selectedId;
	await page.click("#quickbar .insert-emoji");
	await page.waitForSelector("#iconHint:not([hidden])");
	assert.match(await page.$eval("#iconHint", (p) => p.textContent), /one of [\d,]+ icons/);
	await page.type("#emojiSearch", "carrot");
	await page.waitForSelector(`#iconGrid button[value="${carrot}"]`);
	assert.equal(
		await page.$eval("#iconGrid button", (b) => b.title),
		"carrot",
		"the plainest name first",
	);
	// Words besides the name find it too: MDI files the carrot under food.
	await page.$eval("#emojiSearch", (s) => (s.value = ""));
	await page.type("#emojiSearch", "food carrot");
	await page.waitForSelector(`#iconGrid button[value="${carrot}"]`);
	await page.click(`#iconGrid button[value="${carrot}"]`);
	await page.waitForFunction(() => !document.querySelector("#emojiDialog").open);
	await page.evaluate(() => new Promise((r) => setTimeout(r)));
	const text = (await appState(page)).doc.elements.find((e) => e.id === id).text;
	assert.equal(text, carrot + carrot);
	assert.deepEqual(page.errors, []);
});

test("test hooks exist only under automation or with ?debug", async () => {
	const page = await env.open();
	// What a regular visit looks like: no automation flag.
	await page.evaluateOnNewDocument(() =>
		Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }),
	);
	await page.reload({ waitUntil: "load" });
	assert.equal(await page.evaluate(() => "labelApp" in window), false);
	await page.goto(page.url() + "?debug", { waitUntil: "load" });
	assert.equal(await page.evaluate(() => "labelApp" in window), true);
});

test("narrow viewport has no horizontal scroll", async () => {
	const page = await env.open({ width: 400, height: 900 });
	await redraw(page);
	assert.equal(
		await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
		false,
	);
	assert.deepEqual(page.errors, []);
});

test("smart guides: dragging near the centre snaps exactly and shows a guide; Alt disables it", async () => {
	const page = await env.open();
	await page.click("#addQr");
	// Park it at the left so the drag has somewhere to go.
	await typeInto(page, '#geomProps [data-prop="x"]', "3.1");
	await typeInto(page, '#geomProps [data-prop="y"]', "2");
	await typeInto(page, '#geomProps [data-prop="w"]', "8");
	await typeInto(page, '#geomProps [data-prop="h"]', "8");

	const label = await page.$("#overlay");
	const lb = await label.boundingBox();
	const pxPerMm = lb.width / 40;
	const box = await (await page.$(".box.selected")).boundingBox();
	const startX = box.x + box.width / 2;
	const startY = box.y + box.height / 2;
	// Centre is at 7.1 mm; label centre is 20 mm. Aim a few pixels short (guides grab within 6).
	const aim = (20 - 7.1) * pxPerMm - 3;

	await page.mouse.move(startX, startY);
	await page.mouse.down();
	await page.mouse.move(startX + aim, startY, { steps: 8 });
	assert.ok(await page.$(".snapline.x"), "vertical guide visible mid-drag");
	await page.mouse.up();
	assert.equal(await page.$(".snapline"), null, "guides cleared after drag");
	let e = (await appState(page)).doc.elements[1];
	assert.equal(e.x + e.w / 2, 20, `centre snapped (x=${e.x})`);

	// Same move with Alt held lands off-centre.
	await page.evaluate(() => window.labelApp.undo());
	await page.keyboard.down("Alt");
	await page.mouse.move(startX, startY);
	await page.mouse.down();
	await page.mouse.move(startX + aim, startY, { steps: 8 });
	await page.mouse.up();
	await page.keyboard.up("Alt");
	e = (await appState(page)).doc.elements[1];
	assert.notEqual(e.x + e.w / 2, 20);
	assert.deepEqual(page.errors, []);
});

test("inline editing: double-click to type on the label, Escape to finish, one undo step", async () => {
	const page = await env.open();
	// Simple mode: double-click anywhere on the label edits its text.
	const overlay = await (await page.$("#overlay")).boundingBox();
	await page.mouse.click(overlay.x + overlay.width / 2, overlay.y + overlay.height / 2, {
		count: 2,
	});
	await page.waitForSelector(".inline-edit");
	await page.keyboard.type("Pantry");
	assert.equal((await appState(page)).doc.elements[0].text, "Pantry");

	// An emoji typed with its presentation selector (U+FE0F) is kept without it, caret and all:
	// with it, the editor drew the emoji wider than the label does and its caret drifted.
	await page.keyboard.type("❤\uFE0F!");
	const field = await page.$eval(".inline-edit", (t) => ({
		value: t.value,
		caret: t.selectionStart,
	}));
	assert.deepEqual(field, { value: "Pantry❤!", caret: 8 });
	assert.equal((await appState(page)).doc.elements[0].text, "Pantry❤!");
	// The caret is drawn where the label's own text ends, not where a textarea would put it
	// (give or take the last glyph's side bearing).
	await redraw(page);
	const ends = await page.evaluate(() => {
		const canvas = document.querySelector("#labelCanvas");
		const { width, height } = canvas;
		const data = canvas.getContext("2d").getImageData(0, 0, width, height).data;
		let right = 0;
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++)
				if (data[(y * width + x) * 4] < 128) right = Math.max(right, x);
		const rect = canvas.getBoundingClientRect();
		const caret = document.querySelector(".inline-caret").getBoundingClientRect();
		const dot = rect.width / width;
		return {
			ink: rect.left + (right + 1) * dot,
			caret: caret.left + caret.width / 2,
			line: caret.height,
		};
	});
	assert.ok(
		Math.abs(ends.ink - ends.caret) < ends.line / 4,
		`caret at ${ends.caret}px, text ends at ${ends.ink}px`,
	);
	// Only the canvas shows text: a visible editor on top of it showed up as ghost text.
	assert.equal(
		await page.$eval(".inline-edit", (t) => getComputedStyle(t).color),
		"rgba(0, 0, 0, 0)",
	);
	assert.equal(
		await page.$eval(".inline-edit", (t) => getComputedStyle(t).backgroundColor),
		"rgba(0, 0, 0, 0)",
	);
	assert.equal(
		await page.$eval('#textProps [data-prop="text"]', (t) => t.value),
		"Pantry❤!",
		"settings stay in sync",
	);
	await page.keyboard.press("Escape");
	assert.equal(await page.$(".inline-edit"), null);

	// Design mode: on a text box, with multi-line input.
	await page.click("#addText");
	// A new text box starts out being typed on, with its placeholder selected.
	assert.ok(await page.$(".inline-edit"));
	await page.keyboard.press("Escape");
	const box = await (await page.$(".box.selected")).boundingBox();
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { count: 2 });
	await page.waitForSelector(".inline-edit");
	await page.keyboard.type("Top");
	await page.keyboard.press("Enter");
	await page.keyboard.type("Shelf");
	const id = (await appState(page)).selectedId;
	const text = () => appState(page).then((s) => s.doc.elements.find((e) => e.id === id).text);
	assert.equal(await text(), "Top\nShelf");
	// Typing must not have moved or deleted anything (Backspace/arrows belong to the textarea).
	await page.keyboard.press("Backspace");
	assert.equal(await text(), "Top\nShel");
	await page.mouse.click(5, 5); // click away to finish
	assert.equal(await page.$(".inline-edit"), null);
	await page.evaluate(() => window.labelApp.undo());
	assert.equal(await text(), "Text", "the whole inline edit undoes as one step");
	assert.deepEqual(page.errors, []);
});

test("inline editing follows the label's lines: wrapping, rotation, stacking", async () => {
	const page = await env.open();
	const load = (patch) =>
		page.evaluate(async (patch) => {
			const { createDocument } = await import("/src/model.js");
			const { serialize } = await import("/src/fileformat.js");
			const doc = createDocument();
			Object.assign(doc.elements[0], { fit: false, fontSizePt: 10 }, patch);
			await window.labelApp.loadText(serialize(doc, { selectedIds: [] }));
		}, patch);
	const edit = async () => {
		const id = (await appState(page)).doc.elements[0].id;
		const box = await (await page.$(`.box[data-id="${id}"]`)).boundingBox();
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { count: 2 });
		await page.waitForSelector(".inline-edit");
	};
	const press = async (...keys) => {
		for (const k of keys) await page.keyboard.press(k);
	};
	const text = () => appState(page).then((s) => s.doc.elements[0].text);

	// Wrapped text: Down goes to the line the label wrapped onto, which the text doesn't have.
	await load({ text: "one two three four five six seven eight", w: 20, x: 2 });
	await edit();
	await press("ArrowLeft", "Home", "ArrowDown", "Home");
	await page.keyboard.type("|");
	const wrapped = await text();
	assert.notEqual(wrapped.indexOf("|"), 0, "moved off the first line");
	assert.equal(wrapped[wrapped.indexOf("|") - 1], " ", "to the start of a wrapped line");
	await press("Escape");

	// Rotated: Up goes to the line above in the text's own direction.
	await load({ text: "Top\nShelf", rotation: 90, w: 10, h: 12, x: 2, y: 0 });
	await edit();
	await press("ArrowRight", "ArrowUp");
	await page.keyboard.type("X");
	assert.equal(await text(), "TopX\nShelf");
	await press("Escape");

	// Mixed sizes: End and typing work on the larger first line.
	await load({ text: "Title\nsmall", firstLineScale: 2 });
	await edit();
	await press("ArrowLeft", "End");
	await page.keyboard.type("!");
	assert.equal(await text(), "Title!\nsmall");
	await press("Escape");

	// Stacked: each letter is a line, so Down steps to the next letter.
	await load({ text: "ABC", stacked: true, w: 6, h: 12, x: 2, y: 0 });
	await edit();
	await press("ArrowLeft", "ArrowDown");
	await page.keyboard.type("-");
	assert.equal(await text(), "A-BC");
	await press("Escape");
	assert.deepEqual(page.errors, []);
});

test("shapes, rotation and white-on-black text print exactly as previewed", async () => {
	const page = await env.open();
	await page.click("#shapesMenu > summary");
	await page.click("#addShape");
	await page.click("#overlay");
	let s = await appState(page);
	assert.equal(s.doc.elements.at(-1).type, "shape");
	await page.click('#quickbar [data-radio="shape"] [data-value="ellipse"]');
	assert.equal(
		await page.$eval('#shapeProps [data-show-for="rect"]', (n) => n.hidden),
		true,
		"corner radius hidden for circles",
	);

	// Rotate a text box with the R key: box swaps width/height around its centre.
	await openElements(page);
	await page.click("#layers li:last-child"); // the original text box (bottom of the stack)
	const before = (await appState(page)).doc.elements[0];
	await page.keyboard.press("r");
	const after = (await appState(page)).doc.elements[0];
	assert.equal(after.rotation, 90);
	assert.equal(after.w, Math.min(before.h, 40));
	await openSettings(page);
	await page.click('#textProps [data-prop="invert"]');
	assert.equal((await appState(page)).doc.elements[0].invert, true);

	await redraw(page);
	await printVirtual(page);
	assert.equal(await previewMatchesPrint(page), true);
	assert.deepEqual(page.errors, []);
});

test("Line draws a line by dragging; the round handle and the angle box turn things any amount", async () => {
	const page = await env.open();
	const last = async () => (await appState(page)).doc.elements.at(-1);
	const count = async () => (await appState(page)).doc.elements.length;
	const label = await page.$eval("#overlay", (o) => o.getBoundingClientRect().toJSON());
	const at = (fx, fy) => [label.x + label.width * fx, label.y + label.height * fy];

	// Down the label, a little off upright: it catches on upright.
	await page.click("#shapesMenu > summary");
	await page.click("#drawLine");
	assert.equal(await page.$eval("#shapesMenu", (d) => d.open), false, "picking it closes it");
	const before = await count();
	await page.mouse.move(...at(0.3, 0.15));
	await page.mouse.down();
	await page.mouse.move(...at(0.302, 0.85), { steps: 8 });
	assert.match(await page.$eval(".angle-badge", (b) => b.textContent), /mm · 90°$/);
	await page.mouse.up();
	let e = await last();
	assert.equal(await count(), before + 1);
	assert.deepEqual([e.shape, e.rotation, e.w], ["line", 90, 2], "a line turned on its side");
	assert.ok(Math.abs(e.h - 0.7 * 12) < 0.6, `as long as the drag (${e.h} mm)`);
	assert.equal((await appState(page)).selectedIds[0], e.id);
	assert.equal(await page.$eval("#overlay", (o) => o.classList.contains("drawing")), false);

	// Its ends are its handles. The top one stays put while the bottom one swings out, in
	// steps of 22.5° with Shift.
	const ends = (l) => {
		const half = (Math.round(l.rotation / 90) % 2 ? l.h : l.w) / 2;
		const t = (l.rotation * Math.PI) / 180;
		const [cx, cy] = [l.x + l.w / 2, l.y + l.h / 2];
		return [cx - half * Math.cos(t), cy - half * Math.sin(t)].map((v) => Math.round(v * 100));
	};
	assert.equal(await page.$$eval(".box.selected .handle", (h) => h.length), 2);
	const top = ends(e);
	const tip = await (await page.$('.box.selected [data-dir="end-b"]')).boundingBox();
	await page.keyboard.down("Shift");
	await page.mouse.move(tip.x + tip.width / 2, tip.y + tip.height / 2);
	await page.mouse.down();
	await page.mouse.move(tip.x + 150, tip.y, { steps: 6 });
	await page.mouse.up();
	await page.keyboard.up("Shift");
	e = await last();
	assert.equal(e.rotation % 22.5, 0, `${e.rotation}°`);
	assert.ok(e.rotation > 0 && e.rotation < 90, `swung out: ${e.rotation}°`);
	assert.deepEqual(ends(e), top);

	// Esc puts the tool down; a drag then selects as usual.
	await page.click("#shapesMenu > summary");
	await page.click("#drawLine");
	await page.keyboard.press("Escape");
	assert.equal(await page.$eval("#overlay", (o) => o.classList.contains("drawing")), false);
	assert.equal(await count(), before + 1);

	// A click rather than a drag puts a line across there.
	await page.click("#shapesMenu > summary");
	await page.click("#drawLine");
	await page.mouse.click(...at(0.5, 0.5));
	e = await last();
	assert.equal(await count(), before + 2);
	assert.deepEqual([e.shape, e.rotation], ["line", 0]);

	// Anything else turns by the round handle off its top: round the box's centre from it, a
	// twelfth of a turn clockwise.
	await page.click("#shapesMenu > summary");
	await page.click("#addCircle");
	await page.click("#overlay");
	const centre = await page.$eval(".box.selected", (b) => {
		const r = b.getBoundingClientRect();
		return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
	});
	const grip = await (await page.$(".box.selected .turn")).boundingBox();
	const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
	const reach = centre.y - from.y;
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	const to = {
		x: centre.x + reach * Math.sin(Math.PI / 6),
		y: centre.y - reach * Math.cos(Math.PI / 6),
	};
	await page.mouse.move(to.x, to.y, { steps: 8 });
	assert.equal(
		await page.$eval(".angle-badge", (b) => b.textContent),
		`${(await last()).rotation}°`,
	);
	await page.mouse.up();
	e = await last();
	assert.ok(Math.abs(e.rotation - 30) <= 1, `turned to ${e.rotation}°`);
	assert.equal(await page.$eval(".angle-badge", (b) => b.hidden), true);
	assert.equal(await page.$eval(".box.selected", (b) => b.style.rotate), `${e.rotation}deg`);

	// Typed: past the diagonal the box lies the other way, slanted back.
	await openSettings(page);
	await typeInto(page, "#rotationInput", "120");
	e = await last();
	assert.equal(e.rotation, 120);
	assert.equal(await page.$eval(".box.selected", (b) => b.style.rotate), "30deg");
	assert.equal(await page.$eval(".box.selected .turn", (h) => h.dataset.q), "1");

	await redraw(page);
	await printVirtual(page);
	assert.equal(await previewMatchesPrint(page), true);
	assert.deepEqual(page.errors, []);
});

test("Box and Circle are drawn by dragging; Shift makes them square, and keeps a box's shape", async () => {
	const page = await env.open();
	const last = async () => (await appState(page)).doc.elements.at(-1);
	const label = await page.$eval("#overlay", (o) => o.getBoundingClientRect().toJSON());
	const at = (fx, fy) => [label.x + label.width * fx, label.y + label.height * fy];
	const drag = async (from, to, shift = false) => {
		if (shift) await page.keyboard.down("Shift");
		await page.mouse.move(...from);
		await page.mouse.down();
		await page.mouse.move(...to, { steps: 6 });
		await page.mouse.up();
		if (shift) await page.keyboard.up("Shift");
	};

	await page.click("#shapesMenu > summary");
	await page.click("#addCircle");
	await drag(at(0.2, 0.15), at(0.3, 0.9), true);
	let e = await last();
	assert.equal(e.shape, "ellipse");
	assert.equal(e.w, e.h, "round, not oval");
	assert.ok(e.w > 5);

	await page.click("#shapesMenu > summary");
	await page.click("#addShape");
	await drag(at(0.5, 0.2), at(0.9, 0.6));
	e = await last();
	assert.equal(e.shape, "rect");
	assert.equal((await appState(page)).selectedIds[0], e.id);
	const ratio = e.w / e.h;
	assert.ok(ratio > 2, `as dragged: ${e.w} × ${e.h}`);

	// Shift on a corner keeps its shape however the pointer goes.
	const corner = await (await page.$('.box.selected .handle[data-dir="nw"]')).boundingBox();
	const grip = [corner.x + corner.width / 2, corner.y + corner.height / 2];
	await drag(grip, [grip[0] - 60, grip[1] + 4], true);
	const bigger = await last();
	assert.ok(bigger.w > e.w + 1, `wider: ${e.w} → ${bigger.w}`);
	assert.ok(Math.abs(bigger.w / bigger.h - ratio) < 0.01, `${bigger.w} × ${bigger.h}`);
	assert.ok(Math.abs(bigger.x + bigger.w - (e.x + e.w)) < 0.01, "the far corner stays put");
	assert.ok(Math.abs(bigger.y + bigger.h - (e.y + e.h)) < 0.01);

	// A box is a polygon of 4 sides; any other number, and it prints as previewed.
	await openSettings(page);
	await typeInto(page, '#shapeProps [data-prop="sides"]', "6");
	assert.equal((await last()).sides, 6);
	await typeInto(page, '#shapeProps [data-prop="sides"]', "40");
	assert.equal((await last()).sides, 24);
	await typeInto(page, '#shapeProps [data-prop="sides"]', "3");
	await redraw(page);
	await printVirtual(page);
	assert.equal(await previewMatchesPrint(page), true);
	assert.deepEqual(page.errors, []);
});

test("stars, shading, dashes and arrowheads print as previewed; a line's end catches on a box", async () => {
	const page = await env.open();
	const last = async () => (await appState(page)).doc.elements.at(-1);
	const label = await page.$eval("#overlay", (o) => o.getBoundingClientRect().toJSON());
	const { widthMm } = (await appState(page)).doc.label;
	const pxPerMm = label.width / widthMm;
	const at = (fx, fy) => [label.x + label.width * fx, label.y + label.height * fy];
	const drag = async (from, to) => {
		await page.mouse.move(...from);
		await page.mouse.down();
		await page.mouse.move(...to, { steps: 6 });
		await page.mouse.up();
	};
	const tool = async (id) => {
		await page.click("#shapesMenu > summary");
		await page.click(id);
	};

	await tool("#addStar");
	await drag(at(0.02, 0.1), at(0.2, 0.9));
	let e = await last();
	assert.deepEqual([e.shape, e.sides, e.valley], ["star", 5, 50]);
	await openSettings(page);
	assert.equal(await visible(page, '#shapeProps [data-show-for="rect"]'), false);
	await typeInto(page, '#shapeProps [aria-label="Number of points"]', "8");
	await typeInto(page, '#shapeProps [data-prop="valley"]', "30");
	await page.select('#quickbar [data-prop="fill"]', "stripes");
	e = await last();
	assert.deepEqual([e.sides, e.valley, e.fill], [8, 30, "stripes"]);

	await tool("#addShape");
	await drag(at(0.6, 0.2), at(0.9, 0.8));
	const box = await last();
	await page.select('#quickbar [data-prop="dash"]', "dashed");
	await page.select('#quickbar [data-prop="fill"]', "dots");
	assert.deepEqual([(await last()).dash, (await last()).fill], ["dashed", "dots"]);

	// Drawn to near the box's left side, the line ends on its middle, marked while dragging.
	await tool("#drawLine");
	const middle = [label.x + box.x * pxPerMm, label.y + (box.y + box.h / 2) * pxPerMm];
	await page.mouse.move(...at(0.3, 0.5));
	await page.mouse.down();
	await page.mouse.move(middle[0] + 3, middle[1] + 2, { steps: 6 });
	assert.equal(await visible(page, ".catch-point"), true);
	await page.mouse.up();
	assert.equal(await visible(page, ".catch-point"), false);
	e = await last();
	const t = (e.rotation * Math.PI) / 180;
	const end = {
		x: e.x + e.w / 2 + (e.w / 2) * Math.cos(t),
		y: e.y + e.h / 2 + (e.w / 2) * Math.sin(t),
	};
	assert.ok(
		Math.abs(end.x - box.x) < 0.01 && Math.abs(end.y - (box.y + box.h / 2)) < 0.01,
		JSON.stringify(end),
	);

	// Arrowheads: the line's box grows across it to hold them, and back.
	await page.select('#quickbar [data-prop="arrows"]', "both");
	await typeInto(page, '#quickbar [data-prop="strokeMm"]', "1");
	assert.equal((await last()).h, 3);
	await page.select('#quickbar [data-prop="dash"]', "dotted");
	await redraw(page);
	await printVirtual(page);
	assert.equal(await previewMatchesPrint(page), true);
	await page.select('#quickbar [data-prop="arrows"]', "none");
	assert.equal((await last()).h, 2);
	assert.deepEqual(page.errors, []);
});

test("cached element drawings match a from-scratch render after moves and edits", async () => {
	const page = await env.open();
	await page.click("#addBarcode");
	await dragBy(page, ".box.selected", 30, 0);
	await typeInto(page, '#quickbar [data-qb="barcode"] [data-prop="data"]', "XYZ-9");
	await page.click("#addQr");
	await dragBy(page, ".box.selected", -40, 0);
	await page.keyboard.press("r");
	const same = await page.evaluate(async () => {
		await window.labelApp.drawCanvas();
		const { renderLabel, clearRenderCache } = await import("/src/render.js");
		const shown = document.querySelector("#labelCanvas");
		const a = shown.getContext("2d").getImageData(0, 0, shown.width, shown.height).data;
		clearRenderCache();
		const fresh = document.createElement("canvas");
		await renderLabel(window.labelApp.state.doc, fresh);
		const b = fresh.getContext("2d").getImageData(0, 0, fresh.width, fresh.height).data;
		return a.length === b.length && a.every((v, i) => v === b[i]);
	});
	assert.equal(same, true);
	assert.deepEqual(page.errors, []);
});

test("zoom: buttons, keys and Ctrl+wheel; dragging still moves by the right amount", async () => {
	const page = await env.open();
	const width = () => page.$eval("#labelCanvas", (c) => c.getBoundingClientRect().width);
	const fit = await width();
	await page.click("#zoomIn");
	assert.equal(await page.$eval("#zoomFit", (b) => b.textContent), "125%", "a quarter at a time");
	for (let i = 0; i < 3; i++) await page.click("#zoomIn");
	assert.equal(await page.$eval("#zoomFit", (b) => b.textContent), "200%");
	assert.ok((await width()) > fit * 1.8, "twice as big");
	// The whole label is reachable by scrolling, left edge included.
	const reach = await page.evaluate(() => {
		const s = document.querySelector("#stage");
		s.scrollLeft = 0;
		return (
			document.querySelector("#paper").getBoundingClientRect().left >=
			s.getBoundingClientRect().left
		);
	});
	assert.equal(reach, true);

	// At 200%, the same mouse movement is half as many millimetres.
	await page.click("#addQr");
	const x0 = (await appState(page)).doc.elements.at(-1).x;
	const px = await page.evaluate(() => {
		const o = document.querySelector("#overlay").getBoundingClientRect();
		return o.width / 40; // pixels per mm on a 40 mm label
	});
	await page.keyboard.down("Alt"); // no snapping
	await dragBy(page, ".box.selected", Math.round(px * 4), 0);
	await page.keyboard.up("Alt");
	const moved = (await appState(page)).doc.elements.at(-1).x - x0;
	assert.ok(Math.abs(moved - 4) < 0.3, `moved ${moved} mm`);

	await page.focus("#overlay");
	await page.keyboard.press("0");
	assert.equal(await page.$eval("#zoomFit", (b) => b.textContent), "Fit");
	const stage = await (await page.$("#stage")).boundingBox();
	await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
	await page.keyboard.down("Control");
	await page.mouse.wheel({ deltaY: -100 });
	await page.keyboard.up("Control");
	await page.waitForFunction(() => document.querySelector("#zoomFit").textContent === "125%");
	assert.deepEqual(page.errors, []);
});

test("letter spacing, underline, outline, stacked and image fit each change the print", async () => {
	const page = await env.open();
	const pixels = async () => {
		const p = await labelPixels(page);
		return { ...p, width: p.inkWidth };
	};
	await typeInto(page, "#designText", "Ab");
	await openSettings(page);
	await page.click('#textProps [data-radio="fit"] [data-value="false"]'); // spacing shows as width
	await typeInto(page, '#quickbar [data-prop="fontSizePt"]', "24");
	const plain = await pixels();
	await typeInto(page, '#textProps [data-prop="letterSpacingPt"]', "6");
	assert.ok((await pixels()).width > plain.width + 10, "letter spacing widens the text");
	await typeInto(page, '#textProps [data-prop="letterSpacingPt"]', "0");
	await page.click('#quickbar [data-style="underline"]');
	assert.ok((await pixels()).black > plain.black, "underline adds ink");
	await page.click('#quickbar [data-style="underline"]');
	await page.click('#textProps [data-prop="outline"]');
	assert.equal(
		await page.$eval('#textProps [data-prop="outline"]', (b) => b.getAttribute("aria-pressed")),
		"true",
		"the toggle shows it's on, though it has the focus",
	);
	const outlined = await pixels();
	assert.notEqual(outlined.hash, plain.hash, "outline draws differently");
	assert.ok(Math.abs(outlined.width - plain.width) <= 4, "and at the same size");
	await page.click('#textProps [data-prop="outline"]');
	await page.click('#textProps [data-prop="stacked"]');
	assert.ok((await pixels()).width < plain.width, "stacked is narrower");

	// The caption font only shows when there's a caption.
	await page.click("#addBarcode");
	assert.equal(await page.$eval('#barcodeProps [data-show-if="showText"]', (f) => f.hidden), false);
	await openSettings(page);
	await page.click('#barcodeProps [data-radio="showText"] [data-value="false"]');
	assert.equal(await page.$eval('#barcodeProps [data-show-if="showText"]', (f) => f.hidden), true);
	assert.deepEqual(page.errors, []);
});

test("a larger first line prints larger, and edits on the label", async () => {
	const page = await env.open();
	await typeInto(page, "#designText", "Title\nsmall print");
	const height = async () => (await labelPixels(page)).firstBandHeight;
	const same = await height();
	await openSettings(page);
	await page.click('#textProps [data-radio="firstLineScale"] [data-value="2"]');
	const larger = await height();
	assert.ok(larger > same * 1.2, `first line ${same} → ${larger} dots tall`);
	await page.keyboard.press("Escape"); // the settings sit over the label
	const box = await (await page.$(".box.selected")).boundingBox();
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { count: 2 });
	assert.ok(await page.$(".inline-edit"));
});

test("an unexpected error is reported once, instead of the app failing silently", async () => {
	const page = await env.open();
	// Errors thrown by code the test injects are muted to "Script error.", so raise one the way
	// the browser does for the app's own code.
	await page.evaluate(() => {
		dispatchEvent(new ErrorEvent("error", { error: new Error("boom"), message: "boom" }));
		setTimeout(() => Promise.reject(new Error("second boom")), 10);
	});
	await page.waitForFunction(() =>
		document.querySelector("#toast").textContent.includes("Something went wrong: boom."),
	);
	await new Promise((r) => setTimeout(r, 100));
	assert.match(await page.$eval("#toast", (t) => t.textContent), /: boom\. Your label is saved/);
	assert.equal(await page.$eval("#toast", (t) => t.getAttribute("role")), "alert");
	assert.deepEqual(
		page.errors.filter((e) => !/boom/.test(e)),
		[],
	);
});

test("the first print asks the browser to keep stored labels, once", async () => {
	const page = await env.open({
		beforeLoad: (p) =>
			p.evaluateOnNewDocument(() => {
				window.persistCalls = 0;
				StorageManager.prototype.persisted = async () => false;
				StorageManager.prototype.persist = async () => (window.persistCalls++, true);
			}),
	});
	assert.equal(await page.evaluate(() => window.persistCalls), 0, "not on a first visit");
	await page.evaluate(() => window.labelApp.print());
	await page.evaluate(() => window.labelApp.historySaved());
	await page.evaluate(() => window.labelApp.print());
	await page.evaluate(() => window.labelApp.historySaved());
	assert.equal(await page.evaluate(() => window.persistCalls), 1);
	assert.deepEqual(page.errors, []);
});

test("the page refuses scripts that aren't its own", async () => {
	const page = await env.open();
	const ran = await page.evaluate(() => {
		const s = document.createElement("script");
		s.textContent = "window.injected = true";
		document.body.append(s);
		return window.injected === true;
	});
	assert.equal(ran, false);
	assert.ok(page.errors.every((e) => /Content Security Policy/.test(e)));
});

test("fit to label shows the fitted size in the size box; typing a size stops fitting", async () => {
	const page = await env.open();
	const size = '#quickbar [data-prop="fontSizePt"]';
	await typeInto(page, "#designText", "Hi");
	await openSettings(page);
	await page.click('#textProps [data-radio="fit"] [data-value="true"]');
	await redraw(page);
	const stored = (await appState(page)).doc.elements[0].fontSizePt;
	const shown = Number(await page.$eval(size, (i) => i.value));
	assert.ok(shown > stored, `shows the fitted ${shown} pt, not the stored ${stored} pt`);
	assert.equal(await page.$eval(size, (i) => i.disabled), false);
	assert.equal(await page.$(".fit-hint"), null, "no separate 'Fitted size' line");

	await typeInto(page, size, "10");
	const text = (await appState(page)).doc.elements[0];
	assert.deepEqual([text.fit, text.fontSizePt], [false, 10]);
	const fixed = '#textProps [data-radio="fit"] [data-value="false"]';
	assert.equal(await page.$eval(fixed, (b) => b.getAttribute("aria-pressed")), "true");
	assert.deepEqual(page.errors, []);
});

test("the ruler toggles, spans the label, still fits the window, and is remembered", async () => {
	const page = await env.open();
	const rulers = () =>
		page.evaluate(() => {
			const label = document.querySelector("#labelCanvas").getBoundingClientRect();
			const top = document.querySelector("#rulerTop");
			const left = document.querySelector("#rulerLeft");
			const stage = document.querySelector("#stage");
			return {
				hidden: top.hidden && left.hidden,
				pressed: document.querySelector("#btnRuler").getAttribute("aria-pressed"),
				topMatches: Math.abs(top.getBoundingClientRect().width - label.width) < 1,
				leftMatches: Math.abs(left.getBoundingClientRect().height - label.height) < 1,
				overflows: stage.scrollWidth > stage.clientWidth,
			};
		});
	assert.deepEqual(await rulers(), {
		hidden: true,
		pressed: "false",
		topMatches: false,
		leftMatches: false,
		overflows: false,
	});
	await page.click("#btnRuler");
	await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));
	assert.deepEqual(await rulers(), {
		hidden: false,
		pressed: "true",
		topMatches: true,
		leftMatches: true,
		overflows: false,
	});

	await page.reload({ waitUntil: "load" });
	await loaded(page);
	assert.equal((await rulers()).pressed, "true", "remembered");
	await page.click("#btnRuler");
	assert.equal((await rulers()).hidden, true);
	assert.deepEqual(page.errors, []);
});

test("dithered emoji: offered only with an emoji in the text, and printed as previewed", async () => {
	const page = await env.open();
	const option = "#textProps [data-show-if-emoji]";
	await typeInto(page, "#designText", "Pantry");
	assert.equal(await page.$eval(option, (l) => l.hidden), true);
	await typeInto(page, "#designText", "Hot 🔥");
	assert.equal(await page.$eval(option, (l) => l.hidden), false);
	await openSettings(page);
	await page.click('#textProps [data-radio="ditherEmoji"] [data-value="true"]');
	assert.equal((await appState(page)).doc.elements[0].ditherEmoji, true);
	await printVirtual(page);
	assert.equal(await previewMatchesPrint(page), true);
	assert.deepEqual(page.errors, []);
});

test("New offers templates drawn on the loaded label; picking one opens it, first element selected", async () => {
	const page = await env.open();
	await fromFileMenu(page, "#btnNew");
	await page.waitForFunction(() => document.querySelector("#newDialog").open);
	assert.match(await page.$eval("#newLabelSize", (s) => s.textContent), /× 12 mm labels/);
	const names = await page.$$eval("#templateList strong", (n) => n.map((x) => x.textContent));
	assert.equal(names[0], "Blank");
	assert.ok(names.includes("Storage bin"), names.join());
	// Every thumbnail gets drawn, with something on it.
	await page.waitForFunction(() =>
		[...document.querySelectorAll("#templateList canvas")].every((c) => {
			if (!c.width) return false;
			const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
			return d.some((v, i) => i % 4 === 0 && v === 0);
		}),
	);

	await page.click('#templateList [data-id="bin"]');
	assert.equal(await page.$eval("#newDialog", (d) => d.open), false);
	const { selectedIds, doc } = await appState(page);
	assert.deepEqual(selectedIds, [doc.elements[0].id]);
	assert.deepEqual(
		doc.elements.map((e) => e.type),
		["qr", "text"],
	);
	await page.keyboard.down("Control");
	await page.keyboard.press("z");
	await page.keyboard.up("Control");
	assert.equal((await appState(page)).doc.elements[0].text, "Hello world", "undo brings it back");
	assert.deepEqual(page.errors, []);
});

test("the first-run tip goes once the label is typed on, or after a print, and stays gone", async () => {
	const typed = await env.open();
	assert.equal(await typed.$eval("#welcome", (w) => w.hidden), false);
	const o = await (await typed.$("#overlay")).boundingBox();
	await typed.mouse.click(o.x + o.width / 2, o.y + o.height / 2, { count: 2 });
	await typed.waitForSelector(".inline-edit");
	assert.equal(await typed.$eval("#welcome", (w) => w.hidden), true);

	const page = await env.open();
	assert.equal(await page.$eval("#welcome", (w) => w.hidden), false);
	// Ctrl+P prints here, rather than opening the browser's print dialog.
	await printVirtual(page, async () => {
		await page.keyboard.down("Control");
		await page.keyboard.press("p");
		await page.keyboard.up("Control");
	});
	assert.equal(await page.$eval("#welcome", (w) => w.hidden), true);
	await page.reload();
	await page.evaluate(() => window.labelApp.ready);
	assert.equal(await page.$eval("#welcome", (w) => w.hidden), true);
	assert.deepEqual(page.errors, []);
});

test("the Elements list restacks by dragging a row's grip, or Alt+arrows", async () => {
	const page = await env.open();
	await page.click("#addQr");
	await page.click("#addBarcode");
	const types = async () => (await appState(page)).doc.elements.map((e) => e.type);
	assert.deepEqual(await types(), ["text", "qr", "barcode"]);
	await openElements(page);

	// The list puts the front first; the text, at the bottom, is dragged to the top.
	const rows = await page.$$("#layers li");
	const grip = await (await rows[2].$(".grip")).boundingBox();
	const top = await rows[0].boundingBox();
	await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
	await page.mouse.down();
	await page.mouse.move(grip.x + grip.width / 2, top.y + 2, { steps: 6 });
	await page.mouse.up();
	assert.deepEqual(await types(), ["qr", "barcode", "text"]);
	assert.equal(await page.$eval("#layersMenu", (d) => d.open), true, "still open to drag again");
	await page.click("#btnUndo");
	assert.deepEqual(await types(), ["text", "qr", "barcode"], "one undo step");

	// From the keyboard: the barcode, at the front, goes back one.
	await openElements(page);
	await page.focus("#layers li:first-child");
	await page.keyboard.down("Alt");
	await page.keyboard.press("ArrowDown");
	await page.keyboard.up("Alt");
	assert.deepEqual(await types(), ["text", "barcode", "qr"]);
	assert.equal(await page.$eval("#btnForward", () => 1).catch(() => 0), 0, "no buttons for it");
	assert.deepEqual(page.errors, []);
});

test("the caret is at the label's scale when an auto-length label shrinks for typing", async () => {
	const page = await env.open();
	// Filled in, the date is longer than "{date}", so the label shortens as typing starts.
	await page.evaluate(() =>
		window.labelApp.loadText(
			JSON.stringify({
				format: "labelmaker-label",
				version: 1,
				label: { widthMm: 69, heightMm: 12, continuous: true, autoLength: true },
				elements: [
					{ id: "e1", type: "text", x: 1, y: 1.5, w: 67, h: 9, text: "Hello {date}", fit: true },
				],
			}),
		),
	);
	await loaded(page);
	const box = await (await page.$(".box")).boundingBox();
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { count: 2 });
	await page.waitForSelector(".inline-edit");
	const caret = () => page.$eval(".inline-caret", (c) => parseFloat(c.style.height));
	await page.waitForFunction(() => window.labelApp.state.doc.label.widthMm < 69);
	await redraw(page);
	await page.keyboard.press("End");
	const ink = await caretFromInk(page);
	assert.ok(Math.abs(ink.gap) < ink.height * 0.08, `caret ${ink.gap}px from the text's end`);
	const before = await caret();
	// Typing lays the editor out afresh: by then it must already have been right.
	await page.keyboard.press("End");
	await page.keyboard.type("x");
	await page.keyboard.press("Backspace");
	// As painted: Firefox can be read mid-layout, between the key and the next frame.
	await page.evaluate(
		() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
	);
	const after = await caret();
	assert.ok(Math.abs(after - before) < 0.5, `${before} at first, ${after} after`);
	assert.deepEqual(page.errors, []);
});

test("the caret keeps to the label when the font changes or the label zooms mid-edit", async () => {
	const page = await env.open();
	const box = await (await page.$(".box.selected")).boundingBox();
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { count: 2 });
	await page.waitForSelector(".inline-edit");
	await page.keyboard.press("End");
	const caret = () =>
		page.$eval(".inline-caret", (c) => [parseFloat(c.style.left), parseFloat(c.style.height)]);
	/** Where the caret is, and where it goes once typing lays the editor out afresh. */
	const settled = async () => {
		const before = await caret();
		await page.focus(".inline-edit");
		await page.keyboard.press("End");
		await page.keyboard.type("x");
		await page.keyboard.press("Backspace");
		return [before, await caret()];
	};
	const close = ([a, b]) => Math.abs(a[0] - b[0]) < 0.5 && Math.abs(a[1] - b[1]) < 0.5;
	const atInk = async (when) => {
		const ink = await caretFromInk(page);
		assert.ok(Math.abs(ink.gap) < ink.height * 0.08, `${when}: caret ${ink.gap}px from the ink`);
	};

	// A font that isn't loaded yet: the editor's first measure is in a stand-in.
	await page.select('#quickbar [data-prop="fontFamily"]', "Roboto Slab");
	await redraw(page);
	const font = await settled();
	assert.ok(close(font), `after a font change: ${font.join(" then ")}`);
	await atInk("after a font change");

	// Zoom changes the label's scale without a redraw. Ctrl+wheel zooms and leaves the typing be.
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.keyboard.down("Control");
	await page.mouse.wheel({ deltaY: -100 });
	await page.keyboard.up("Control");
	await page.waitForFunction(() => document.querySelector("#zoomFit").textContent === "125%");
	await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
	const zoom = await settled();
	assert.ok(close(zoom), `after zooming: ${zoom.join(" then ")}`);
	await atInk("after zooming");
	assert.deepEqual(page.errors, []);
});

test("a label renders at the printer's resolution: 300 dpi is the same label in more dots", async () => {
	const page = await env.open();
	const at = (dotsPerMm) =>
		page.evaluate(async (dotsPerMm) => {
			const render = "/src/render.js";
			const units = "/src/units.js";
			const { renderLabel } = await import(render);
			const { dotScale } = await import(units);
			const c = document.createElement("canvas");
			const { fittedSizes } = await renderLabel(window.labelApp.state.doc, c, {
				dots: dotScale(dotsPerMm),
			});
			const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
			let black = 0;
			for (let i = 0; i < d.length; i += 4) if (!d[i]) black++;
			return { width: c.width, height: c.height, black, fitted: [...fittedSizes.values()][0] };
		}, dotsPerMm);
	const low = await at(8);
	const high = await at(11.8);
	assert.deepEqual([low.width, low.height], [320, 96], "40 × 12 mm at 8 dots/mm");
	assert.deepEqual([high.width, high.height], [472, 142]);
	// The same text, at the same size in points, in about (11.8 / 8)² as many black dots.
	assert.ok(Math.abs(high.fitted - low.fitted) < 0.5, `${low.fitted} pt and ${high.fitted} pt`);
	const ratio = high.black / low.black;
	assert.ok(ratio > 1.9 && ratio < 2.5, `ink ratio ${ratio}`);
	assert.deepEqual(page.errors, []);
});

test("the font list shows each face, ends with a request for one, and has no stray entries", async () => {
	const page = await env.open();
	await page.evaluate(() => {
		window.opened = [];
		window.open = (...args) => (window.opened.push(args), null);
	});
	// The bar's list is synced for a shape too, which has no font to show.
	await page.click("#shapesMenu > summary");
	await page.click("#addShape");
	await page.click("#overlay");
	await openElements(page);
	await page.click("#layers li:last-child");
	assert.equal((await appState(page)).selectedIds[0], (await appState(page)).doc.elements[0].id);
	const options = () =>
		page.$$eval("#quickbar .font-select option", (all) =>
			// Quotes as the browser writes them: Chrome around "Noto Emoji", Firefox not.
			all.map((o) => [o.textContent, o.style.fontFamily.replaceAll('"', "")]),
		);
	const list = await options();
	assert.ok(!list.some(([name]) => name.includes("undefined")), JSON.stringify(list));
	assert.deepEqual(list[0], ["Inter", "Material Design Icons, Inter, sans-serif, Noto Emoji"]);
	assert.deepEqual(list.at(-1), ["Request a font…", ""]);

	await page.select("#quickbar .font-select", "request-font");
	assert.deepEqual(await page.evaluate(() => window.opened), [
		[
			"https://github.com/SeanCline/BleLabelMaker/issues/new?template=font-request.yml",
			"_blank",
			"noopener",
		],
	]);
	assert.equal(await page.$eval("#quickbar .font-select", (s) => s.value), "Inter", "unchanged");
	assert.equal((await appState(page)).doc.elements[0].fontFamily, "Inter");
	assert.deepEqual(page.errors, []);
});

test("the font menu is drawn by the page: each face in itself, by mouse or keys, in any browser", async () => {
	const page = await env.open();
	await openSettings(page);
	const font = () => appState(page).then((s) => s.doc.elements[0].fontFamily);
	const open = () =>
		page.$eval("#quickbar .font-dropdown + select + .dropdown-list", (l) =>
			l.matches(":popover-open"),
		);
	await page.click("#quickbar .font-dropdown");
	assert.equal(await open(), true);
	// Each name in its own face, which Firefox's own list doesn't show.
	const oswald = await page.$$eval(
		"#quickbar .dropdown-list:popover-open .dropdown-option",
		(all) => {
			const o = all.find((x) => x.textContent.startsWith("Oswald"));
			o.click();
			return o.style.fontFamily;
		},
	);
	assert.match(oswald, /Oswald/);
	assert.equal(await font(), "Oswald");
	assert.equal(await open(), false);
	assert.match(
		await page.$eval(
			"#quickbar .font-dropdown .dropdown-choice:not(.unseen)",
			(f) => f.style.fontFamily,
		),
		/Oswald/,
		"the button shows the face picked",
	);

	// Keys: a letter picks the next name starting with it, arrows and Enter pick from the list.
	await page.focus("#quickbar .font-dropdown");
	await page.keyboard.press("i");
	assert.equal(await font(), "Inter");
	await page.keyboard.press("ArrowDown");
	assert.equal(await open(), true);
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	assert.notEqual(await font(), "Inter");
	assert.equal(await open(), false);
	// Escape closes the list, not the settings under it.
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Escape");
	assert.equal(await open(), false);
	assert.equal(await page.$eval("#settings", (s) => s.hidden), false);
	// A space typed among letters is part of the name; on its own, it opens the list.
	await page.keyboard.type("roboto m");
	assert.equal(await font(), "Roboto Mono");
	assert.equal(await open(), false);
	await new Promise((r) => setTimeout(r, 700));
	await page.keyboard.press(" ");
	assert.equal(await open(), true);
	assert.deepEqual(page.errors, []);
});

test("the menus' lists are drawn by the page too, with their groups named", async () => {
	const page = await env.open();
	await page.click("#labelChip");
	await page.click(".label-panel .dropdown");
	const groups = await page.$$eval(".label-panel .dropdown-list:popover-open [role=group]", (all) =>
		all.map((g) => [g.getAttribute("aria-label"), g.querySelectorAll("[role=option]").length]),
	);
	assert.deepEqual(
		groups.map(([name]) => name),
		["Pre-cut labels", "Continuous tape"],
	);
	assert.ok(groups[0][1] > 1, "the pre-cut sizes, and Custom");
	await page.click(".label-panel .dropdown-list [role=group]:last-child [role=option]");
	assert.equal((await appState(page)).doc.label.continuous, true);
	assert.deepEqual(page.errors, []);
});

test("quarter turns in a row add up: two are a half turn, four give back the original", async () => {
	const page = await env.open();
	await page.click('.rail [data-add="barcode"]');
	const box = async () => {
		const { x, y, w, h, rotation } = (await appState(page)).doc.elements.at(-1);
		return { x, y, w, h, rotation };
	};
	const start = await box();
	assert.ok(start.w > 12, "wider than the label is tall, so a quarter turn has to cut it down");
	await page.focus("#overlay");
	await page.keyboard.press("r");
	assert.ok((await box()).h <= 12, "turned on its side, it still fits the label");
	await page.keyboard.press("r");
	assert.deepEqual(await box(), { ...start, rotation: 180 });
	await page.keyboard.press("r");
	await page.keyboard.press("r");
	assert.deepEqual(await box(), start);
	// Another change in between, and a turn starts from what's there now.
	await page.keyboard.press("r");
	await page.keyboard.press("ArrowLeft");
	const moved = await box();
	await page.keyboard.press("r");
	assert.equal((await box()).w, moved.h);
	assert.deepEqual(page.errors, []);
});

test("typing stops when the text being typed on goes away", async () => {
	const page = await env.open();
	const overlay = await (await page.$("#overlay")).boundingBox();
	await page.mouse.click(overlay.x + overlay.width / 2, overlay.y + overlay.height / 2, {
		count: 2,
	});
	await page.waitForSelector(".inline-edit");
	// The bar's Delete hides while typing; this is anything else that removes the element.
	await page.$eval('#quickbar [data-qb-action="delete"]', (b) => b.click());
	assert.equal((await appState(page)).doc.elements.length, 0);
	assert.equal(await page.$(".inline-edit"), null, "the editor went with its text");
	await page.keyboard.type("x");
	assert.deepEqual(page.errors, []);
});

test("typing stops when a label dropped on the page replaces the one being typed on", async () => {
	const page = await env.open();
	const overlay = await (await page.$("#overlay")).boundingBox();
	await page.mouse.click(overlay.x + overlay.width / 2, overlay.y + overlay.height / 2, {
		count: 2,
	});
	await page.waitForSelector(".inline-edit");
	// The same label with other words: its text has the id of the one being typed on.
	await page.evaluate(() => {
		const file = JSON.parse(window.labelApp.serialize());
		file.elements[0].text = "Opened";
		const dt = new DataTransfer();
		dt.items.add(new File([JSON.stringify(file)], "other.label"));
		document.body.dispatchEvent(
			new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }),
		);
	});
	await page.waitForFunction(() => window.labelApp.state.doc.elements[0].text === "Opened");
	assert.equal(await page.$(".inline-edit"), null);
	await page.keyboard.type("x");
	assert.equal((await appState(page)).doc.elements[0].text, "Opened", "the opened label as it was");
	assert.deepEqual(page.errors, []);
});

/** Makes localStorage too small for any autosave but IndexedDB's stand-in, on every load. */
const fillLocalStorage = (page) => {
	const full = () => {
		const real = Storage.prototype.setItem;
		Storage.prototype.setItem = function (key, value) {
			if (/autosave/.test(key) && value !== "indexeddb")
				throw new DOMException("full", "QuotaExceededError");
			return real.call(this, key, value);
		};
	};
	return Promise.all([page.evaluateOnNewDocument(full), page.evaluate(full)]);
};

test("a label too big for localStorage is kept in IndexedDB and back after a reload", async () => {
	const page = await env.open();
	await fillLocalStorage(page);
	const x = async () => (await appState(page)).doc.elements[0].x;
	const before = await x();
	await page.focus("#overlay");
	await page.keyboard.press("ArrowRight");
	// Not just the marker, which a save at startup may have set: the moved label itself.
	await page.waitForFunction(
		async (want) => {
			const key = Object.keys(localStorage).find((k) => /autosave/.test(k));
			if (localStorage.getItem(key) !== "indexeddb") return false;
			const name = (await indexedDB.databases()).find((d) => /values/.test(d.name))?.name;
			const db = await new Promise(
				(r) => (indexedDB.open(name).onsuccess = (e) => r(e.target.result)),
			);
			const text = await new Promise(
				(r) =>
					(db.transaction("values").objectStore("values").get(key).onsuccess = (e) =>
						r(e.target.result)),
			);
			db.close();
			return JSON.parse(text).elements[0].x > want;
		},
		{},
		before,
	);
	await page.reload({ waitUntil: "load" });
	await page.waitForFunction(() => window.labelApp?.state);
	assert.ok((await x()) > before, "the moved text is where it was moved to");
	assert.equal(await page.$eval("#toast", (t) => t.textContent), "", "nothing to warn about");
	assert.deepEqual(page.errors, []);
});

test("autosave says so, once, when there's nowhere to keep the label", async () => {
	const page = await env.open();
	await fillLocalStorage(page);
	await page.evaluate(() => {
		IDBObjectStore.prototype.put = () => {
			throw new DOMException("full", "QuotaExceededError");
		};
	});
	await page.focus("#overlay");
	await page.keyboard.press("ArrowRight");
	await page.waitForFunction(() =>
		/too big to keep in the browser/.test(document.querySelector("#toast").textContent),
	);
	await page.evaluate(() => (document.querySelector("#toast").textContent = ""));
	await page.keyboard.press("ArrowRight");
	await new Promise((r) => setTimeout(r, 600));
	assert.equal(await page.$eval("#toast", (t) => t.textContent), "", "said only once");
	assert.deepEqual(page.errors, []);
});
