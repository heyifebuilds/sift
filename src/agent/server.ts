// Entry point for the built MCP server (dist-agent/sift-mcp.mjs).
import { serve } from "./mcp";

serve();
process.stderr.write("Sift MCP server ready on stdio.\n");
