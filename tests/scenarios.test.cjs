const test = require("node:test");
const assert = require("node:assert/strict");
const browser = require("./offline-browser.cjs");

async function setup(options, limits = { divine: 20 }) {
  const b = browser(options);
  const t = b.open(1);
  const config = await t.configure(limits, true);
  assert.equal(config.autoClick, true);
  return { b, t };
}

test("S01 · Bulk enable only live tabs; disable cancels pending travel", async () => {
  const b = browser(), a = b.open(1), other = b.open(2, false), c = b.open(3);
  assert.equal((await a.send({ type: "status" })).enabled, false);
  await a.configure({ divine: 20 }, true);
  assert.deepEqual(await b.all(true), { enabled: 2, total: 2, unavailable: 0 });
  assert.equal((await other.send({ type: "status" })).enabled, false);
  assert.equal((await c.send({ type: "status" })).autoClick, false);
  await a.add(20);
  await b.advance(100);
  await b.all(false);
  await b.advance(1000);
  assert.equal(b.clicks.length, 0);
  await b.all(true);
  assert.deepEqual(await a.send({ type: "status" }),
    { enabled: true, live: true, autoClick: false, priceLimits: { divine: 20 }, feedName: "" });
});

test("S02 · Manual mode, audio before render and delayed button", async () => {
  const b = browser();
  b.open(1);
  const t = b.open(2);
  await t.configure();
  t.sound();
  await b.advance(10);
  assert.equal(b.active, 2);
  const row = await t.add(20, "divine", { disabled: true });
  assert.notEqual(t.document.activeElement, row.button);
  row.button.disabled = false;
  t.render();
  await b.advance(500);
  assert.equal(t.document.activeElement, row.button);
  assert.deepEqual(b.clicks, []);
});

test("S03 · Silent search replaces the three-minute-old target", async () => {
  const b = browser(), t = b.open(1);
  b.open(2);
  await t.configure();
  const old = await t.add(19);
  await b.advance(180000);
  b.activate(2);
  const fresh = await t.add(20);
  await b.advance(2000);
  assert.equal(b.active, 1);
  assert.equal(t.document.activeElement, fresh.button);
  assert.notEqual(t.document.activeElement, old.button);
  assert.equal(b.raised.length, 0);
});

for (const currency of ["exalted", "divine", "chaos"]) {
  test("S04 · " + currency + " inclusive maximum, one click per listing and correct grid mark", async () => {
    const { b, t } = await setup({}, { [currency]: 20 });
    const low = await t.add(19, currency, { beforeRow: true });
    await b.advance(500);
    const exact = await t.add(20, currency);
    await b.advance(500);
    await t.add(21, currency);
    t.render();
    await b.advance(500);
    assert.deepEqual(b.clicks.map(c => c.row), [low.dataset.id, exact.dataset.id]);
    assert.ok(b.clicks.every(c => c.focused));
    assert.equal(b.state.fetches, 3);
    assert.deepEqual(b.packets.filter(p => p.kind === "mark").map(p => [p.x, p.y, p.price]),
      [[2, 3, "19 " + currency], [2, 3, "20 " + currency]]);
  });
}

test("S05 · Ignore gold fee, invalid price, missing limits, unsupported currencies and stale quote", async () => {
  const { b, t } = await setup();
  for (const [amount, currency] of [[null], [0], [-1], [1.5], ["20"], [1, "mirror"], [1, "chaos"], [21]]) {
    await t.add(amount, currency);
    await b.advance(500);
  }
  const row = await t.add(19);
  await t.quote(row, null);
  await b.advance(500);
  assert.equal(b.clicks.length, 0);
  assert.equal(b.packets.some(p => p.kind === "foreground"), false);
});

test("S06 · Late price wakes the row; a price increase during permission cancels it", async () => {
  const { b, t } = await setup({ latency: 100 });
  const row = await t.add();
  await b.advance(500);
  assert.equal(b.clicks.length, 0);
  await t.quote(row, 20);
  await b.advance(300);
  assert.equal(b.packets.filter(p => p.kind === "foreground").length, 1);
  await t.quote(row, 21);
  await b.advance(500);
  assert.equal(b.clicks.length, 0);
});

test("S07 · Losing focus cancels pending clicks and returning never replays them", async () => {
  const { b, t } = await setup({ latency: 80 });
  await t.add(10);
  await b.advance(270);
  b.foreground(false);
  await t.add(11);
  await b.advance(500);
  b.foreground(true);
  await b.advance(1000);
  assert.deepEqual(b.clicks, []);
  const fresh = await t.add(12);
  await b.advance(500);
  assert.deepEqual(b.clicks.map(c => c.row), [fresh.dataset.id]);
  assert.deepEqual(b.raised, []);
});

