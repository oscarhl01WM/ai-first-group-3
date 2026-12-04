const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
const DEFAULT_MODEL = "gpt-4o-mini";

export class OpenAIConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "OpenAIConfigurationError";
  }
}

export class OpenAIRequestError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = "OpenAIRequestError";
    this.status = status;
  }
}

function extractOutputText(response) {
  if (typeof response.output_text === "string" && response.output_text) return response.output_text;
  const content = (response.output || []).flatMap(item => Array.isArray(item.content) ? item.content : []);
  if (content.some(item => item.type === "refusal")) throw new OpenAIRequestError("El modelo rechazó generar el plan.");
  const text = content.filter(item => item.type === "output_text" && typeof item.text === "string").map(item => item.text).join("");
  if (!text) throw new OpenAIRequestError("El proveedor no devolvió una respuesta JSON completa.");
  return text;
}

export async function generateStructuredPlan({ instructions, input, schema, env = process.env, fetchImpl = globalThis.fetch }) {
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) throw new OpenAIConfigurationError("Falta configurar OPENAI_API_KEY en el entorno del backend.");
  if (typeof fetchImpl !== "function") throw new OpenAIConfigurationError("El runtime no tiene fetch disponible.");

  let response;
  try {
    response = await fetchImpl(OPENAI_RESPONSES_URL, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: env.OPENAI_MODEL || DEFAULT_MODEL,
        instructions,
        input: JSON.stringify(input),
        max_output_tokens: 16000,
        text: {
          format: {
            type: "json_schema",
            name: "munch_cr_weekly_recipe_plan",
            strict: true,
            schema
          }
        }
      }),
      signal: AbortSignal.timeout(120000)
    });
  } catch {
    throw new OpenAIRequestError("No fue posible conectar con el proveedor de IA.");
  }

  if (!response.ok) throw new OpenAIRequestError("El proveedor de IA devolvió un error HTTP.", response.status);

  let responseBody;
  try {
    responseBody = await response.json();
  } catch {
    throw new OpenAIRequestError("El proveedor de IA devolvió una respuesta inválida.");
  }
  if (responseBody.status && responseBody.status !== "completed") {
    throw new OpenAIRequestError("El proveedor de IA no completó la generación.");
  }

  let parsed;
  try {
    parsed = JSON.parse(extractOutputText(responseBody));
  } catch (error) {
    if (error instanceof OpenAIRequestError) throw error;
    throw new OpenAIRequestError("El proveedor de IA no devolvió JSON válido.");
  }
  return parsed;
}
