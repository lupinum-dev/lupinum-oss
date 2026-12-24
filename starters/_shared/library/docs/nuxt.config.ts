import ginko from './ginko.config.ts'

export default defineNuxtConfig({
  extends: ['@lupinum/ginko-docs'],
  modules: ['@lupinum/ginko/nuxt'],
  app: { head: { link: [{ rel: 'icon', type: 'image/svg+xml', href: '/icon.svg' }] } },
  css: ['~/assets/css/main.css'],
  // Previews and local builds are not counted.
  runtimeConfig: { public: { plausibleScriptId: process.env.VERCEL_ENV === 'production' ? '{{PLAUSIBLE_ID}}' : '' } },
  compatibilityDate: '2026-12-01',
  ginko,
})
