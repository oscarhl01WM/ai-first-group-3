# Munch CR

Munch CR helps plan weekly meals around a budget, household size, and preferences, with estimated Costa Rican supermarket prices. The current prototype accepts 1–7 days and breakfast, lunch and/or dinner (up to 21 meal occasions per week).

## Local frontend prototype

The prototype in [apps/web](apps/web) uses plain HTML, CSS and JavaScript without dependencies. This is a provisional implementation so the team can explore the experience while the React/Vite versus Vike/React/TypeScript decision remains open. It does not establish an API stack or implement scraping. Recipes are synthetic examples; the price explorer and planner use one-time observations from official Costa Rican supermarket sites. The estimates are provisional because the observations and ingredient matches are pending review; see the [data contract](data/mock/README.md) and [source notes](data/research/canasta-fuentes-oficiales-2026-12-04/README.md).

From the repository root, start any static HTTP server, for example with Python 3:

```sh
python3 -m http.server 8000
```

If Python 3 is unavailable, Ruby with WEBrick can be used instead: `ruby --disable-gems -run -e httpd . -p 8000`.

Open `http://localhost:8000/apps/web/`. Serve the repository root so the page can load the recipe fixtures and the v2 observed-price JSON; opening the HTML directly with `file://` cannot load the data. The planner compares provisional regular-price estimates, counting fixed packages in full and pricing variable-weight items by the required weight. The actual weight and checkout cost can differ. When recipes require eggs, the prototype uses the provisional assumption of 1.8 kg per 30-egg carton to estimate its cost from the price per kilogram; the actual carton weight and cost may vary. Observations remain ineligible for production estimates. Inputs are kept only in the page session. Data contracts and JSON Schemas are documented in [data/mock](data/mock/README.md).

## Local recipe-generation API

The local recipe-generation API uses Node.js built-in HTTP and `fetch`; it adds no runtime packages. For an exploratory run with the current three-chain snapshot, set the key and explicitly opt into the unreviewed ingredient mappings in the backend terminal:

```powershell
$env:OPENAI_API_KEY = "your-key"
$env:OPENAI_MODEL = "gpt-6-luna"
$env:PRODUCTS_CATALOG_PATH = "data/research/canasta-fuentes-oficiales-2026-12-04/products-v2.json"
$env:ALLOW_UNREVIEWED_INGREDIENT_MAPPINGS = "true"
node apps/api/src/server.mjs
```

`OPENAI_MODEL` is optional and defaults to `gpt-6-luna`. Keep `OPENAI_API_KEY` in the server environment; do not put it in frontend files. `PRODUCTS_CATALOG_PATH` accepts the v1 or v2 JSON catalog and defaults to the synthetic v1 `data/mock/products.json`. `ALLOW_UNREVIEWED_INGREDIENT_MAPPINGS=true` is for local exploration only and is refused when `NODE_ENV=production`; it lets draft generation use the pending product-to-ingredient mappings in the v2 snapshot. The snapshot is a one-time extraction, not a live or scheduled scraper. Its 164 price observations and all ingredient matches are pending review, so the API deliberately sends no prices to the model. The budget is therefore only a general prompt, not a verified constraint. Generated recipes stay synthetic drafts and require human review.

The endpoint is `POST http://127.0.0.1:3000/api/weekly-plans`. The static planner calls it from `http://localhost:8000/apps/web/`. Its JSON body contains `weeklyBudget`, `peoplePerMeal`, `days` (integer indices 0 Monday through 6 Sunday), `mealTypes`, and `dietaryPreference`. It returns `recipeCatalog` (a document matching `recipes.schema.json`), `schedule` entries linking `dayIndex`, `dayName`, `mealType`, and `recipeId`, and `catalogStatus` describing review and price-guidance availability. The UI can estimate a basket afterward using the provisional snapshot, but the LLM does not calculate a total cost or guarantee that the plan fits the budget.

Run the API tests without an API key or external model call:

```powershell
node --test-isolation=none --test apps/api/test/weekly-plans.test.mjs
```

### Project documentation

- [Product context](docs/product-context.md): problem and journeys.
- [Scope and requirements](docs/scope.md): MVP boundaries and acceptance criteria.
- [Architecture](docs/architecture.md): component model and unresolved technology choices.
- [MVP planning](docs/plans/mvp-planning.md): approved phased implementation plan; unresolved product and technology choices remain explicit decision gates.
- [Codex project context](AGENTS.md): repository guidance and decisions requiring review.
