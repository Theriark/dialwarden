// fetch for the tools under tools/ (seed, dev-fleet), answered by a test app
// through inject: the tool keeps its real base URL and its own checks, only
// the transport differs. Every request is kept, so a test can assert on what
// a tool sent and what it never sent. Outside src/, so never built into the
// image.
import type { FastifyInstance } from "fastify";

export interface InjectedRequest {
  readonly method: string;
  readonly pathname: string;
  readonly init: RequestInit & { headers?: Record<string, string> };
}

/** fetch answered by app.inject; each request is pushed to requests. */
export function fetchFor(
  app: FastifyInstance,
  requests: InjectedRequest[] = [],
): (url: string, init?: InjectedRequest["init"]) => Promise<Response> {
  return async (url, init = {}) => {
    const { pathname, search } = new URL(url);
    const method = init.method ?? "GET";
    requests.push({ method, pathname, init });
    const res = await app.inject({
      method: method as "GET",
      url: `${pathname}${search}`,
      ...(init.headers === undefined ? {} : { headers: init.headers }),
      ...(typeof init.body === "string" ? { payload: init.body } : {}),
    });
    const type = res.headers["content-type"] ?? "application/json";
    const headers = new Headers({ "content-type": String(type) });
    for (const cookie of [res.headers["set-cookie"] ?? []].flat()) {
      headers.append("set-cookie", String(cookie));
    }
    const empty = res.statusCode === 204 || res.statusCode === 304;
    return new Response(empty ? null : res.body, {
      status: res.statusCode,
      headers,
    });
  };
}
