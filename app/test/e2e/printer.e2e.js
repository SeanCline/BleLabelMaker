import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
	setup,
	typeInto,
	appState,
	clickInMenu,
	openBatchList,
	loaded,
	printVirtual,
	choose,
	chosen,
	dragBy,
} from "./harness.js";
import { installFakeBluetooth } from "./fake-bluetooth.js";

let env;
before(async () => (env = await setup()));
after(async () => env?.teardown());

const statusText = (page) => page.$eval("#printerStatus", (s) => s.textContent);
const printCount = (page) => page.$$eval("#tape .printed", (n) => n.length);

test("status line shows what the printer reports; density is sent and decoded", async () => {
	const page = await env.open();
	// Firmware arrives with the rest of the status.
	await page.waitForFunction(() => /Firmware/.test(document.querySelector("#printerStatus").title));
	assert.match(await page.$eval("#printerStatus", (s) => s.title), /Firmware 1\.0\.0/);
	assert.equal(await statusText(page), "", "a virtual printer with labels has nothing to report");
	assert.equal(await page.$eval("#virtualModelRow", (r) => r.hidden), false);
	assert.equal(await page.$eval("#setPrinterRow", (r) => r.hidden), true);
	assert.equal(await page.$eval("#serialRow", (r) => r.hidden), true, "no serial to show");

	assert.equal(await chosen(page, "#density"), "normal", "Normal is the default");
	assert.deepEqual(await page.$$eval("#density button", (b) => b.map((x) => x.dataset.value)), [
		"light",
		"normal",
		"dark",
	]);
	await choose(page, "#density", "dark");
	await printVirtual(page);
	assert.match(await page.$eval("#tape .printed .hint", (e) => e.textContent), /density dark/);

	// The setting persists.
	await page.reload({ waitUntil: "load" });
	await loaded(page);
	assert.equal(await chosen(page, "#density"), "dark");
	assert.deepEqual(page.errors, []);
});

test("out of paper: warned immediately, asked before printing, and nothing prints", async () => {
	const page = await env.open();
	await page.evaluate(() => window.labelApp.simulateVirtual({ paper: false }));
	await page.waitForFunction(() =>
		/out of labels/.test(document.querySelector("#printerStatus").textContent),
	);
	assert.match(await page.$eval("#toast", (t) => t.textContent), /out of labels/);
	assert.equal(await page.$eval("#toast", (t) => t.getAttribute("role")), "alert");
	assert.ok(await page.$("#printerStatus.problem"));

	// Declining the confirmation sends nothing.
	page.once("dialog", (d) => d.dismiss());
	await page.click("#btnPrint");
	await page.waitForFunction(() => !document.querySelector("#btnPrint").disabled);
	assert.equal(await printCount(page), 0);

	// Printing anyway reaches the printer, which (like a real D30) prints nothing and says why.
	page.once("dialog", (d) => d.accept());
	await page.click("#btnPrint");
	await page.waitForFunction(() =>
		/Print failed: .*out of labels/.test(document.querySelector("#toast").textContent),
	);
	assert.equal(await printCount(page), 0);
	assert.equal(
		await page.evaluate(() => window.labelApp.historyEntries().length),
		0,
		"failed prints aren't recorded",
	);

	// Loading labels clears the problem.
	await page.evaluate(() => window.labelApp.simulateVirtual({ paper: true }));
	await page.waitForFunction(() => !document.querySelector("#printerStatus.problem"));
	await printVirtual(page);
});

test("pre-cut labels stop at the gap; a continuous roll feeds and has a free length", async () => {
	const page = await env.open();
	await printVirtual(page);
	assert.match(
		await page.$eval("#tape .printed .hint", (e) => e.textContent),
		/gap labels: stops at the gap/,
	);

	await page.select("#labelPreset", "continuous");
	assert.equal(await page.$eval("#continuousSize", (e) => e.hidden), false);
	// A roll starts out as long as what's on it; a length can be set instead.
	assert.equal((await appState(page)).doc.label.autoLength, true);
	await clickInMenu(page, "#labelAutoLength");
	await typeInto(page, "#labelLen", "85");
	const { label } = (await appState(page)).doc;
	assert.deepEqual(label, { widthMm: 85, heightMm: 15, continuous: true });
	assert.ok(await page.$("#paper.continuous"), "square corners");
	await printVirtual(page);
	const hint = await page.$eval("#tape .printed .hint", (e) => e.textContent);
	assert.match(hint, /feed 23/);
	assert.match(hint, /96×680 dots/, "85 mm long");

	// Picking a pre-cut size again turns it back into a gapped label.
	await page.select("#labelPreset", "40x12");
	assert.equal((await appState(page)).doc.label.continuous, false);
	assert.deepEqual(page.errors, []);
});

