import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApiServer } from "../src/server.mjs";
import { createWeeklyPlanService } from "../src/core-logic/weekly-plans/generate-weekly-plan.mjs";
import { loadProductCatalog, buildProductContext } from "../src/core-logic/weekly-plans/product-catalog.mjs";
import { OpenAIConfigurationError, generateStructuredPlan } from "../src/core-logic/weekly-plans/openai-client.mjs";

const scenarios = [
  {
    name: "presupuesto bajo, una persona, desayuno y omnivore",
    request: { weeklyBudget: 1000, peoplePerMeal: 1, days: [0], mealTypes: ["breakfast"], dietaryPreference: "omnivore" },
  },
  {
    name: "presupuesto alto, varias personas, varios días, lunch/dinner y vegetarian",
    request: { weeklyBudget: 250000, peoplePerMeal: 6, days: [0, 1, 2, 3, 4], mealTypes: ["lunch", "dinner"], dietaryPreference: "vegetarian" },
  },
  {
    name: "siete días, tres comidas y vegan",
    request: { weeklyBudget: 75000, peoplePerMeal: 4, days: [0, 1, 2, 3, 4, 5, 6], mealTypes: ["breakfast", "lunch", "dinner"], dietaryPreference: "vegan" },
  }
];

function fakeModelOutput(input, ingredientIdOverride) {
  const request = input.request;
  const recipeByIngredient = input.productCatalog.ingredients;
  const occasionPairs = request.days.flatMap(day => request.mealTypes.map(mealType => ({ dayIndex: day.dayIndex, mealType })));
  const recipes = occasionPairs.map((occasion, index) => {
    const preference = request.dietaryPreference;
    const ingredientId = ingredientIdOverride || (preference === "vegan" ? "beans" : preference === "vegetarian" ? "egg" : "chicken");
    const ingredient = recipeByIngredient.find(item => item.id === ingredientId);
    return {
      id: "recipe-" + index,
      versionId: "recipe-" + index + "-v1",
      name: "Receta de prueba " + index,
      description: "Preparación de prueba para validar el plan.",
      baseServings: request.peoplePerMeal,
      minutes: 25,
      mealTypes: [occasion.mealType],
      dietaryTags: preference === "vegan" ? ["vegan", "vegetarian"] : preference === "vegetarian" ? ["vegetarian"] : [],
      appliances: [],
      reviewStatus: "draft",
      ingredients: [{ ingredientId, quantity: { amount: 100 * request.peoplePerMeal, unit: ingredient.canonicalUnit } }],
      instructions: [{ step: 1, text: "Cocinar la preparación de prueba." }]
    };
  });
  return {
    recipeCatalog: { schemaVersion: 1, catalogId: "generated-test", isSynthetic: true, recipes },
    schedule: occasionPairs.map((occasion, index) => ({ ...occasion, recipeId: recipes[index].id }))
  };
}

async function startServer(service) {
  const server = createApiServer({ weeklyPlanService: service, env: { APP_BACKEND_PATH: "/api", APP_FRONTEND_ORIGIN: "http://localhost:8000" } });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  return { server, url: "http://127.0.0.1:" + address.port + "/api/weekly-plans" };
}

async function closeServer(server) {
  server.close();
  await once(server, "close");
}

test("el catálogo mock cumple products.schema.json y contiene ingredientes utilizables", async () => {
  const catalog = await loadProductCatalog();
  const context = buildProductContext(catalog);
  assert.equal(catalog.isSynthetic, true);
  assert.equal(context.ingredients.length, 10);
  assert.ok(context.availableIngredientIds.has("rice"));
  assert.ok(context.ingredients.every(item => item.availableProducts.length > 0));
});

test("el catálogo v2 de las tres cadenas valida y sus precios pendientes no entran al contexto", async () => {
  const catalog = await loadProductCatalog({ catalogPath: "data/research/canasta-fuentes-oficiales-2026-12-04/products-v2.json" });
  const defaultContext = buildProductContext(catalog);
  const exploratoryContext = buildProductContext(catalog, { allowUnreviewedIngredientMappings: true });

  assert.equal(catalog.schemaVersion, 2);
  assert.equal(defaultContext.ingredients.length, 0);
  assert.equal(exploratoryContext.ingredients.length, catalog.ingredients.length);
  assert.equal(exploratoryContext.catalogReviewStatus, "pending");
  assert.equal(exploratoryContext.priceGuidanceAvailable, false);
  assert.ok(exploratoryContext.ingredients.every(ingredient => ingredient.availableProducts.every(product =>
    product.ingredientMatchStatus === "pending" && product.priceObservations.length === 0)));
});

