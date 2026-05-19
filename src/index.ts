#!/usr/bin/env node
/**
 * ============================================================
 *  SysML v2 MCP Server
 * ============================================================
 *
 * A Model Context Protocol (MCP) server for the SysML v2 REST API
 * on Teamwork Cloud (TWC) / MagicDraw / Cameo.
 *
 * Supports both STDIO and Streamable HTTP transports, making it
 * compatible with Claude Desktop, Claude Code, and any MCP-aware
 * client.
 *
 * Covered SysML v2 API service categories:
 *   - Project Services       (CRUD on projects)
 *   - Commit Services        (create, diff, inspect commits)
 *   - Branch Services        (create, delete, merge branches)
 *   - Tag Services           (create, delete tags)
 *   - Element Navigation     (elements, roots, relationships)
 *   - Query Services         (ad-hoc + saved queries)
 *   - Evaluation Services    (parametric / computation)
 *   - Convenience Tools      (requirements, views, MagicLab URLs)
 *
 * ------------------------------------------------------------
 *  Author  : Raghunath Torase
 *  Version : 1.0.0
 * ------------------------------------------------------------
 *
 * 🤝  COMMUNITY APPEAL — Non-Commercial Use
 * ------------------------------------------------------------
 * This server was built with a lot of care to make SysML v2
 * accessible to everyone working with Model-Based Systems
 * Engineering (MBSE).  If you are using this project, I kindly
 * ask that you keep its use **non-commercial** — meaning please
 * do not bundle, resell, or embed this server in paid products
 * or consulting engagements without reaching out first.
 *
 * Use it freely for:
 *   ✅  Personal learning and exploration
 *   ✅  Academic research and teaching
 *   ✅  Open-source projects
 *   ✅  Internal tooling at your organisation (non-revenue)
 *
 * If you find it useful, a ⭐ on GitHub or a mention in your
 * project goes a long way.  Contributions and bug reports are
 * always welcome!
 * ------------------------------------------------------------
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import express from "express";
import { z } from "zod";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

// ---------------------------------------------------------------------------
// Environment – resolve __dirname for ES modules (not available natively)
// ---------------------------------------------------------------------------

// `import.meta.url` gives us the file:// URL of this module; convert to path.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load .env from the project root (one level above the compiled output).
dotenv.config({ path: join(__dirname, "../.env") });

// ---------------------------------------------------------------------------
// Configuration – typed interface so IDE auto-complete works everywhere
// ---------------------------------------------------------------------------

/** All runtime configuration consumed by this server. */
interface ServerConfig {
  /** Base URL of the Teamwork Cloud / SysML v2 server, e.g. https://host:8443 */
  baseUrl: string;
  /** API sub-path appended to baseUrl, e.g. /sysmlv2-api */
  apiPath: string;
  /** Auth token (Bearer or Token scheme; the server tries both automatically) */
  token: string;
  /** Base URL for the MagicLab web UI – used to build deep-link URLs */
  magiclabBaseUrl: string;
  /** When true, TLS certificate errors are silently ignored (dev/self-signed certs) */
  insecure: boolean;
  /** How the MCP server communicates: over stdin/stdout or HTTP */
  transportMode: "stdio" | "http";
  /** TCP port for the HTTP transport (default 3001) */
  httpPort: number;
}

/** Populate config from environment variables; fall back to sensible defaults. */
const config: ServerConfig = {
  baseUrl: process.env.TWC_BASE_URL || "",
  apiPath: process.env.TWC_SYSMLV2_PATH ?? "/sysmlv2-api", // `??` keeps empty-string overrides
  token: process.env.TWC_TOKEN || "",
  magiclabBaseUrl: process.env.MAGICLAB_BASE_URL || "",
  insecure: process.env.TWC_INSECURE === "true", // only true if the string is exactly "true"
  transportMode:
    (process.env.MCP_TRANSPORT_MODE as "stdio" | "http") || "stdio",
  httpPort: parseInt(process.env.MCP_HTTP_PORT || "3001", 10),
};

// Guard: fail fast if the mandatory server URL is missing, rather than
// producing cryptic network errors later.
if (!config.baseUrl) {
  console.error(
    "[ERROR] TWC_BASE_URL is not set.\n" +
    "        Copy .env.example to .env and set your SysML v2 server URL.\n" +
    "        Example: TWC_BASE_URL=https://your-sysmlv2-server:8443",
  );
  process.exit(1);
}

/** Fully-qualified API root, e.g. https://host:8443/sysmlv2-api */
const API_BASE = `${config.baseUrl}${config.apiPath}`;

// ---------------------------------------------------------------------------
// Logging – always directed to stderr so the STDIO transport (stdout) stays
//           clean for JSON-RPC messages.
// ---------------------------------------------------------------------------

/**
 * Structured logger.  Timestamps are HH:MM:SS.mmm for compact output.
 * Long data payloads are truncated to ~800 chars to avoid flooding the console.
 */
function log(level: string, message: string, data?: unknown): void {
  // Slice gives us just the time portion of the ISO string (chars 11-23)
  const ts = new Date().toISOString().slice(11, 23);
  const prefix = `[${ts}] [${level}]`;
  console.error(`${prefix} ${message}`);

  if (data !== undefined) {
    // Serialize objects; keep strings as-is
    const s =
      typeof data === "string" ? data : JSON.stringify(data, null, 2);
    // Cap output so large payloads don't overwhelm logs
    const truncated = s.length > 800 ? s.slice(0, 800) + "\n…[truncated]" : s;
    // Indent each line under the same prefix for readability
    for (const line of truncated.split("\n")) {
      console.error(`${prefix}   ${line}`);
    }
  }
}

// ---------------------------------------------------------------------------
// HTTP / TLS helpers
// ---------------------------------------------------------------------------

// Disable Node's TLS verification globally when TWC_INSECURE=true.
// Useful for dev environments with self-signed certificates.
// ⚠️  Never enable this in production against a real CA-signed server.
if (config.insecure) {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
}

/** Allowed HTTP methods for the SysML v2 API. */
type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

/** Options for a single API request. */
interface ApiRequestOptions {
  method?: HttpMethod;
  /** JSON body — serialised automatically; ignored for GET. */
  body?: unknown;
  /** Query-string parameters appended to the URL. */
  queryParams?: Record<string, string>;
  /** Per-request timeout override in milliseconds (default 60 000). */
  timeout?: number;
}

/**
 * Central API request helper with **multi-auth fallback**.
 *
 * TWC supports both `Token <t>` and `Bearer <t>` schemes and some deployments
 * only accept one.  Rather than making the caller decide, this function tries
 * all variants in order and returns the first successful response:
 *
 *   1. `Authorization: Token  <token>`   (TWC native)
 *   2. `Authorization: Bearer <token>`   (OAuth-style)
 *   3. No Authorization header           (open/unauthenticated endpoints)
 *
 * Auth failures (401 / 403) advance to the next variant.
 * Any other HTTP error throws immediately.
 *
 * @param path  Path relative to API_BASE, e.g. "/api/projects"
 * @param opts  Optional method, body, query params, timeout
 * @returns     Parsed JSON response as type T
 * @throws      Error if all auth variants fail or a non-auth HTTP error occurs
 */
