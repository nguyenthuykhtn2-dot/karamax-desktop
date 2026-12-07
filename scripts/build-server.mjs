import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { build } from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
const targetArg = args.find((a) => a.startsWith("--target="));
const target = targetArg ? targetArg.slice("--target=".length) : "dev";
const dryCheck = args.includes("--dry-check");
const bytecodeGuard = args.includes("--bytecode-guard");
const outDirArg = args.find((a) => a.startsWith("--outdir="));

if (target !== "dev" && target !== "client-commercial") {
  console.error(`[build-server] Invalid --target=${target}. Expected "dev" or "client-commercial".`);
  process.exit(1);
}

const serverOutDir = outDirArg
  ? path.resolve(outDirArg.slice("--outdir=".length))
  : dryCheck
    ? path.join(APP_ROOT, "temp", `_build_check_${target}`)
    : path.join(APP_ROOT, "out", "server");

fs.mkdirSync(serverOutDir, { recursive: true });

function writeUtf8NoBom(filePath, content) {
  const clean = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, clean, "utf8");
}

function createKaramaxResolverPlugin(buildTarget) {
  const alignRouterTarget = buildTarget === "client-commercial"
    ? path.join(APP_ROOT, "server", "local", "cloudAlignClient.mjs")
    : path.join(APP_ROOT, "server", "brain", "routes", "aiAlign.mjs");

  return {
    name: "karamax-resolver",
    setup(pluginBuild) {
      // Rewrite #runtime/*.mjs -> external "./*.mjs" (runtime sibling files in out/server/)
      pluginBuild.onResolve({ filter: /^#runtime\// }, (resolveArgs) => {
        const rel = resolveArgs.path.slice("#runtime/".length);
        if (buildTarget === "client-commercial" && rel === "aiSelfLearning.mjs") {
          return {
            errors: [{ text: "client-commercial build MUST NOT import aiSelfLearning.mjs!" }]
          };
        }
        return { path: `./${rel}`, external: true };
      });

      // Switch #align-router between full dev brain router and client-commercial cloud stub
      pluginBuild.onResolve({ filter: /^#align-router$/ }, () => ({
        path: alignRouterTarget
      }));

      // Hard safety guard: client-commercial build MUST NEVER touch server/brain/
      if (buildTarget === "client-commercial") {
        pluginBuild.onResolve({ filter: /brain/ }, (resolveArgs) => {
          const resolved = path.resolve(resolveArgs.resolveDir || APP_ROOT, resolveArgs.path);
          if (resolved.toLowerCase().includes(`${path.sep}server${path.sep}brain${path.sep}`)) {
            return {
              errors: [{ text: `BOUNDARY VIOLATION: client-commercial build attempted to bundle ${resolved}` }]
            };
          }
          return null;
        });
      }
    }
  };
}

// Note: cloudAlignClient exports createCloudAlignRouter; wrap via tiny virtual adapter
function createAlignRouterVirtualPlugin(buildTarget) {
  return {
    name: "karamax-align-router-adapter",
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^#align-router$/ }, () => ({
        path: "align-router-virtual",
        namespace: "karamax-virtual"
      }));
      pluginBuild.onLoad({ filter: /.*/, namespace: "karamax-virtual" }, () => {
        if (buildTarget === "client-commercial") {
          return {
            contents: 'export { createCloudAlignRouter as createAiAlignRouter } from "./server/local/cloudAlignClient.mjs";',
            resolveDir: APP_ROOT,
            loader: "js"
          };
        }
        return {
          contents: 'export { createAiAlignRouter } from "./server/brain/routes/aiAlign.mjs";',
          resolveDir: APP_ROOT,
          loader: "js"
        };
      });
    }
  };
}

function createLicenseGuardBytecodePlugin(enableBytecode) {
  return {
    name: "karamax-license-guard-bytecode",
    setup(pluginBuild) {
      if (!enableBytecode) return;
      pluginBuild.onResolve({ filter: /licenseGuard\.mjs$/ }, (resolveArgs) => {
        const resolved = path.resolve(resolveArgs.resolveDir || APP_ROOT, resolveArgs.path);
        const expected = path.resolve(APP_ROOT, "server", "local", "licenseGuard.mjs");
        if (resolved.toLowerCase() === expected.toLowerCase()) {
          return {
            path: "license-guard-bytecode-virtual",
            namespace: "karamax-bytecode"
          };
        }
        return null;
      });
      pluginBuild.onLoad({ filter: /.*/, namespace: "karamax-bytecode" }, () => ({
        contents: [
          'import { loadBytecodeModule } from "./server/local/bytecodeLoader.mjs";',
          'let _cachedGuardMod = null;',
          'function getGuardMod() { if (!_cachedGuardMod) _cachedGuardMod = loadBytecodeModule("licenseGuard.jsc"); return _cachedGuardMod; }',
          'export function isAllowedCommercialApiUrl(rawUrl) { return getGuardMod().isAllowedCommercialApiUrl(rawUrl); }',
          'export function verifyEd25519SignedToken(token, publicKeyPem) { return getGuardMod().verifyEd25519SignedToken(token, publicKeyPem); }',
          'export function verifyUnpackedIntegrity(resourcesDir, publicKeyPem) { return getGuardMod().verifyUnpackedIntegrity(resourcesDir, publicKeyPem); }',
          'export function createLicenseGuard(opts) { return getGuardMod().createLicenseGuard(opts); }'
        ].join("\n"),
        resolveDir: APP_ROOT,
        loader: "js"
      }));
    }
  };
}

