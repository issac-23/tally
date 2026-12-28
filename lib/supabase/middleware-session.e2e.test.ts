/**
 * The proxy's session check with the real Supabase client; only the network is
 * faked. How it could go wrong, each covered below:
 *  - a request with a good session still calls the auth server every time;
 *  - a forged or expired token gets through the route guard;
 *  - an expired session is no longer refreshed, so people get signed out;
 *  - a project still on a shared-secret (HS256) key, which can't be checked
 *    locally, lets anyone in or locks everyone out;
 *  - the signing keys can't be fetched and the proxy throws.
 */
import { createHmac, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateSession } from "./middleware";

const real = generateKeyPairSync("ec", { namedCurve: "P-256" });
const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const seconds = () => Math.floor(Date.now() / 1000);

function token(expiresIn: number, key: KeyObject | "shared-secret" = real.privateKey) {
  const header = key === "shared-secret" ? { alg: "HS256", typ: "JWT" } : { alg: "ES256", kid: "k1", typ: "JWT" };
  const body = `${encode(header)}.${encode({ sub: "u1", role: "authenticated", exp: seconds() + expiresIn })}`;
  const signature =
    key === "shared-secret"
      ? createHmac("sha256", "secret").update(body).digest("base64url")
      : sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `${body}.${signature}`;
}

const session = (access_token: string, expiresIn: number) => ({
  access_token,
  refresh_token: "refresh",
  token_type: "bearer",
  expires_in: expiresIn,
  expires_at: seconds() + expiresIn,
  user: { id: "u1" },
});

/** Each test has its own project, because the client caches keys per project. */
let project = 0;
let calls: string[];
let answers: Record<string, () => Response>;

function visit(access_token: string, expiresIn = 3600) {
  const cookie = `sb-p${project}-auth-token=base64-${encode(session(access_token, expiresIn))}`;
  return updateSession(new NextRequest("http://localhost:3000/dashboard", { headers: { cookie } }));
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const letIn = (response: Response) => response.headers.get("location") === null;

beforeEach(() => {
  project++;
  calls = [];
  answers = {
    "/auth/v1/.well-known/jwks.json": () =>
      json({ keys: [{ ...real.publicKey.export({ format: "jwk" }), kid: "k1", alg: "ES256", key_ops: ["verify"] }] }),
    "/auth/v1/user": () => json({ id: "u1" }),
  };
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `https://p${project}.supabase.co`);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    calls.push(pathname);
    return answers[pathname]();
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the proxy's session check", () => {
  it("fetches the signing keys once and never asks the auth server about a good session", async () => {
    const good = token(3600);
    for (let i = 0; i < 5; i++) expect(letIn(await visit(good))).toBe(true);
    expect(calls).toEqual(["/auth/v1/.well-known/jwks.json"]);
  });

  it("turns away a token signed with another key", async () => {
    expect(letIn(await visit(token(3600, other.privateKey)))).toBe(false);
  });

  it("refreshes an expired session and hands the new cookie back", async () => {
    answers["/auth/v1/token"] = () => json(session(token(3600), 3600));
    const response = await visit(token(-60), -60);
    expect(letIn(response)).toBe(true);
    expect(response.headers.get("set-cookie")).toContain(`sb-p${project}-auth-token`);
  });

  it("turns away an expired session that can't be refreshed", async () => {
    answers["/auth/v1/token"] = () => json({ error_code: "refresh_token_not_found", msg: "gone" }, 400);
    expect(letIn(await visit(token(-60), -60))).toBe(false);
  });

  it("asks the auth server when the project signs with a shared secret", async () => {
    expect(letIn(await visit(token(3600, "shared-secret")))).toBe(true);
    answers["/auth/v1/user"] = () => json({ error_code: "bad_jwt", msg: "invalid JWT" }, 403);
    expect(letIn(await visit(token(3600, "shared-secret")))).toBe(false);
  });

  it("sends the visitor home, not to an error, when the signing keys can't be read", async () => {
    answers["/auth/v1/.well-known/jwks.json"] = () => json({ msg: "down" }, 500);
    expect(letIn(await visit(token(3600)))).toBe(false);
  });

  it.each([
    ["the connection fails", () => Promise.reject(new TypeError("fetch failed"))],
    ["the answer isn't JSON", () => Promise.resolve(new Response("<html>", { status: 200 }))],
  ])("sends the visitor home when %s while reading the signing keys", async (_name, fail) => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
      String(input instanceof Request ? input.url : input).includes("jwks") ? fail() : json({ id: "u1" })
    );
    expect(letIn(await visit(token(3600)))).toBe(false);
  });

  it("asks the auth server when a signing key can't be used, rather than throwing", async () => {
    const bad = { kid: "k1", kty: "EC", crv: "P-256", alg: "ES256", x: "!", y: "!" };
    answers["/auth/v1/.well-known/jwks.json"] = () => json({ keys: [bad] });
    expect(letIn(await visit(token(3600)))).toBe(true);
    answers["/auth/v1/user"] = () => json({ error_code: "bad_jwt", msg: "invalid JWT" }, 403);
    expect(letIn(await visit(token(3600)))).toBe(false);
  });
});
