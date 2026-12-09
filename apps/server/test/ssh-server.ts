// An SSH server inside the test process (ssh2 Server on 127.0.0.1), for the
// host key and confinement threat tests of the security review (THE-2398:
// T5, T6, T7 and T9). It needs no Docker. It counts authentication requests,
// accepts one password when given one, and hands an authenticated SFTP
// session to the test. It can also accept one public key (the app's instance
// key, as a game host's authorized_keys does) and record exec requests (an
// SSH command hook) without running them. Every key is generated when the
// test runs.
import type { AddressInfo } from "node:net";
import ssh2, {
  type AuthenticationType,
  type Connection,
  type SFTPWrapper,
} from "ssh2";
import { publicKeyFingerprint } from "../src/connectors/host-key.js";

export interface HostKeyPair {
  /** The OpenSSH private key the server presents. */
  readonly privateKey: string;
  /** Its SHA256 fingerprint, as ssh-keygen -l prints it. */
  readonly fingerprint: string;
}

/** An OpenSSH key pair as ssh2.utils.generateKeyPairSync returns it. */
export interface GeneratedPair {
  readonly private: string;
  readonly public: string;
}

/** How many generated keys may fail to parse before hostKeyPair gives up. */
export const HOST_KEY_ATTEMPTS = 10;

const ed25519 = (): GeneratedPair => ssh2.utils.generateKeyPairSync("ed25519");

/**
 * True when ssh2 parses the private key back (as new ssh2.Server does with
 * its host keys) and the key matches the public key the test pins.
 */
export function parsesBack(pair: GeneratedPair): boolean {
  try {
    const parsed = ssh2.utils.parseKey(pair.private);
    if (parsed instanceof Error) return false;
    const blob = parsed.getPublicSSH().toString("base64");
    return pair.public.trim().split(/\s+/)[1] === blob;
  } catch {
    return false;
  }
}

/**
 * A new Ed25519 key pair that ssh2 parses back. ssh2's generator now and
 * then writes an OpenSSH private key its own parser calls malformed ("Cannot
 * parse privateKey" in new ssh2.Server, push CI run 45302896324), so such a
 * key is made again, a few times at most.
 */
export function usablePair(generate = ed25519): GeneratedPair {
  for (let attempt = 0; attempt < HOST_KEY_ATTEMPTS; attempt += 1) {
    const pair = generate();
    if (parsesBack(pair)) return pair;
  }
  throw new Error(`no usable host key in ${HOST_KEY_ATTEMPTS} attempts`);
}

export function hostKeyPair(generate = ed25519): HostKeyPair {
  const pair = usablePair(generate);
  return {
    privateKey: pair.private,
    fingerprint: publicKeyFingerprint(pair.public),
  };
}

export interface SshServerOptions {
  readonly hostKey: HostKeyPair;
  /** The port to listen on; default a free one. */
  readonly port?: number;
  /** The one password accepted; without it every login is refused. */
  readonly password?: string;
  /**
   * The one public key accepted (an OpenSSH public key line, as in
   * authorized_keys); the client must sign with it.
   */
  readonly authorizedKey?: string;
  /** Serves the SFTP subsystem of a logged-in client. */
  readonly sftp?: (sftp: SFTPWrapper) => void;
  /**
   * Answers an exec request (an SSH command hook) with an exit status; the
   * command is never run. Without it every exec request is refused.
   */
  readonly exec?: (command: string) => number;
}

export interface SshServer {
  readonly port: number;
  /** Authentication requests received so far, of any method. */
  authentications(): number;
  /** The commands of the exec requests received so far. */
  execs(): readonly string[];
  close(): Promise<void>;
}

export async function startSshServer(
  options: SshServerOptions,
): Promise<SshServer> {
  let authentications = 0;
  const execs: string[] = [];
  const authorized =
    options.authorizedKey === undefined
      ? null
      : ssh2.utils.parseKey(options.authorizedKey);
  if (authorized instanceof Error) throw authorized;
  const clients = new Set<Connection>();
  const server = new ssh2.Server(
    { hostKeys: [options.hostKey.privateKey] },
    (client) => {
      clients.add(client);
      // SFTP is request and answer: without this, Nagle's algorithm holds
      // each small answer for the client's delayed ACK.
      // (ssh2 has Connection.setNoDelay; @types/ssh2 does not declare it.)
      (client as unknown as { setNoDelay(on: boolean): void }).setNoDelay(true);
      client.on("close", () => clients.delete(client));
      // A client that stops at the host key check drops the socket.
      client.on("error", () => undefined);
      client.on("authentication", (context) => {
        authentications += 1;
        const methods: AuthenticationType[] =
          authorized === null ? ["password"] : ["publickey"];
        if (
          context.method === "password" &&
          options.password !== undefined &&
          context.password === options.password
        ) {
          context.accept();
        } else if (
          context.method === "publickey" &&
          authorized !== null &&
          context.key.algo === authorized.type &&
          context.key.data.equals(authorized.getPublicSSH())
        ) {
          // Without a signature the client only asks whether the key would
          // do; with one, the signature over the session must verify.
          if (context.signature === undefined) context.accept();
          else if (
            context.blob !== undefined &&
            authorized.verify(
              context.blob,
              context.signature,
              context.hashAlgo,
            ) === true
          ) {
            context.accept();
          } else context.reject(methods);
        } else {
          context.reject(methods);
        }
      });
      client.on("ready", () => {
        client.on("session", (accept) => {
          const channel = accept();
          channel.on("sftp", (acceptSftp) => {
            const sftp = acceptSftp();
            options.sftp?.(sftp);
          });
          channel.on("exec", (acceptExec, rejectExec, info) => {
            execs.push(info.command);
            if (options.exec === undefined) {
              rejectExec();
              return;
            }
            const stream = acceptExec();
            stream.exit(options.exec(info.command));
            stream.end();
          });
        });
      });
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    authentications: () => authentications,
    execs: () => [...execs],
    close: async () => {
      for (const client of clients) client.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