test("el modo exploratorio genera borradores usando candidatos v2 y reporta que faltan precios aprobados", async () => {
  let modelCall;
  const service = createWeeklyPlanService({
    env: {
      NODE_ENV: "test",
      PRODUCTS_CATALOG_PATH: "data/research/canasta-fuentes-oficiales-2026-12-04/products-v2.json",
      ALLOW_UNREVIEWED_INGREDIENT_MAPPINGS: "true"
    },
    modelGenerator: async call => {
      modelCall = call;
      return fakeModelOutput(call.input, call.input.productCatalog.ingredients[0].id);
    }
  });

  const output = await service(scenarios[0].request);
  assert.equal(modelCall.input.productCatalog.schemaVersion, 2);
  assert.equal(modelCall.input.productCatalog.catalogReviewStatus, "pending");
  assert.equal(modelCall.input.productCatalog.priceGuidanceAvailable, false);
  assert.match(modelCall.instructions, /unreviewed exploratory candidates/);
  assert.equal(output.catalogStatus.ingredientMappings, "pending");
  assert.equal(output.catalogStatus.priceGuidanceAvailable, false);
  assert.equal(output.recipeCatalog.recipes.length, 1);
  assert.equal(output.recipeCatalog.recipes[0].reviewStatus, "draft");
});

test("el esquema de salida restringe ingredientId y unidades a lo disponible en el catálogo", async () => {
  let modelCall;
  const service = createWeeklyPlanService({
    modelGenerator: async call => {
      modelCall = call;
      return fakeModelOutput(call.input);
    }
  });
  await service(scenarios[0].request);

  const recipeSchema = modelCall.schema.$defs.recipe;
  const ingredientSchema = modelCall.schema.$defs.recipeIngredient.properties;
  assert.deepEqual(ingredientSchema.ingredientId.enum, modelCall.input.productCatalog.ingredients.map(ingredient => ingredient.id));
  assert.deepEqual(modelCall.schema.$defs.quantity.properties.unit.enum, [...new Set(modelCall.input.productCatalog.ingredients.map(ingredient => ingredient.canonicalUnit))]);
  assert.equal(recipeSchema.properties.dietaryTags.maxItems, 0);
});

test("rechaza salchichon en un plan vegetariano", async () => {
  const service = createWeeklyPlanService({
    env: {
      NODE_ENV: "test",
      PRODUCTS_CATALOG_PATH: "data/research/canasta-fuentes-oficiales-2026-12-04/products-v2.json",
      ALLOW_UNREVIEWED_INGREDIENT_MAPPINGS: "true"
    },
    modelGenerator: async call => {
      const output = fakeModelOutput(call.input, "salchichon");
      output.recipeCatalog.recipes[0].dietaryTags = ["vegetarian"];
      return output;
    }
  });

  await assert.rejects(
    () => service({ ...scenarios[0].request, dietaryPreference: "vegetarian" }),
    error => error.name === "InvalidGeneratedPlanError" && error.issues.some(issue => issue.includes("no es compatible con la preferencia solicitada"))
  );
});

test("el modo que permite correspondencias pendientes se bloquea en producción", () => {
  assert.throws(() => createWeeklyPlanService({
    env: { NODE_ENV: "production", ALLOW_UNREVIEWED_INGREDIENT_MAPPINGS: "true" }
  }), /no se permite en producción/);
});

test("si el catálogo no tiene precios, el contexto no inventa datos de costo", async () => {
  const originalCatalog = await loadProductCatalog();
  const catalogWithoutPrices = { ...originalCatalog, priceObservations: [] };
  let modelInput;
  const service = createWeeklyPlanService({
    catalogLoader: async () => catalogWithoutPrices,
    modelGenerator: async ({ input }) => { modelInput = input; return fakeModelOutput(input); }
  });
  const result = await service(scenarios[0].request);
  const productOptions = modelInput.productCatalog.ingredients.flatMap(item => item.availableProducts);
  assert.ok(productOptions.length > 0);
  assert.ok(productOptions.every(product => product.priceObservations.length === 0));
  assert.ok(result.recipeCatalog.recipes.every(recipe => !Object.hasOwn(recipe, "price")));
});

test("el endpoint genera el número exacto de ocasiones para los escenarios solicitados", async () => {
  let lastModelCall;
  const service = createWeeklyPlanService({ modelGenerator: async (call) => { lastModelCall = call; return fakeModelOutput(call.input); } });
  const { server, url } = await startServer(service);
  try {
    for (const scenario of scenarios) {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:8000" },
        body: JSON.stringify(scenario.request)
      });
      const body = await response.json();
      const expectedCount = scenario.request.days.length * scenario.request.mealTypes.length;
      assert.equal(response.status, 200, scenario.name + ": " + JSON.stringify(body));
      assert.equal(lastModelCall.input.request.weeklyBudget, scenario.request.weeklyBudget);
      assert.equal(lastModelCall.input.request.peoplePerMeal, scenario.request.peoplePerMeal);
      assert.equal(lastModelCall.input.productCatalog.isSynthetic, true);
      assert.ok(lastModelCall.input.productCatalog.ingredients.some(item => item.availableProducts.some(product => product.priceObservations.length > 0)));
      assert.match(lastModelCall.instructions, /Costa Rican recipes/);
      assert.match(lastModelCall.instructions, /Do not invent prices/);
      assert.equal(body.recipeCatalog.recipes.length, expectedCount, scenario.name);
      assert.equal(body.schedule.length, expectedCount, scenario.name);
      assert.ok(body.recipeCatalog.recipes.every(recipe => recipe.baseServings === scenario.request.peoplePerMeal));
      assert.ok(body.recipeCatalog.recipes.every(recipe => recipe.reviewStatus === "draft"));
      assert.equal(body.recipeCatalog.isSynthetic, true);
      assert.equal(new Set(body.schedule.map(item => item.dayIndex + ":" + item.mealType)).size, expectedCount);
      assert.equal(new Set(body.schedule.map(item => item.recipeId)).size, expectedCount);
      if (scenario.request.dietaryPreference === "vegetarian") {
        assert.ok(body.recipeCatalog.recipes.every(recipe => recipe.dietaryTags.includes("vegetarian")));
      }
      if (scenario.request.dietaryPreference === "vegan") {
        assert.ok(body.recipeCatalog.recipes.every(recipe => recipe.dietaryTags.includes("vegan") && recipe.dietaryTags.includes("vegetarian")));
      }
    }
  } finally {
    await closeServer(server);
  }
});

