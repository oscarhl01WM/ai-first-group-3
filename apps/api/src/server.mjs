import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { createWeeklyPlanService, InvalidGeneratedPlanError, NoUsableProductsError } from "./core-logic/weekly-plans/generate-weekly-plan.mjs";
import { RequestValidationError } from "./core-logic/weekly-plans/request-validation.mjs";
import { ProductCatalogError } from "./core-logic/weekly-plans/product-catalog.mjs";
import { OpenAIConfigurationError, OpenAIRequestError } from "./core-logic/weekly-plans/openai-client.mjs";

const MAX_BODY_BYTES = 32 * 1024;

function normalizeBackendPath(value) {
  const candidate = (value || "/api").trim().replace(/\/+$/, "");
  if (!candidate.startsWith("/") || candidate.includes("..")) throw new Error("APP_BACKEND_PATH debe ser una ruta absoluta segura.");
  return candidate || "/api";
}

function setResponseHeaders(request, response, allowedOrigin) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Vary", "Origin");
  if (request.headers.origin && request.headers.origin === allowedOrigin) {
    response.setHeader("Access-Control-Allow-Origin", allowedOrigin);
    response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request) {
  if (!String(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
    const error = new Error("Se requiere Content-Type application/json.");
    error.status = 415;
    error.code = "unsupported_media_type";
    throw error;
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error("El cuerpo de la solicitud excede el límite permitido.");
      error.status = 413;
      error.code = "request_too_large";
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("El cuerpo no contiene JSON válido.");
    error.status = 400;
    error.code = "invalid_json";
    throw error;
  }
}

function errorResponse(error) {
  if (error instanceof RequestValidationError) {
    return { status: 400, body: { error: { code: "invalid_request", message: error.message, issues: error.issues } } };
  }
  if (error instanceof OpenAIConfigurationError) {
    return { status: 503, body: { error: { code: "llm_not_configured", message: error.message } } };
  }
  if (error instanceof OpenAIRequestError) {
    const details = error.status ? { providerStatus: error.status } : {};
    return { status: 502, body: { error: { code: "llm_request_failed", message: error.message, ...details } } };
  }
  if (error instanceof InvalidGeneratedPlanError) {
    return { status: 502, body: { error: { code: "invalid_model_output", message: error.message, issues: error.issues } } };
  }
  if (error instanceof NoUsableProductsError) {
    return { status: 422, body: { error: { code: "no_usable_products", message: error.message } } };
  }
  if (error instanceof ProductCatalogError) {
    return { status: 500, body: { error: { code: "product_catalog_invalid", message: error.message, issues: error.details } } };
  }
  if (error.status && error.code) {
    return { status: error.status, body: { error: { code: error.code, message: error.message } } };
  }
  return { status: 500, body: { error: { code: "internal_error", message: "No se pudo generar el plan semanal." } } };
}

export function createApiServer({ weeklyPlanService = createWeeklyPlanService(), env = process.env } = {}) {
  const backendPath = normalizeBackendPath(env.APP_BACKEND_PATH || "/api");
  const endpointPath = backendPath + "/weekly-plans";
  const allowedOrigin = env.APP_FRONTEND_ORIGIN || "http://localhost:8000";

  return createServer(async (request, response) => {
    setResponseHeaders(request, response, allowedOrigin);
    const path = new URL(request.url || "/", "http://localhost").pathname;

    if (request.method === "OPTIONS" && path === endpointPath) {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method !== "POST" || path !== endpointPath) {
      sendJson(response, 404, { error: { code: "not_found", message: "Endpoint no encontrado." } });
      return;
    }

    try {
      const body = await readJsonBody(request);
      const result = await weeklyPlanService(body);
      sendJson(response, 200, result);
    } catch (error) {
      const mapped = errorResponse(error);
      sendJson(response, mapped.status, mapped.body);
    }
  });
}

function startServer() {
  const server = createApiServer();
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "127.0.0.1";
  server.listen(port, host, () => {
    process.stdout.write("Munch CR API escuchando en http://" + host + ":" + port + (process.env.APP_BACKEND_PATH || "/api") + "/weekly-plans\n");
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startServer();
