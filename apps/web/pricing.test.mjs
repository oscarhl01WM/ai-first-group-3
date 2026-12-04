import test from 'node:test';
import assert from 'node:assert/strict';
import {compareStores} from './pricing.mjs';

const branches = ['a', 'b', 'c'].map(id => ({id, storeId: id, name: id}));
const stores = branches.map(({id}) => ({id, name: id}));
const ingredients = {rice: {name: 'Arroz'}, carrot: {name: 'Zanahoria'}, egg: {name: 'Huevos'}};
const now = new Date('2026-12-05T00:00:00Z');

function example() {
  const data = {branches, stores, products: [], priceObservations: []};
  function add(ingredientId, saleType, priceBasis, prices, options = {}) {
    branches.forEach(({id}, index) => {
      const productId = `${ingredientId}-${id}`;
      data.products.push({id: productId, storeId: id, branchId: id, sourceId: id, ingredientId,
        ingredientMatchStatus: 'pending', saleType, package: options.package ? {...options.package} : null, nominalCount: options.nominalCount || null});
      data.priceObservations.push({productId, sourceId: id, branchId: id, currency: 'CRC', priceCrc: prices[index],
        priceBasis, capturedAt: '2026-12-04T00:00:00Z', reviewStatus: 'pending', eligibleForEstimate: false,
        promotion: {priceCrc: 1, startsAt: '2026-12-01T00:00:00Z', endsAt: '2026-12-30T00:00:00Z', conditions: 'membresía'}});
    });
  }
  add('rice', 'fixed-package', 'package', [1000, 1200, 1100], {package: {amount: 1000, unit: 'g'}});
  add('carrot', 'variable-weight', 'kilogram', [800, 1000, 900]);
  add('eggs', 'variable-weight', 'kilogram', [2000, 2200, 2100], {nominalCount: 30});
  return data;
}

test('buys fixed packages whole and estimates only the required weight at the regular price', () => {
  const needs = new Map([['rice:g', {ingredientId: 'rice', unit: 'g', amount: 1200}], ['carrot:g', {ingredientId: 'carrot', unit: 'g', amount: 250}]]);
  const result = compareStores(example(), needs, true, ingredients, NaN, now);
  assert.deepEqual(result.map(store => store.subtotal), [2200, 2650, 2425]);
  assert.deepEqual(result.map(store => store.missing), [[], [], []]);
  assert.equal(result[0].packages[0].leftoverAmount, 800);
  assert.equal(result[0].packages[1].leftoverAmount, null);
});

test('does not convert egg count to weight without a carton assumption', () => {
  const needs = new Map([['egg:count', {ingredientId: 'egg', unit: 'count', amount: 32}]]);
  const noWeight = compareStores(example(), needs, true, ingredients, NaN, now);
  assert.ok(noWeight.every(store => store.missing.length === 1 && store.packages.length === 0));
  const withWeight = compareStores(example(), needs, true, ingredients, 1.8, now);
  assert.deepEqual(withWeight.map(store => store.subtotal), [7200, 7920, 7560]);
  assert.equal(withWeight[0].packages[0].count, 2);
  assert.equal(withWeight[0].packages[0].leftoverAmount, 28);
});

test('does not present a complete comparison when a store lacks a matching presentation', () => {
  const data = example();
  data.products.find(product => product.id === 'rice-c').package.amount = 500;
  const needs = new Map([['rice:g', {ingredientId: 'rice', unit: 'g', amount: 500}]]);
  const result = compareStores(data, needs, true, ingredients, NaN, now);
  assert.ok(result.every(store => store.missing.length === 1 && store.packages.length === 0));
});
