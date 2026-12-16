const test = require("node:test");
const assert = require("node:assert/strict");
const browser = require("./offline-browser.cjs");

async function setup({ autoClick = false, ...options } = {}) {
  const b = browser(options);
  const tab = b.open(1);
  await tab.configure(autoClick ? { divine: 20 } : {}, autoClick);
  await b.setKey();
  return { b, tab };
}

const active = tab => tab.document.activeElement;
const pressTravel = (tab, options) => tab.key("g", "KeyG", options);
const noClicks = b => assert.deepEqual(b.clicks, []);

function chooseWithPointer(tab, element) {
  tab.document.emit("pointerdown", { isTrusted: true, target: element });
  tab.focusElement(element);
}

test("F01 · Hovering another travel button does not move keyboard focus or click", async () => {
  const { b, tab } = await setup();
  const older = await tab.add(5);
  await b.advance(100);
  const fresh = await tab.add(5);
  await b.advance(100);
  for (const type of ["pointerover", "mouseover", "mousemove", "mouseout", "pointerout"]) {
    tab.document.emit(type, { target: older.button, isTrusted: true });
    assert.equal(active(tab), fresh.button);
  }
  noClicks(b);
  assert.equal(pressTravel(tab), true);
  assert.deepEqual(b.clicks.map(click => click.row), [fresh.dataset.id]);
});

for (const mode of ["pointer", "Tab", "Shift+Tab"]) {
  test(`F02 · Explicit ${mode} choice stays focused until another listing arrives`, async () => {
    const { b, tab } = await setup();
    const older = await tab.add(5);
    await b.advance(100);
    const fresh = await tab.add(5);
    assert.equal(active(tab), fresh.button);
    if (mode === "pointer") chooseWithPointer(tab, older.button);
    else {
      assert.equal(tab.key("Tab", "Tab", { shiftKey: mode === "Shift+Tab" }), false);
      tab.focusElement(older.button);
    }
    tab.render();
    await b.advance(300);
    assert.equal(active(tab), older.button);
    const newest = await tab.add(5);
    assert.equal(active(tab), newest.button);
    noClicks(b);
  });
}

for (const control of ["Search", "Refresh results", "Change result layout"]) {
  test(`F03 · The next listing takes focus after clicking ${control}`, async () => {
    const { b, tab } = await setup();
    const old = await tab.add(5);
    const button = { textContent: control, closest: () => null };
    chooseWithPointer(tab, button);
    tab.document.emit("click", { target: button, isTrusted: true });
    tab.render();
    await b.advance(100);
    assert.equal(active(tab), button);
    assert.equal(pressTravel(tab), false);
    const fresh = await tab.add(5);
    assert.equal(active(tab), fresh.button);
    assert.notEqual(active(tab), old.button);
    noClicks(b);
  });
}

test("F04 · Search leaves Live Search, then restarting handles the first fresh result", async () => {
  const { b, tab } = await setup();
  const old = await tab.add(5);
  tab.navigate(tab.search);
  old.button.blur();
  const ordinaryResult = await tab.add(5);
  await b.advance(300);
  assert.notEqual(active(tab), ordinaryResult.button);
  assert.equal(pressTravel(tab), false);
  tab.navigate(tab.search + "/live");
  const fresh = await tab.add(5);
  await b.advance(100);
  assert.equal(active(tab), fresh.button);
  noClicks(b);
});

for (const editorName of ["input", "textarea", "select", "contenteditable", "textbox"]) {
  test(`F05 · Keeps typing in ${editorName} and focuses only the latest deferred result on exit`, async () => {
    const { b, tab } = await setup();
    const editor = { closest: selector => selector.includes(editorName) ? editor : null };
    chooseWithPointer(tab, editor);
    const older = await tab.add(5);
    await b.advance(100);
    const latest = await tab.add(5);
    await b.advance(100);
    assert.equal(active(tab), editor);
    assert.equal(pressTravel(tab), false);
    tab.focusElement(tab.document.body);
    await b.advance(100);
    assert.notEqual(active(tab), older.button);
    assert.equal(active(tab), latest.button);
    noClicks(b);
  });
}