async function apiRequest<T = unknown>(
  path: string,
  opts: ApiRequestOptions = {},
): Promise<T> {
  const { method = "GET", body, queryParams, timeout = 60_000 } = opts;

  // Assemble the full URL, appending any query parameters.
  let url = `${API_BASE}${path}`;
  if (queryParams && Object.keys(queryParams).length > 0) {
    const qs = new URLSearchParams(queryParams).toString();
    url += `?${qs}`;
  }

  // Build the ordered list of Authorization header variants to attempt.
  const authHeaders: Array<Record<string, string>> = [];
  if (config.token) {
    authHeaders.push({ Authorization: `Token ${config.token}` });   // TWC native
    authHeaders.push({ Authorization: `Bearer ${config.token}` });  // OAuth-style
  }
  authHeaders.push({}); // no-auth fallback (works for read-only public instances)

  let lastError: string = "";

  for (const auth of authHeaders) {
    // Merge content negotiation headers with the current auth variant.
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...auth,
    };

    // AbortController lets us cancel the fetch after `timeout` ms.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
      const fetchOpts: RequestInit = {
        method,
        headers,
        signal: controller.signal,
      };

      // Only attach a body for mutating methods; GET with a body is invalid.
      if (body !== undefined && method !== "GET") {
        fetchOpts.body = JSON.stringify(body);
      }

      log("DEBUG", `${method} ${url}`);
      const res = await fetch(url, fetchOpts);

      if (res.ok) {
        // 204 No Content is a valid success with no body (e.g., DELETE).
        if (res.status === 204) return {} as T;
        const data = await res.json();
        return data as T;
      }

      // 401 / 403 mean this auth variant was rejected — try the next one.
      if (res.status === 401 || res.status === 403) {
        lastError = `HTTP ${res.status}`;
        continue;
      }

      // Any other HTTP error (404, 500, etc.) is a hard failure — stop now.
      const errText = await res.text().catch(() => res.statusText);
      throw new Error(`HTTP ${res.status}: ${errText}`);
    } catch (err: unknown) {
      // Re-throw HTTP errors propagated from inside the try block above.
      if (err instanceof Error && err.message.startsWith("HTTP ")) throw err;
      // Network/timeout errors — capture and try the next auth variant.
      lastError = err instanceof Error ? err.message : String(err);
      continue;
    } finally {
      // Always clear the timeout to prevent it from firing after we return.
      clearTimeout(timer);
    }
  }

  // All auth variants exhausted without a successful response.
  throw new Error(
    `All auth attempts failed for ${method} ${path}. Last: ${lastError}`,
  );
}

// ---------------------------------------------------------------------------
// Pagination helper – follows RFC 8288 Link headers (rel="next")
// ---------------------------------------------------------------------------

/**
 * Fetch a paginated GET endpoint, automatically following
 * `Link: <url>; rel="next"` headers until all pages are consumed or
 * `maxPages` is reached.
 *
 * TWC paginates large collections (elements, commits, etc.) using the
 * standard JSON:API page[size] parameter and Link headers.
 *
 * @param path      Path relative to API_BASE
 * @param pageSize  Records per page (default 500, capped by server)
 * @param maxPages  Safety cap on total pages fetched (default 100)
 * @returns         Flat array of all items across all pages
 */
async function paginatedGet<T = unknown>(
  path: string,
  pageSize = 500,
  maxPages = 100,
): Promise<T[]> {
  const all: T[] = []; // Accumulator for items across pages
  let url: string | null = `${API_BASE}${path}`;

  // Append the page size to the initial URL.
  const separator = url.includes("?") ? "&" : "?";
  url += `${separator}page%5Bsize%5D=${pageSize}`; // page[size] URL-encoded

  // Same auth fallback strategy as apiRequest: Token → Bearer → no-auth.
  const authVariants: Array<Record<string, string>> = [];
  if (config.token) {
    authVariants.push({ Authorization: `Token ${config.token}` });
    authVariants.push({ Authorization: `Bearer ${config.token}` });
  }
  authVariants.push({});

  // `winningAuth` is determined on the first page and reused for subsequent pages,
  // avoiding the overhead of re-probing auth on every page fetch.
  let winningAuth: Record<string, string> = authVariants[authVariants.length - 1];

  for (let page = 0; page < maxPages && url; page++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      let response: Response | null = null;

      if (page === 0) {
        // First page: try each auth variant in turn to find which one works.
        for (const auth of authVariants) {
          const r = await fetch(url, {
            headers: { Accept: "application/json", ...auth },
            signal: controller.signal,
          });
          // Accept if the response is OK *or* if the error is non-auth
          // (so we surface real errors immediately rather than silently retrying).
          if (r.ok || (r.status !== 401 && r.status !== 403)) {
            response = r;
            winningAuth = auth; // remember the successful variant
            break;
          }
        }
        if (!response) throw new Error(`All auth attempts failed for paginated GET ${url}`);
      } else {
        // Subsequent pages reuse the auth that worked on page 0.
        response = await fetch(url, {
          headers: { Accept: "application/json", ...winningAuth },
          signal: controller.signal,
        });
      }

      if (!response.ok) {
        // On page 0 a failure is fatal; on later pages we stop gracefully.
        if (page === 0) throw new Error(`HTTP ${response.status} on ${url}`);
        break;
      }

      const data: unknown = await response.json();

      // Normalise the response: the API may return a raw array, an
      // `{ items: [] }` envelope, or (rarely) a single object.
      const items: T[] = Array.isArray(data)
        ? data
        : (data as Record<string, unknown>).items
          ? ((data as Record<string, unknown>).items as T[])
          : [data as T];
      all.push(...items);

      // Inspect the Link header for the next-page URL.
      const linkHeader: string = response.headers.get("Link") || "";
      const linkMatch: RegExpMatchArray | null = linkHeader.match(/<([^>]+)>;\s*rel="next"/);

      if (linkMatch) {
        const nextUrl: string = linkMatch[1];
        // Some servers return a full URL; others return just the path.
        url = nextUrl.startsWith("http") ? nextUrl : `${API_BASE}${nextUrl}`;
      } else {
        // No "next" link means we've reached the last page.
        url = null;
      }
    } finally {
      clearTimeout(timer); // Always clear, even if we threw or broke early.
    }
  }

  return all;
}

// ---------------------------------------------------------------------------
// MagicLab URL builder – generates deep-link URLs into the web UI
// ---------------------------------------------------------------------------

