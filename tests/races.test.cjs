const { test } = require("node:test");
const assert = require("node:assert/strict");
const browser = require("./offline-browser.cjs");

// Each run is reproducible. Schedule changes around batching (75 ms), browser
// permission (200 ms timeout), and the manual confirmation grace period (2 s).
const seed = Number(process.env.POE_TEST_SEED ?? 0x15001) >>> 0;
const rounds = Number(process.env.POE_TEST_ROUNDS ?? 24);
assert.ok(Number.isInteger(rounds) && rounds > 0 && rounds <= 10000);

function race(name, scenario) {
  test(name + " · seed " + seed + " · " + rounds + " schedules", async () => {
    let x = seed;
    const random = (lo, hi) => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return lo + Math.floor(x / 4294967296 * (hi - lo + 1));
    };
    for (let i = 0; i < rounds; i++) {
      const params = { i, latency: random(5, 195), wait: random(1, 120), delay: random(2500, 5000) };
      try {
        const b = browser({ latency: params.latency, edge: i % 2 === 1 });
        const t = b.open(1);
        await t.configure({ divine: 20 }, true);
        await scenario(b, t, params, random);
      } catch (error) {
        throw new Error(name + " " + JSON.stringify({ seed, ...params }) + " " + error.message, { cause: error });
      }
    }
  });
}

race("T01 · A manual trip consumes the pending auto-click", async (b, t, { i, delay }, random) => {
  await b.overlay({ type: "delays", delays: { minDelay: delay, maxDelay: delay, cooldownSeconds: 0 } });
  await b.setKey();
  const row = await t.add(20);
  await b.advance(random(80, delay - 2050));
  if (i % 2) {
    t.document.emit("click", { target: row.button, isTrusted: true });
  } else {
    t.document.emit("keydown", { key: "g", code: "KeyG", isTrusted: true,
      preventDefault() {}, stopImmediatePropagation() {} });
    assert.equal(b.clicks.length, 1);
  }
  const manual = b.clicks.length;
  await b.advance(delay + 500);
  assert.equal(b.clicks.length, manual, "automatic replay after manual travel");
  assert.equal(b.packets.some(p => p.kind === "foreground"), false);
});

for (const change of ["raise", "toggle", "enable"]) {
  race("T02 · Stale selection after " + change, async (b, t, { wait }) => {
    if (change === "enable") {
      b.open(2);
      b.activate(2);
      await t.configure({ divine: 20 }, false);
      await b.advance(10);
    }
    await t.add(change === "raise" ? 21 : 20);
    await b.advance(wait);
    if (change === "toggle") await t.configure({ divine: 20 }, false);
    await t.configure({ divine: 21 }, true);
    await b.advance(600);
    assert.deepEqual(b.clicks, [], "old listing became eligible");
    const fresh = await t.add(21);
    await b.advance(600);
    assert.deepEqual(b.clicks.map(c => c.row), [fresh.dataset.id]);
  });
}

race("T03 · Duplicate quote during authorization", async (b, t, { latency }, random) => {
  const row = await t.add(20);
  await b.advance(250 + random(1, latency - 1));
  assert.equal(b.packets.filter(p => p.kind === "foreground").length, 1);
  await t.quote(row, 20);
  await b.advance(500);
  assert.deepEqual(b.clicks.map(c => c.row), [row.dataset.id], "identical price must not cancel approval");
});

race("T04 · Real quote changes invalidate authorization", async (b, t, { latency, i }, random) => {
  const row = await t.add(20);
  await b.advance(250 + random(1, latency - 1));
  await t.quote(row, [null, 21, 19, 20][i % 4], i % 4 === 3 ? "chaos" : "divine");
  await t.quote(row, 20);
  await b.advance(500);
  assert.deepEqual(b.clicks, []);
});

race("T05 · Focus changes before or during permission", async (b, t, { latency, i }, random) => {
  b.open(2);
  await t.add(20);
  await b.advance(random(1, 249 + latency));
  if (i % 2) b.foreground(false);
  else b.activate(2);
  await b.advance(random(1, 300));
  if (i % 2) b.foreground(true);
  else b.activate(1);
  await b.advance(600);
  assert.deepEqual(b.clicks, []);
  assert.deepEqual(b.raised, []);
});

race("T06 · Mixed currency burst with audio and repaint", async (b, t, { latency }, random) => {
  await t.configure({ exalted: 100, chaos: 5, divine: 20 }, true);
  const expected = [];
  for (let n = 0; n < 20; n++) {
    const [currency, limit] = [["divine", 20], ["chaos", 5], ["exalted", 100], ["mirror", 0]][random(0, 3)];
    const amount = Math.max(1, limit + random(-2, 2));
    if (random(0, 1)) t.sound();
    const row = await t.add(amount, currency, { beforeRow: !!random(0, 1) });
    if (amount <= limit) expected.push(row.dataset.id);
    if (random(0, 1)) t.render();
    await b.advance(random(0, 85));
  }
  await b.advance(20 * (250 + latency) + 500);
  assert.deepEqual(b.clicks.map(c => c.row), expected);
  assert.ok(b.clicks.every(c => c.focused));
});