test("a cable label prints its design twice, the copy turned, and its tail can be swapped", async () => {
	const page = await env.open();
	await page.select("#labelPreset", "109x12.5-cable");
	const { label, elements } = (await appState(page)).doc;
	assert.equal(label.fold, true);
	assert.deepEqual(label.tail, { lengthMm: -35, heightMm: 7 });
	assert.equal(elements[0].x, 37, "the text fills the half next to the tail, 2 mm from its end");
	assert.ok(await page.$("#paper.tailed .layer.folding .copy"), "the copied half is marked");
	assert.equal(await page.$eval("#cableTail", (e) => e.hidden), false);
	assert.match(await page.$eval("#labelChipText", (e) => e.textContent), /Cable flag 109 × 12\.5/);

	// The preview is what prints: the far half is the near one turned round.
	const turned = () =>
		page.evaluate(() => {
			const c = /** @type {HTMLCanvasElement} */ (document.querySelector("#labelCanvas"));
			const { width, height } = c;
			const d = c.getContext("2d").getImageData(0, 0, width, height).data;
			const black = (x, y) => d[(y * width + x) * 4] === 0;
			let ink = 0;
			let differ = 0;
			for (let y = 0; y < height; y++)
				for (let x = 0; x < 296; x++) {
					ink += +black(280 + x, y);
					differ += +(black(280 + x, y) !== black(576 + 295 - x, height - 1 - y));
				}
			return { width, ink, differ };
		});
	await page.waitForFunction(() => document.querySelector("#labelCanvas").width === 872);
	const before = await turned();
	assert.ok(before.ink > 100, "the face has text on it");
	assert.equal(before.differ, 0);

	await printVirtual(page);
	assert.match(await page.$eval("#tape .printed .hint", (e) => e.textContent), /×592 dots/);

	await clickInMenu(page, '#cableTail [data-tail="right"]');
	const after = (await appState(page)).doc;
	assert.deepEqual(after.label.tail, { lengthMm: 35, heightMm: 7 });
	assert.equal(after.elements[0].x, 38, "the design moved with the face");

	// The paper's 2 mm end margin only guides: a box can go past it, to the flag's last 2 mm.
	const pxPerMm = (await (await page.$("#paper")).boundingBox()).width / 109;
	await dragBy(page, ".box", 1.5 * pxPerMm, 0, { alt: true });
	const dragged = (await appState(page)).doc.elements[0];
	assert.ok(dragged.x + dragged.w > 72.2, `past the margin at 72: ${dragged.x} + ${dragged.w}`);

	// A fold-over label folds but has no tail: the copy is marked, the outline isn't cut.
	await page.select("#labelPreset", "74x14-fold");
	const fold = (await appState(page)).doc.label;
	assert.equal(fold.fold, true);
	assert.equal(fold.tail, undefined);
	assert.ok(await page.$("#paper:not(.tailed) .layer.folding .copy"));
	assert.equal(await page.$eval("#cableTail", (e) => e.hidden), true);
	assert.match(await page.$eval("#labelChipText", (e) => e.textContent), /Fold-over 74 × 14/);
	assert.deepEqual(page.errors, []);
});

test("the continuous feed can be overridden, and a model change restores its default", async () => {
	const page = await env.open();
	const feed = () =>
		page.$eval("#setFeed", (i) => ({
			value: i.value,
			resettable: !document.querySelector("#setFeedReset").hidden,
			hint: document.querySelector("#setFeedDefault").textContent,
		}));
	assert.deepEqual(await feed(), { value: "23", resettable: false, hint: "D30 default: 23" });
	await typeInto(page, "#setFeed", "40");
	assert.equal((await feed()).resettable, true);

	await page.select("#labelPreset", "continuous");
	await printVirtual(page);
	assert.match(await page.$eval("#tape .printed .hint", (e) => e.textContent), /feed 40/);

	await page.reload({ waitUntil: "load" });
	await loaded(page);
	assert.equal((await feed()).value, "40", "kept across reloads");

	await page.select("#virtualModel", "a30");
	assert.deepEqual(await feed(), { value: "12", resettable: false, hint: "A30 default: 12" });
	await page.select("#virtualModel", "p15");
	await printVirtual(page);
	assert.match(
		await page.$eval("#tape .printed .hint", (e) => e.textContent),
		/continuous: no feed/,
	);

	await page.select("#virtualModel", "d30");
	await typeInto(page, "#setFeed", "999");
	assert.equal((await feed()).value, "23", "out of range is refused");
	assert.deepEqual(page.errors, []);
});

test("cover open and low battery are shown", async () => {
	const page = await env.open();
	await page.evaluate(() =>
		window.labelApp.simulateVirtual({ coverOpen: true, battery: 9, charging: true }),
	);
	await page.waitForFunction(() =>
		/cover open/.test(document.querySelector("#printerStatus").textContent),
	);
	assert.doesNotMatch(await statusText(page), /battery/, "a virtual battery isn't shown");
	await page.evaluate(() => window.labelApp.simulateVirtual({ coverOpen: false, paper: false }));
	await page.waitForFunction(() =>
		/^out of labels$/.test(document.querySelector("#printerStatus").textContent),
	);
});

