#!/usr/bin/env node
// Seeds the owner of a fresh Stage instance through the setup API (dev-work-plan
// P1-A step 9, references/test-accounts.md, R&D decision THE-2141).
// Development's owner is made by first-run setup like a customer's (9 Dec:
// deploy/dokploy.json no longer sets DEV_SEED_OWNER_*). See src/lib.mjs.
//   node tools/seed/seed-accounts.mjs \
//     --base-url https://stg-dialwarden.theriark.dev --env stage \
//     --setup-token TOKEN --email OWNER_ADDRESS
// TOKEN is in DATA_DIR/setup-token or the start log of the Stage container.
// Stage is seeded after Gate 2 by the operator or the gate script, never by
// the crew.
// The admin, editor and viewer and the in-app channel (Paid), with the owner
// pair passed in and the owner password on the first line of standard input:
//   node tools/seed/seed-accounts.mjs \
//     --base-url https://dev-dialwarden.theriark.dev --env dev \
//     --team --owner-email ADDRESS --owner-password-stdin \
//     --admin-email ADDRESS --editor-email ADDRESS --viewer-email ADDRESS
// Every address comes from the operator; none is built in.
import { main } from "./src/lib.mjs";

process.exitCode = await main(process.argv.slice(2));
