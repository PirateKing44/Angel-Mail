#!/usr/bin/env node
// The published command. sterling.mjs keeps its name for existing links and LaunchAgents;
// this file is what npm installs as `angel`.
import { main } from "./sterling.mjs";

await main();
