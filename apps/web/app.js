import {compareStores} from './pricing.mjs';

const form = document.querySelector('#planner-form');
const results = document.querySelector('#results');
const wizardSteps = [...form.querySelectorAll('.wizard-step')];
const wizardNames = ['Presupuesto', 'Personas', 'Días', 'Comidas', 'Preferencia'];
let currentStep = 0;
const money = n => new Intl.NumberFormat('es-CR', { style: 'currency', currency: 'CRC', maximumFractionDigits: 0 }).format(n);
const amount = n => new Intl.NumberFormat('es-CR', { maximumFractionDigits: 2 }).format(n);
const unitLabel = unit => unit === 'count' ? 'unid.' : unit;
const date = s => new Intl.DateTimeFormat('es-CR', { dateStyle: 'medium', timeZone: 'America/Costa_Rica' }).format(new Date(s));
const observedMoney = n => new Intl.NumberFormat('es-CR', {style: 'currency', currency: 'CRC', maximumFractionDigits: 2}).format(n);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[character]));
const dayNames = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const mealNames = { breakfast: 'Desayuno', lunch: 'Almuerzo', dinner: 'Cena' };
let dataPromise;

function updateOccasionCount() {
  const days = form.querySelectorAll('input[name="weekday"]:checked').length;
  const meals = [...form.querySelectorAll('input[name="mealType"]:checked')].length;
  const total = days * meals;
  document.querySelector('#occasion-count').textContent = `${total} ${total === 1 ? 'comida' : 'comidas'} en total · ${days} ${days === 1 ? 'día' : 'días'} × ${meals} ${meals === 1 ? 'tipo' : 'tipos'} por día`;
}

function showWizardStep(index) {
  currentStep = index;
  wizardSteps.forEach((step, i) => { step.hidden = i !== index; });
  document.querySelector('#wizard-count').textContent = `PASO ${index + 1} DE ${wizardSteps.length}`;
  document.querySelector('#wizard-label').textContent = wizardNames[index];
  document.querySelector('#progress-fill').style.width = `${((index + 1) / wizardSteps.length) * 100}%`;
  document.querySelector('#wizard-back').hidden = index === 0;
  document.querySelector('#wizard-next').hidden = index === wizardSteps.length - 1;
  document.querySelector('#wizard-submit').hidden = index !== wizardSteps.length - 1;
  document.querySelector('#wizard-hint').textContent = index === 3 ? '✳  Tu semana puede incluir hasta 21 comidas.' : '✳  Siempre podés volver y ajustar tus respuestas.';
  if (index === 3) updateOccasionCount();
  const focusable = wizardSteps[index].querySelector('input, select');
  focusable?.focus({preventScroll:true});
}

function validateWizardStep() {
  const step = wizardSteps[currentStep];
  const field = step.querySelector('input:not([type="checkbox"]), select');
  if (field && !field.reportValidity()) return false;
  if (currentStep === 3) {
    const hasMeal = form.querySelector('input[name="mealType"]:checked');
    document.querySelector('#meal-type-error').hidden = Boolean(hasMeal);
    if (!hasMeal) return false;
  }
  if (currentStep === 2) {
    const hasDay = form.querySelector('input[name="weekday"]:checked');
    document.querySelector('#weekday-error').hidden = Boolean(hasDay);
    if (!hasDay) return false;
  }
  return true;
}

document.querySelector('#wizard-next').addEventListener('click', () => {
  if (validateWizardStep()) showWizardStep(Math.min(currentStep + 1, wizardSteps.length - 1));
});
document.querySelector('#wizard-back').addEventListener('click', () => showWizardStep(Math.max(currentStep - 1, 0)));
form.querySelectorAll('input[name="weekday"], input[name="mealType"]').forEach(input => input.addEventListener('change', () => {
  if (currentStep === 2) document.querySelector('#weekday-error').hidden = Boolean(form.querySelector('input[name="weekday"]:checked'));
  if (currentStep === 3) document.querySelector('#meal-type-error').hidden = Boolean(form.querySelector('input[name="mealType"]:checked'));
  updateOccasionCount();
}));

