function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matchesType(value, type) {
  switch (type) {
    case "array": return Array.isArray(value);
    case "object": return isObject(value);
    case "integer": return Number.isInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "string": return typeof value === "string";
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    default: return false;
  }
}

function sameJsonValue(left, right) {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) {
    return left.length === right.length && left.every((item, index) => sameJsonValue(item, right[index]));
  }
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index] && sameJsonValue(left[key], right[key]));
}

function resolveReference(rootSchema, reference) {
  if (!reference.startsWith("#/")) throw new Error("Only local JSON Schema references are supported.");
  return reference.slice(2).split("/").map(part => part.replaceAll("~1", "/").replaceAll("~0", "~")).reduce((value, key) => value?.[key], rootSchema);
}

function validFormat(value, format) {
  if (format === "uri") {
    try {
      new URL(value);
      return true;
    } catch {
      return false;
    }
  }
  if (format === "date-time") return typeof value === "string" && Number.isFinite(Date.parse(value)) && /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  return true;
}

const SUPPORTED_KEYWORDS = new Set([
  "$schema", "$id", "$defs", "$ref", "title", "type", "const", "enum", "oneOf", "allOf", "if", "then", "else",
  "required", "properties", "additionalProperties", "items", "minItems", "maxItems",
  "uniqueItems", "minLength", "minimum", "exclusiveMinimum", "format"
]);

function assertSupportedSchema(schema, path = "$") {
  if (Array.isArray(schema)) {
    schema.forEach((item, index) => assertSupportedSchema(item, path + "[" + index + "]"));
    return;
  }
  if (!isObject(schema)) return;
  for (const [key, value] of Object.entries(schema)) {
    if (!SUPPORTED_KEYWORDS.has(key)) throw new Error("Unsupported JSON Schema keyword " + key + " at " + path + ".");
    if (key === "properties" || key === "$defs") {
      for (const [childKey, childSchema] of Object.entries(value)) assertSupportedSchema(childSchema, path + "." + key + "." + childKey);
    } else if (key === "items" || key === "oneOf" || key === "allOf") {
      assertSupportedSchema(value, path + "." + key);
    } else if (key === "if" || key === "then" || key === "else") {
      assertSupportedSchema(value, path + "." + key);
    }
  }
}

function visit(value, schema, rootSchema, path, errors) {
  if (schema.$ref) {
    const target = resolveReference(rootSchema, schema.$ref);
    if (!target) throw new Error("Unresolved JSON Schema reference: " + schema.$ref);
    visit(value, target, rootSchema, path, errors);
    return;
  }

  if (schema.oneOf) {
    const matchingBranches = schema.oneOf.filter(branch => {
      const branchErrors = [];
      visit(value, branch, rootSchema, path, branchErrors);
      return branchErrors.length === 0;
    }).length;
    if (matchingBranches !== 1) errors.push(path + " must match exactly one allowed schema");
    return;
  }

  if (schema.allOf) {
    schema.allOf.forEach(branch => visit(value, branch, rootSchema, path, errors));
  }
  if (schema.if) {
    const conditionErrors = [];
    visit(value, schema.if, rootSchema, path, conditionErrors);
    const branch = conditionErrors.length === 0 ? schema.then : schema.else;
    if (branch) visit(value, branch, rootSchema, path, errors);
  }

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some(type => matchesType(value, type))) {
      errors.push(path + " must be " + types.join(" or "));
      return;
    }
  }

  if (Object.hasOwn(schema, "const") && !sameJsonValue(value, schema.const)) errors.push(path + " must equal the schema constant");
  if (schema.enum && !schema.enum.some(item => sameJsonValue(value, item))) errors.push(path + " must be one of the allowed values");

  if (typeof value === "string") {
    if (schema.minLength !== undefined && [...value].length < schema.minLength) errors.push(path + " is shorter than the minimum length");
    if (schema.format && !validFormat(value, schema.format)) errors.push(path + " has an invalid " + schema.format + " format");
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(path + " is below the minimum");
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) errors.push(path + " must be greater than the minimum");
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(path + " has fewer items than required");
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(path + " has more items than allowed");
    if (schema.uniqueItems) {
      for (let index = 0; index < value.length; index += 1) {
        if (value.slice(0, index).some(item => sameJsonValue(item, value[index]))) {
          errors.push(path + " contains duplicate items");
          break;
        }
      }
    }
    if (schema.items) value.forEach((item, index) => visit(item, schema.items, rootSchema, path + "[" + index + "]", errors));
  }

  if (isObject(value)) {
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) errors.push(path + "." + key + " is required");
    }
    for (const [key, childSchema] of Object.entries(schema.properties || {})) {
      if (Object.hasOwn(value, key)) visit(value[key], childSchema, rootSchema, path + "." + key, errors);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(schema.properties || {}, key)) errors.push(path + "." + key + " is not allowed");
      }
    }
  }
}

export function validateAgainstSchema(value, schema) {
  assertSupportedSchema(schema);
  const errors = [];
  visit(value, schema, schema, "$", errors);
  return errors;
}

export function toStructuredOutputSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toStructuredOutputSchema);
  if (!isObject(schema)) return schema;

  const result = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "uniqueItems" || key === "$schema" || key === "$id" || key === "title") continue;
    if (key === "const") {
      result.type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value;
      result.enum = [value];
      continue;
    }
    result[key] = toStructuredOutputSchema(value);
  }
  return result;
}
