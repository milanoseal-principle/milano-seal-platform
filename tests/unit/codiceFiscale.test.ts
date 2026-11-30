import { test } from "node:test";
import assert from "node:assert/strict";
import { codiceFiscaleCheckLetter, maskIdentifier, validateCodiceFiscale } from "../../lib/identifiers/codiceFiscale";

// Synthetic, structurally valid values built from the published algorithm; not real persons.
const synthetic = (first15: string) => first15 + codiceFiscaleCheckLetter(first15);

test("structural validation accepts well-formed values, including omocodia", () => {
  assert.deepEqual(validateCodiceFiscale(synthetic("RSSMRA85T10A562")), { valid: true });
  assert.deepEqual(validateCodiceFiscale(synthetic("RSSMRA85T10A56N")), { valid: true }, "omocodia letter in a digit position");
  assert.deepEqual(validateCodiceFiscale(" " + synthetic("RSSMRA85T10A562").replace(/(.{4})/g, "$1 ")), { valid: true }, "whitespace only is removed");
});

test("structural validation refuses malformed values", () => {
  const good = synthetic("RSSMRA85T10A562");
  assert.deepEqual(validateCodiceFiscale(good.slice(0, 15)), { valid: false, reason: "LENGTH" });
  assert.deepEqual(validateCodiceFiscale(good.toLowerCase()), { valid: false, reason: "CHARACTERS" }, "case is never normalized");
  assert.deepEqual(validateCodiceFiscale("RSSMRA85Z10A562" + good[15]), { valid: false, reason: "MONTH" });
  const wrong = good.slice(0, 15) + (good[15] === "A" ? "B" : "A");
  assert.deepEqual(validateCodiceFiscale(wrong), { valid: false, reason: "CHECK_LETTER" }, "a single transcription error is caught");
});

test("masking never reveals more than three leading and one trailing character", () => {
  const masked = maskIdentifier(synthetic("RSSMRA85T10A562"));
  assert.equal(masked.length, 16);
  assert.match(masked, /^RSS•{12}[A-Z]$/);
});