async function loadData() {
  if (!dataPromise) dataPromise = Promise.all([
    fetch('../../data/mock/recipes.json', {cache: 'no-store'}),
    fetch('../../data/research/canasta-fuentes-oficiales-2026-12-04/products-v2.json', {cache: 'no-store'}),
    fetch('../../data/mock/products.json', {cache: 'no-store'})
  ]).then(async responses => {
    if (responses.some(response => !response.ok)) throw new Error('No se pudieron cargar los datos.');
    const documents = await Promise.all(responses.map(response => response.json()));
    if (documents[0].schemaVersion !== 1 || documents[1].schemaVersion !== 2 || documents[2].schemaVersion !== 1) throw new Error('La versión de los datos no es compatible.');
    return documents;
  }).catch(error => { dataPromise = null; throw error; });
  return dataPromise;
}

function observedPrice(product, observation) {
  const basis = observation.priceBasis === 'kilogram' ? 'por kg' : `por ${amount(product.package.amount)} ${unitLabel(product.package.unit)}`;
  const offer = observation.promotion?.priceCrc != null ? ` · Promoción observada: ${observedMoney(observation.promotion.priceCrc)} ${basis}${observation.promotion.endsAt ? ` hasta ${date(observation.promotion.endsAt)}` : ''}${observation.promotion.conditions ? ` (${escapeHtml(observation.promotion.conditions)})` : ''}` : '';
  return `${observedMoney(observation.priceCrc)} ${basis}${offer}`;
}

function sourceLink(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return '';
    return `<a href="${escapeHtml(parsed.href)}" target="_blank" rel="noopener noreferrer">Ver en el supermercado ↗</a>`;
  } catch { return ''; }
}

function renderPriceCatalog(products, ingredientId) {
  const target = document.querySelector('#price-list');
  target.innerHTML = products.branches.map(branch => {
    const store = products.stores.find(item => item.id === branch.storeId);
    const items = products.products.filter(product => product.branchId === branch.id && product.ingredientId === ingredientId).map(product => ({product, observation: products.priceObservations.filter(item => item.productId === product.id && item.branchId === branch.id).sort((a,b) => b.capturedAt.localeCompare(a.capturedAt))[0]})).filter(item => item.observation);
    return `<article class="card catalog-store"><span class="tag">${escapeHtml(branch.name)}</span><h4>${escapeHtml(store?.name || branch.storeId)}</h4>${items.length ? items.map(({product, observation}) => `<div class="catalog-item"><strong>${escapeHtml(product.name)}</strong><p class="catalog-price">${observedPrice(product, observation)}</p><p>Observado el ${date(observation.capturedAt)}${product.saleType === 'variable-weight' ? ' · El total depende del peso' : ''}</p>${sourceLink(observation.sourceUrl)}</div>`).join('') : '<p>No hay una observación para este alimento.</p>'}</article>`;
  }).join('');
}

async function initializePriceCatalog() {
  const select = document.querySelector('#price-ingredient');
  try {
    const [, products] = await loadData();
    const ingredients = [...products.ingredients].sort((a,b) => a.name.localeCompare(b.name, 'es'));
    select.innerHTML = ingredients.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('');
    select.disabled = false;
    select.addEventListener('change', () => renderPriceCatalog(products, select.value));
    renderPriceCatalog(products, select.value);
  } catch {
    document.querySelector('#price-list').innerHTML = '<p class="warning">No pudimos cargar los precios. Abrí el prototipo desde el servidor local indicado en el README.</p>';
    select.innerHTML = '<option>Precios no disponibles</option>';
  }
}

initializePriceCatalog();

function recipeFitsDiet(recipe, diet) {
  if (diet === 'none') return true;
  const tags = recipe.dietaryTags || [];
  return diet === 'vegan' ? tags.includes('vegan') : tags.includes('vegetarian');
}

