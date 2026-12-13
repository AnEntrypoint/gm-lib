#!/usr/bin/env node
import { main } from '../src/node/cli.js';

process.exitCode = await main();
