import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProductContext, loadProductCatalog } from "./product-catalog.mjs";
import { buildModelInput, RECIPE_GENERATOR_SYSTEM_PROMPT } from "./recipe-prompt.mjs";
import { validateWeeklyPlanRequest } from "./request-validation.mjs";
import { validateAgainstSchema, toStructuredOutputSchema } from "./schema-validator.mjs";
import { generateStructuredPlan } from "./openai-client.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../");
const RECIPE_SCHEMA_PATH = resolve(REPOSITORY_ROOT, "data/mock/recipes.schema.json");
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

const VEGETARIAN_EXCLUSIONS = /\b(chicken|pollo|beef|res|carne|pork|cerdo|ham|jamon|bacon|tocino|sausage|salchicha|salchichon|chorizo|fish|pescado|atun|salmon|sardina|marisco|camaron|shrimp|meat|turkey|pavo|lamb|cordero|duck|pato|anchovy|anchoa|octopus|pulpo)\b/;
const VEGAN_EXCLUSIONS = /\b(eggs?|huevos?|cheese|quesos?|milk|leches?|dairy|lacteos?|mantequillas?|butter|cream|cremas?|yogurts?|yogures?|honey|miel)\b/;

export class InvalidGeneratedPlanError extends Error {
  constructor(issues) {
    super("El plan generado no pasó la validación del catálogo y la solicitud.");
    this.name = "InvalidGeneratedPlanError";
    this.issues = issues;
  }
}

