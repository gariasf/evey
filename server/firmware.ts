// The terminal's firmware as evey carries it, from where firmware/build.ts leaves it.
import { existsSync, readFileSync } from "node:fs";

export type Firmware = { version: string; bytes: Buffer<ArrayBuffer> };

const buildDirectory = new URL("../build/firmware/", import.meta.url);

export function carriedFirmware(directory = buildDirectory): Firmware | undefined {
  const versionFile = new URL("version", directory);
  if (!existsSync(versionFile)) return undefined;
  return {
    version: readFileSync(versionFile, "utf8"),
    bytes: readFileSync(new URL("firmware.ino.bin", directory)),
  };
}
