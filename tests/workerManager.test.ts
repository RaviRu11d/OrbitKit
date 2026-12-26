import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WorkerManager } from "../src/core/workerManager";
import { routeFile } from "../src/core/fileRouter";
import { loadTabularTable } from "../src/workers/tabularLoader";

const fixture = (name: string): File =>
  new File(
    [readFileSync(fileURLToPath(new URL(`./fixtures/parquet/${name}`, import.meta.url)))],
    name,
  );

/**
 * Stand-in for the module worker that runs the real router and tabular loader
 * and posts the same success/failure messages as parse.worker.ts.
 */
class FakeParseWorker {
  static instances: FakeParseWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;

  constructor(_url: URL, _options?: WorkerOptions) {
    FakeParseWorker.instances.push(this);
  }

  postMessage(message: { id: number; type: string; file?: File }): void {
    if (message.type !== "load" || !message.file) return;
    void this.#handleLoad(message.id, message.file);
  }

  terminate(): void {
    this.terminated = true;
  }

  async #handleLoad(id: number, file: File): Promise<void> {
    try {
      const routed = await routeFile(file);
      const loaded = await loadTabularTable(routed.format, file);
      this.onmessage?.({
        data: {
          id,
          ok: true,
          result: {
            format: routed.format,
            reason: routed.reason,
            fileName: file.name,
            fileSize: file.size,
            csv: loaded?.metadata,
          },
        },
      } as MessageEvent);
    } catch (err) {
      this.onmessage?.({
        data: {
          id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
      } as MessageEvent);
    }
  }
}

afterEach(() => {
  FakeParseWorker.instances = [];
  vi.unstubAllGlobals();
});

describe("WorkerManager load failure settlement", () => {
  it("rejects promptly on truncated.parquet instead of hanging, and stops the worker", async () => {
    vi.stubGlobal("Worker", FakeParseWorker);
    const manager = new WorkerManager();
    const truncated = fixture("truncated.parquet");

    await expect(
      loadTabularTable("PARQUET", truncated),
    ).rejects.toThrow(/footer does not end with "PAR1"/);

    const load = manager.loadFile(truncated);
    await expect(load).rejects.toThrow(
      'Truncated or corrupt Parquet file: footer does not end with "PAR1" (the file may be incomplete).',
    );
    expect(FakeParseWorker.instances).toHaveLength(1);
    expect(FakeParseWorker.instances[0]?.terminated).toBe(true);
  });

  it("still resolves successful loads and leaves the worker alive for follow-up requests", async () => {
    vi.stubGlobal("Worker", FakeParseWorker);
    const manager = new WorkerManager();

    const result = await manager.loadFile(fixture("basic_snappy.parquet"));
    expect(result.format).toBe("PARQUET");
    expect(result.csv && "parquetVersion" in result.csv && result.csv.parquetVersion).toBe(2);
    expect(FakeParseWorker.instances[0]?.terminated).toBe(false);

    manager.dispose();
    expect(FakeParseWorker.instances[0]?.terminated).toBe(true);
  });
});
