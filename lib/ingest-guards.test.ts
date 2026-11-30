import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync } from "fs";
import { createServer, type Server } from "http";
import { tmpdir } from "os";
import path from "path";
import { downloadPdf, mergeRows } from "./ingest-stages";

const whole = Buffer.from(`%PDF-1.7\n${"x".repeat(6000)}\n%%EOF\n`);
let server: Server;
let base = "";
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/whole") res.end(whole);
    else if (req.url === "/html") res.end(`<html>${"x".repeat(8000)}</html>`);
    else if (req.url === "/cut") {
      res.writeHead(200, { "content-length": String(whole.length) });
      res.write(whole.subarray(0, 3000));
      setTimeout(() => res.destroy(), 20);
    } else if (req.url === "/hang") res.write("%PDF-1.7");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

describe("downloadPdf", () => {
  const dest = () => path.join(mkdtempSync(path.join(tmpdir(), "oc-dl-")), "f.pdf");
  it("saves a complete PDF", async () => {
    const d = dest();
    await downloadPdf(`${base}/whole`, d);
    expect(existsSync(d)).toBe(true);
  });
  it.each(["/html", "/cut", "/hang"])("rejects and saves nothing for %s", async (url) => {
    const d = dest();
    await expect(downloadPdf(base + url, d, 500)).rejects.toThrow();
    expect(existsSync(d)).toBe(false);
  });
});

describe("mergeRows", () => {
  const row = { description: "Acme Corp", ticker: null, type: "Sale", date: "2026-01-02", amount: "$1,001-$15,000", lateFilingFlag: true };
  const filing = [{ name: "Official, Test", docDate: "2026-03-01", pdfUrl: "new" }] as Parameters<typeof mergeRows>[2];
  const merge = (existing: object[]) =>
    mergeRows({ name: "Official, Test", slug: "t", transactions: existing } as unknown as Parameters<typeof mergeRows>[0], [[row]] as unknown as Parameters<typeof mergeRows>[1], filing);
  it("does not swallow a 278-T row that matches an annual-report row", () => {
    expect(() => merge([{ ...row, sourceKind: "annual-278e" }])).toThrow(/a person decides/);
  });
  it("still skips a row already on the site from a 278-T", () => {
    expect(merge([row])).toEqual([]);
    expect(merge([])).toHaveLength(1);
  });
});
