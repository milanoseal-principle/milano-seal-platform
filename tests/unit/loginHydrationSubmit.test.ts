import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const login = readFileSync("app/login/page.tsx", "utf8");

test("login cannot be submitted before hydration (no silent native GET /login reload)", () => {
  // The form posts only through the React handler; it must not be clickable before it exists.
  assert.match(login, /<form onSubmit=\{\(event\) => void handleSubmit\(event\)\}>/);
  assert.doesNotMatch(login, /<form[^>]*\baction=/, "no native form action fallback");
  assert.match(login, /disabled=\{loading \|\| !hydrated\}/);
  assert.match(login, /hydrated \? "Continue Securely" : "Preparing secure sign-in…"/);
});

test("credentials typed before hydration are adopted, not lost", () => {
  assert.match(login, /ref=\{emailRef\}/);
  assert.match(login, /ref=\{passwordRef\}/);
  assert.match(login, /if \(typedEmail\) setEmail\(typedEmail\);/);
  assert.match(login, /if \(typedPassword\) setPassword\(typedPassword\);/);
});

test("credential inputs carry no name attribute, so no native submission can place them in a URL", () => {
  const inputs = login.match(/<input[\s\S]*?\/>/g) ?? [];
  const credentialInputs = inputs.filter(input => /id="ms-(email|password)"/.test(input));
  assert.equal(credentialInputs.length, 2);
  for (const input of credentialInputs) assert.doesNotMatch(input, /\bname=/);
});