test("F06 · An unrelated window retains foreground while a background tab prepares the newest focus", async () => {
  const { b, tab } = await setup();
  const other = b.open(2);
  await other.configure();
  b.foreground(false);
  const fresh = await other.add(5);
  await b.advance(100);
  assert.equal(b.active, 2);
  assert.equal(b.state.focused, false);
  assert.notEqual(active(other), fresh.button);
  assert.equal(pressTravel(other), false);
  b.foreground(true);
  assert.equal(active(other), fresh.button);
  b.activate(1);
  const next = await tab.add(6);
  assert.equal(active(tab), next.button);
  assert.deepEqual(b.raised, []);
  noClicks(b);
});

test("F07 · Six tabs keep the latest listing focus through repeated manual switches", async () => {
  const b = browser();
  const tabs = Array.from({ length: 6 }, (_, index) => b.open(index + 1));
  await b.all(true);
  for (const [index, tab] of tabs.entries()) {
    b.activate(index + 1);
    const previous = await tab.add(5);
    await b.advance(100);
    const latest = await tab.add(5);
    await b.advance(100);
    b.activate((index + 1) % tabs.length + 1);
    b.activate(index + 1);
    tab.focusElement(previous.button); // Chromium may restore the old active element after activation.
    await b.advance(0);
    assert.equal(active(tab), latest.button, `tab ${index + 1}`);
  }
  noClicks(b);
});

test("F08 · A replaced button takes focus only when it acquires a visible box", async () => {
  const { b, tab } = await setup();
  const listing = await tab.add(5);
  await b.advance(100);
  const oldButton = tab.replaceButton(listing, { disabled: true });
  assert.notEqual(active(tab), oldButton);
  assert.notEqual(active(tab), listing.button);
  assert.equal(pressTravel(tab), false);
  let painted = false;
  listing.button.disabled = false;
  listing.button.getClientRects = () => painted ? [{}] : [];
  tab.render();
  await b.advance(50);
  assert.notEqual(active(tab), listing.button);
  painted = true;
  await b.advance(200);
  assert.equal(active(tab), listing.button);
  noClicks(b);
});

test("F09 · Removing a deferred row never focuses its detached button", async () => {
  const { b, tab } = await setup();
  const editor = { closest: selector => selector.includes("input") ? editor : null };
  tab.focusElement(editor);
  const removed = await tab.add(5);
  tab.remove(removed);
  tab.focusElement(tab.document.body);
  await b.advance(1000);
  assert.equal(active(tab), tab.document.body);
  assert.equal(pressTravel(tab), false);
  const next = await tab.add(6);
  assert.equal(active(tab), next.button);
  noClicks(b);
});

test("F10 · Hotkey rejects repeats, modifiers, synthetic input and secondary buttons", async () => {
  const { b, tab } = await setup();
  const row = await tab.add(5);
  await b.advance(100);
  for (const fields of [{ ctrlKey: true }, { altKey: true }, { shiftKey: true }, { metaKey: true }, { isTrusted: false }]) {
    assert.equal(pressTravel(tab, fields), false);
  }
  assert.equal(pressTravel(tab, { repeat: true }), true);
  assert.equal(tab.key("Enter", "Enter", { repeat: true }), true);
  noClicks(b);
  row.button.textContent = "Ignore Player";
  assert.equal(pressTravel(tab), false);
  assert.equal(tab.key("Enter", "Enter", { repeat: true }), false);
  noClicks(b);
});

