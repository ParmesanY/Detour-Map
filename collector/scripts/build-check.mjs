import { build } from "esbuild";

await build({
  entryPoints: { app: "../site/app.js", "check/model": "../site/check-model.js" },
  bundle: true,
  format: "esm",
  target: "es2020",
  charset: "utf8",
  outdir: "../site/public",
});
