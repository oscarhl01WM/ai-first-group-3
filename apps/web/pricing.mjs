// Prototype estimates use observed regular prices, including pending mappings.
// They are not approved production estimates or guaranteed checkout totals.
const aliases = {beans: 'black-beans', pasta: 'spaghetti', chicken: 'chicken-breast', egg: 'eggs'};

function signature(product, observation, required) {
  if (product.saleType === 'fixed-package' && observation.priceBasis === 'package' && product.package?.unit === required.unit) {
    return `package:${product.package.unit}:${product.package.amount}`;
  }
  if (product.saleType !== 'variable-weight' || observation.priceBasis !== 'kilogram') return null;
  if (required.unit === 'g') return 'kilogram:g';
  if (required.unit === 'count' && product.nominalCount > 0) return `kilogram:count:${product.nominalCount}`;
  return null;
}

function purchase(choice, required, cartonKg) {
  const {product, observation} = choice;
  if (product.saleType === 'fixed-package') {
    const count = Math.ceil(required.amount / product.package.amount);
    return {...choice, count, purchasedAmount: count * product.package.amount,
      leftoverAmount: count * product.package.amount - required.amount, cost: count * observation.priceCrc};
  }
  if (required.unit === 'g') {
    return {...choice, count: null, purchasedAmount: required.amount, leftoverAmount: null,
      cost: Math.ceil(required.amount * observation.priceCrc / 1000)};
  }
  if (!(Number.isFinite(cartonKg) && cartonKg > 0)) return null;
  const count = Math.ceil(required.amount / product.nominalCount);
  return {...choice, count, purchasedAmount: count * product.nominalCount,
    leftoverAmount: count * product.nominalCount - required.amount,
    estimatedWeightKg: count * cartonKg, cost: Math.ceil(count * cartonKg * observation.priceCrc)};
}

export function compareStores(products, needs, planComplete, ingredientById, cartonKg, now = new Date()) {
  const stores = products.branches.map(branch => {
    const store = products.stores.find(item => item.id === branch.storeId);
    return store && {...store, branchId: branch.id, branchName: branch.name, subtotal: 0, missing: [], packages: [], dates: []};
  }).filter(Boolean);
  const observations = new Map();
  products.priceObservations.forEach(observation => {
    if (observation.currency !== 'CRC' || !(observation.priceCrc > 0) || !['pending', 'approved', 'mock'].includes(observation.reviewStatus) || new Date(observation.capturedAt) > now) return;
    const existing = observations.get(observation.productId);
    if (!existing || observation.capturedAt > existing.capturedAt) observations.set(observation.productId, observation);
  });
  needs.forEach((required, key) => {
    const name = ingredientById[required.ingredientId]?.name || required.ingredientId;
    const groups = new Map();
    products.products.forEach(product => {
      if (product.ingredientId !== (aliases[required.ingredientId] || required.ingredientId) || !['pending', 'approved', 'mock'].includes(product.ingredientMatchStatus)) return;
      const store = stores.find(item => item.id === product.storeId && item.branchId === product.branchId);
      const observation = observations.get(product.id);
      if (!store || !observation || observation.branchId !== product.branchId || observation.sourceId !== product.sourceId) return;
      const format = signature(product, observation, required);
      if (!format) return;
      if (!groups.has(format)) groups.set(format, new Map());
      const byBranch = groups.get(format);
      if (!byBranch.has(store.branchId)) byBranch.set(store.branchId, []);
      byBranch.get(store.branchId).push({product, observation});
    });
    const common = [...groups.values()].filter(group => stores.every(store => group.has(store.branchId)));
    if (!common.length) {
      stores.forEach(store => store.missing.push(`${name}: sin presentación común con precio`));
      return;
    }
    if (required.unit === 'count' && common.every(group => [...group.values()][0][0].product.saleType === 'variable-weight') && !(Number.isFinite(cartonKg) && cartonKg > 0)) {
      stores.forEach(store => store.missing.push(`${name}: falta el peso estimado del cartón`));
      return;
    }
    const alternatives = common.map(group => stores.map(store => group.get(store.branchId)
      .map(choice => purchase(choice, required, cartonKg)).filter(Boolean).sort((a,b) => a.cost - b.cost)[0]))
      .filter(group => group.every(Boolean)).sort((a,b) => a.reduce((sum, x) => sum + x.cost, 0) - b.reduce((sum, x) => sum + x.cost, 0));
    if (!alternatives.length) {
      stores.forEach(store => store.missing.push(`${name}: no hay cantidad compatible`));
      return;
    }
    stores.forEach((store, index) => {
      const item = alternatives[0][index];
      store.packages.push({key, ...required, ...item});
      store.subtotal += item.cost;
      store.dates.push(item.observation.capturedAt);
    });
  });
  return stores.map(store => {
    if (!planComplete) store.missing.push('comidas sin receta compatible');
    const oldest = store.dates.sort()[0];
    return {...store, oldest, stale: Boolean(oldest && (now - new Date(oldest)) / 86400000 > 7)};
  });
}
