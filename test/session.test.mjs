// Session handling against a small fake Metabase. Run with `npm test`.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { MetabaseClient } from "../build/client/metabase-client.js";

const PASSWORD = "secret";
let server;
let url;
let validTokens;
let logins;
let tokenCount;
let requests;

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method === "POST" && req.url === "/api/session") {
        logins++;
        if (JSON.parse(body).password !== PASSWORD) {
          res.writeHead(401);
          return res.end("Unauthenticated");
        }
        const id = `token-${++tokenCount}`;
        validTokens.add(id);
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ id }));
      }

      requests++;
      const session = req.headers["x-metabase-session"];
      const apiKey = req.headers["x-api-key"];
      if (!validTokens.has(session) && apiKey !== "good-key") {
        res.writeHead(401);
        return res.end("Unauthenticated");
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

beforeEach(() => {
  validTokens = new Set();
  logins = 0;
  tokenCount = 0;
  requests = 0;
});

// Silence the client's logging.
const quiet = (fn) => async () => {
  const error = console.error;
  console.error = () => {};
  try {
    await fn();
  } finally {
    console.error = error;
  }
};

const passwordClient = (password = PASSWORD) =>
  new MetabaseClient({ url, username: "user", password });

test(
  "logs in again when the session expires",
  quiet(async () => {
    const client = passwordClient();
    await client.getDashboards();
    await client.getDashboards();

    validTokens.clear();
    assert.deepEqual(await client.getDashboards(), []);
    assert.deepEqual(await client.getDashboards(), []);
    assert.equal(logins, 2);
  })
);

test(
  "parallel requests after expiry share one login",
  quiet(async () => {
    const client = passwordClient();
    await client.getDashboards();
    await client.getDashboards();
    validTokens.clear();
    logins = 0;

    await Promise.all(Array.from({ length: 5 }, () => client.getDashboards()));
    assert.equal(logins, 1);
  })
);

test(
  "retries a rejected request only once",
  quiet(async () => {
    const client = passwordClient();
    await client.getDashboards();
    await client.getDashboards();

    // Tokens are issued but never accepted, so the retry is rejected too.
    validTokens = { has: () => false, add: () => {}, clear: () => {} };
    requests = 0;
    await assert.rejects(client.getDashboards(), (error) => error.response?.status === 401);
    assert.equal(requests, 2);
  })
);

test(
  "a wrong password fails without looping",
  quiet(async () => {
    const client = passwordClient("wrong");
    await assert.rejects(client.getDashboards(), /Failed to authenticate/);
    assert.equal(logins, 1);
  })
);

test(
  "API key auth never tries to log in",
  quiet(async () => {
    const client = new MetabaseClient({ url, apiKey: "bad-key" });
    await assert.rejects(client.getDashboards(), (error) => error.response?.status === 401);
    assert.equal(logins, 0);
    assert.equal(requests, 1);
  })
);
