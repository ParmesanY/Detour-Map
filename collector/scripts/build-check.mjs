import { build } from "esbuild";

await build({
  entryPoints: ["../site/check-model.js"],
  bundle: true,
  format: "esm",
  charset: "utf8",
  outfile: "../site/public/check/model.js",
});