export class NoUsableProductsError extends Error {
  constructor() {
    super("El catálogo no tiene ingredientes con productos utilizables.");
    this.name = "NoUsableProductsError";
  }
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeText(value) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function makeWeeklyOutputSchema(recipeSchema, request, productContext) {
  const compatibleSchema = toStructuredOutputSchema(recipeSchema);
  const recipeProperties = compatibleSchema.properties;
  recipeProperties.isSynthetic = { type: "boolean", enum: [true] };
  const recipeItemSchema = compatibleSchema.$defs.recipe;
  recipeItemSchema.properties.reviewStatus = { type: "string", enum: ["draft"] };
  recipeItemSchema.properties.mealTypes.items.enum = request.mealTypes;
  const recipeIngredientSchema = compatibleSchema.$defs.recipeIngredient;
  recipeIngredientSchema.properties.ingredientId.enum = productContext.ingredients.map(ingredient => ingredient.id);
  compatibleSchema.$defs.quantity.properties.unit.enum = [...new Set(productContext.ingredients.map(ingredient => ingredient.canonicalUnit))];
  if (request.dietaryPreference === "omnivore") recipeItemSchema.properties.dietaryTags.maxItems = 0;
  recipeProperties.recipes.minItems = request.days.length * request.mealTypes.length;
  recipeProperties.recipes.maxItems = request.days.length * request.mealTypes.length;

  const recipeCatalogSchema = {
    type: "object",
    properties: recipeProperties,
    required: compatibleSchema.required,
    additionalProperties: false
  };
  const scheduleItemSchema = {
    type: "object",
    properties: {
      dayIndex: { type: "integer", enum: request.days },
      mealType: { type: "string", enum: request.mealTypes },
      recipeId: { type: "string", minLength: 1 }
    },
    required: ["dayIndex", "mealType", "recipeId"],
    additionalProperties: false
  };

  return {
    type: "object",
    properties: {
      recipeCatalog: recipeCatalogSchema,
      schedule: {
        type: "array",
        minItems: request.days.length * request.mealTypes.length,
        maxItems: request.days.length * request.mealTypes.length,
        items: scheduleItemSchema
      }
    },
    required: ["recipeCatalog", "schedule"],
    additionalProperties: false,
    $defs: compatibleSchema.$defs
  };
}

function ingredientMatchesDiet(ingredient, preference) {
  if (preference === "omnivore") return true;
  const normalized = normalizeText(ingredient.id + " " + ingredient.name);
  if (VEGETARIAN_EXCLUSIONS.test(normalized)) return false;
  if (preference === "vegan" && VEGAN_EXCLUSIONS.test(normalized)) return false;
  return true;
}

function validatePlanRules(output, request, productContext) {
  const issues = [];
  const expectedCount = request.days.length * request.mealTypes.length;
  const recipes = output.recipeCatalog.recipes;
  const schedule = output.schedule;
  const recipeById = new Map();
  const versionIds = new Set();
  const recipeNames = new Set();

  if (output.recipeCatalog.schemaVersion !== 1) issues.push("recipeCatalog.schemaVersion debe ser 1.");
  if (!output.recipeCatalog.isSynthetic) issues.push("Los resultados generados deben marcarse como sintéticos hasta su revisión.");
  if (recipes.length !== expectedCount) issues.push("La cantidad de recetas no coincide con días × tipos de comida.");

  for (const [index, recipe] of recipes.entries()) {
    const path = "recipeCatalog.recipes[" + index + "]";
    if (recipe.reviewStatus !== "draft") issues.push(path + ".reviewStatus debe ser draft.");
    if (recipe.baseServings !== request.peoplePerMeal) issues.push(path + ".baseServings debe coincidir con peoplePerMeal.");
    if (recipeById.has(recipe.id)) issues.push(path + ".id está duplicado.");
    if (versionIds.has(recipe.versionId)) issues.push(path + ".versionId está duplicado.");
    recipeById.set(recipe.id, recipe);
    versionIds.add(recipe.versionId);

    const normalizedName = normalizeText(recipe.name.trim());
    if (recipeNames.has(normalizedName)) issues.push(path + ".name repite una receta del plan.");
    recipeNames.add(normalizedName);

    for (const mealType of recipe.mealTypes) {
      if (!request.mealTypes.includes(mealType)) issues.push(path + ".mealTypes contiene un tipo no solicitado.");
    }
    if (request.dietaryPreference === "vegetarian" && !recipe.dietaryTags.includes("vegetarian")) {
      issues.push(path + " no declara la etiqueta vegetarian solicitada.");
    }
    if (request.dietaryPreference === "vegan" && (!recipe.dietaryTags.includes("vegan") || !recipe.dietaryTags.includes("vegetarian"))) {
      issues.push(path + " debe declarar vegan y vegetarian para una solicitud vegana.");
    }

    for (const [ingredientIndex, recipeIngredient] of recipe.ingredients.entries()) {
      const ingredient = productContext.ingredientById.get(recipeIngredient.ingredientId);
      if (!ingredient) {
        issues.push(path + ".ingredients[" + ingredientIndex + "] usa un ingredientId sin producto disponible.");
        continue;
      }
      if (recipeIngredient.quantity.unit !== ingredient.canonicalUnit) {
        issues.push(path + ".ingredients[" + ingredientIndex + "] no usa la unidad canónica del catálogo.");
      }
      if (!ingredientMatchesDiet(ingredient, request.dietaryPreference)) {
        issues.push(path + ".ingredients[" + ingredientIndex + "] no es compatible con la preferencia solicitada.");
      }
      if (request.dietaryPreference === "omnivore" && recipe.dietaryTags.includes("vegetarian") && !ingredientMatchesDiet(ingredient, "vegetarian")) {
        issues.push(path + " declara vegetarian pero incluye un ingrediente de origen animal.");
      }
      if (request.dietaryPreference === "omnivore" && recipe.dietaryTags.includes("vegan") && !ingredientMatchesDiet(ingredient, "vegan")) {
        issues.push(path + " declara vegan pero incluye un ingrediente incompatible.");
      }
    }

    const steps = recipe.instructions.map(step => step.step);
    if (steps.some((step, stepIndex) => step !== stepIndex + 1)) {
      issues.push(path + ".instructions debe iniciar en 1 y aumentar de uno en uno.");
    }
  }

  const expectedPairs = new Set();
  for (const dayIndex of request.days) {
    for (const mealType of request.mealTypes) expectedPairs.add(dayIndex + ":" + mealType);
  }
  const actualPairs = new Set();
  const scheduledRecipeIds = new Set();
  for (const [index, item] of schedule.entries()) {
    const path = "schedule[" + index + "]";
    const pair = item.dayIndex + ":" + item.mealType;
    if (!expectedPairs.has(pair)) issues.push(path + " corresponde a un día o tipo de comida no solicitado.");
    if (actualPairs.has(pair)) issues.push(path + " duplica una ocasión del plan.");
    actualPairs.add(pair);

    if (scheduledRecipeIds.has(item.recipeId)) issues.push(path + " repite una receta dentro del mismo plan.");
    scheduledRecipeIds.add(item.recipeId);

    const recipe = recipeById.get(item.recipeId);
    if (!recipe) {
      issues.push(path + ".recipeId no referencia una receta del catálogo generado.");
    } else if (recipe.mealTypes.length !== 1 || recipe.mealTypes[0] !== item.mealType) {
      issues.push(path + ".mealType no coincide con mealTypes de la receta.");
    }
  }
  for (const pair of expectedPairs) {
    if (!actualPairs.has(pair)) issues.push("Falta la ocasión solicitada " + pair + ".");
  }
  if (scheduledRecipeIds.size !== recipes.length) issues.push("Cada receta debe tener exactamente una ocasión en schedule.");

  if (issues.length) throw new InvalidGeneratedPlanError(issues);
}

async function readRecipeSchema() {
  let content;
  try {
    content = await readFile(RECIPE_SCHEMA_PATH, "utf8");
  } catch {
    throw new Error("No se pudo leer recipes.schema.json.");
  }
  try {
    return JSON.parse(content);
  } catch {
    throw new Error("recipes.schema.json no contiene JSON válido.");
  }
}

export function createWeeklyPlanService(options = {}) {
  const runtimeEnv = options.env || process.env;
  const catalogLoader = options.catalogLoader || (() => loadProductCatalog({ catalogPath: runtimeEnv.PRODUCTS_CATALOG_PATH }));
  const modelGenerator = options.modelGenerator || generateStructuredPlan;
  const recipeSchemaLoader = options.recipeSchemaLoader || readRecipeSchema;
  const allowUnreviewedIngredientMappings = runtimeEnv.ALLOW_UNREVIEWED_INGREDIENT_MAPPINGS === "true";
  if (allowUnreviewedIngredientMappings && runtimeEnv.NODE_ENV === "production") {
    throw new Error("ALLOW_UNREVIEWED_INGREDIENT_MAPPINGS no se permite en producción.");
  }

  return async function generateWeeklyPlan(rawRequest) {
    const request = validateWeeklyPlanRequest(rawRequest);
    const [catalog, recipeSchema] = await Promise.all([catalogLoader(), recipeSchemaLoader()]);
    const productContext = buildProductContext(catalog, { allowUnreviewedIngredientMappings });
    if (!productContext.ingredients.length) throw new NoUsableProductsError();

    const structuredSchema = makeWeeklyOutputSchema(recipeSchema, request, productContext);
    const modelOutput = await modelGenerator({
      instructions: RECIPE_GENERATOR_SYSTEM_PROMPT,
      input: buildModelInput(request, productContext),
      schema: structuredSchema
    });

    const outputSchemaErrors = validateAgainstSchema(modelOutput, structuredSchema);
    if (outputSchemaErrors.length) throw new InvalidGeneratedPlanError(outputSchemaErrors.slice(0, 30));
    const recipeSchemaErrors = validateAgainstSchema(modelOutput.recipeCatalog, recipeSchema);
    if (recipeSchemaErrors.length) throw new InvalidGeneratedPlanError(recipeSchemaErrors.slice(0, 30));
    validatePlanRules(modelOutput, request, productContext);

    const schedule = [...modelOutput.schedule].sort((left, right) => {
      const dayDifference = request.days.indexOf(left.dayIndex) - request.days.indexOf(right.dayIndex);
      if (dayDifference !== 0) return dayDifference;
      return request.mealTypes.indexOf(left.mealType) - request.mealTypes.indexOf(right.mealType);
    });
    return {
      recipeCatalog: {
        ...modelOutput.recipeCatalog,
        catalogId: "llm-weekly-plan-" + randomUUID(),
        isSynthetic: true
      },
      schedule: schedule.map(item => ({
        dayIndex: item.dayIndex,
        dayName: DAY_NAMES[item.dayIndex],
        mealType: item.mealType,
        recipeId: item.recipeId
      })),
      catalogStatus: {
        ingredientMappings: productContext.catalogReviewStatus,
        priceGuidanceAvailable: productContext.priceGuidanceAvailable
      }
    };
  };
}
