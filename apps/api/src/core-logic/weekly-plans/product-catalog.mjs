import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateAgainstSchema } from "./schema-validator.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../");
const PRODUCT_SCHEMA_PATH = resolve(REPOSITORY_ROOT, "data/mock/products.schema.json");
const DEFAULT_CATALOG_PATH = resolve(REPOSITORY_ROOT, "data/mock/products.json");

export class ProductCatalogError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = "ProductCatalogError";
    this.details = details;
  }
}

async function readJson(path, label) {
  let content;
  try {
    content = await readFile(path, "utf8");
  } catch {
    throw new ProductCatalogError("No se pudo leer " + label + ".");
  }
  try {
    return JSON.parse(content);
  } catch {
    throw new ProductCatalogError(label + " no contiene JSON válido.");
  }
}

function assertUniqueIds(items, label) {
  const ids = new Set();
  for (const item of items) {
    if (ids.has(item.id)) throw new ProductCatalogError("El catálogo contiene IDs duplicados en " + label + ".");
    ids.add(item.id);
  }
  return ids;
}

function validateCatalogReferences(catalog) {
  const ingredientIds = assertUniqueIds(catalog.ingredients, "ingredients");
  const sourceIds = assertUniqueIds(catalog.sources, "sources");
  const storeIds = assertUniqueIds(catalog.stores, "stores");
  const branchById = new Map(catalog.branches.map(branch => [branch.id, branch]));
  assertUniqueIds(catalog.branches, "branches");
  const productIds = assertUniqueIds(catalog.products, "products");

  for (const branch of catalog.branches) {
    if (!storeIds.has(branch.storeId)) throw new ProductCatalogError("Una sucursal referencia una tienda inexistente.");
  }
  for (const product of catalog.products) {
    if (!storeIds.has(product.storeId) || !sourceIds.has(product.sourceId)) throw new ProductCatalogError("Un producto referencia una tienda o fuente inexistente.");
    if (product.branchId !== null) {
      const branch = branchById.get(product.branchId);
      if (!branch || branch.storeId !== product.storeId) throw new ProductCatalogError("Un producto referencia una sucursal incompatible.");
    }
    if (product.ingredientId !== null) {
      const ingredient = catalog.ingredients.find(item => item.id === product.ingredientId);
      if (!ingredient) throw new ProductCatalogError("Un producto referencia un ingredientId inexistente.");
      if (product.package.unit !== ingredient.canonicalUnit) throw new ProductCatalogError("El paquete de un producto no usa la unidad canónica del ingrediente.");
    }
  }
  for (const observation of catalog.priceObservations) {
    const product = catalog.products.find(item => item.id === observation.productId);
    if (!productIds.has(observation.productId) || !sourceIds.has(observation.sourceId)) throw new ProductCatalogError("Un precio referencia un producto o fuente inexistente.");
    if (product.sourceId !== observation.sourceId || product.branchId !== observation.branchId) throw new ProductCatalogError("Una observación de precio no coincide con su producto.");
  }
}

export async function loadProductCatalog({ catalogPath = process.env.PRODUCTS_CATALOG_PATH } = {}) {
  const resolvedCatalogPath = catalogPath
    ? (isAbsolute(catalogPath) ? catalogPath : resolve(REPOSITORY_ROOT, catalogPath))
    : DEFAULT_CATALOG_PATH;
  const [catalog, schema] = await Promise.all([
    readJson(resolvedCatalogPath, "el catálogo de productos"),
    readJson(PRODUCT_SCHEMA_PATH, "products.schema.json")
  ]);

  const schemaErrors = validateAgainstSchema(catalog, schema);
  if (schemaErrors.length) throw new ProductCatalogError("El catálogo de productos no cumple products.schema.json.", schemaErrors.slice(0, 20));
  validateCatalogReferences(catalog);
  return catalog;
}

function productIsUsable(product, catalog) {
  if (catalog.isSynthetic) return product.isSynthetic && product.ingredientMatchStatus === "mock";
  return !product.isSynthetic && product.ingredientMatchStatus === "approved";
}

function observationIsUsable(observation, catalog) {
  if (!observation.eligibleForEstimate || observation.currency !== "CRC") return false;
  if (catalog.isSynthetic) return observation.isSynthetic && observation.reviewStatus === "mock";
  return !observation.isSynthetic && observation.reviewStatus === "approved";
}

export function buildProductContext(catalog) {
  const observationsByProduct = new Map();
  for (const observation of catalog.priceObservations) {
    if (!observationIsUsable(observation, catalog)) continue;
    const observations = observationsByProduct.get(observation.productId) || [];
    observations.push({ priceCrc: observation.priceCrc, currency: observation.currency, capturedAt: observation.capturedAt, isSynthetic: observation.isSynthetic });
    observationsByProduct.set(observation.productId, observations);
  }

  const productsByIngredient = new Map();
  const eligibleProducts = catalog.products.filter(product => product.ingredientId && productIsUsable(product, catalog));
  for (const product of eligibleProducts) {
    const products = productsByIngredient.get(product.ingredientId) || [];
    products.push({
      name: product.name,
      package: product.package,
      priceObservations: observationsByProduct.get(product.id) || []
    });
    productsByIngredient.set(product.ingredientId, products);
  }

  const ingredients = catalog.ingredients
    .filter(ingredient => productsByIngredient.has(ingredient.id))
    .map(ingredient => ({
      id: ingredient.id,
      name: ingredient.name,
      canonicalUnit: ingredient.canonicalUnit,
      availableProducts: productsByIngredient.get(ingredient.id)
    }));

  return {
    schemaVersion: catalog.schemaVersion,
    catalogId: catalog.catalogId,
    isSynthetic: catalog.isSynthetic,
    currency: catalog.currency,
    ingredients,
    availableIngredientIds: new Set(ingredients.map(ingredient => ingredient.id)),
    ingredientById: new Map(ingredients.map(ingredient => [ingredient.id, ingredient]))
  };
}