for (const outcome of ["confirmed", "focus lost", "price raised", "button replaced", "paused", "automation disabled"]) {
  test(`F11 · Automatic demand confirmation when ${outcome}`, async () => {
    const { b, tab } = await setup({ autoClick: true, cooldown: 1 });
    const listing = await tab.add(10);
    await b.advance(300);
    assert.equal(b.clicks.length, 1);
    listing.button.textContent = "Teleport anyway?";
    tab.render();
    assert.equal(active(tab), listing.button);
    assert.equal(listing.button.hasAttribute("data-poe2-demand-focus"), true);
    if (outcome === "focus lost") {
      b.foreground(false);
      await b.advance(200);
      b.foreground(true);
    } else if (outcome === "price raised") {
      await tab.quote(listing, 21);
    } else if (outcome === "button replaced") {
      const old = tab.replaceButton(listing);
      assert.equal(old.hasAttribute("data-poe2-demand-focus"), false);
      assert.equal(active(tab), listing.button);
    } else if (outcome === "paused") {
      await b.overlay({ type: "pause", minutes: 25 });
    } else if (outcome === "automation disabled") {
      await tab.configure();
    }
    await b.advance(1000);
    const expected = ["confirmed", "button replaced"].includes(outcome) ? 2 : 1;
    assert.equal(b.clicks.length, expected);
    if (expected === 2) {
      assert.ok(b.clicks[1].at - b.clicks[0].at >= 1000);
      assert.equal(b.clicks[1].row, listing.dataset.id);
    }
    await b.advance(1500);
    assert.equal(b.clicks.length, expected);
  });
}

test("F12 · Normal Enter stays native for a focused button; moving focus away disables the bound travel key", async () => {
  const { b, tab } = await setup();
  const row = await tab.add(5);
  assert.equal(active(tab), row.button);
  assert.equal(tab.key("Enter", "Enter"), false);
  noClicks(b);
  assert.equal(pressTravel(tab), true);
  assert.equal(pressTravel(tab, { type: "keyup" }), true);
  chooseWithPointer(tab, tab.document.body);
  assert.equal(pressTravel(tab), false);
  assert.equal(pressTravel(tab, { type: "keyup" }), false);
  assert.deepEqual(b.clicks.map(click => click.row), [row.dataset.id]);
});

test("F13 · A sold button and a disabled replacement cannot use the travel hotkey", async () => {
  const { b, tab } = await setup();
  const row = await tab.add(5);
  assert.equal(active(tab), row.button);
  row.button.textContent = "Item sold";
  tab.render();
  assert.equal(pressTravel(tab), false);
  tab.replaceButton(row, { disabled: true, label: "Travel to Hideout" });
  tab.focusElement(row.button);
  assert.equal(pressTravel(tab), false);
  noClicks(b);
});

test("F14 · Explicitly opening an overlay listing focuses it without auto-clicking", async () => {
  const { b, tab } = await setup({ autoClick: true });
  const row = await tab.add(21);
  await b.advance(300);
  const listing = b.latestFeed().listings.find(entry => entry.id === row.dataset.id);
  b.foreground(false);
  b.openListing(listing);
  await b.advance(500);
  assert.equal(active(tab), row.button);
  assert.equal(b.state.focused, true);
  assert.deepEqual(b.raised, [7]);
  noClicks(b);
});

for (const state of ["focused", "editing"]) {
  test(`F15 · An out-of-order worker response cannot replace the newest listing while ${state}`, async () => {
    const { b, tab } = await setup();
    const older = await tab.add(5);
    await b.advance(100);
    const oldRequest = b.latestFeed().listings.find(entry => entry.id === older.dataset.id);
    const editor = { closest: selector => selector.includes("input") ? editor : null };
    if (state === "editing") tab.focusElement(editor);
    const newer = await tab.add(6);
    await b.advance(100);
    assert.equal(await tab.send({ type: "show-listing", id: oldRequest.id, foundAt: oldRequest.foundAt }), false);
    if (state === "editing") {
      assert.equal(active(tab), editor);
      tab.focusElement(tab.document.body);
      await b.advance(0);
    }
    assert.equal(active(tab), newer.button);
    noClicks(b);
  });
}

