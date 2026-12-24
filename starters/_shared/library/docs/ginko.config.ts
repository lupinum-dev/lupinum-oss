// The docs: Markdown in content/ (home.md and docs/), the frame from @lupinum/ginko-docs.
// The site reads only files; it needs no Ginko platform.
import { defineSite } from '@lupinum/ginko'
import { components, docsCollection, docsHome } from '@lupinum/ginko-docs/config'

export default defineSite({
  name: '{{TITLE}}',
  url: 'https://{{DOMAIN}}',
  timeZone: 'Europe/Vienna',
  week: { firstDay: 'mo', workdays: ['mo', 'tu', 'we', 'th', 'fr'] },
  locales: ['en'],
  currency: 'EUR',
  seo: { description: '{{DESCRIPTION}}', color: '#18181b' },
  agents: { description: 'Use this site to learn and operate {{TITLE}}.' },
  // A link to a missing heading fails the build (the default is a warning).
  linkCheck: { anchors: 'error' },
  pages: { home: '/' },
  entries: { docs: '/docs/[slug]' },
  components,
  studio: { id: '{{SLUG}}-docs', bricks: [] },
  bricks: { home: docsHome(), docs: docsCollection() },
})
