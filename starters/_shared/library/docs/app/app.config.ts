// Options of the docs layer. Link texts live in i18n/en.json (`docs.footer.<id>`).
export default defineAppConfig({
  docs: {
    logo: { light: '/icon.svg' },
    social: [
      { icon: 'docs:github', href: 'https://github.com/{{REPOSITORY}}', label: 'GitHub' },
      { icon: 'docs:discord', href: 'https://discord.lupinum.com', label: 'Discord' },
    ],
    repository: { url: 'https://github.com/{{REPOSITORY}}', branch: 'main' },
    footer: {
      links: [
        { id: 'imprint', href: 'https://lupinum.com/impressum' },
        { id: 'privacy', href: 'https://lupinum.com/datenschutz' },
      ],
    },
  },
})
