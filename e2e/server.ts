import { spawn } from "node:child_process";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface GitServer {
  url: string;
  close: () => Promise<void>;
}

/** Answers git for the repositories of a folder, for one account. */
export function answerGit(
  root: string,
  account: { name: string; password: string },
  env: NodeJS.ProcessEnv,
): RequestListener {
  const expected = `Basic ${Buffer.from(`${account.name}:${account.password}`).toString("base64")}`;
  return (request, response) => {
    if (request.headers.authorization !== expected) {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="Test"' }).end();
      return;
    }
    const { pathname, search } = new URL(request.url ?? "/", "http://localhost");
    // The CGI program that git provides for web servers.
    const backend = spawn("git", ["http-backend"], {
      env: {
        ...env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: decodeURIComponent(pathname),
        QUERY_STRING: search.slice(1),
        REQUEST_METHOD: request.method,
        REMOTE_USER: account.name,
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
        GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
      },
    });
    request.pipe(backend.stdin);
    let head = Buffer.alloc(0);
    let started = false;
    backend.stdout.on("data", (data: Buffer) => {
      if (started) {
        response.write(data);
        return;
      }
      head = Buffer.concat([head, data]);
      const end = head.indexOf("\r\n\r\n");
      if (end === -1) return;
      started = true;
      const headers = head
        .subarray(0, end)
        .toString()
        .split("\r\n")
        .map((line) => line.split(/:\s*(.*)/s) as [string, string]);
      const status = headers.find(([name]) => name.toLowerCase() === "status")?.[1] ?? "200";
      response.writeHead(
        Number.parseInt(status, 10),
        Object.fromEntries(headers.filter(([name]) => name.toLowerCase() !== "status")),
      );
      response.write(head.subarray(end + 4));
    });
    backend.on("close", () => response.end());
  };
}

/** Listens on any free port of this computer only. */
export async function listen(listener: RequestListener): Promise<GitServer> {
  const server: Server = createServer(listener);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

/** Serves the repositories of a folder over HTTP, to one account, as a real host does. */
export const serveGit = (...of: Parameters<typeof answerGit>): Promise<GitServer> => listen(answerGit(...of));
