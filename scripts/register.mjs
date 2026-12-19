// Lets plain `node` run scripts that import app modules: tsx handles JSX and the "@/" alias,
// read from jsconfig.json (tsx looks for tsconfig.json by default, and this project has none).
process.env.TSX_TSCONFIG_PATH ??= "jsconfig.json";
await import("tsx");
