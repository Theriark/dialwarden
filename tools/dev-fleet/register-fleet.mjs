#!/usr/bin/env node
// Registers the Development fleet of fleet.json on
// https://dev-dialwarden.theriark.dev, signed in as the owner. Platform &
// Release run it from a Dialwarden checkout; see README.md for the inputs,
// the run order and the exit codes, and src/lib.mjs for what it does.
//   DIALWARDEN_DEV_OWNER_EMAIL=... DIALWARDEN_DEV_OWNER_PASSWORD=... \
//     node tools/dev-fleet/register-fleet.mjs --host-keys PATH --dry-run
import { main } from "./src/lib.mjs";

process.exitCode = await main(process.argv.slice(2));
