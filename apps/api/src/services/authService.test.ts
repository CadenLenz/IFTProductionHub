import test from "node:test";
import assert from "node:assert/strict";
import { generateTemporaryPin, hashPin, validateCurrentPin, validateNewPin, verifyPin } from "./authService.js";

test("temporary PIN generation returns secure four-digit strings including leading-zero capable format", () => {
  const pins = Array.from({ length: 100 }, () => generateTemporaryPin());
  assert.equal(pins.every((pin) => /^\d{4}$/.test(pin)), true);
});

test("PIN validators accept new four-digit PINs and current legacy six-digit credentials only where allowed", () => {
  assert.equal(validateNewPin("0047"), true);
  assert.equal(validateNewPin("123"), false);
  assert.equal(validateNewPin("12345"), false);
  assert.equal(validateNewPin("12a4"), false);
  assert.equal(validateCurrentPin("0047"), true);
  assert.equal(validateCurrentPin("123456"), true);
  assert.equal(validateCurrentPin("12345"), false);
  assert.equal(validateCurrentPin("abcd"), false);
});

test("PIN hashing preserves leading-zero strings", async () => {
  const hash = await hashPin("0047");
  assert.equal(await verifyPin(hash, "0047"), true);
  assert.equal(await verifyPin(hash, "47"), false);
});
