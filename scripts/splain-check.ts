// Server-side Splain API check. Run with: SPLAIN_API_KEY=... npm run splain:check
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

export const SPLAIN_API_BASE_URL = "https://splain.it/api/v1";

const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 3_000;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;

// Synthetic input only. Do not put project data, user data or credentials here.
export const SPLAIN_CHECK_QUESTION = [
  "Explain this small synthetic TypeScript example for a beginner.",
  "",
  "```ts",
  "function add(a: number, b: number): number {",
  "  return a + b;",
  "}",
  "",
  "console.log(add(2, 3));",
  "```",
  "",
  "What does the program print, and why?",
].join("\n");

export type SplainProblem = {
  slide?: number;
  title?: string | null;
  problem?: string;
};

type SplainExplainer = {
  id: string;
  url: string | null;
  video_url: string | null;
  status: string;
  error: string | null;
  changing: boolean;
  problems: unknown;
};

export type SplainCheckResult = {
  id: string;
  url: string;
  pageUrl: string | null;
  videoUrl: string | null;
};

export type SplainCheckOptions = {
  apiKey?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  idempotencyKey?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

export class SplainError extends Error {
  status: number | undefined;
  code: string | undefined;

  constructor(message: string, details: { status?: number; code?: string } = {}) {
    super(message);
    this.name = "SplainError";
    this.status = details.status;
    this.code = details.code;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text.trim()) throw new SplainError("Splain returned an empty response.");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new SplainError("Splain returned a response that is not valid JSON.");
  }
}

async function apiError(response: Response): Promise<SplainError> {
  const text = await response.text();
  let code: string | undefined;
  let message: string | undefined;
  try {
    const body = asRecord(JSON.parse(text) as unknown);
    const error = body ? asRecord(body.error) : null;
    if (error) {
      if (typeof error.code === "string") code = error.code;
      if (typeof error.message === "string") message = error.message;
    }
  } catch {
    // Keep the HTTP status when the error body is not JSON.
  }
  const detail = [code, message].filter((part): part is string => Boolean(part)).join(": ");
  return new SplainError(
    `Splain API request failed with HTTP ${response.status}${detail ? `: ${detail}` : "."}`,
    { status: response.status, code },
  );
}

function parseExplainer(value: unknown): SplainExplainer {
  const record = asRecord(value);
  if (!record) throw new SplainError("Splain returned an explainer that is not an object.");
  if (typeof record.id !== "string" || !record.id) {
    throw new SplainError("Splain returned an explainer without an id.");
  }
  if (typeof record.status !== "string" || !record.status) {
    throw new SplainError("Splain returned an explainer without a status.");
  }
  return {
    id: record.id,
    url: typeof record.url === "string" ? record.url : null,
    video_url: typeof record.video_url === "string" ? record.video_url : null,
    status: record.status,
    error: typeof record.error === "string" ? record.error : null,
    changing: record.changing === true,
    problems: record.problems,
  };
}

function usableHttpsUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function readProblems(value: unknown): SplainProblem[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new SplainError("Splain returned a problems value that is not a list.");
  }
  return value as SplainProblem[];
}

function describeProblem(problem: SplainProblem, index: number): string {
  const labelParts: string[] = [];
  if (typeof problem.slide === "number") labelParts.push(`slide ${problem.slide}`);
  if (typeof problem.title === "string" && problem.title.trim()) {
    labelParts.push(`"${problem.title.trim().slice(0, 80)}"`);
  }
  const label = labelParts.length > 0 ? labelParts.join(" ") : `problem ${index + 1}`;
  const description =
    typeof problem.problem === "string" && problem.problem.trim()
      ? problem.problem.trim().slice(0, 200)
      : "no description";
  return `${label}: ${description}`;
}

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}

function requireApiKey(value: string | undefined): string {
  const apiKey = (value ?? "").trim();
  if (!apiKey) {
    throw new SplainError(
      "SPLAIN_API_KEY is not set. Set it in the server environment and run this check again.",
    );
  }
  return apiKey;
}