test("F16 · A focus request held in an editor expires with its listing", async () => {
  const { b, tab } = await setup();
  const editor = { closest: selector => selector.includes("input") ? editor : null };
  tab.focusElement(editor);
  const old = await tab.add(5);
  await b.advance(60001);
  tab.focusElement(tab.document.body);
  await b.advance(100);
  assert.notEqual(active(tab), old.button);
  assert.equal(pressTravel(tab), false);
  const next = await tab.add(6);
  assert.equal(active(tab), next.button);
  noClicks(b);
});

test("F17 · A confirmation already visible on a new listing requires a manual action", async () => {
  const { b, tab } = await setup({ autoClick: true });
  const listing = await tab.add(10, "divine", { disabled: true });
  listing.button.textContent = "Teleport anyway?";
  listing.button.disabled = false;
  tab.render();
  await b.advance(1000);
  assert.equal(active(tab), listing.button);
  noClicks(b);
  assert.equal(pressTravel(tab), true);
  assert.deepEqual(b.clicks.map(click => click.row), [listing.dataset.id]);
});

test("F18 · Reordering an older loading row above a fresh listing does not clear focus", async () => {
  const { b, tab } = await setup();
  const delayed = await tab.add(5, "divine", { disabled: true });
  await b.advance(100);
  const newer = await tab.add(6);
  assert.equal(active(tab), newer.button);

  // The trade site can reorder existing rows while switching the results layout.
  tab.rows.splice(tab.rows.indexOf(delayed), 1);
  tab.rows.unshift(delayed);
  tab.render();
  assert.equal(active(tab), newer.button);
  delayed.button.disabled = false;
  tab.render();
  await b.advance(100);
  assert.equal(active(tab), newer.button);
  noClicks(b);
});

test("F19 · A programmatic blur immediately after selection can recover without a DOM mutation", async () => {
  const { b, tab } = await setup();
  const row = await tab.add(5);
  await b.advance(100);
  assert.equal(active(tab), row.button);
  row.button.blur();
  await b.advance(100);
  assert.equal(active(tab), row.button);
  noClicks(b);
});

for (const input of ["pointer", "Tab", "Escape"]) {
  test(`F20 · Deliberate ${input} focus loss is not immediately reversed`, async () => {
    const { b, tab } = await setup();
    const row = await tab.add(5);
    await b.advance(100);
    if (input === "pointer") chooseWithPointer(tab, tab.document.body);
    else {
      tab.key(input, input);
      row.button.blur();
    }
    await b.advance(100);
    assert.equal(active(tab), tab.document.body);
    noClicks(b);
  });
}

test("F21 · Repainting the same listing after a deliberate blur does not take focus back", async () => {
  const { b, tab } = await setup();
  const row = await tab.add(5);
  await b.advance(100);
  assert.equal(active(tab), row.button);
  chooseWithPointer(tab, tab.document.body);
  tab.replaceButton(row);
  await b.advance(100);
  assert.equal(active(tab), tab.document.body);
  const fresh = await tab.add(6);
  assert.equal(active(tab), fresh.button);
  noClicks(b);
});

test("F22 · A new loading result below older rows invalidates the old travel target", async () => {
  const { b, tab } = await setup();
  const older = await tab.add(5);
  await b.advance(100);
  assert.equal(active(tab), older.button);
  const fresh = await tab.add(6, "divine", { disabled: true, append: true });
  assert.notEqual(active(tab), older.button);
  assert.equal(pressTravel(tab), false);
  fresh.button.disabled = false;
  tab.render();
  assert.equal(active(tab), fresh.button);
  noClicks(b);
});

test("F23 · Listings rendered in the same millisecond keep their observation order", async () => {
  const { b, tab } = await setup();
  const older = await tab.add(5, "divine", { disabled: true });
  const newer = await tab.add(6);
  assert.equal(active(tab), newer.button);
  older.button.disabled = false;
  tab.render();
  await b.advance(100);
  assert.equal(active(tab), newer.button);
  noClicks(b);
});

