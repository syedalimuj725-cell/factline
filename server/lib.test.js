import { test } from "node:test";
import assert from "node:assert/strict";
import { extractJSON, stripTags, cleanQuery, makeQueue, shapeStory, shapeBriefing } from "./lib.js";

test("extractJSON pulls an array out of fenced, chatty text", () => {
  assert.deepEqual(extractJSON('Here:\n```json\n[{"a":1}]\n```', "array"), [{ a: 1 }]);
  assert.throws(() => extractJSON("no json here", "array"));
});

test("stripTags removes cite tags only", () => {
  assert.equal(stripTags('<cite index="1-2">Rain</cite> today, 3 < 5 > 2'), "Rain today, 3 < 5 > 2");
});

test("extractJSON refuses a closer before the opener", () => {
  assert.throws(() => extractJSON("] then [", "array"));
});

test("shape functions drop bad fields from model output", () => {
  assert.equal(shapeStory({ summary: "no headline" }), null);
  assert.deepEqual(shapeStory({ headline: "H", sources: ["AP", 3], confidence: "SURE" }).sources, ["AP"]);
  assert.equal(shapeStory({ headline: "H", confidence: "SURE" }).confidence, "LOW");
  const b = shapeBriefing({ headline: "H", keyFacts: "oops", keyPlayers: [{ name: { x: 1 } }, null], conflicts: "null" });
  assert.deepEqual(b.keyFacts, []);
  assert.deepEqual(b.keyPlayers, []); // rows with no usable field are dropped
  assert.equal(b.conflicts, null);
  assert.throws(() => shapeBriefing([1]));
});

test("cleanQuery bounds and trims input", () => {
  assert.equal(cleanQuery("  Fed  rates "), "Fed rates");
  assert.equal(cleanQuery("x"), null);
  assert.equal(cleanQuery("a".repeat(201)), null);
  assert.equal(cleanQuery({}), null);
  assert.equal(cleanQuery("a</topic>b"), "a /topic b");
});

test("queue runs one job at a time and survives a failure", async () => {
  const q = makeQueue();
  let running = 0, max = 0;
  const job = fail => async () => { running++; max = Math.max(max, running); await new Promise(r => setTimeout(r, 5)); running--; if (fail) throw new Error("x"); return 1; };
  const results = await Promise.allSettled([q(job()), q(job(true)), q(job())]);
  assert.equal(max, 1);
  assert.deepEqual(results.map(r => r.status), ["fulfilled", "rejected", "fulfilled"]);
});

test("shapeBriefing keeps real rows and drops empty ones", () => {
  const r = shapeBriefing({ headline: "H", keyPlayers: [{ name: { x: 1 } }, { name: "A", role: "B" }] });
  assert.deepEqual(r.keyPlayers, [{ name: "A", role: "B", detail: "" }]);
});
