import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  constants as F,
  openSync,
  closeSync,
  lstatSync,
  fstatSync,
  readSync,
  writeFileSync,
  fsyncSync,
  mkdirSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, dirname, join, resolve } from "node:path";

import {
  GRAPH_OWNER,
  identityConfigured,
  PORTABLE_TEST_MODE,
} from "./identity.ts";
export { GRAPH_OWNER } from "./identity.ts";
const canGraph = () =>
  identityConfigured &&
  GRAPH_OWNER.length > 0 &&
  !/[^A-Za-z0-9._%+@-]/.test(GRAPH_OWNER);
const oauth = "https://login.microsoftonline.com/consumers/oauth2/v2.0/";
const meUrl =
  "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName";
const scope =
  "offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Send";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIMIT = 96 * 1024;
type Code =
  | "GRAPH_AUTH_REQUIRED"
  | "GRAPH_OWNER_MISMATCH"
  | "GRAPH_SCOPE"
  | "GRAPH_AUTH_UNAVAILABLE"
  | "GRAPH_AUTH_DECLINED"
  | "GRAPH_AUTH_TIMEOUT"
  | "GRAPH_AUTH_BUSY"
  | "GRAPH_PRIVATE_STORAGE"
  | "GRAPH_INVALID_CLIENT";
export class GraphAuthError extends Error {
  readonly code: Code;
  constructor(code: Code) {
    super(code);
    this.name = "GraphAuthError";
    this.code = code;
  }
}
const fail = (code: Code): never => {
  throw new GraphAuthError(code);
};
type Deps = {
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  ttlMs?: number;
};
type RecordData = {
  v: 1;
  clientId: string;
  owner: typeof GRAPH_OWNER;
  refreshToken: string;
  verifiedAt: number;
};
const notFound = (e: unknown) =>
  (e as NodeJS.ErrnoException)?.code === "ENOENT";
const goodToken = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= 32768 &&
  /^[\x21-\x7e]+$/.test(v);
const validClient = (v: unknown): v is string =>
  typeof v === "string" && v.length === 36 && uuid.test(v);
