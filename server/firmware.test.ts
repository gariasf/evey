import assert from "node:assert/strict";
import { test } from "node:test";
import { carriedFirmware } from "./firmware.ts";

test("the version beside the firmware is the one compiled into it", () => {
  const firmware = carriedFirmware();
  assert.ok(firmware);
  assert.match(firmware.version, /^[0-9a-f]{12}$/);
  assert.ok(firmware.bytes.includes(`${firmware.version}\0`));
});

test("an evey with no firmware built beside it carries none", () => {
  assert.equal(carriedFirmware(new URL("no-build/", import.meta.url)), undefined);
});
