// The handbook: Markdown in content/ (home.md and docs/), the frame from @lupinum/ginko-docs.
// The site reads only files; it needs no Ginko platform.
import { defineSite } from "@lupinum/ginko";
import { components, docsCollection, docsHome } from "@lupinum/ginko-docs/config";
import site from "./site.json" with { type: "json" };

export default defineSite({
  name: site.name,
  url: site.url,
  timeZone: "Europe/Vienna",
  week: { firstDay: "mo", workdays: ["mo", "tu", "we", "th", "fr"] },
  locales: ["en"],
  currency: "EUR",
  seo: { description: site.description, color: "#18181b" },
  agents: { description: "Use this site to create, operate, and release Lupinum open-source repositories." },
  linkCheck: { anchors: "error" },
  pages: { home: "/" },
  entries: { docs: "/docs/[slug]" },
  components,
  studio: { id: "lupinum-oss-docs", bricks: [] },
  bricks: { home: docsHome(), docs: docsCollection() },
});