function selectRecipes(catalog, diet, occasions) {
  const usage = new Map();
  const selectedByDay = new Map();
  return occasions.map(occasion => {
    const candidates = catalog.recipes.filter(recipe => recipe.mealTypes.includes(occasion.mealType) && recipeFitsDiet(recipe, diet));
    if (!candidates.length) return { ...occasion, recipe: null };
    const sameDayIds = selectedByDay.get(occasion.dayIndex) || new Set();
    const available = candidates.filter(recipe => !sameDayIds.has(recipe.id));
    const pool = available.length ? available : candidates;
    pool.sort((a,b) => (usage.get(a.id) || 0) - (usage.get(b.id) || 0) || a.id.localeCompare(b.id));
    const recipe = pool[0];
    usage.set(recipe.id, (usage.get(recipe.id) || 0) + 1);
    sameDayIds.add(recipe.id);
    selectedByDay.set(occasion.dayIndex, sameDayIds);
    return { ...occasion, recipe };
  });
}

function collectNeeds(plan, people) {
  const needs = new Map();
  plan.forEach(({recipe}) => recipe?.ingredients.forEach(item => {
    const unit = item.quantity.unit;
    const key = `${item.ingredientId}:${unit}`;
    const current = needs.get(key) || { ingredientId: item.ingredientId, amount: 0, unit };
    current.amount += item.quantity.amount * people / recipe.baseServings;
    needs.set(key, current);
  }));
  return needs;
}

function purchaseFormat(item) {
  if (item.product.saleType === 'fixed-package') return `${amount(item.product.package.amount)} ${unitLabel(item.product.package.unit)} × ${item.count}`;
  if (item.unit === 'count') return `${item.count} cartón(es) de ${item.product.nominalCount} unid. · ${amount(item.estimatedWeightKg)} kg estimados`;
  return `Precio por kg · ${amount(item.purchasedAmount)} g estimados`;
}

