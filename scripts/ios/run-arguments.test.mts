import assert from "node:assert/strict";
import { test } from "node:test";

import { wantsSimulatorApp } from "./run-arguments.mts";

const simulators = new Set(["6653CF31-DE53-421A-B612-97C9BFAC3FBA", "iPhone 17 Pro"]);

await test("reuses builds for the default or a named simulator", () => {
  for (const args of [
    [],
    ["--port", "8090"],
    ["--device", "iPhone 17 Pro"],
    ["--device", "6653CF31-DE53-421A-B612-97C9BFAC3FBA", "--port", "8090"],
    ["-d", "iPhone 17 Pro", "--no-bundler"],
  ]) {
    assert.equal(wantsSimulatorApp(args, simulators), true, args.join(" "));
  }
});

await test("builds for phones, device prompts, and any other option", () => {
  for (const args of [
    ["--device"],
    ["--device", "--port", "8090"],
    ["--device", "My iPhone"],
    ["--device", "generic"],
    ["--configuration", "Release"],
    ["--no-build-cache"],
    ["--binary", "Other.app"],
  ]) {
    assert.equal(wantsSimulatorApp(args, simulators), false, args.join(" "));
  }
});