test("auto power-off shows what the printer reports and sets it", async () => {
	const page = await env.open();
	await page.waitForFunction(() => document.querySelector("#setAutoPower").value === "30");
	await page.click(".advanced summary");
	await page.select("#setAutoPower", "180");
	await page.waitForFunction(() =>
		/turn itself off after 3 hours/.test(document.querySelector("#toast").textContent),
	);
	assert.equal(await page.$eval("#setAutoPower", (s) => s.value), "180");
	assert.deepEqual(page.errors, []);
});

test("the label menu groups pre-cut and continuous, and each printer remembers its label", async () => {
	const page = await env.open();
	const kind = () => page.$eval("#labelPreset", (s) => s.title);
	const label = () => appState(page).then((s) => s.doc.label);
	assert.match(await kind(), /^Pre-cut labels/);
	assert.deepEqual(await page.$$eval("#labelPreset optgroup", (g) => g.map((x) => x.label)), [
		"Pre-cut labels",
		"Continuous tape",
	]);

	// A D30 with continuous tape in it…
	await page.select("#labelPreset", "continuous");
	assert.match(await kind(), /^Continuous tape/);
	// …and an A30 with 14 mm labels.
	await page.select("#virtualModel", "a30");
	await page.select("#labelPreset", "30x14");
	assert.deepEqual(await label(), { widthMm: 30, heightMm: 14, continuous: false });

	await page.select("#virtualModel", "d30");
	assert.equal((await label()).continuous, true, "the D30's tape comes back");
	await page.select("#virtualModel", "a30");
	assert.deepEqual(await label(), { widthMm: 30, heightMm: 14, continuous: false });
	// One undo step per switch, like choosing the size by hand.
	await page.evaluate(() => window.labelApp.undo());
	assert.equal((await label()).continuous, true);
	assert.deepEqual(page.errors, []);
});

test("auto length: a continuous label grows with its text, per batch row when printing", async () => {
	const page = await env.open();
	const label = () => appState(page).then((s) => s.doc.label);
	await page.select("#labelPreset", "continuous");
	assert.equal(
		await page.$eval("#labelAutoLength", (b) => b.ariaPressed === "true"),
		true,
		"auto to start with",
	);
	assert.equal(await page.$eval("#labelLen", (i) => i.disabled), true, "nothing to type");
	await typeInto(page, "#designText", "Hi");
	await page.waitForFunction(() => window.labelApp.state.doc.label.widthMm < 20);
	const short = (await label()).widthMm;
	await typeInto(page, "#designText", "Hi there, this is a much longer label");
	await page.waitForFunction((s) => window.labelApp.state.doc.label.widthMm > s * 3, {}, short);
	const long = await label();
	assert.equal(long.autoLength, true);
	// The text still fits on one line at the height's size, with the margins either side.
	const text = (await appState(page)).doc.elements[0];
	assert.equal(text.w, long.widthMm - 2);
	// The length came with the typing, so one undo takes both back.
	await page.evaluate(() => window.labelApp.undo());
	await page.waitForFunction((s) => window.labelApp.state.doc.label.widthMm === s, {}, short);
	assert.equal((await appState(page)).doc.elements[0].text, "Hi");

	// A batch prints each row at its own length.
	await typeInto(page, "#designText", "{1}");
	await openBatchList(page);
	await typeInto(page, "#batchData", "Salt\nSmoked paprika and cumin");
	await page.click("#btnPrint");
	await page.waitForFunction(() => document.querySelectorAll("#tape .printed canvas").length >= 2);
	const lengths = await page.$$eval("#tape .printed canvas", (c) => c.map((x) => x.width));
	assert.ok(lengths[0] !== lengths[1], `printed lengths ${lengths}`);
	assert.deepEqual(page.errors, []);
});

test("the header's printer chip names the printer and shows its problems", async () => {
	// The fake, because Chrome on Linux (CI) has no Web Bluetooth, and the chip would say so.
	const page = await env.open({ beforeLoad: (p) => p.evaluateOnNewDocument(installFakeBluetooth) });
	const chip = () =>
		page.$eval("#printerChip", (c) => ({
			text: c.textContent.trim(),
			problem: c.matches(".problem"),
		}));
	assert.deepEqual(await chip(), { text: "Virtual printer", problem: false });
	await page.evaluate(() => window.labelApp.simulateVirtual({ coverOpen: true }));
	await page.waitForFunction(() =>
		/cover open/.test(document.querySelector("#printerChip").textContent),
	);
	assert.deepEqual(await chip(), { text: "Virtual printer · cover open", problem: true });
	// Its settings are in the menu it opens.
	await page.click("#printerChip");
	assert.equal(await page.$eval("#density", (d) => d.checkVisibility()), true);
	assert.deepEqual(page.errors, []);
});

test("the label size chip says what's loaded", async () => {
	const page = await env.open();
	const chip = () => page.$eval("#labelChipText", (c) => c.textContent);
	assert.equal(await chip(), "40 × 12 mm");
	await page.select("#labelPreset", "continuous");
	assert.equal(await chip(), "15 mm roll, auto length");
	assert.deepEqual(page.errors, []);
});
