# JobPilot interface

## Page anatomy

Use one PageHeader with one h1. AppShell owns the main landmark and skip target. Use Section for primary content, StatCard for a single measure and ToolDrawer or Sheet for optional tasks. Keep the primary action near the title. Put long collections in a single scrolling page. On narrow screens use stacked rows and local horizontal scrolling only for controls such as the interview tabs.

## Type and spacing

Use the default sans stack and a 4 px spacing unit. Start with 28/32 px page titles, 18/20 px section titles, 14/16 px body copy and 12 px secondary labels. Use 8 px between related controls, 16 px within groups and 24 px between sections. Aim for 40 px interactive targets or larger. Preserve focus rings and test keyboard navigation.

## Colors and feedback

Use background, card, foreground, muted-foreground, primary, destructive and ring from index.css. ThemeProvider owns the resolved class and metadata. Keep the pre-paint script in index.html aligned with these tokens. Avoid transparent gradient text and fixed pale badge backgrounds. Pair color with text and keep normal text at least 4.5 to 1. Avoid stacking blur on nested panels. Use LoadingCards for lists, local pending buttons for actions and a role=status or role=alert for feedback.

## Adding a route

Add its route to src/routes/AppRouter.tsx and one matching destination in src/config/nav.ts. Enforce permissions at the route and filter navigation independently. Use the existing Suspense boundary for heavy pages. Include the new location in scripts/matrix.spec.ts and check both themes at 375, 768 and 1440 px.

## Visual checks

From the repository root run npm run build, then npm install --prefix test-results/visual axe-core --no-save. From the same root run node frontend/scripts/visual.mjs. Requires Playwright Chromium or Chrome. The runner uses disposable PGlite, isolates each width in a new test process and writes screenshots and results.json under ignored test-results/visual/after. Inspect fail and unknown separately. Unknown means axe could not establish the background. The shift column sums non-input layout shifts over the sample, not a field Core Web Vitals measurement.
