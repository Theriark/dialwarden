// Resolve once and pin (P10-A N3, X1). usableHost checks the text of a
// control host; a DNS name that resolves to a link-local (cloud metadata),
// unspecified, multicast or broadcast address would still pass it, and
// net.connect would resolve the name again, so a second DNS answer could
// move the connection. Every control client resolves the host here, checks
// every address it gets with the same rule as a literal, and connects to
// those addresses only (pinnedLookup), the way the OIDC client does
// (oidc/network.ts). Private and loopback addresses stay usable: game
// servers live there.
import { isIP, type LookupFunction } from "node:net";
import { Agent } from "undici";
import {
  pinnedLookup,
  systemResolver,
  type Resolver,
} from "../oidc/network.js";
import { ControlError, usableAddress, usableHost } from "./types.js";

export type { Resolver };

/** The resolver seam every control client takes (tests swap it). */
export interface ControlNetwork {
  /** Resolves a host name; default the system resolver. */
  readonly resolve?: Resolver;
}

export interface PinnedHost {
  /** The checked addresses, in the resolver's order. */
  readonly addresses: readonly string[];
  /** A lookup that answers the checked addresses only. */
  readonly lookup: LookupFunction;
}

/**
 * Checks a control host, resolves it once and checks every address; throws
 * ControlError Refused before any connection when one is not usable, and
 * Connection when the name does not resolve.
 */
export async function pinHost(
  host: string,
  network: ControlNetwork = {},
): Promise<PinnedHost> {
  if (!usableHost(host)) {
    throw new ControlError("Refused", "the control host is not usable");
  }
  let addresses: string[];
  if (isIP(host) !== 0) {
    addresses = [host];
  } else {
    try {
      addresses = await (network.resolve ?? systemResolver)(host);
    } catch (error) {
      throw new ControlError(
        "Connection",
        "the control host name does not resolve",
        error,
      );
    }
  }
  if (addresses.length === 0) {
    throw new ControlError(
      "Connection",
      "the control host name does not resolve",
    );
  }
  // Every address must pass: a name with one usable and one metadata
  // address could otherwise be used to reach the metadata one.
  if (!addresses.every((address) => usableAddress(address))) {
    throw new ControlError(
      "Refused",
      "the control host resolves to an address that is not usable",
    );
  }
  return { addresses, lookup: pinnedLookup(addresses) };
}

/**
 * An undici dispatcher whose connections go to the pinned addresses only,
 * for the HTTP and WebSocket control clients. The caller closes it.
 */
export function pinnedAgent(pinned: PinnedHost, connectMs: number): Agent {
  return new Agent({
    connect: { lookup: pinned.lookup, timeout: connectMs },
  });
}
