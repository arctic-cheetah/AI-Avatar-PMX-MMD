import { test } from "node:test";
import assert from "node:assert/strict";
import { connectBridge } from "../../renderer/bridge-client.js";
import { installPage } from "./fake-dom.mjs";

test("tap speech stays separate from chat, validates clip IDs and yields on submit before start", t => {
  const page = installPage(t);
  const events = [];
  const bridge = connectBridge({
    catalog: {}, onStart() {}, onFinish() {},
    onPokeReady: ready => events.push(ready),
    onPokeClip: (ref, id) => events.push([ref, id]),
    onPokeCancel: () => events.push("cancel"),
  });
  page.socket.onopen();
  assert.deepEqual(JSON.parse(page.sent.at(-1)), { type: "pokes" });
  page.receive({ type: "pokes", ready: true });
  assert.equal(bridge.requestPoke("arm", 2), true);
  assert.deepEqual(JSON.parse(page.sent.at(-1)), { type: "poke", region: "arm", ref: 2 });
  page.receive({ type: "poke", ref: 2, id: "../bad" });
  page.receive({ type: "poke", ref: 2, id: "0123456789abcdef" });
  page.receive({ type: "poke", ref: 3, id: null });
  assert.equal(page.log().children.length, 0);
  page.nodes.get("#bridge-start").emit("click");
  assert.equal(bridge.requestPoke("arm", 4), false);
  assert.deepEqual(events, [true, [2, "0123456789abcdef"], [3, null], "cancel"]);
});

test("a routed chat message invalidates the current press until delivery resolves", t => {
  const page = installPage(t);
  let cancelled = 0;
  const bridge = connectBridge({ catalog: {}, onPokeCancel: () => cancelled++ });
  page.socket.onopen();
  page.nodes.get("#chat-input").value = "@353 hi";
  page.nodes.get("#chat-bar").emit("submit");
  assert.equal(cancelled, 1);
  assert.equal(bridge.canPoke(), false);
  const { ref } = JSON.parse(page.sent.at(-1));
  page.receive({ type: "routed", ref, result: "error", message: "offline" });
  assert.equal(bridge.canPoke(), true);
});
