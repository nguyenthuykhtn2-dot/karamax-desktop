"use strict";
const path = require("path");
const { pathToFileURL } = require("url");
const v8 = require("v8");

try {
  v8.setFlagsFromString("--no-lazy");
  v8.setFlagsFromString("--no-flush-bytecode");
} catch {
  // ignore if flags locked
}

const entryPath = path.join(__dirname, "index.mjs");

import(pathToFileURL(entryPath).href)
  .then((mod) => {
    if (typeof mod.startBackendServerFromUtility === "function") {
      mod.startBackendServerFromUtility();
    } else {
      throw new Error("startBackendServerFromUtility export missing in index.mjs");
    }
  })
  .catch((err) => {
    console.error("[Karamax UtilityBootstrap] Failed to start backend:", err && err.stack ? err.stack : err);
    process.exit(1);
  });