for (const reason of ["denied", "timeout", "disconnect"]) {
  test("S08 · Windows check fails closed on " + reason, async () => {
    const { b, t } = await setup({ edge: true, latency: 100 });
    b.state.verdict = reason === "denied" ? false : reason === "timeout" ? null : true;
    await t.add(1);
    await b.advance(260);
    assert.equal(b.packets.find(p => p.kind === "foreground")?.browser, "msedge");
    if (reason === "disconnect") b.disconnect();
    await b.advance(500);
    assert.equal(b.clicks.length, 0);
  });
}

test("S09 · Different tab limits, shared cooldown and no cross-tab price leakage", async () => {
  const { b, t } = await setup({ cooldown: 3 });
  const other = b.open(2);
  await other.configure({ divine: 5 }, true);
  await t.add(10);
  await b.advance(500);
  await other.add(10);
  await b.advance(500);
  assert.equal(b.active, 2);
  await other.add(5);
  await b.advance(2000);
  assert.equal(b.clicks.length, 1);
  await b.advance(500);
  assert.deepEqual(b.clicks.map(c => c.tab), [1, 2]);
  assert.ok(b.clicks[1].at - b.clicks[0].at >= 3000);
});

test("S10 · Overlay edits, disable by clearing limits, preserve group name", async () => {
  const { b, t } = await setup();
  const edit = changes => b.overlay({ type: "tab-config", tabId: 1, search: t.search, ...changes });
  await edit({ priceLimits: { chaos: 5 }, feedName: "Rings" });
  await t.add(5, "chaos");
  await b.advance(500);
  assert.equal(b.clicks.length, 1);
  await edit({ priceLimits: {}, autoClick: false });
  await assert.rejects(edit({ autoClick: true }), /maximum/);
  const state = await t.send({ type: "status" });
  assert.equal(state.feedName, "Rings");
  assert.equal(state.autoClick, false);
  assert.deepEqual(state.priceLimits, {});
  await t.add(1, "chaos");
  await b.advance(1000);
  assert.equal(b.clicks.length, 1);
});

test("S11 · Pause all, ignore sounds and rows during pause, resume on fresh rows only", async () => {
  const { b, t } = await setup();
  const other = b.open(2);
  await other.configure();
  await t.add(10);
  await b.advance(100);
  await b.overlay({ type: "pause", minutes: 25 });
  other.sound();
  await t.add(15);
  await b.advance(1000);
  assert.equal(b.active, 1);
  await b.overlay({ type: "pause", minutes: 0 });
  await b.advance(500);
  assert.deepEqual(b.clicks, []);
  await t.add(20);
  await b.advance(500);
  assert.equal(b.clicks.length, 1);
});

