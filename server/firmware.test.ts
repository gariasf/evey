import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const firmwareDirectory = new URL("../build/firmware/", import.meta.url);

test("the version beside the firmware is the one compiled into it", () => {
  const version = readFileSync(new URL("version", firmwareDirectory), "utf8");
  assert.match(version, /^[0-9a-f]{12}$/);
  const firmware = readFileSync(new URL("firmware.ino.bin", firmwareDirectory));
  assert.ok(firmware.includes(`\0${version}\0`));
});
