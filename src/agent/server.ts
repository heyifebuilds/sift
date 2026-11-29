// Entry point for the built file (dist-agent/sift-mcp.mjs). With no arguments
// it is the MCP server an agent talks to. With a command, such as
// `check <file> --rules rules.json`, it is the command line.
import { CLI_COMMANDS, runCli } from "./cli";
import { serve } from "./mcp";

const command = process.argv[2];
if (command !== undefined && CLI_COMMANDS.includes(command)) {
  runCli(process.argv.slice(2)).then((code) => process.exit(code));
} else if (command !== undefined) {
  process.stderr.write(`Unknown command: ${command}. Try: help\n`);
  process.exit(2);
} else {
  serve();
  process.stderr.write("Sift MCP server ready on stdio.\n");
}