function renderPlan({catalog, products, plan, needs, stores, budget, people, days, mealTypes, ingredientById, cartonKg}) {
  const complete = stores.filter(store => !store.missing.length).sort((a,b) => a.subtotal-b.subtotal);
  const best = complete[0];
  const listStore = best || stores[0];
  const mealCount = plan.length;
  const status = best ? (best.subtotal <= budget ? 'El estimado está dentro del presupuesto' : 'El estimado supera el presupuesto') : 'Comparación incompleta';
  const message = best ? (best.subtotal <= budget ? `Quedarían aproximadamente ${money(budget-best.subtotal)} de tu presupuesto semanal de ${money(budget)}.` : `El estimado supera tu presupuesto semanal por ${money(best.subtotal-budget)}.`) : 'No podemos comparar el presupuesto hasta contar con todos los datos necesarios.';
  const repeats = new Set(plan.filter(x => x.recipe).map(x => x.recipe.id)).size < mealCount;
  const planByDay = days.map(dayIndex => ({day: dayNames[dayIndex], meals: plan.filter(item => item.dayIndex === dayIndex)}));
  const usesEggs = [...needs.values()].some(item => item.ingredientId === 'egg' && item.unit === 'count');

  results.innerHTML = `<div class="eyebrow">02 / TU PLAN SEMANAL DE EJEMPLO</div><h2>¡A la mesa!</h2><p class="results-intro">${days.length} ${days.length === 1 ? 'día' : 'días'} · ${mealTypes.length} ${mealTypes.length === 1 ? 'tipo de comida' : 'tipos de comida'} por día · ${mealCount} ${mealCount === 1 ? 'comida' : 'comidas'} · ${people} ${people === 1 ? 'persona' : 'personas'} por comida · Presupuesto ${money(budget)}</p>
    <div class="result-summary"><div><strong>${status}</strong><p>${message}</p></div><div><span class="badge">${best ? 'CANASTA SEMANAL COMPLETA MÁS ECONÓMICA' : 'COMPARACIÓN INCOMPLETA'}</span>${best ? `<p>${escapeHtml(best.name)} · <b>${money(best.subtotal)}</b>${best.stale ? ' · incluye precios antiguos' : ''}</p>` : ''}</div></div>
    <p class="muted">Estimación con precios regulares observados en las páginas oficiales. Las recetas son ejemplos y las equivalencias de productos están pendientes de revisión; pueden variar marca, corte o variedad. Los artículos por peso se calculan con la cantidad requerida y su costo final depende del peso entregado. Los precios, promociones y disponibilidad pueden cambiar.</p>
    ${usesEggs ? `<div class="weight-assumption"><label for="egg-carton-kg">Peso estimado de cada cartón de 30 huevos (kg)</label><p>Las tiendas publican el precio por kilo, pero no el peso del cartón. Ingresá una estimación para incluirlo en las tres tiendas.</p><div><input id="egg-carton-kg" type="number" min="0.01" max="5" step="0.01" inputmode="decimal" placeholder="Por ejemplo, 1.8" value="${Number.isFinite(cartonKg) ? cartonKg : ''}"><button id="recalculate-weight" type="button">Actualizar estimación</button></div><p id="egg-weight-error" class="field-error" hidden>Ingresá un peso mayor que cero y de hasta 5 kg.</p></div>` : ''}
    ${repeats ? '<p class="warning">El catálogo de ejemplo tiene variedad limitada, por eso algunas recetas se repiten durante la semana.</p>' : ''}
    <h3>Tu calendario</h3><div class="weekly-grid">${planByDay.map(({day, meals}) => `<article class="day-card"><h4>${day}</h4>${meals.map(item => item.recipe ? `<section class="planned-meal"><span class="tag">${mealNames[item.mealType]} · ${item.recipe.minutes} min</span><h5>${escapeHtml(item.recipe.name)}</h5><p>${escapeHtml(item.recipe.description)}</p><details><summary>Ingredientes y preparación</summary><ul>${item.recipe.ingredients.map(ing => `<li>${escapeHtml(ingredientById[ing.ingredientId]?.name || ing.ingredientId)}: ${amount(ing.quantity.amount * people / item.recipe.baseServings)} ${unitLabel(ing.quantity.unit)}</li>`).join('')}</ul><ol>${item.recipe.instructions.map(step => `<li>${escapeHtml(step.text)}</li>`).join('')}</ol></details></section>` : '<p>No hay receta de ejemplo para esta comida y preferencia.</p>').join('')}</article>`).join('')}</div>
    <h3>Compará supermercados</h3><p class="results-intro">Se usan presentaciones de la misma cantidad o precios por kilogramo. Los paquetes fijos se compran completos; los productos por peso son aproximados. Solo se ordenan estimados completos.</p><div class="store-grid">${stores.map(store => `<article class="card store ${best && store.id === best.id ? 'best' : ''}"><span class="tag">${escapeHtml(store.branchName)}</span><h4>${escapeHtml(store.name)}</h4><span class="badge">${store.missing.length ? 'SUBTOTAL INCOMPLETO' : best && store.id === best.id ? 'CANASTA SEMANAL COMPLETA MÁS ECONÓMICA' : 'ESTIMADO COMPLETO'}</span><strong>${store.packages.length ? money(store.subtotal) : '—'}</strong><p>${store.missing.length ? `Faltan: ${store.missing.map(escapeHtml).join(', ')}. No se puede evaluar el presupuesto.` : store.subtotal <= budget ? `Dentro del presupuesto por ${money(budget-store.subtotal)}.` : `Supera el presupuesto por ${money(store.subtotal-budget)}.`}</p><p>${store.oldest ? `Precio más antiguo: ${date(store.oldest)}${store.stale ? ' · precio antiguo' : ''}` : 'Sin observaciones disponibles'}</p>${store.packages.length ? `<details><summary>Ver productos y costos</summary>${store.packages.map(item => `<div class="catalog-item"><strong>${escapeHtml(ingredientById[item.ingredientId]?.name || item.ingredientId)}: ${escapeHtml(item.product.name)}</strong><p>${observedPrice(item.product, item.observation)} · ${date(item.observation.capturedAt)}</p><p>${escapeHtml(purchaseFormat(item))} · estimado ${money(item.cost)}</p>${sourceLink(item.observation.sourceUrl)}</div>`).join('')}</details>` : ''}</article>`).join('')}</div>
    <h3>Lista de compras semanal</h3><p class="results-intro">${listStore ? `Productos para ${escapeHtml(listStore.name)}. ` : ''}Los sobrantes de los artículos vendidos por peso se desconocen.</p><div class="table-scroll"><table class="list"><thead><tr><th>INGREDIENTE</th><th>SE USA</th><th>FORMATO</th><th>COMPRÁS</th><th>SOBRA</th><th>COSTO ESTIMADO</th></tr></thead><tbody>${[...needs.values()].map(required => { const item = listStore?.packages.find(entry => entry.ingredientId === required.ingredientId && entry.unit === required.unit); return `<tr><td>${escapeHtml(ingredientById[required.ingredientId]?.name || required.ingredientId)}</td><td>${amount(required.amount)} ${unitLabel(required.unit)}</td><td>${item ? escapeHtml(purchaseFormat(item)) : 'Sin estimación'}</td><td>${item ? `${amount(item.purchasedAmount)} ${unitLabel(required.unit)}${item.product.saleType === 'variable-weight' && item.unit === 'g' ? ' estimados' : ''}` : '—'}</td><td>${item && item.leftoverAmount !== null ? `${amount(item.leftoverAmount)} ${unitLabel(required.unit)}` : '—'}</td><td>${item ? money(item.cost) : '—'}</td></tr>`; }).join('')}</tbody></table></div><p class="muted">El total incluye paquetes fijos completos y cantidades estimadas para productos por peso; no descuenta lo que ya tengás en casa.</p>`;
}