/**
 * Build a MagicLab web-UI URL.
 * If `elementId` is provided, the URL includes a `?node=element_<id>` anchor
 * that opens the viewer directly at that element.
 */
function magiclabUrl(projectId: string, elementId?: string): string {
  const base = `${config.magiclabBaseUrl}/project/${projectId}`;
  return elementId ? `${base}?node=element_${elementId}` : base;
}

// ---------------------------------------------------------------------------
// JSON result helpers – keep all tool responses in a consistent shape
// ---------------------------------------------------------------------------

/**
 * Wrap any data value as a successful MCP tool response.
 * MCP expects `{ content: [{ type: "text", text: string }] }`.
 */
function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

/**
 * Return a structured error response instead of throwing.
 * Setting `isError: true` tells the MCP client the tool call failed.
 */
function errorResult(message: string) {
  return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}

// ---------------------------------------------------------------------------
// Constraint normalisation – TWC requires `value` as an array, not a string
// ---------------------------------------------------------------------------

/**
 * Normalise a query constraint object so it conforms to the TWC API contract.
 *
 * TWC's query engine expects `value` to always be an **array** of strings
 * (e.g. `["RequirementUsage"]`).  If a caller passes a bare string we wrap
 * it automatically, preventing confusing 400 errors.
 *
 * Recursively descends into CompositeConstraint children so nested
 * constraints are also normalised.
 */
function normalizeConstraint(c: Record<string, unknown>): Record<string, unknown> {
  const out = { ...c }; // shallow copy so we don't mutate the caller's object

  // Wrap bare string values in an array.
  if (out.value !== undefined && typeof out.value === "string") {
    out.value = [out.value];
  }

  // Recurse into CompositeConstraint children (the `constraint` array).
  if (Array.isArray(out.constraint)) {
    out.constraint = (out.constraint as Record<string, unknown>[]).map(normalizeConstraint);
  }

  return out;
}

// ---------------------------------------------------------------------------
// SysMLv2MCPServer class – the core server that owns all tool registrations
// ---------------------------------------------------------------------------

/**
 * Encapsulates the MCP server instance and all tool registration logic.
 *
 * Tool groups map 1-to-1 with SysML v2 API service categories so it's
 * easy to find and extend any particular section.
 */
class SysMLv2MCPServer {
  /** The underlying MCP SDK server; exposed publicly so tests can inspect it. */
  public server: McpServer;

  constructor() {
    // Create the MCP server with a name and version that clients will display.
    this.server = new McpServer({
      name: "sysmlv2-mcp-server",
      version: "1.0.0",
    });
    // Register every tool group up front; order doesn't affect behaviour.
    this.registerAllTools();
  }

  // =========================================================================
  // Tool registration  – grouped by service category
  // =========================================================================

  /** Register all tool groups in sequence. */
  private registerAllTools(): void {
    this.registerProjectTools();     // CRUD for projects
    this.registerCommitTools();      // Commit history and diffs
    this.registerBranchTools();      // Branch management + merges
    this.registerTagTools();         // Immutable snapshot tags
    this.registerElementTools();     // Navigate model elements
    this.registerQueryTools();       // Ad-hoc + saved queries
    this.registerEvaluationTools();  // Parametric computation
    this.registerConvenienceTools(); // Requirements, views, MagicLab
    log("INFO", "All tools registered");
  }

  // -----------------------------------------------------------------------
  // 1. PROJECT SERVICES
  //    CRUD operations on top-level SysML v2 projects.
  // -----------------------------------------------------------------------

