// Builds the terminal's firmware into build/firmware, with its version beside it. Arguments go to
// arduino-cli, so `--upload -p <port>` flashes it too.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const board = "esp32:esp32:XIAO_ESP32S3:PSRAM=opi,CDCOnBoot=cdc";
// The core offers 460800 only on Linux and macOS, and 512000 only on Windows.
const uploadSpeed = process.platform === "win32" ? 512000 : 460800;

function output(command: string, ...commandArguments: string[]): string {
  return execFileSync(command, commandArguments, { encoding: "utf8" }).trim();
}

/** Changes with the sketch, the board, and the installed core and library. */
function workOutVersion(): string {
  const boardDetails = output("arduino-cli", "board", "details", "--json", "--fqbn", board);
  const coreVersion = JSON.parse(boardDetails).version;
  const library = `${output("arduino-cli", "config", "get", "directories.user")}/libraries/Seeed_GFX2`;
  const describeCommit = ["describe", "--always", "--dirty", "--abbrev=40", "--exclude=*"];
  const libraryCommit = output("git", "-C", library, ...describeCommit);
  // Must leave out what CI's runtime_sources leaves out.
  const sources = readdirSync("firmware")
    .filter((name) => name !== "drive.py" && !name.startsWith("."))
    .sort()
    .map((name) => [name, readFileSync(`firmware/${name}`, "utf8")]);
  const builtFrom = JSON.stringify([board, coreVersion, libraryCommit, sources]);
  return createHash("sha256").update(builtFrom).digest("hex").slice(0, 12);
}

const version = workOutVersion();
const compile = spawnSync(
  "arduino-cli",
  [
    "compile",
    "--quiet",
    `--fqbn=${board},UploadSpeed=${uploadSpeed}`,
    `--build-property=compiler.cpp.extra_flags=-DFIRMWARE_VERSION="${version}"`,
    "--build-path=build/firmware",
    ...process.argv.slice(2),
    "firmware",
  ],
  { stdio: "inherit" },
);
if (compile.error) throw compile.error;
if (compile.status !== 0) process.exit(1);
writeFileSync("build/firmware/version", version);
console.log(`firmware=${version}`);
