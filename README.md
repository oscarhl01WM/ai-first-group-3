# Munch CR

Munch CR helps plan weekly meals around a budget, household size, and preferences, with estimated Costa Rican supermarket prices. The current prototype accepts 1–7 days and breakfast, lunch and/or dinner (up to 21 meal occasions per week).

## Local frontend prototype

The prototype in [apps/web](apps/web) uses plain HTML, CSS and JavaScript without dependencies. This is a provisional implementation so the team can explore the experience while the React/Vite versus Vike/React/TypeScript decision remains open. It does not establish an API stack or implement scraping. Recipes are synthetic examples; the price explorer and planner use one-time observations from official Costa Rican supermarket sites. The estimates are provisional because the observations and ingredient matches are pending review; see the [data contract](data/mock/README.md) and [source notes](data/research/canasta-fuentes-oficiales-2026-12-04/README.md).

From the repository root, start any static HTTP server, for example with Python 3:

```sh
python3 -m http.server 8000
```

If Python 3 is unavailable, Ruby with WEBrick can be used instead: `ruby --disable-gems -run -e httpd . -p 8000`.

Open `http://localhost:8000/apps/web/`. Serve the repository root so the page can load the recipe fixtures and the v2 observed-price JSON; opening the HTML directly with `file://` cannot load the data. The planner compares provisional regular-price estimates, counting fixed packages in full and pricing variable-weight items by the required weight. The actual weight and checkout cost can differ. When recipes require eggs, enter an estimated weight for the 30-egg carton; otherwise its price per kilogram cannot be converted to a carton price and the comparison remains incomplete. Observations remain ineligible for production estimates. Inputs are kept only in the page session. Data contracts and JSON Schemas are documented in [data/mock](data/mock/README.md).

### Project documentation

- [Product context](docs/product-context.md): problem and journeys.
- [Scope and requirements](docs/scope.md): MVP boundaries and acceptance criteria.
- [Architecture](docs/architecture.md): component model and unresolved technology choices.
- [MVP planning](docs/plans/mvp-planning.md): approved phased implementation plan; unresolved product and technology choices remain explicit decision gates.
- [Codex project context](AGENTS.md): repository guidance and decisions requiring review.
