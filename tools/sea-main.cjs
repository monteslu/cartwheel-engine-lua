// The entry point built into the cartwheel-lua program of a system's release archive (a Node single executable
// application, scripts/release.mjs `system`). It runs the tools beside the program, as plain ES modules, so the
// program is Node itself plus this file: tools/cartwheel-lua.mjs for a command, or a tool's script when the tools
// start one with process.execPath, as they would start Node (tools/pack.mjs runs tools/luac.mjs that way).
const { existsSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const here = dirname(process.execPath);
// a single executable's argv is [program, program, ...arguments]; a script's is [node, script, ...arguments]
const args = process.argv.slice(2);
let script = join(here, 'tools', 'cartwheel-lua.mjs');
if (args[0] && /\.m?js$/.test(args[0]) && existsSync(args[0])) script = resolve(args.shift());
else if (!existsSync(script)) {
  console.error(`cartwheel-lua: no ${script}: this program runs the tools beside it; unpack the whole archive and keep its files together`);
  process.exit(2);
}
process.argv = [process.execPath, script, ...args];
import(pathToFileURL(script).href).catch((e) => {
  console.error(e && e.stack ? e.stack : String(e));
  process.exit(1);
});