test("S12 · A held manual hotkey and a confirmation block competing switches", async () => {
  const b = browser(), t = b.open(1), other = b.open(2);
  await b.all(true);
  await b.setKey();
  const row = await t.add(5);
  await b.advance(100);
  const press = repeat => t.document.emit("keydown", {
    key: "g", code: "KeyG", isTrusted: true, repeat,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  press(false);
  press(true);
  assert.equal(b.clicks.length, 1);
  row.button.textContent = "Teleport anyway?";
  t.render();
  other.sound();
  const next = await other.add(7);
  await b.advance(500);
  assert.equal(b.active, 1);
  assert.equal(t.document.activeElement, row.button);
  assert.equal(b.clicks.length, 1);
  press(false);
  await b.advance(100);
  assert.equal(b.clicks.length, 2);
  assert.equal(b.active, 2);
  assert.equal(other.document.activeElement, next.button);
});

test("S13 · Feed opens only a current listing, never auto-clicks it, and clears one group", async () => {
  const { b, t } = await setup();
  const other = b.open(2);
  await other.configure();
  const row = await t.add(21);
  await b.advance(100);
  const listing = b.latestFeed().listings.find(x => x.id === row.dataset.id);
  assert.equal(listing.price, "21 divine");
  await other.add(11);
  await b.advance(200);
  b.foreground(false);
  b.openListing(listing);
  await b.advance(500);
  assert.deepEqual(b.raised, [7]);
  assert.equal(b.active, 1);
  assert.equal(t.document.activeElement, row.button);
  assert.deepEqual(b.clicks, []);
  await b.overlay({ type: "clear-tab", tabId: 1, search: t.search });
  await b.advance(10);
  assert.deepEqual(b.latestFeed().listings.map(x => x.tabId), [2]);
  b.openListing(listing);
  await b.advance(500);
  assert.deepEqual(b.raised, [7]);
});

test("S14 · Latest sound wins, disabled search stays out, game keeps foreground", async () => {
  const b = browser(), first = b.open(1), second = b.open(2), third = b.open(3);
  const disabled = b.open(4);
  await first.configure();
  await second.configure();
  await third.configure();
  b.foreground(false);
  second.sound();
  third.sound();
  disabled.sound();
  await b.advance(10);
  assert.equal(b.active, 3);
  assert.deepEqual(b.raised, []);
  assert.equal(b.state.focused, false);
  assert.equal(b.clicks.length, 0);
});

test("S15 · Switching away cancels the queued click even after returning", async () => {
  const { b, t } = await setup();
  b.open(2);
  await t.add(5);
  await b.advance(120);
  b.activate(2);
  await b.advance(20);
  b.activate(1);
  await b.advance(1000);
  assert.deepEqual(b.clicks, []);
});

test("S16 · Removed, sold and disabled rows cannot trigger travel", async () => {
  const { b, t } = await setup();
  const removed = await t.add(10);
  await b.advance(100);
  removed.isConnected = false;
  t.rows.shift();
  t.render();
  const sold = await t.add(11);
  sold.button.textContent = "Item sold";
  t.render();
  await t.add(13, "divine", { disabled: true });
  await b.advance(2000);
  assert.deepEqual(b.clicks, []);
});

test("S17 · A late grid response repairs an empty highlight only within the travel window", async () => {
  const b = browser(), t = b.open(1);
  await t.configure();
  const row = await t.add();
  row.button.click();
  await b.advance(500);
  assert.equal(b.packets.at(-1).kind, "clear");
  await t.quote(row, 10);
  await b.advance(50);
  assert.equal(b.packets.find(p => p.kind === "mark").price, "10 divine");
  const next = await t.add();
  next.button.click();
  await b.advance(1600);
  await t.quote(next, 11);
  assert.deepEqual(b.packets.filter(p => ["clear", "mark"].includes(p.kind)).map(p => p.kind),
    ["clear", "mark", "clear"]);
});

test("S18 · No retroactive click when auto-teleport is enabled or a limit increases", async () => {
  const b = browser(), t = b.open(1);
  await t.configure();
  await t.add(10);
  await b.advance(500);
  await t.configure({ divine: 20 }, true);
  await t.add(21);
  await b.advance(500);
  await t.configure({ divine: 25 }, true);
  t.render();
  await b.advance(1000);
  assert.deepEqual(b.clicks, []);
  const fresh = await t.add(25);
  await b.advance(500);
  assert.deepEqual(b.clicks.map(c => c.row), [fresh.dataset.id]);
});

test("S19 · Independent prices in one batch, unsupported asks do not block eligible ones", async () => {
  const { b, t } = await setup({}, { exalted: 100, divine: 20, chaos: 5 });
  await t.add(21, "divine");
  const chaos = await t.add(5, "chaos");
  await t.add(6, "chaos");
  const exalted = await t.add(99, "exalted");
  const divine = await t.add(20, "divine");
  await b.advance(1500);
  assert.deepEqual(b.clicks.map(c => c.row), [chaos, exalted, divine].map(row => row.dataset.id));
});

test("S20 · Audio and a valid price while the game is active never authorize a click on return", async () => {
  const b = browser();
  b.open(1);
  const t = b.open(2);
  await t.configure({ divine: 20 }, true);
  b.foreground(false);
  await b.advance(100);
  t.sound();
  await t.add(20);
  await b.advance(1000);
  assert.equal(b.active, 2);
  assert.equal(b.state.focused, false);
  assert.deepEqual(b.raised, []);
  b.foreground(true);
  await b.advance(1000);
  assert.deepEqual(b.clicks, []);
  const fresh = await t.add(20);
  await b.advance(500);
  assert.deepEqual(b.clicks.map(c => c.row), [fresh.dataset.id]);
});

test("S21 · Duplicate notifications and a repainted row cannot travel twice", async () => {
  const { b, t } = await setup();
  const row = await t.add(20);
  t.sound();
  t.render();
  await b.advance(500);
  await t.quote(row, 20);
  t.sound();
  t.render();
  await b.advance(1000);
  assert.deepEqual(b.clicks.map(c => c.row), [row.dataset.id]);
});
