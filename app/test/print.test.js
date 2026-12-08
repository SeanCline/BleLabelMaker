import { test } from "node:test";
import assert from "node:assert/strict";
import { printDocument, describeStatus } from "../src/print.js";
import { createDocument } from "../src/model.js";
import { printerById } from "../src/printers/index.js";
import { SendError, VirtualPrinter } from "../src/transport.js";
import { makeImage, noise } from "./helpers.js";

const printer = printerById("d30");
const settings = { density: "normal", flip180: false, feedLines: 23, showAllDevices: false };
// Without a browser to draw labels, every label is the same picture.
const render = async () => makeImage(40, 96, noise(1));
const batch = { columns: null, rows: [["a"], ["b"]], lines: ["a", "b"] };
const options = (more) => ({
	copies: 1,
	batch,
	counterStart: 1,
	settings,
	render,
	...more,
});

/**
 * A real printer's connection that's connected, with what it's said, and how sends go.
 * @param {{status?: object, send?: (bytes: Uint8Array) => Promise<void>}} [options]
 * @returns {any}
 */
const fakePrinter = ({ status = {}, send = async () => {} } = {}) => ({
	name: "D30",
	model: printer,
	connected: true,
	status: { battery: 80, paper: true, coverOpen: false, ...status },
	connect: async () => assert.fail("already connected"),
	refreshStatus: async () => {},
	async recheckStatus() {
		return this.status;
	},
	send,
	// As Connection.print does, without a link to hold.
	async print(labels, opts) {
		await this.model.driver.print({ send: this.send }, labels, { ...opts, printer: this.model });
		return {};
	},
});

test("a print to the virtual printer decodes a label per batch row", async () => {
	const connection = new VirtualPrinter();
	connection.model = printer;
	const doc = createDocument();
	doc.elements[0].text = "{1} #{n}";
	const outcome = await printDocument(doc, options({ connection }));
	assert.equal(outcome.result, "printed");
	assert.equal(outcome.labels, 2);
	assert.equal(outcome.decoded.labels.length, 2);
	assert.equal(outcome.nextCounter, 3, "{n} moves past the two labels");
	assert.ok(outcome.image, "the first label's picture, for the history");
	assert.equal(outcome.doc, doc, "the design that was printed, for the history");
});

test("a serial number is asked for until it's known, and kept out of the messages", async () => {
	const virtual = new VirtualPrinter();
	virtual.model = printer;
	await virtual.refreshStatus();
	assert.equal(virtual.status.serial, undefined, "the virtual printer has none");
	assert.equal(virtual.status.firmware, "1.0.0");

	const real = new VirtualPrinter();
	real.model = printer;
	real.simulate.serial = "Q030E2A3B4C5D6F";
	const written = [];
	const write = real.write.bind(real);
	real.write = async (bytes) => {
		written.push([...bytes]);
		await write(bytes);
	};
	await real.refreshStatus();
	assert.equal(real.status.serial, "Q030E2A3B4C5D6F");
	assert.ok(real.messages.some((m) => m.hex === "1a 08 (serial)"));
	assert.ok(!real.messages.some((m) => /51 30 33 30/.test(m.hex)), "no serial in the hex");
	const asked = () => written.filter((w) => w.join() === "31,17,9").length;
	assert.equal(asked(), 1);
	await real.refreshStatus();
	assert.equal(asked(), 1, "not asked again once known");
});

/** A model whose prints say which model they were for. */
const recording = (id, built) => ({
	...printer,
	id,
	driver: { ...printer.driver, print: async (_link, _labels, opts) => built.push(opts.printer.id) },
});

test("the job is for the model that connected, and a long batch asks once it has", async () => {
	const built = [];
	const asked = [];
	const connection = {
		...fakePrinter(),
		connected: false,
		// What the app had selected before connecting.
		model: recording("selected", built),
		async connect() {
			// The printer's Bluetooth name says it's another model.
			this.model = recording("connected", built);
			this.connected = true;
		},
	};
	const outcome = await printDocument(
		createDocument(),
		options({
			connection,
			copies: 11,
			confirm: (q) => (asked.push([q, connection.connected]), true),
		}),
	);
	assert.equal(outcome.result, "printed");
	assert.deepEqual(built, ["connected"]);
	assert.deepEqual(
		asked,
		[["Print 22 labels?", true]],
		"asked after the picker, which needs the click's few seconds of user activation",
	);
});

test("a reported problem or a long batch asks first, and no stops the print", async () => {
	const asked = [];
	const no = (q) => (asked.push(q), false);
	let sent = false;
	const coverOpen = fakePrinter({
		status: { coverOpen: true },
		send: async () => void (sent = true),
	});
	const outcome = await printDocument(
		createDocument(),
		options({ connection: coverOpen, confirm: no }),
	);
	assert.equal(outcome.result, "declined");
	assert.match(asked[0], /cover open/);
	const long = await printDocument(
		createDocument(),
		options({ connection: fakePrinter(), copies: 11, confirm: no }),
	);
	assert.equal(long.result, "declined");
	assert.equal(asked[1], "Print 22 labels?");
	assert.equal(sent, false);
});

test("a problem last heard is asked about again before it stops a print", async () => {
	const asked = [];
	const confirm = (q) => (asked.push(q), false);
	const virtual = () => {
		const v = new VirtualPrinter();
		v.model = printer;
		v.recheckMs = 200;
		return v;
	};

	// The cover was open when last heard; it's closed now, so asking again says so.
	const closed = virtual();
	closed.status.coverOpen = true;
	closed.status.paper = false;
	const outcome = await printDocument(createDocument(), options({ connection: closed, confirm }));
	assert.equal(outcome.result, "printed");
	assert.deepEqual(asked, []);

	// The printer only finds its labels a moment after it's asked: that's waited for.
	const finding = virtual();
	finding.simulate.paper = false;
	finding.status.paper = false;
	setTimeout(() => {
		finding.simulate.paper = true;
		finding.heard(Uint8Array.of(0x1a, 0x06, 0x89));
	}, 50);
	const found = await printDocument(createDocument(), options({ connection: finding, confirm }));
	assert.equal(found.result, "printed");
	assert.deepEqual(asked, []);

	// Still out once asked: then it's said, after the wait.
	const out = virtual();
	out.simulate.paper = false;
	out.status.paper = false;
	const started = Date.now();
	const declined = await printDocument(createDocument(), options({ connection: out, confirm }));
	assert.equal(declined.result, "declined");
	assert.match(asked[0], /out of labels/);
	assert.ok(Date.now() - started >= 190, "it waited for the labels first");
});

test("a send that breaks off says which labels got out and where the batch stops", async () => {
	const connection = fakePrinter({
		// The two labels' jobs are the same size: the first gets out, the second doesn't.
		send: async (bytes) => {
			throw new SendError(new Error("GATT disconnected"), bytes.length / 2);
		},
	});
	const outcome = await printDocument(createDocument(), options({ connection }));
	assert.equal(outcome.result, "partial");
	assert.equal(outcome.labels, 1);
	assert.equal(outcome.firstUnsentRow, 1);
	assert.equal(outcome.error.message, "GATT disconnected");
});

test("describeStatus names problems first, and a battery only when asked", () => {
	const st = { coverOpen: true, paper: false, battery: 40, charging: true };
	assert.equal(describeStatus(st), "cover open · out of labels · battery 40% (charging)");
	assert.equal(describeStatus(st, { battery: false }), "cover open · out of labels");
	assert.equal(describeStatus({ paper: true }), "");
});
