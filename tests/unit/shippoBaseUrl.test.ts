import { test } from "node:test";
import assert from "node:assert/strict";
import { shippoBaseUrl } from "../../lib/shippo/base";

test("Shippo override is accepted only for a loopback test double", () => {
  assert.equal(shippoBaseUrl(undefined), "https://api.goshippo.com");
  assert.equal(shippoBaseUrl("http://127.0.0.1:4010/"), "http://127.0.0.1:4010");
  for (const hostile of ["https://evil.example", "http://localhost:4010", "http://127.0.0.1.evil.example:80", "http://10.0.0.1:80", "http://127.0.0.1:4010/path"]) {
    assert.equal(shippoBaseUrl(hostile), "https://api.goshippo.com", hostile);
  }
});