function clickPage(tab, { target = tab.document.body, button = 0, afterPress, selection = false } = {}) {
  const event = { isTrusted: true, isPrimary: true, target, button, detail: 1 };
  tab.document.emit("pointerdown", event);
  tab.focusElement(tab.document.body);
  afterPress?.();
  tab.window.getSelection = () => ({ isCollapsed: !selection });
  tab.document.emit("click", event);
}

for (const demand of [false, true]) {
  test(`F24 · A background mouse click preserves ${demand ? "Teleport anyway?" : "Travel to Hideout"}`, async () => {
    const { b, tab } = await setup();
    const listing = await tab.add(5, "divine", { disabled: demand });
    if (demand) {
      listing.button.textContent = "Teleport anyway?";
      listing.button.disabled = false;
      tab.render();
    }
    await b.advance(2000);
    assert.equal(active(tab), listing.button);
    clickPage(tab);
    await b.advance(0);
    assert.equal(active(tab), listing.button);
    noClicks(b);
  });
}

for (const reason of ["control", "text selection", "secondary button", "cancelled pointer", "sold listing", "new listing loading"]) {
  test(`F25 · A click cannot reinstate the old travel target after ${reason}`, async () => {
    const { b, tab } = await setup();
    const listing = await tab.add(5);
    await b.advance(100);
    const control = { closest: selector => selector.startsWith("button, a[href]") ? control : null };
    let update;
    clickPage(tab, {
      selection: reason === "text selection",
      target: reason === "control" ? control : tab.document.body,
      button: reason === "secondary button" ? 2 : 0,
      afterPress() {
        if (reason === "control") tab.focusElement(control);
        if (reason === "cancelled pointer") tab.document.emit("pointercancel");
        if (reason === "sold listing") {
          listing.button.textContent = "Item sold";
          tab.render();
        }
        if (reason === "new listing loading") update = tab.add(6, "divine", { disabled: true });
      },
    });
    await update;
    await b.advance(0);
    assert.equal(active(tab), reason === "control" ? control : tab.document.body);
    noClicks(b);
  });
}

for (const [button, down, up] of [[3, "pointerdown", "pointerup"], [4, "mousedown", "mouseup"],
  [3, "mousedown", "auxclick"]]) {
  test(`F26 · Side button ${button} restores focus while held and on ${up}`, async () => {
    const { b, tab } = await setup();
    const listing = await tab.add(5);
    await b.advance(2000);
    const event = { isTrusted: true, isPrimary: true, pointerType: "mouse", target: tab.document.body, button };
    tab.document.emit(down, event);
    listing.button.blur();
    await b.advance(0);
    assert.equal(active(tab), listing.button);
    listing.button.blur();
    tab.document.emit(up, event);
    await b.advance(0);
    assert.equal(active(tab), listing.button);
    noClicks(b);
  });
}

for (const action of ["navigate back", "focus an editor", "switch tabs"]) {
  test(`F27 · A side button cannot restore listing focus after ${action}`, async () => {
    const { b, tab } = await setup();
    const other = b.open(2, false);
    const listing = await tab.add(5);
    await b.advance(2000);
    const event = { isTrusted: true, isPrimary: true, pointerType: "mouse", target: tab.document.body, button: 3 };
    tab.document.emit("pointerdown", event);
    listing.button.blur();
    const editor = { closest: selector => selector.includes("input") ? editor : null };
    if (action === "navigate back") tab.navigate(tab.search);
    if (action === "focus an editor") tab.focusElement(editor);
    if (action === "switch tabs") b.activate(2);
    tab.document.emit("pointerup", event);
    await b.advance(0);
    assert.equal(active(tab), action === "focus an editor" ? editor : tab.document.body);
    if (action === "switch tabs") assert.equal(active(other), other.document.body);
    noClicks(b);
  });
}
