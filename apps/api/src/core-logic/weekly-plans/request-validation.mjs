const ALLOWED_KEYS = new Set(["weeklyBudget", "peoplePerMeal", "days", "mealTypes", "dietaryPreference"]);
const ALLOWED_MEALS = new Set(["breakfast", "lunch", "dinner"]);
const ALLOWED_DIETS = new Set(["omnivore", "vegetarian", "vegan"]);

export class RequestValidationError extends Error {
  constructor(issues) {
    super("La solicitud no cumple el formato esperado.");
    this.name = "RequestValidationError";
    this.issues = issues;
  }
}

export function validateWeeklyPlanRequest(value) {
  const issues = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestValidationError(["El cuerpo debe ser un objeto JSON."]);
  }

  for (const key of Object.keys(value)) {
    if (!ALLOWED_KEYS.has(key)) issues.push("El campo " + key + " no está permitido.");
  }

  if (!Number.isInteger(value.weeklyBudget) || value.weeklyBudget < 1 || value.weeklyBudget > 1_000_000) {
    issues.push("weeklyBudget debe ser un entero entre 1 y 1000000 CRC.");
  }
  if (!Number.isInteger(value.peoplePerMeal) || value.peoplePerMeal < 1 || value.peoplePerMeal > 10) {
    issues.push("peoplePerMeal debe ser un entero entre 1 y 10.");
  }
  if (!Array.isArray(value.days) || value.days.length < 1 || value.days.length > 7) {
    issues.push("days debe contener entre uno y siete días.");
  } else {
    if (value.days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) issues.push("days usa índices enteros de 0 (lunes) a 6 (domingo).");
    if (new Set(value.days).size !== value.days.length) issues.push("days no puede repetir días.");
  }
  if (!Array.isArray(value.mealTypes) || value.mealTypes.length < 1 || value.mealTypes.length > 3) {
    issues.push("mealTypes debe contener entre uno y tres tipos de comida.");
  } else {
    if (value.mealTypes.some(meal => !ALLOWED_MEALS.has(meal))) issues.push("mealTypes solo acepta breakfast, lunch y dinner.");
    if (new Set(value.mealTypes).size !== value.mealTypes.length) issues.push("mealTypes no puede repetir tipos.");
  }
  if (!ALLOWED_DIETS.has(value.dietaryPreference)) issues.push("dietaryPreference debe ser omnivore, vegetarian o vegan.");

  if (issues.length) throw new RequestValidationError(issues);

  return {
    weeklyBudget: value.weeklyBudget,
    peoplePerMeal: value.peoplePerMeal,
    days: [...value.days].sort((left, right) => left - right),
    mealTypes: [...value.mealTypes],
    dietaryPreference: value.dietaryPreference
  };
}
