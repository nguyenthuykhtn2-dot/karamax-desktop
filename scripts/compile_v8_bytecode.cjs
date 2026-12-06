"use strict";
const fs = require("fs");
const Module = require("module");
const v8 = require("v8");
const vm = require("vm");

v8.setFlagsFromString("--no-lazy");
v8.setFlagsFromString("--no-flush-bytecode");

const [, , inputJsPath, outputJscPath] = process.argv;
if (!inputJsPath || !outputJscPath) {
  console.error("Usage: compile_v8_bytecode.cjs <input.cjs> <output.jsc>");
  process.exit(1);
}

const rawCode = fs.readFileSync(inputJsPath, "utf8");
const wrapped = Module.wrap(rawCode);
const script = new vm.Script(wrapped, {
  filename: "karamax-guard.jsc",
  produceCachedData: true
});
const bytecode = script.createCachedData();
if (!bytecode || bytecode.length < 32) {
  console.error("[compile_v8_bytecode] Failed to produce V8 cachedData bytecode.");
  process.exit(1);
}

const header = Buffer.alloc(8);
header.write("KMXB", 0, 4, "ascii");
header.writeUInt32LE(wrapped.length, 4);
fs.writeFileSync(outputJscPath, Buffer.concat([header, bytecode]));

// Immediate round-trip verification inside the exact same V8 runtime
const dummySource = " ".repeat(wrapped.length);
const verifyScript = new vm.Script(dummySource, {
  filename: "karamax-guard.jsc",
  cachedData: bytecode
});
if (verifyScript.cachedDataRejected) {
  console.error("[compile_v8_bytecode] Self-verify FAILED: V8 rejected generated cachedData!");
  process.exit(1);
}
const compiledWrapper = verifyScript.runInThisContext();
const testMod = { exports: {} };
compiledWrapper(testMod.exports, require, testMod, outputJscPath, require("path").dirname(outputJscPath));
if (typeof testMod.exports.createLicenseGuard !== "function") {
  console.error("[compile_v8_bytecode] Self-verify FAILED: createLicenseGuard export missing!");
  process.exit(1);
}
console.log(
  `[compile_v8_bytecode] OK -> ${outputJscPath} (${(bytecode.length / 1024).toFixed(1)} KB bytecode, V8=${process.versions.v8}, Node=${process.versions.node})`
);