async function requestExplainerApi(
  fetchImpl: typeof fetch,
  baseUrl: string,
  apiKey: string,
  path: string,
  init: { method: "GET" | "POST"; headers?: HeadersInit; body?: string },
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("Authorization", `Bearer ${apiKey}`);
  try {
    return await fetchImpl(`${baseUrl}${path}`, {
      method: init.method,
      headers,
      body: init.body,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const detail = error instanceof Error && error.message ? error.message : "network error";
    throw new SplainError(`Could not reach the Splain API: ${detail}`);
  }
}

export async function runSplainCheck(options: SplainCheckOptions = {}): Promise<SplainCheckResult> {
  const apiKey = requireApiKey(options.apiKey ?? process.env.SPLAIN_API_KEY);
  const baseUrl = (options.baseUrl ?? SPLAIN_API_BASE_URL).replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const idempotencyKey = options.idempotencyKey ?? `splain-check-${randomUUID()}`;

  // Only synthetic text and API options go into the payload. No project files, app state or secrets.
  const payload = {
    question: SPLAIN_CHECK_QUESTION,
    audience: "restricted",
    length: 0.5,
  };

  const createdResponse = await requestExplainerApi(fetchImpl, baseUrl, apiKey, "/explainers", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
  if (!createdResponse.ok) throw await apiError(createdResponse);
  const created = parseExplainer(await readJson(createdResponse));
  if (created.status === "failed") {
    throw new SplainError(
      `Splain failed to create explainer ${created.id}: ${created.error ?? "no reason reported"}`,
    );
  }

  const deadline = Date.now() + timeoutMs;
  let explainer = created;

  while (true) {
    const polledResponse = await requestExplainerApi(
      fetchImpl,
      baseUrl,
      apiKey,
      `/explainers/${encodeURIComponent(created.id)}`,
      { method: "GET" },
    );
    if (polledResponse.status === 429) {
      const waitMs = retryAfterMs(polledResponse.headers.get("Retry-After")) ?? pollIntervalMs;
      if (Date.now() + waitMs > deadline) {
        throw new SplainError(`Timed out waiting for Splain explainer ${created.id} to become ready.`);
      }
      await sleep(waitMs);
      continue;
    }
    if (!polledResponse.ok) throw await apiError(polledResponse);
    explainer = parseExplainer(await readJson(polledResponse));

    if (explainer.status === "failed") {
      throw new SplainError(
        `Splain failed to generate explainer ${explainer.id}: ${explainer.error ?? "no reason reported"}`,
      );
    }

    if (explainer.status === "ready" && !explainer.changing) {
      const problems = readProblems(explainer.problems);
      if (problems.length > 0) {
        throw new SplainError(
          `Splain reported ${problems.length} problem(s) for explainer ${explainer.id}: ${problems
            .map((problem, index) => describeProblem(problem, index))
            .join("; ")}`,
        );
      }
      const videoUrl = usableHttpsUrl(explainer.video_url);
      const pageUrl = usableHttpsUrl(explainer.url);
      const usableUrl = videoUrl ?? pageUrl;
      if (!usableUrl) {
        throw new SplainError(
          `Splain marked explainer ${explainer.id} ready, but returned no usable HTTPS video URL.`,
        );
      }
      return { id: explainer.id, url: usableUrl, pageUrl, videoUrl };
    }

    if (explainer.status !== "generating" && explainer.status !== "ready") {
      throw new SplainError(`Splain returned an unexpected status: ${explainer.status}.`);
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new SplainError(`Timed out waiting for Splain explainer ${explainer.id} to become ready.`);
    }
    await sleep(Math.min(pollIntervalMs, remainingMs));
  }
}

async function main(): Promise<void> {
  const result = await runSplainCheck();
  console.log("Splain answered: the narrated video is ready.");
  console.log(`Explainer ID: ${result.id}`);
  console.log(`Video URL: ${result.url}`);
  if (result.videoUrl) console.log(`MP4: ${result.videoUrl}`);
  else console.log("MP4: not returned by the API (available on paid plans).");
  console.log("Reported problems: 0");
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error && error.message ? error.message : "Unknown error.";
    console.error(`Splain check failed: ${message}`);
    process.exitCode = 1;
  });
}