const NODE_EXTERNALS = [
  "cors",
  "express",
  "multer",
  "electron",
  "@napi-rs/canvas"
];

async function runBuild() {
  const indexOut = path.join(serverOutDir, "index.mjs");
  const isCommercial = target === "client-commercial";
  const defaultApiUrl = String(process.env.KARAMAX_DEFAULT_API_URL || "https://api.karamax.vn").trim();
  const allowedOrigins = String(process.env.KARAMAX_ALLOWED_API_ORIGINS || "https://api.karamax.vn,http://127.0.0.1:4000,http://localhost:4000").trim();
  const pinnedPubKey = String(process.env.KARAMAX_PINNED_PUBKEY || "").trim();

  const result = await build({
    entryPoints: [path.join(APP_ROOT, "server", "index.mjs")],
    outfile: indexOut,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    charset: "utf8",
    metafile: true,
    minifySyntax: isCommercial,
    external: NODE_EXTERNALS,
    define: {
      __KARAMAX_COMMERCIAL__: isCommercial ? "true" : "false",
      __KARAMAX_DEFAULT_API_URL__: JSON.stringify(defaultApiUrl),
      __KARAMAX_ALLOWED_API_ORIGINS__: JSON.stringify(allowedOrigins),
      __KARAMAX_PINNED_PUBKEY__: JSON.stringify(isCommercial ? pinnedPubKey : "")
    },
    plugins: [
      createAlignRouterVirtualPlugin(target),
      createLicenseGuardBytecodePlugin(target === "client-commercial" && bytecodeGuard),
      createKaramaxResolverPlugin(target)
    ]
  });

  // Always copy utilityBootstrap.cjs beside index.mjs so electron.utilityProcess.fork() boots cleanly
  const utilBootstrapSrc = path.join(APP_ROOT, "electron", "utilityBootstrap.cjs");
  if (fs.existsSync(utilBootstrapSrc)) {
    writeUtf8NoBom(path.join(serverOutDir, "utilityBootstrap.cjs"), fs.readFileSync(utilBootstrapSrc, "utf8"));
  }

  // Verify zero brain inputs in client-commercial metafile
  const inputFiles = Object.keys(result.metafile.inputs);
  const brainInputs = inputFiles.filter((f) => f.replace(/\\/g, "/").includes("server/brain/"));
  if (target === "client-commercial" && brainInputs.length > 0) {
    throw new Error(`client-commercial unexpectedly included brain modules: ${brainInputs.join(", ")}`);
  }

  // Ensure UTF-8 without BOM
  writeUtf8NoBom(indexOut, fs.readFileSync(indexOut, "utf8"));

  // In dev mode, also rebuild out/server/aiSelfLearning.mjs from server/brain/aiSelfLearning.mjs
  if (target === "dev") {
    const aslOut = path.join(serverOutDir, "aiSelfLearning.mjs");
    await build({
      entryPoints: [path.join(APP_ROOT, "server", "brain", "aiSelfLearning.mjs")],
      outfile: aslOut,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node20",
      charset: "utf8",
      external: NODE_EXTERNALS,
      plugins: [createKaramaxResolverPlugin("dev")]
    });
    writeUtf8NoBom(aslOut, fs.readFileSync(aslOut, "utf8"));
  }

  // Sync electron/main.js -> out/main/index.js and electron/preload.cjs -> out/preload/index.cjs
  if (!dryCheck && !outDirArg) {
    const mainSrc = path.join(APP_ROOT, "electron", "main.js");
    const preloadSrc = path.join(APP_ROOT, "electron", "preload.cjs");
    if (fs.existsSync(mainSrc)) {
      writeUtf8NoBom(path.join(APP_ROOT, "out", "main", "index.js"), fs.readFileSync(mainSrc, "utf8"));
    }
    if (fs.existsSync(preloadSrc)) {
      writeUtf8NoBom(path.join(APP_ROOT, "out", "preload", "index.cjs"), fs.readFileSync(preloadSrc, "utf8"));
    }
    const addonsSrcDir = path.join(APP_ROOT, "renderer_addons");
    if (fs.existsSync(addonsSrcDir)) {
      const addonsOutDir = path.join(APP_ROOT, "out", "renderer", "assets", "addons");
      fs.mkdirSync(addonsOutDir, { recursive: true });
      for (const entry of fs.readdirSync(addonsSrcDir, { withFileTypes: true })) {
        if (entry.isFile() && /\.(?:js|mjs|css)$/i.test(entry.name)) {
          writeUtf8NoBom(
            path.join(addonsOutDir, entry.name),
            fs.readFileSync(path.join(addonsSrcDir, entry.name), "utf8")
          );
        }
      }
      const sharedPolicySrc = path.join(APP_ROOT, "shared", "entitlementPolicy.mjs");
      if (fs.existsSync(sharedPolicySrc)) {
        writeUtf8NoBom(
          path.join(addonsOutDir, "entitlementPolicy.mjs"),
          fs.readFileSync(sharedPolicySrc, "utf8")
        );
      }
    }
  }

  const sizeKb = (fs.statSync(indexOut).size / 1024).toFixed(1);
  console.log(`[build-server] target=${target} OK -> ${indexOut} (${sizeKb} KB, ${inputFiles.length} modules, brain=${brainInputs.length})`);

  if (dryCheck) {
    fs.rmSync(serverOutDir, { recursive: true, force: true });
  }
}

runBuild().catch((err) => {
  console.error("[build-server] FAILED:", err);
  process.exit(1);
});