const tag = (e: unknown, code: Code): never => {
  if (e instanceof GraphAuthError) throw e;
  return fail(code);
};
function verifyPrivate(st: ReturnType<typeof lstatSync>, directory: boolean) {
  if (
    !st ||
    typeof process.getuid !== "function" ||
    st.uid !== process.getuid() ||
    (directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) ||
    (Number(st.mode) & 0o7777) !== (directory ? 0o700 : 0o600)
  )
    fail("GRAPH_PRIVATE_STORAGE");
}
function location(dataDir: string, create = false) {
  if (
    !isAbsolute(dataDir) ||
    resolve(dataDir) !== dataDir ||
    dirname(dataDir) === dataDir
  )
    fail("GRAPH_PRIVATE_STORAGE");
  const graph = join(dataDir, "graph");
  try {
    // Ancestors may be normal public directories, but must not be symlinks.
    for (let cur = dirname(dataDir); ; cur = dirname(cur)) {
      const st = lstatSync(cur);
      if (!st.isDirectory()) fail("GRAPH_PRIVATE_STORAGE");
      if (dirname(cur) === cur) break;
    }
    for (const d of [dataDir, graph]) {
      if (create)
        try {
          mkdirSync(d, { mode: 0o700 });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        }
      verifyPrivate(lstatSync(d), true);
    }
    return graph;
  } catch (e) {
    if (notFound(e)) return fail("GRAPH_AUTH_REQUIRED");
    return tag(e, "GRAPH_PRIVATE_STORAGE");
  }
}
function readState(graph: string): RecordData {
  let fd: number | undefined;
  try {
    fd = openSync(
      join(graph, "connection.json"),
      F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK,
    );
    const st = fstatSync(fd);
    verifyPrivate(st, false);
    if (st.size < 2 || st.size > LIMIT) fail("GRAPH_PRIVATE_STORAGE");
    const b = Buffer.alloc(st.size + 1);
    let n = 0;
    while (n < b.length) {
      const r = readSync(fd, b, n, b.length - n, null);
      if (!r) break;
      n += r;
    }
    if (n !== st.size) fail("GRAPH_PRIVATE_STORAGE");
    const v = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(b.subarray(0, n)),
    );
    if (
      !v ||
      Object.keys(v).sort().join() !==
        "clientId,owner,refreshToken,v,verifiedAt" ||
      v.v !== 1 ||
      !validClient(v.clientId) ||
      v.owner !== GRAPH_OWNER ||
      !goodToken(v.refreshToken) ||
      !Number.isSafeInteger(v.verifiedAt) ||
      v.verifiedAt <= 0
    )
      fail("GRAPH_PRIVATE_STORAGE");
    return v;
  } catch (e) {
    if (notFound(e)) return fail("GRAPH_AUTH_REQUIRED");
    return tag(e, "GRAPH_PRIVATE_STORAGE");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function storeState(graph: string, state: RecordData) {
  const tmp = join(graph, ".new-" + randomBytes(16).toString("hex"));
  let fd: number | undefined,
    created = false;
  try {
    try {
      verifyPrivate(lstatSync(join(graph, "connection.json")), false);
    } catch (e) {
      if (!notFound(e)) throw e;
    }
    fd = openSync(tmp, F.O_CREAT | F.O_EXCL | F.O_NOFOLLOW | F.O_WRONLY, 0o600);
    created = true;
    verifyPrivate(fstatSync(fd), false);
    writeFileSync(fd, JSON.stringify(state), "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, join(graph, "connection.json"));
    created = false;
    const dir = openSync(graph, F.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW);
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  } catch (e) {
    return tag(e, "GRAPH_PRIVATE_STORAGE");
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (created)
      try {
        unlinkSync(tmp);
      } catch {
        /* private temp only */
      }
  }
}
async function locked<T>(graph: string, action: () => Promise<T>): Promise<T> {
  const path = join(graph, ".lock");
  let fd: number;
  try {
    fd = openSync(
      path,
      F.O_CREAT | F.O_EXCL | F.O_WRONLY | F.O_NOFOLLOW,
      0o600,
    );
  } catch (e) {
    return fail(
      (e as NodeJS.ErrnoException)?.code === "EEXIST"
        ? "GRAPH_AUTH_BUSY"
        : "GRAPH_PRIVATE_STORAGE",
    );
  }
  // A crash leaves a fail-closed lock; never break a live writer's lease automatically.
  try {
    return await action();
  } finally {
    closeSync(fd);
    try {
      unlinkSync(path);
    } catch {
      fail("GRAPH_PRIVATE_STORAGE");
    }
  }
}
export function graphConnectionPresent(dataDir: string): boolean {
  if (!canGraph()) return false;
  try {
    readState(location(dataDir));
    return true;
  } catch {
    return false;
  }
}
async function json(
  url: string,
  init: RequestInit,
  deps: Deps,
  kind: "token" | "me",
): Promise<Record<string, unknown>> {
  try {
    const r = await (deps.fetch ?? fetch)(url, {
      ...init,
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(15_000),
    });
    if (r.status === 429 || r.status >= 500) {
      await r.body?.cancel();
      return fail("GRAPH_AUTH_UNAVAILABLE");
    }
    if (!r.ok) {
      await r.body?.cancel();
      return fail(
        kind === "me" && r.status === 403
          ? "GRAPH_SCOPE"
          : "GRAPH_AUTH_REQUIRED",
      );
    }
    if (!r.body) return fail("GRAPH_AUTH_UNAVAILABLE");
    const reader = r.body.getReader();
    let n = 0;
    const chunks: Buffer[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.length;
        if (n > LIMIT) {
          await reader.cancel();
          return fail("GRAPH_AUTH_UNAVAILABLE");
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    const v = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        Buffer.concat(chunks, n),
      ),
    );
    if (!v || typeof v !== "object" || Array.isArray(v))
      return fail("GRAPH_AUTH_UNAVAILABLE");
    return v;
  } catch (e) {
    return tag(e, "GRAPH_AUTH_UNAVAILABLE");
  }
}
async function token(fields: Record<string, string>, deps: Deps) {
  const r = await json(
    oauth + "token",
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({ ...fields, scope }),
    },
    deps,
    "token",
  );
  if (
    typeof r.token_type !== "string" ||
    r.token_type.toLowerCase() !== "bearer" ||
    !goodToken(r.access_token)
  )
    return fail("GRAPH_AUTH_REQUIRED");
  const grants = new Set(
    typeof r.scope === "string"
      ? r.scope
          .toLowerCase()
          .split(/\s+/)
          .map((v) => v.replace(/^https:\/\/graph\.microsoft\.com\//, ""))
      : [],
  );
  if (!grants.has("user.read") || !grants.has("mail.send"))
    return fail("GRAPH_SCOPE");
  if (r.refresh_token !== undefined && !goodToken(r.refresh_token))
    return fail("GRAPH_AUTH_REQUIRED");
  return {
    access: r.access_token,
    refresh: r.refresh_token as string | undefined,
  };
}
async function verifyIdentity(access: string, deps: Deps) {
  const p = await json(
    meUrl,
    {
      method: "GET",
      headers: {
        authorization: "Bearer " + access,
        accept: "application/json",
      },
    },
    deps,
    "me",
  );
  // Never fall back to the UPN if Microsoft supplied a primary mail address that differs.
  const chosen =
    p.mail === null || p.mail === undefined || p.mail === ""
      ? p.userPrincipalName
      : p.mail;
  if (
    typeof chosen !== "string" ||
    !/^[\x21-\x7e]+$/.test(chosen) ||
    chosen.toLowerCase() !== GRAPH_OWNER.toLowerCase()
  )
    fail("GRAPH_OWNER_MISMATCH");
}
export async function getVerifiedGraphBearer(
  dataDir: string,
  deps: Deps = {},
): Promise<string> {
  if (
    !canGraph() ||
    (PORTABLE_TEST_MODE && (!deps.fetch || deps.fetch === fetch))
  )
    fail("GRAPH_AUTH_REQUIRED");
  const graph = location(dataDir);
  return locked(graph, async () => {
    const state = readState(graph);
    const t = await token(
      {
        client_id: state.clientId,
        grant_type: "refresh_token",
        refresh_token: state.refreshToken,
      },
      deps,
    );
    await verifyIdentity(t.access, deps); // Never infer current principal from local state.
    storeState(graph, {
      ...state,
      refreshToken: t.refresh ?? state.refreshToken,
      verifiedAt: (deps.now ?? Date.now)(),
    });
    return t.access; // server use only; must not expose through any endpoint or log.
  });
}
const equalState = (a: string | null, b: string) =>
  typeof a === "string" &&
  /^[A-Za-z0-9_-]{43}$/.test(a) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
type ConnectOptions = {
  clientId: string;
  dataDir: string;
  openBrowser: (loginUrl: string) => void | Promise<void>;
};
export async function connectGraph(
  o: ConnectOptions,
  deps: Deps = {},
): Promise<void> {
  if (!validClient(o.clientId)) fail("GRAPH_INVALID_CLIENT");
  if (
    !canGraph() ||
    (PORTABLE_TEST_MODE && (!deps.fetch || deps.fetch === fetch))
  )
    fail("GRAPH_AUTH_REQUIRED");
  const graph = location(o.dataDir, true);
  const now = deps.now ?? Date.now;
  const ttl = deps.ttlMs ?? 300000;
  if (!Number.isSafeInteger(ttl) || ttl < 100 || ttl > 300000)
    fail("GRAPH_AUTH_UNAVAILABLE");
  const state = randomBytes(32).toString("base64url"),
    verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  let redirect = "",
    claimed = false,
    deadline = now() + ttl;
  let accept!: (code: string) => void, reject!: (err: GraphAuthError) => void;
  const callback = new Promise<string>((ok, no) => {
    accept = ok;
    reject = no;
  });
  void callback.catch(() => {});
  const server = createServer({ maxHeaderSize: 32768 }, (req, res) => {
    const finish = (status: number, sent?: () => void) => {
      res.writeHead(status, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
        "x-content-type-options": "nosniff",
        connection: "close",
      });
      res.end(
        status === 200
          ? "Giriş yanıtı alındı. Bu sekmeyi kapatıp terminali kontrol edebilirsiniz."
          : "Bu giriş isteği işlenmedi.",
        sent,
      );
    };
    const addr = server.address();
    if (
      !addr ||
      typeof addr === "string" ||
      req.socket.remoteAddress !== "127.0.0.1" ||
      req.method !== "GET" ||
      req.headers.host !== "localhost:" + addr.port ||
      !req.url?.startsWith("/?") ||
      req.url.length > 24000 ||
      req.rawHeaders.filter((v, i) => i % 2 === 0 && v.toLowerCase() === "host")
        .length !== 1 ||
      claimed ||
      now() >= deadline
    )
      return finish(400);
    let u: URL;
    try {
      u = new URL(req.url, redirect);
    } catch {
      return finish(400);
    }
    const q = u.searchParams;
    if (
      u.origin !== new URL(redirect).origin ||
      u.pathname !== "/" ||
      q.getAll("state").length !== 1 ||
      !equalState(q.get("state"), state)
    )
      return finish(400);
    if (q.getAll("error").length === 1 && !q.has("code")) {
      claimed = true;
      finish(400, () => reject(new GraphAuthError("GRAPH_AUTH_DECLINED")));
      return;
    }
    const codes = q.getAll("code");
    if (
      q.has("error") ||
      codes.length !== 1 ||
      codes[0].length > 16000 ||
      !/^[\x21-\x7e]+$/.test(codes[0])
    )
      return finish(400);
    claimed = true;
    finish(200, () => accept(codes[0]));
  });
  server.on("clientError", (_e, s) => {
    s.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 8000;
  server.maxConnections = 6;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((ok, no) => {
      server.once("error", no);
      server.listen(0, "127.0.0.1", ok);
    });
    const addr = server.address();
    if (!addr || typeof addr === "string")
      return fail("GRAPH_AUTH_UNAVAILABLE");
    redirect = "http://localhost:" + addr.port + "/";
    deadline = now() + ttl;
    const u = new URL(oauth + "authorize");
    u.search = new URLSearchParams({
      client_id: o.clientId,
      redirect_uri: redirect,
      response_type: "code",
      response_mode: "query",
      scope,
      state,
      code_challenge_method: "S256",
      code_challenge: challenge,
      prompt: "select_account",
    }).toString();
    timer = setTimeout(
      () => reject(new GraphAuthError("GRAPH_AUTH_TIMEOUT")),
      ttl,
    );
    void Promise.resolve()
      .then(() => o.openBrowser(u.href))
      .catch(() => reject(new GraphAuthError("GRAPH_AUTH_UNAVAILABLE")));
    const code = await callback;
    if (now() >= deadline) fail("GRAPH_AUTH_TIMEOUT");
    await locked(graph, async () => {
      const t = await token(
        {
          client_id: o.clientId,
          grant_type: "authorization_code",
          redirect_uri: redirect,
          code,
          code_verifier: verifier,
        },
        deps,
      );
      if (!t.refresh) return fail("GRAPH_AUTH_REQUIRED");
      await verifyIdentity(t.access, deps);
      storeState(graph, {
        v: 1,
        clientId: o.clientId.toLowerCase(),
        refreshToken: t.refresh,
        owner: GRAPH_OWNER,
        verifiedAt: now(),
      });
    });
  } catch (e) {
    return tag(e, "GRAPH_AUTH_UNAVAILABLE");
  } finally {
    if (timer) clearTimeout(timer);
    if (server.listening) {
      const closing = new Promise<void>((ok) => server.close(() => ok()));
      server.closeAllConnections();
      await closing;
    }
  }
}
