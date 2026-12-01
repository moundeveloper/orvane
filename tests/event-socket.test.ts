import test from "node:test";
import assert from "node:assert/strict";
import { allowedStream, eventStreamParser } from "../server/event-socket.ts";

function parse(chunks: string[]) {
  const events: [string, string, string][] = [], retries: number[] = [];
  const feed = eventStreamParser({
    event: (type, data, id) => events.push([type, data, id]),
    retry: (ms) => retries.push(ms),
  });
  for (const chunk of chunks) feed(chunk);
  return { events, retries };
}

test("event stream records are read the way EventSource reads them", () => {
  const text =
    "﻿retry: 2000\n\n: ping\n\ndata: {\"a\":1}\n\nevent: change\ndata: [\"x.txt\"]\n\n" +
    "id: 7\r\ndata: one\r\ndata: two\r\n\r\ndata:no-space\rdata\r\r\n";
  const whole = parse([text]);
  assert.deepEqual(whole.retries, [2000]);
  assert.deepEqual(whole.events, [
    ["message", '{"a":1}', ""],
    ["change", '["x.txt"]', ""],
    ["message", "one\ntwo", "7"],
    ["message", "no-space\n", "7"],
  ]);
  // Any split, including between "\r" and "\n", gives the same events.
  for (let size = 1; size < 9; size++) {
    const chunks = [];
    for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
    assert.deepEqual(parse(chunks), whole, `chunks of ${size}`);
  }
  // An unfinished record waits for its blank line.
  assert.deepEqual(parse(["data: half\n"]).events, []);
});

test("only Orvane's stream endpoints can be opened through the socket", () => {
  assert.ok(allowedStream("/__orvane/files/watch?path=C%3A%5Cx&t=abc"));
  assert.ok(allowedStream("/__orvane/agents/run-events?id=1"));
  assert.ok(allowedStream("/__orvane/uimaker/events"));
  assert.ok(allowedStream("/__orvane/comp/events"));
  for (const url of ["/__orvane/agents/sessions", "http://evil/__orvane/comp/events", "//evil/x", "__orvane/comp/events", "/__orvane/comp/events/../agents/sessions", 5])
    assert.ok(!allowedStream(url), String(url));
});