let currentPlanContext;
function updatePlan(cartonKg) {
  const context = currentPlanContext;
  const stores = compareStores(context.products, context.needs, context.plan.every(item => item.recipe), context.ingredientById, cartonKg);
  renderPlan({...context, stores, cartonKg});
  document.querySelector('#recalculate-weight')?.addEventListener('click', () => {
    const field = document.querySelector('#egg-carton-kg');
    const value = Number(field.value);
    if (!field.value || !Number.isFinite(value) || value <= 0 || value > 5) {
      document.querySelector('#egg-weight-error').hidden = false;
      field.focus();
      return;
    }
    updatePlan(value);
    document.querySelector('#egg-carton-kg')?.focus({preventScroll:true});
  });
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (currentStep !== wizardSteps.length - 1 || !validateWizardStep()) return;
  const budget = Number(document.querySelector('#budget').value);
  const people = Number(document.querySelector('#people').value);
  const days = [...form.querySelectorAll('input[name="weekday"]:checked')].map(input => Number(input.value));
  const diet = document.querySelector('#diet').value;
  const mealTypes = [...form.querySelectorAll('input[name="mealType"]:checked')].map(input => input.value);
  if (!mealTypes.length) { document.querySelector('#meal-type-error').hidden = false; return; }
  document.querySelector('#meal-type-error').hidden = true;
  const occasions = days.flatMap(dayIndex => mealTypes.map(mealType => ({dayIndex, mealType})));
  results.hidden = false;
  results.innerHTML = '<p>Preparando tu plan semanal de ejemplo…</p>';
  try {
    const [catalog, products, mockProducts] = await loadData();
    const ingredientById = Object.fromEntries(mockProducts.ingredients.map(item => [item.id, item]));
    const eligibleCatalog = {...catalog, recipes: catalog.recipes.filter(recipe => recipeFitsDiet(recipe, diet))};
    const plan = selectRecipes(eligibleCatalog, diet, occasions);
    const needs = collectNeeds(plan, people);
    currentPlanContext = {catalog, products, plan, needs, budget, people, days, mealTypes, ingredientById};
    updatePlan(NaN);
    results.scrollIntoView({behavior:'smooth'});
  } catch (error) {
    results.innerHTML = '<div class="warning">No pudimos cargar los datos. Abrí el prototipo mediante el servidor local indicado en el README y volvé a intentarlo.</div>';
    results.scrollIntoView({behavior:'smooth'});
  }
});
