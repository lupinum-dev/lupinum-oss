import ginko from "./ginko.config.ts";

export default defineNuxtConfig({
  compatibilityDate: "2026-12-01",
  extends: ["@lupinum/ginko-docs"],
  modules: ["@lupinum/ginko/nuxt"],
  ginko,
  css: ["~/assets/css/main.css"],
  app: { head: { link: [{ rel: "icon", type: "image/svg+xml", href: "/logo.svg" }] } },
  // The addresses of the pages' Markdown before Ginko 0.19. Agents and old links still use them.
  routeRules: { "/raw/**": { redirect: { to: "/**", statusCode: 301 } } },
  // Previews and local builds are not counted.
  runtimeConfig: { public: { plausibleScriptId: process.env.VERCEL_ENV === "production" ? "5fyE8fD6AUwglXv86unjX" : "" } },
});