test("el endpoint rechaza parámetros inválidos sin invocar al modelo", async () => {
  let modelCalled = false;
  const service = createWeeklyPlanService({
    modelGenerator: async ({ input }) => { modelCalled = true; return fakeModelOutput(input); }
  });
  const { server, url } = await startServer(service);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...scenarios[0].request, peoplePerMeal: 11 })
    });
    const body = await response.json();
    assert.equal(response.status, 400);
    assert.equal(body.error.code, "invalid_request");
    assert.equal(modelCalled, false);
  } finally {
    await closeServer(server);
  }
});

test("el endpoint devuelve un error claro cuando OPENAI_API_KEY no está configurada", async () => {
  const service = createWeeklyPlanService({ modelGenerator: async () => { throw new OpenAIConfigurationError("Falta configurar OPENAI_API_KEY en el entorno del backend."); } });
  const { server, url } = await startServer(service);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scenarios[0].request)
    });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.error.code, "llm_not_configured");
  } finally {
    await closeServer(server);
  }
});

test("el endpoint rechaza ingredientId fuera del catálogo", async () => {
  const service = createWeeklyPlanService({
    modelGenerator: async ({ input }) => {
      const result = fakeModelOutput(input);
      result.recipeCatalog.recipes[0].ingredients[0].ingredientId = "invented-ingredient";
      return result;
    }
  });
  const { server, url } = await startServer(service);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scenarios[0].request)
    });
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(body.error.code, "invalid_model_output");
  } finally {
    await closeServer(server);
  }
});

test("el endpoint rechaza una cantidad incorrecta de recetas u ocasiones", async () => {
  const service = createWeeklyPlanService({
    modelGenerator: async ({ input }) => {
      const result = fakeModelOutput(input);
      result.schedule.pop();
      return result;
    }
  });
  const { server, url } = await startServer(service);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scenarios[1].request)
    });
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(body.error.code, "invalid_model_output");
  } finally {
    await closeServer(server);
  }
});

test("la llamada OpenAI falla sin clave sin intentar una conexión", async () => {
  let fetchCalled = false;
  await assert.rejects(
    () => generateStructuredPlan({ instructions: "test", input: {}, schema: {}, env: {}, fetchImpl: async () => { fetchCalled = true; } }),
    OpenAIConfigurationError
  );
  assert.equal(fetchCalled, false);
});

test("la integración OpenAI usa Responses Structured Outputs y respeta OPENAI_MODEL", async () => {
  let captured;
  const result = await generateStructuredPlan({
    instructions: "Produce JSON.",
    input: { request: { weeklyBudget: 1000 } },
    schema: { type: "object", properties: {}, required: [], additionalProperties: false },
    env: { OPENAI_API_KEY: "test-key", OPENAI_MODEL: "test-model" },
    fetchImpl: async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "{\"ok\":true}" }] }] })
      };
    }
  });
  assert.equal(captured.url, "https://api.openai.com/v1/responses");
  assert.equal(captured.options.headers.Authorization, "Bearer test-key");
  assert.equal(captured.body.model, "test-model");
  assert.equal(captured.body.text.format.type, "json_schema");
  assert.equal(captured.body.text.format.strict, true);
  assert.deepEqual(result, { ok: true });
});

test("un plan vegano que contiene pollo se rechaza aunque el modelo lo etiquete como vegan", async () => {
  const service = createWeeklyPlanService({
    modelGenerator: async ({ input }) => {
      const result = fakeModelOutput(input);
      result.recipeCatalog.recipes[0].ingredients[0].ingredientId = "chicken";
      result.recipeCatalog.recipes[0].dietaryTags = ["vegan", "vegetarian"];
      return result;
    }
  });
  const { server, url } = await startServer(service);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scenarios[2].request)
    });
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(body.error.code, "invalid_model_output");
  } finally {
    await closeServer(server);
  }
});
