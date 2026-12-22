import { getCurrentsConfig } from "cypress-cloud/lib/config";
import fs from "fs";
import nock from "nock";
import os from "os";
import path from "path";
import {
  createBatchedInstances,
  createInstance,
  reportInstanceResultsMerged,
  setInstanceTests,
  updateInstanceResults,
  updateInstanceStdout,
} from "../../api";
import { uploadImage } from "../../upload";
import { getDelay } from "../config";
import { makeRequest, setRecordKey } from "../httpClient";

jest.mock("cypress-cloud/lib/log");
jest.mock("cypress-cloud/lib/config", () => ({
  getCurrentsConfig: jest.fn(),
}));
jest.mock("../config", () => ({
  ...jest.requireActual("../config"),
  getDelay: jest.fn(),
}));

const API_URL = "https://cy.currents.dev";
const STORAGE_URL = "https://storage.example.com";

// the client reads the config once, when it is created
(getCurrentsConfig as jest.Mock).mockResolvedValue({
  networkHeaders: { "x-custom": "custom", "x-currents-key": "from-config" },
});

function captureHeaders(
  origin: string,
  method: "GET" | "POST" | "PUT",
  path: string,
  statuses = [200],
) {
  const captured: Record<string, string>[] = [];
  statuses.forEach((status) =>
    nock(origin)
      .intercept(path, method)
      .reply(function () {
        captured.push(this.req.headers as unknown as Record<string, string>);
        return [status, {}];
      }),
  );
  return captured;
}

describe("HTTP Client record key", () => {
  beforeEach(() => {
    setRecordKey("record-key");
  });

  afterEach(() => {
    nock.cleanAll();
  });

  it.each([
    [
      "POST",
      "/runs/run/instances",
      () => createInstance({ runId: "run" } as any),
    ],
    [
      "POST",
      "/runs/run/cy/instances",
      () => createBatchedInstances({ runId: "run" } as any),
    ],
    ["POST", "/instances/id/tests", () => setInstanceTests("id", {} as any)],
    [
      "POST",
      "/instances/id/results",
      () => updateInstanceResults("id", {} as any),
    ],
    [
      "POST",
      "/instances/id/cy/results",
      () => reportInstanceResultsMerged("id", {} as any),
    ],
    ["PUT", "/instances/id/stdout", () => updateInstanceStdout("id", "stdout")],
  ] as const)("sends the record key to %s %s", async (method, path, send) => {
    const captured = captureHeaders(API_URL, method, path);

    await send();

    expect(captured).toHaveLength(1);
    expect(captured[0]["x-currents-key"]).toBe("record-key");
    expect(captured[0]["x-custom"]).toBe("custom");
  });

  it("sends the record key on retries", async () => {
    (getDelay as jest.Mock).mockReturnValue(0);
    const captured = captureHeaders(API_URL, "GET", "/", [503, 200]);

    await makeRequest({ method: "GET", url: "/" });

    expect(captured.map((headers) => headers["x-currents-key"])).toEqual([
      "record-key",
      "record-key",
    ]);
  });

  it.each(["ключ", "record-key\n"])(
    "sends the request without the header when the key is %j",
    async (recordKey) => {
      setRecordKey(recordKey);
      const captured = captureHeaders(API_URL, "GET", "/");

      await makeRequest({ method: "GET", url: "/" });

      expect(captured).toHaveLength(1);
      expect(captured[0]).not.toHaveProperty("x-currents-key");
    },
  );

  it("does not send the record key with artifact uploads", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "record-key-"));
    const file = path.join(dir, "screenshot.png");
    fs.writeFileSync(file, "image");
    const captured = captureHeaders(STORAGE_URL, "PUT", "/screenshot.png");

    try {
      await uploadImage(file, `${STORAGE_URL}/screenshot.png`);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }

    expect(captured).toHaveLength(1);
    expect(captured[0]).not.toHaveProperty("x-currents-key");
    expect(captured[0]["x-custom"]).toBe("custom");
  });
});
