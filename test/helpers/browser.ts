// A headless Chrome driven over its DevTools protocol, for tests that need real
// layout. No dependency: Node's own WebSocket. CHROME names another binary.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const BINARY =
  process.env.CHROME ??
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");

export interface Page {
  /** Run an expression in the page and give back its value. */
  evaluate<T>(expression: string): Promise<T>;
  /** Wait until an expression is true. */
  until(expression: string, ms?: number): Promise<void>;
  close(): Promise<void>;
}

export interface Browser {
  open(url: string, width: number, height: number): Promise<Page>;
  close(): Promise<void>;
}

export async function launch(): Promise<Browser> {
  const profile = await mkdtemp(path.join(tmpdir(), "studio-chrome-"));
  const chrome = spawn(
    BINARY,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      // The stage needs WebGL, and a headless machine may have no GPU.
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const exited = new Promise<void>((done) => chrome.once("close", () => done()));

  const endpoint = await new Promise<string>((resolve, reject) => {
    let said = "";
    chrome.once("error", reject);
    chrome.once("exit", (code) => reject(new Error(`Chrome ended (${code}): ${said}`)));
    chrome.stderr.on("data", (chunk) => {
      said += String(chunk);
      const found = /DevTools listening on (ws:\S+)/.exec(said);
      if (found) resolve(found[1]!);
    });
  });

  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });

  let next = 0;
  const waiting = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>();
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    const call = waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    if (message.error) call.reject(new Error(message.error.message));
    else call.resolve(message.result);
  };
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<any>((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });

  return {
    async open(url, width, height) {
      const { targetId } = await send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 860 }, sessionId);
      await send("Page.navigate", { url }, sessionId);

      const evaluate = async <T>(expression: string): Promise<T> => {
        const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value as T;
      };
      return {
        evaluate,
        async until(expression, ms = 20_000) {
          const end = Date.now() + ms;
          let last = "";
          while (Date.now() < end) {
            try {
              if (await evaluate<boolean>(expression)) return;
            } catch (e) {
              last = (e as Error).message; // the page may still be loading
            }
            await new Promise((r) => setTimeout(r, 50));
          }
          throw new Error(`the page never came to: ${expression} ${last}`);
        },
        async close() {
          await send("Target.closeTarget", { targetId });
        },
      };
    },
    async close() {
      socket.close();
      chrome.kill();
      await exited;
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