  private registerProjectTools(): void {

    // --- List all projects ---------------------------------------------------
    this.server.registerTool(
      "sysmlv2_get_projects",
      {
        title: "List Projects",
        description:
          "Retrieve all SysML v2 projects from the server. Returns project IDs, names, descriptions, and default branch info.",
        inputSchema: {}, // No parameters — returns everything
        annotations: {
          readOnlyHint: true,    // Does not modify state
          destructiveHint: false,
          idempotentHint: true,  // Safe to call multiple times
          openWorldHint: true,   // May return different results over time
        },
      },
      async () => {
        const projects = await apiRequest<unknown[]>("/api/projects");
        // Normalise: API should always return an array, but guard just in case.
        const list = Array.isArray(projects) ? projects : [];
        return jsonResult({ count: list.length, projects: list });
      },
    );

    // --- Get a single project by UUID ----------------------------------------
    this.server.registerTool(
      "sysmlv2_get_project",
      {
        title: "Get Project",
        description: "Retrieve a single SysML v2 project by its ID.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id }) => {
        const project = await apiRequest(`/api/projects/${project_id}`);
        return jsonResult(project);
      },
    );

    // --- Create a new project -------------------------------------------------
    this.server.registerTool(
      "sysmlv2_create_project",
      {
        title: "Create Project",
        description:
          "Create a new SysML v2 project. Provide a name and optional description.",
        inputSchema: {
          name: z.string().describe("Project name"),
          description: z.string().optional().describe("Project description"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async ({ name, description }) => {
        // TWC requires the `@type` discriminator in every JSON body.
        const body: Record<string, unknown> = { name, "@type": "Project" };
        if (description) body.description = description;
        const result = await apiRequest("/api/projects", { method: "POST", body });
        return jsonResult(result);
      },
    );

    // --- Update an existing project -------------------------------------------
    this.server.registerTool(
      "sysmlv2_update_project",
      {
        title: "Update Project",
        description: "Update an existing project's name and/or description.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          name: z.string().optional().describe("New project name"),
          description: z.string().optional().describe("New description"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, name, description }) => {
        const body: Record<string, unknown> = { "@type": "Project" };
        // Only include fields the caller actually provided (partial update).
        if (name !== undefined) body.name = name;
        if (description !== undefined) body.description = description;
        const result = await apiRequest(`/api/projects/${project_id}`, {
          method: "PUT",
          body,
        });
        return jsonResult(result);
      },
    );

    // --- Delete a project (irreversible) -------------------------------------
    this.server.registerTool(
      "sysmlv2_delete_project",
      {
        title: "Delete Project",
        description: "Delete a SysML v2 project by its ID. This is destructive and irreversible.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,  // ⚠️ Irreversible — flags the tool as dangerous in UI
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      async ({ project_id }) => {
        const result = await apiRequest(`/api/projects/${project_id}`, {
          method: "DELETE",
        });
        return jsonResult({ deleted: true, project_id, result });
      },
    );
  }

  // -----------------------------------------------------------------------
  // 2. COMMIT SERVICES
  //    Inspect commit history, create new commits, diff between snapshots.
  // -----------------------------------------------------------------------

  private registerCommitTools(): void {

    // --- List all commits for a project --------------------------------------
    this.server.registerTool(
      "sysmlv2_get_commits",
      {
        title: "List Commits",
        description: "Retrieve all commits for a project.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id }) => {
        const commits = await apiRequest<unknown[]>(
          `/api/projects/${project_id}/commits`,
        );
        const list = Array.isArray(commits) ? commits : [];
        return jsonResult({ count: list.length, commits: list });
      },
    );

    // --- Get a specific commit by UUID ---------------------------------------
    this.server.registerTool(
      "sysmlv2_get_commit",
      {
        title: "Get Commit",
        description: "Retrieve a specific commit by ID.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Commit UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id }) => {
        const commit = await apiRequest(
          `/api/projects/${project_id}/commits/${commit_id}`,
        );
        return jsonResult(commit);
      },
    );

    // --- Create a new commit -------------------------------------------------
    this.server.registerTool(
      "sysmlv2_create_commit",
      {
        title: "Create Commit",
        description:
          "Create a new commit in a project. Optionally specify a branch and change set.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          branch_id: z
            .string()
            .optional()
            .describe("Branch UUID to commit to"),
          description: z.string().optional().describe("Commit description"),
          change: z
            .array(z.record(z.unknown()))
            .optional()
            .describe("Array of DataVersion change objects"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async ({ project_id, branch_id, description, change }) => {
        const body: Record<string, unknown> = { "@type": "Commit" };
        if (description) body.description = description;
        if (change) body.change = change; // DataVersion change set for model mutations

        // branchId is passed as a query param, not in the body.
        const qp: Record<string, string> = {};
        if (branch_id) qp.branchId = branch_id;

        const result = await apiRequest(`/api/projects/${project_id}/commits`, {
          method: "POST",
          body,
          queryParams: Object.keys(qp).length > 0 ? qp : undefined,
        });
        return jsonResult(result);
      },
    );

    // --- Diff two commits ----------------------------------------------------
    this.server.registerTool(
      "sysmlv2_diff_commits",
      {
        title: "Diff Commits",
        description:
          "Compare two commits and return differences. Shows ADDED, UPDATED, and/or DELETED elements.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Target commit UUID"),
          base_commit_id: z.string().describe("Base commit UUID to diff against"),
          change_types: z
            .string()
            .optional()
            .describe(
              "Comma-separated filter: 'ADDED', 'UPDATED', 'DELETED'",
            ),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id, base_commit_id, change_types }) => {
        // `baseCommitId` is a required query param; changeTypes is optional.
        const qp: Record<string, string> = { baseCommitId: base_commit_id };
        if (change_types) qp.changeTypes = change_types;
        const diff = await apiRequest(
          `/api/projects/${project_id}/commits/${commit_id}/diff`,
          { queryParams: qp },
        );
        return jsonResult(diff);
      },
    );

    // --- Get the full change set for a commit --------------------------------
    this.server.registerTool(
      "sysmlv2_get_commit_changes",
      {
        title: "Get Commit Changes",
        description: "Retrieve the change set for a specific commit.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Commit UUID"),
          change_types: z
            .string()
            .optional()
            .describe(
              "Comma-separated filter: 'ADDED', 'UPDATED', 'DELETED'",
            ),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id, change_types }) => {
        const qp: Record<string, string> = {};
        if (change_types) qp.changeTypes = change_types;
        const changes = await apiRequest(
          `/api/projects/${project_id}/commits/${commit_id}/changes`,
          { queryParams: Object.keys(qp).length > 0 ? qp : undefined },
        );
        return jsonResult(changes);
      },
    );

    // --- Get a specific change record by UUID --------------------------------
    this.server.registerTool(
      "sysmlv2_get_commit_change",
      {
        title: "Get Commit Change by ID",
        description: "Retrieve a specific change record within a commit.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Commit UUID"),
          change_id: z.string().describe("Change UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id, change_id }) => {
        const change = await apiRequest(
          `/api/projects/${project_id}/commits/${commit_id}/changes/${change_id}`,
        );
        return jsonResult(change);
      },
    );
  }

  // -----------------------------------------------------------------------
  // 3. BRANCH SERVICES
  //    Create, inspect, delete, and merge branches.
  // -----------------------------------------------------------------------

  private registerBranchTools(): void {

    // --- List all branches for a project -------------------------------------
    this.server.registerTool(
      "sysmlv2_get_branches",
      {
        title: "List Branches",
        description: "List all branches for a project.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id }) => {
        const branches = await apiRequest<unknown[]>(
          `/api/projects/${project_id}/branches`,
        );
        const list = Array.isArray(branches) ? branches : [];
        return jsonResult({ count: list.length, branches: list });
      },
    );

    // --- Get a specific branch by UUID ---------------------------------------
    this.server.registerTool(
      "sysmlv2_get_branch",
      {
        title: "Get Branch",
        description: "Retrieve a specific branch by ID.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          branch_id: z.string().describe("Branch UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, branch_id }) => {
        const branch = await apiRequest(
          `/api/projects/${project_id}/branches/${branch_id}`,
        );
        return jsonResult(branch);
      },
    );

    // --- Create a new branch -------------------------------------------------
    this.server.registerTool(
      "sysmlv2_create_branch",
      {
        title: "Create Branch",
        description: "Create a new branch in a project.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          name: z.string().describe("Branch name"),
          description: z.string().optional().describe("Branch description"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async ({ project_id, name, description }) => {
        const body: Record<string, unknown> = { "@type": "Branch", name };
        if (description) body.description = description;
        const result = await apiRequest(`/api/projects/${project_id}/branches`, {
          method: "POST",
          body,
        });
        return jsonResult(result);
      },
    );

    // --- Delete a branch (irreversible) --------------------------------------
    this.server.registerTool(
      "sysmlv2_delete_branch",
      {
        title: "Delete Branch",
        description: "Delete a branch from a project. Destructive and irreversible.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          branch_id: z.string().describe("Branch UUID"),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      },
      async ({ project_id, branch_id }) => {
        const result = await apiRequest(
          `/api/projects/${project_id}/branches/${branch_id}`,
          { method: "DELETE" },
        );
        return jsonResult({ deleted: true, branch_id, result });
      },
    );

    // --- Merge a source commit into a target branch --------------------------
    this.server.registerTool(
      "sysmlv2_merge_branch",
      {
        title: "Merge Branch",
        description:
          "Merge a source commit into a target branch. Returns the merge commit and any conflicts.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          target_branch_id: z.string().describe("Target branch UUID"),
          source_commit_id: z.string().describe("Source commit UUID to merge"),
          description: z.string().optional().describe("Merge description"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async ({ project_id, target_branch_id, source_commit_id, description }) => {
        // Merge parameters are passed as query params per the TWC API spec.
        const qp: Record<string, string> = { sourceCommitId: source_commit_id };
        if (description) qp.description = description;
        const result = await apiRequest(
          `/api/projects/${project_id}/branches/${target_branch_id}/merge`,
          { method: "POST", queryParams: qp },
        );
        return jsonResult(result);
      },
    );
  }

  // -----------------------------------------------------------------------
  // 4. TAG SERVICES
  //    Tags are immutable named pointers to specific commits (like Git tags).
  // -----------------------------------------------------------------------

  private registerTagTools(): void {

    // --- List all tags for a project -----------------------------------------
    this.server.registerTool(
      "sysmlv2_get_tags",
      {
        title: "List Tags",
        description: "List all tags for a project.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id }) => {
        const tags = await apiRequest<unknown[]>(
          `/api/projects/${project_id}/tags`,
        );
        const list = Array.isArray(tags) ? tags : [];
        return jsonResult({ count: list.length, tags: list });
      },
    );

    // --- Get a specific tag by UUID ------------------------------------------
    this.server.registerTool(
      "sysmlv2_get_tag",
      {
        title: "Get Tag",
        description: "Retrieve a specific tag by ID.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          tag_id: z.string().describe("Tag UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, tag_id }) => {
        const tag = await apiRequest(
          `/api/projects/${project_id}/tags/${tag_id}`,
        );
        return jsonResult(tag);
      },
    );

    // --- Create a tag pointing at a specific commit ---------------------------
    this.server.registerTool(
      "sysmlv2_create_tag",
      {
        title: "Create Tag",
        description:
          "Create a new tag pointing to a specific commit in a project.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          name: z.string().describe("Tag name"),
          description: z.string().optional().describe("Tag description"),
          referenced_commit_id: z
            .string()
            .describe("Commit UUID this tag references"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async ({ project_id, name, description, referenced_commit_id }) => {
        // The `referencedCommit` uses a JSON-LD `@id` reference pattern.
        const body: Record<string, unknown> = {
          name,
          "@type": "Tag",
          referencedCommit: { "@id": referenced_commit_id },
        };
        if (description) body.description = description;
        const result = await apiRequest(`/api/projects/${project_id}/tags`, {
          method: "POST",
          body,
        });
        return jsonResult(result);
      },
    );

    // --- Delete a tag (irreversible) -----------------------------------------
    this.server.registerTool(
      "sysmlv2_delete_tag",
      {
        title: "Delete Tag",
        description: "Delete a tag from a project.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          tag_id: z.string().describe("Tag UUID"),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      },
      async ({ project_id, tag_id }) => {
        const result = await apiRequest(
          `/api/projects/${project_id}/tags/${tag_id}`,
          { method: "DELETE" },
        );
        return jsonResult({ deleted: true, tag_id, result });
      },
    );
  }

  // -----------------------------------------------------------------------
  // 5. ELEMENT NAVIGATION SERVICES
  //    Browse model elements, root namespaces, and element relationships.
  // -----------------------------------------------------------------------

  private registerElementTools(): void {

    // --- Get paginated elements for a commit ---------------------------------
    this.server.registerTool(
      "sysmlv2_get_elements",
      {
        title: "Get Elements",
        description:
          "Retrieve elements for a commit with pagination. Defaults to 5 pages of 100 elements. Use page_size/max_pages to control, or use execute_query for filtered results on large models.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Commit UUID"),
          page_size: z.number().optional().describe("Elements per page (default 100, max 500)"),
          max_pages: z.number().optional().describe("Max pages to fetch (default 5, use -1 for all)"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id, page_size, max_pages }) => {
        // Cap page size at 500 to respect TWC server-side limits.
        const ps = Math.min(page_size || 100, 500);
        // -1 is a sentinel meaning "fetch everything" (up to paginatedGet's maxPages cap).
        const mp = max_pages === -1 ? 100 : (max_pages || 5);

        const elements = await paginatedGet(
          `/api/projects/${project_id}/commits/${commit_id}/elements`,
          ps,
          mp,
        );

        return jsonResult({
          count: elements.length,
          project_id,
          commit_id,
          // Warn the caller if the result was likely truncated.
          note: elements.length >= ps * mp
            ? "Result may be truncated. Increase max_pages or use execute_query for filtered results."
            : undefined,
          elements,
        });
      },
    );

    // --- Get a single element by UUID ----------------------------------------
    this.server.registerTool(
      "sysmlv2_get_element",
      {
        title: "Get Element by ID",
        description:
          "Retrieve detailed information for a specific element including all properties and metadata.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Commit UUID"),
          element_id: z.string().describe("Element UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id, element_id }) => {
        const element = await apiRequest(
          `/api/projects/${project_id}/commits/${commit_id}/elements/${element_id}`,
        );
        return jsonResult(element);
      },
    );

    // --- Get root (top-level) elements ---------------------------------------
    this.server.registerTool(
      "sysmlv2_get_roots",
      {
        title: "Get Root Elements",
        description:
          "Retrieve root elements (top-level Namespaces/Packages) for a commit. Use as entry point to traverse the model hierarchy.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Commit UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id }) => {
        const roots = await apiRequest<unknown[]>(
          `/api/projects/${project_id}/commits/${commit_id}/roots`,
        );
        const list = Array.isArray(roots) ? roots : [];

        return jsonResult({
          count: list.length,
          project_id,
          commit_id,
          // Project only the most useful fields for a navigation summary.
          roots: list.map((r: unknown) => {
            const rec = r as Record<string, unknown>;
            return {
              "@id": rec["@id"],
              "@type": rec["@type"],
              // `declaredName` is the preferred SysML field; `name` is a fallback.
              name: rec.name || rec.declaredName,
              qualifiedName: rec.qualifiedName,
            };
          }),
        });
      },
    );

    // --- Get relationships for an element ------------------------------------
    this.server.registerTool(
      "sysmlv2_get_element_relationships",
      {
        title: "Get Element Relationships",
        description:
          "Retrieve relationships for a specific element. Use direction to filter: BOTH, IN, or OUT. Allows traversing the element graph one level at a time.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Commit UUID"),
          element_id: z.string().describe("Element UUID"),
          direction: z
            .enum(["BOTH", "IN", "OUT"])
            .default("BOTH")
            .describe("Relationship direction filter"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id, element_id, direction }) => {
        const rels = await apiRequest<unknown[]>(
          `/api/projects/${project_id}/commits/${commit_id}/elements/${element_id}/relationships`,
          { queryParams: { direction } }, // direction is an enum: BOTH | IN | OUT
        );
        const list = Array.isArray(rels) ? rels : [];
        return jsonResult({
          element_id,
          direction,
          count: list.length,
          relationships: list,
        });
      },
    );
  }

  // -----------------------------------------------------------------------
  // 6. QUERY SERVICES
  //    Create, save, execute, and delete server-side element queries.
  //    Queries use PrimitiveConstraint / CompositeConstraint JSON bodies.
  // -----------------------------------------------------------------------

  private registerQueryTools(): void {

    // --- List all saved queries for a project --------------------------------
    this.server.registerTool(
      "sysmlv2_get_queries",
      {
        title: "List Queries",
        description: "List all saved queries for a project.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id }) => {
        const queries = await apiRequest<unknown[]>(
          `/api/projects/${project_id}/queries`,
        );
        const list = Array.isArray(queries) ? queries : [];
        return jsonResult({ count: list.length, queries: list });
      },
    );

    // --- Get a specific saved query by UUID ----------------------------------
    this.server.registerTool(
      "sysmlv2_get_query",
      {
        title: "Get Query",
        description: "Retrieve a specific saved query by ID.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          query_id: z.string().describe("Query UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, query_id }) => {
        const query = await apiRequest(
          `/api/projects/${project_id}/queries/${query_id}`,
        );
        return jsonResult(query);
      },
    );

    // --- Create and persist a new named query --------------------------------
    this.server.registerTool(
      "sysmlv2_create_query",
      {
        title: "Create Query",
        description:
          "Create and save a new query. A Query uses select/where with PrimitiveConstraint or CompositeConstraint to filter elements.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          name: z.string().optional().describe("Query name"),
          description: z.string().optional().describe("Query description"),
          select: z
            .array(z.string())
            .optional()
            .describe("Fields to select"),
          where: z
            .record(z.unknown())
            .optional()
            .describe(
              "Constraint object (PrimitiveConstraint or CompositeConstraint)",
            ),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async ({ project_id, name, description, select, where }) => {
        const body: Record<string, unknown> = {};
        if (name) body.name = name;
        if (description) body.description = description;
        if (select) body.select = select;
        // normalizeConstraint ensures `value` fields are arrays, as TWC requires.
        if (where) body.where = normalizeConstraint(where as Record<string, unknown>);
        const result = await apiRequest(`/api/projects/${project_id}/queries`, {
          method: "POST",
          body,
        });
        return jsonResult(result);
      },
    );

    // --- Update a saved query (partial update) --------------------------------
    this.server.registerTool(
      "sysmlv2_update_query",
      {
        title: "Update Query",
        description: "Update an existing saved query.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          query_id: z.string().describe("Query UUID"),
          name: z.string().optional().describe("Updated name"),
          description: z.string().optional().describe("Updated description"),
          select: z.array(z.string()).optional().describe("Updated select fields"),
          where: z
            .record(z.unknown())
            .optional()
            .describe("Updated constraint object"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, query_id, name, description, select, where }) => {
        const body: Record<string, unknown> = {};
        // `!== undefined` check preserves empty-string / null updates.
        if (name !== undefined) body.name = name;
        if (description !== undefined) body.description = description;
        if (select !== undefined) body.select = select;
        if (where !== undefined) body.where = normalizeConstraint(where as Record<string, unknown>);
        const result = await apiRequest(
          `/api/projects/${project_id}/queries/${query_id}`,
          { method: "PUT", body },
        );
        return jsonResult(result);
      },
    );

    // --- Delete a saved query ------------------------------------------------
    this.server.registerTool(
      "sysmlv2_delete_query",
      {
        title: "Delete Query",
        description: "Delete a saved query.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          query_id: z.string().describe("Query UUID"),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      },
      async ({ project_id, query_id }) => {
        const result = await apiRequest(
          `/api/projects/${project_id}/queries/${query_id}`,
          { method: "DELETE" },
        );
        return jsonResult({ deleted: true, query_id, result });
      },
    );

    // --- Execute an ad-hoc (inline) query ------------------------------------
    this.server.registerTool(
      "sysmlv2_execute_query",
      {
        title: "Execute Query",
        description:
          "Execute an ad-hoc query against a project. Provide a constraint body. Optionally scope to a specific commit.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z
            .string()
            .optional()
            .describe("Optional commit UUID to scope query"),
          select: z.array(z.string()).optional().describe("Fields to select"),
          where: z
            .record(z.unknown())
            .optional()
            .describe("Constraint object"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id, select, where }) => {
        const body: Record<string, unknown> = {};
        if (select) body.select = select;
        if (where) body.where = normalizeConstraint(where as Record<string, unknown>);

        // commitId is optional; omitting it queries the latest commit on HEAD.
        const qp: Record<string, string> = {};
        if (commit_id) qp.commitId = commit_id;

        const result = await apiRequest(
          `/api/projects/${project_id}/query-results`,
          {
            method: "POST",
            body,
            queryParams: Object.keys(qp).length > 0 ? qp : undefined,
          },
        );
        return jsonResult(result);
      },
    );

    // --- Execute a previously saved query by UUID ----------------------------
    this.server.registerTool(
      "sysmlv2_execute_query_by_id",
      {
        title: "Execute Saved Query",
        description: "Execute a previously saved query by its ID. Optionally scope to a specific commit.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          query_id: z.string().describe("Query UUID"),
          commit_id: z
            .string()
            .optional()
            .describe("Optional commit UUID to scope the query results to a specific snapshot"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, query_id, commit_id }) => {
        const qp: Record<string, string> = {};
        if (commit_id) qp.commitId = commit_id;
        const result = await apiRequest(
          `/api/projects/${project_id}/queries/${query_id}/results`,
          { queryParams: Object.keys(qp).length > 0 ? qp : undefined },
        );
        return jsonResult(result);
      },
    );
  }

  // -----------------------------------------------------------------------
  // 7. EVALUATION SERVICES
  //    Parametric computation — feed input values, get output quantities.
  //    Timeout is increased to 120 s because evaluations can be slow.
  // -----------------------------------------------------------------------

  private registerEvaluationTools(): void {

    // --- Evaluate at project HEAD --------------------------------------------
    this.server.registerTool(
      "sysmlv2_evaluate",
      {
        title: "Evaluate (Project)",
        description:
          "Evaluate SysML v2 parametric models at the project level. Set input values, retrieve computed outputs, and evaluate expressions. Perfect for mass rollups, cost analyses, and parametric calculations.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          context: z
            .string()
            .describe(
              "Context path, e.g. \"SpacecraftMassRollup::spaceCraft\"",
            ),
          inputs: z
            .record(z.number())
            .optional()
            .describe(
              'Map of input property paths to numeric values, e.g. {"propulsion.thruster.me": 10}',
            ),
          outputs: z
            .array(z.string())
            .optional()
            .describe(
              "Output property paths to retrieve. Empty = all outputs.",
            ),
          expressions: z
            .array(z.string())
            .optional()
            .describe('Math expressions to evaluate, e.g. ["1+1"]'),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, context, inputs, outputs, expressions }) => {
        // Build the evaluation body; default empty collections so the body is always valid.
        const body: Record<string, unknown> = {
          inputs: inputs || {},
          outputs: outputs || [],
          expressions: expressions || [],
        };
        const result = await apiRequest(
          `/api/projects/${project_id}/evaluate`,
          {
            method: "POST",
            body,
            queryParams: { context }, // context is a dotted path string, not an ID
            timeout: 120_000,         // evaluation can be compute-intensive; 2-minute timeout
          },
        );
        return jsonResult({ project_id, context, evaluation_result: result });
      },
    );

    // --- Evaluate at a specific commit snapshot ------------------------------
    this.server.registerTool(
      "sysmlv2_evaluate_commit",
      {
        title: "Evaluate (Commit)",
        description:
          "Evaluate parametric models at a specific commit. Same as evaluate but scoped to a commit snapshot.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Commit UUID"),
          context: z.string().describe("Context path"),
          inputs: z.record(z.number()).optional().describe("Input values map"),
          outputs: z
            .array(z.string())
            .optional()
            .describe("Output paths"),
          expressions: z
            .array(z.string())
            .optional()
            .describe("Expressions to evaluate"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({
        project_id,
        commit_id,
        context,
        inputs,
        outputs,
        expressions,
      }) => {
        const body: Record<string, unknown> = {
          inputs: inputs || {},
          outputs: outputs || [],
          expressions: expressions || [],
        };
        const result = await apiRequest(
          `/api/projects/${project_id}/commits/${commit_id}/evaluate`,
          {
            method: "POST",
            body,
            queryParams: { context },
            timeout: 120_000, // same extended timeout as project-level evaluation
          },
        );
        return jsonResult({
          project_id,
          commit_id,
          context,
          evaluation_result: result,
        });
      },
    );

    // --- Export evaluation results as a table view (commit-scoped) -----------
    this.server.registerTool(
      "sysmlv2_evaluate_commit_table",
      {
        title: "Export Evaluation Table (Commit)",
        description:
          "Export evaluation results as a table view scoped to a specific commit. Same as the project-level table view but pinned to a commit snapshot.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Commit UUID"),
          context: z.string().optional().describe("Context path"),
          params: z
            .string()
            .optional()
            .describe("Comma-separated list of parameter paths to include in the table"),
          title: z.string().optional().describe("Optional title for the table view"),
          verification: z
            .enum(["ALL", "NONE", "FAIL"])
            .optional()
            .describe("Verification filter: ALL | NONE | FAIL (default: FAIL)"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id, context, params, title, verification }) => {
        // All parameters are optional query params; only include the ones provided.
        const qp: Record<string, string> = {};
        if (context) qp.context = context;
        if (params) qp.params = params;
        if (title) qp.title = title;
        if (verification) qp.verification = verification;
        const result = await apiRequest(
          `/api/projects/${project_id}/commits/${commit_id}/evaluate/table-view`,
          { queryParams: Object.keys(qp).length > 0 ? qp : undefined },
        );
        return jsonResult(result);
      },
    );

    // --- Export evaluation results as a table view (project-level HEAD) ------
    this.server.registerTool(
      "sysmlv2_export_evaluation_table",
      {
        title: "Export Evaluation Table",
        description:
          "Export evaluation results as a table view (project level). Returns tabular data suitable for display or spreadsheet export.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          context: z.string().optional().describe("Context path"),
          params: z
            .string()
            .optional()
            .describe("Comma-separated list of parameter paths to include in the table"),
          title: z.string().optional().describe("Optional title for the table view"),
          verification: z
            .enum(["ALL", "NONE", "FAIL"])
            .optional()
            .describe("Verification filter: ALL | NONE | FAIL (default: FAIL)"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, context, params, title, verification }) => {
        const qp: Record<string, string> = {};
        if (context) qp.context = context;
        if (params) qp.params = params;
        if (title) qp.title = title;
        if (verification) qp.verification = verification;
        const result = await apiRequest(
          `/api/projects/${project_id}/evaluate/table-view`,
          { queryParams: Object.keys(qp).length > 0 ? qp : undefined },
        );
        return jsonResult(result);
      },
    );
  }

  // -----------------------------------------------------------------------
  // 8. CONVENIENCE TOOLS
  //    Higher-level tools built on top of the query API:
  //    requirements, views, and MagicLab deep-links.
  // -----------------------------------------------------------------------

  private registerConvenienceTools(): void {

    // --- Get all RequirementUsage elements -----------------------------------
    this.server.registerTool(
      "sysmlv2_get_requirements",
      {
        title: "Get Requirements",
        description:
          "Retrieve all RequirementUsage elements from a project commit using server-side query. Returns requirement names, IDs, text, and reqId fields.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Commit UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id }) => {
        // Use a server-side query to avoid fetching all elements client-side.
        // PrimitiveConstraint filters by @type = "RequirementUsage".
        const body: Record<string, unknown> = {
          select: ["@id", "@type", "name", "declaredName", "qualifiedName", "elementId", "text", "reqId"],
          where: {
            "@type": "PrimitiveConstraint",
            property: "@type",
            operator: "=",
            value: ["RequirementUsage"], // must be an array per TWC spec
          },
        };
        const qp: Record<string, string> = {};
        if (commit_id) qp.commitId = commit_id;

        const requirements = await apiRequest<unknown[]>(
          `/api/projects/${project_id}/query-results`,
          {
            method: "POST",
            body,
            queryParams: Object.keys(qp).length > 0 ? qp : undefined,
          },
        );
        const list = Array.isArray(requirements) ? requirements : [];
        return jsonResult({
          count: list.length,
          project_id,
          commit_id,
          requirements: list,
        });
      },
    );

    // --- Get all ViewUsage elements (with MagicLab deep-links) ---------------
    this.server.registerTool(
      "sysmlv2_get_views",
      {
        title: "Get Views",
        description:
          "Retrieve all ViewUsage elements (diagrams/views) from a project commit using server-side query. Returns view names, descriptions, and clickable URLs to open each view in the MagicLab web interface.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          commit_id: z.string().describe("Commit UUID"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, commit_id }) => {
        // Query for ViewUsage elements — these represent diagrams in the model.
        const body: Record<string, unknown> = {
          select: ["@id", "@type", "name", "declaredName", "qualifiedName", "elementId", "documentation"],
          where: {
            "@type": "PrimitiveConstraint",
            property: "@type",
            operator: "=",
            value: ["ViewUsage"],
          },
        };
        const qp: Record<string, string> = {};
        if (commit_id) qp.commitId = commit_id;

        const results = await apiRequest<Record<string, unknown>[]>(
          `/api/projects/${project_id}/query-results`,
          {
            method: "POST",
            body,
            queryParams: Object.keys(qp).length > 0 ? qp : undefined,
          },
        );
        const list = Array.isArray(results) ? results : [];

        // Shape each view result into a clean object with a MagicLab URL.
        const views = list.map((e) => {
          const elementId = (e["@id"] as string) || "";

          // Extract plain-text description from the `documentation` array.
          // Documentation entries may be strings or objects with a `body` field.
          const docs = e.documentation as unknown[];
          let description = "";
          if (Array.isArray(docs) && docs.length > 0) {
            const first = docs[0] as Record<string, unknown>;
            description =
              typeof first === "string"
                ? first
                : (first?.body as string) || "";
          }

          return {
            "@id": elementId,
            "@type": e["@type"],
            // Prefer `declaredName` (the SysML keyword name) over `name`.
            name: (e.declaredName as string) || (e.name as string) || "Unnamed View",
            qualifiedName: e.qualifiedName || "",
            description,
            // Deep-link URL so users can open the view directly in MagicLab.
            magiclab_url: magiclabUrl(project_id, elementId),
            elementId: e.elementId || "",
          };
        });

        return jsonResult({
          count: views.length,
          project_id,
          commit_id,
          views,
          magiclab_base_url: config.magiclabBaseUrl,
        });
      },
    );

    // --- Generate a MagicLab deep-link URL -----------------------------------
    this.server.registerTool(
      "sysmlv2_open_magiclab",
      {
        title: "Open MagicLab",
        description:
          "Generate a MagicLab web UI URL for a project, optionally navigating to a specific element.",
        inputSchema: {
          project_id: z.string().describe("Project UUID"),
          element_id: z
            .string()
            .optional()
            .describe("Optional element UUID to navigate to"),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ project_id, element_id }) => {
        const url = magiclabUrl(project_id, element_id);
        return jsonResult({
          project_id,
          element_id: element_id || null,
          magiclab_url: url,
          message: `Open this URL to access the project in MagicLab: ${url}`,
        });
      },
    );
  }

  // =========================================================================
  // Transport – choose between STDIO (default) and HTTP
  // =========================================================================

  /**
   * Start the server using the configured transport mode.
   * Defaults to the mode set in the environment (`MCP_TRANSPORT_MODE`).
   */
  async run(
    mode: "stdio" | "http" = config.transportMode,
  ): Promise<void> {
    if (mode === "http") {
      await this.runHTTP(); // Bind to an HTTP port for remote clients
    } else {
      await this.runStdio(); // Talk over stdin/stdout for local clients (e.g., Claude Desktop)
    }
  }

  /** STDIO transport: connect to the MCP SDK's StdioServerTransport. */
  private async runStdio(): Promise<void> {
    log("INFO", "Starting SysML v2 MCP server in STDIO mode");
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    log("INFO", `Connected. Tools registered. API base: ${API_BASE}`);
  }

  /**
   * HTTP transport: spin up an Express server that supports both:
   *   - Streamable HTTP at POST /mcp       (modern MCP clients)
   *   - SSE at GET+POST /sse               (legacy / PLMgpt Gateway)
   */
  private async runHTTP(): Promise<void> {
    const app = express();
    app.use(express.json()); // Parse incoming JSON bodies

    // ---- Streamable HTTP endpoint at /mcp -----------------------------------
    // Each POST spawns a fresh transport so sessions are stateless.
    app.post("/mcp", async (req, res) => {
      log("DEBUG", "Streamable HTTP request received");
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined, // stateless; no session affinity needed
        enableJsonResponse: true,      // return JSON rather than SSE stream
      });
      // Clean up the transport when the client disconnects.
      res.on("close", () => transport.close());
      await this.server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    });

    // ---- SSE endpoint at /sse (legacy / PLMgpt Gateway) ---------------------
    // SSE clients open a long-lived GET connection, then POST messages back.
    // We key active transports by sessionId so concurrent clients don't mix up.
    const activeTransports = new Map<string, SSEServerTransport>();

    // GET /sse – establish a new SSE session.
    app.get("/sse", async (req, res) => {
      log("DEBUG", `SSE connection from ${req.ip}`);

      // Required headers for an SSE stream.
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("Access-Control-Allow-Origin", "*"); // allow cross-origin clients

      const transport = new SSEServerTransport("/sse", res);
      await this.server.connect(transport);
      // Register the transport so POST /sse can route messages to it.
      activeTransports.set(transport.sessionId, transport);

      // Remove the transport when the client closes the connection.
      req.on("close", () => {
        activeTransports.delete(transport.sessionId);
        log("DEBUG", `SSE disconnected: ${transport.sessionId}`);
      });
    });

    // POST /sse – deliver a JSON-RPC message to the correct active session.
    app.post("/sse", async (req, res) => {
      const sessionId = req.query.sessionId as string | undefined;

      // Reject requests that don't identify which session they belong to.
      if (!sessionId) {
        res.status(400).json({ error: "Missing sessionId query parameter" });
        return;
      }

      const transport = activeTransports.get(sessionId);
      if (!transport) {
        res.status(404).json({ error: `No active SSE session: ${sessionId}` });
        return;
      }

      try {
        await transport.handlePostMessage(req, res, req.body);
      } catch (err) {
        log("ERROR", `SSE message handling failed for session ${sessionId}`, err);
        res.status(500).json({ error: "Internal server error" });
      }
    });

    // ---- Health check endpoint at /health -----------------------------------
    // Useful for Docker / Kubernetes liveness probes.
    app.get("/health", (_req, res) => {
      res.json({
        status: "ok",
        server: "sysmlv2-mcp-server",
        api_base: API_BASE,
        token_configured: !!config.token, // boolean: whether a token is set (not the token itself)
      });
    });

    // Start listening and log all available endpoints.
    app.listen(config.httpPort, () => {
      log(
        "INFO",
        `SysML v2 MCP server running on HTTP port ${config.httpPort}`,
      );
      log("INFO", `  Streamable HTTP: POST http://localhost:${config.httpPort}/mcp`);
      log("INFO", `  SSE:             GET  http://localhost:${config.httpPort}/sse`);
      log("INFO", `  Health:          GET  http://localhost:${config.httpPort}/health`);
      log("INFO", `  API base: ${API_BASE}`);
    });
  }
}

// ---------------------------------------------------------------------------
// Instantiation & export
// ---------------------------------------------------------------------------

// Singleton instance — shared by both the auto-run path and importers.
const mcpServer = new SysMLv2MCPServer();

// Export both the class (for testing / subclassing) and the singleton instance.
export { SysMLv2MCPServer, mcpServer };

// ---------------------------------------------------------------------------
// Auto-run: start the server when this file is executed directly.
//           When imported as a module, the server is NOT started automatically.
// ---------------------------------------------------------------------------

/**
 * Detect whether this file is the entry point.
 *
 * We compare `import.meta.url` against `process.argv[1]` in both Unix
 * (forward-slash) and Windows (back-slash) formats so the check works
 * cross-platform.
 */
const isMainModule =
  import.meta.url === `file://${process.argv[1]}` ||
  import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, "/")}`;

if (isMainModule) {
  // Kick off the server and surface any fatal startup errors clearly.
  mcpServer.run().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
  });
}
