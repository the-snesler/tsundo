import { text } from "node:stream/consumers";
import { runCli } from "./auth/cli.js";

process.exitCode = await runCli(process.argv.slice(2), {
  print: (line) => console.log(line),
  printError: (line) => console.error(line),
  readStdin: () => text(process.stdin),
});
