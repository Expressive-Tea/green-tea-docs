import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightLlmsTxt from 'starlight-llms-txt';

/**
 * The `@green-tea/core` release these pages describe.
 *
 * Exported and checked rather than written in prose: `npm run verify:release` fails if this, the
 * git tag and package.json disagree, so a docs release cannot claim to document a version it does
 * not. It is shown on every page because a reader arriving from a search result has no other way
 * to tell whether what they are reading matches what they installed.
 */
export const documentsCoreVersion = '26.11.0-rc.4';

const site = 'https://green-tea.expressive-tea.io';
const base = '/docs';
const socialImage = new URL(`${base}/og.png`, site).href;
const socialImageAlt = 'Green Tea wordmark and leaf logo beside a dependency graph';

// Docs site for @green-tea/core. Content lives in src/content/docs/**.
export default defineConfig({
  site,
  base,
  trailingSlash: 'always',
  integrations: [
    starlight({
      // Serves /docs/llms.txt, /docs/llms-full.txt and /docs/llms-small.txt. The scaffolded AGENTS.md
      // from `matcha new` links llms-full.txt, so removing this breaks every generated project.
      plugins: [
        starlightLlmsTxt({
          projectName: 'green-tea',
          optionalLinks: [
            {
              label: 'Package llms.txt',
              url: `https://cdn.jsdelivr.net/npm/@green-tea/core@${documentsCoreVersion}/llms.txt`,
              description: 'the condensed rules and API for this version, as shipped inside @green-tea/core',
            },
          ],
        }),
      ],
      head: [
        { tag: 'meta', attrs: { property: 'og:image', content: socialImage } },
        { tag: 'meta', attrs: { property: 'og:image:width', content: '1200' } },
        { tag: 'meta', attrs: { property: 'og:image:height', content: '630' } },
        { tag: 'meta', attrs: { property: 'og:image:alt', content: socialImageAlt } },
        { tag: 'meta', attrs: { name: 'twitter:image', content: socialImage } },
        { tag: 'meta', attrs: { name: 'twitter:image:alt', content: socialImageAlt } },
        // Use the marketing site's GoatCounter code to keep referrer paths comparable.
        {
          tag: 'script',
          attrs: {
            'data-goatcounter': 'https://greentea.goatcounter.com/count',
            async: true,
            src: '//gc.zgo.at/count.js',
          },
        },
      ],
      routeMiddleware: './src/route-data.ts',

      title: 'Green Tea',
      description: 'A zen, opinionated, type-safe framework — your API is a graph, not a chain.',
      logo: { src: './src/assets/logo.svg', alt: 'Green Tea' },
      favicon: '/favicon.svg',
      customCss: ['./src/styles/brand.css'],
      social: [
        { icon: 'external', label: 'Green Tea website', href: `${site}/` },
        { icon: 'github', label: 'Source on GitHub', href: 'https://github.com/Expressive-Tea/green-tea' },
        { icon: 'npm', label: '@green-tea/core on npm', href: 'https://www.npmjs.com/package/@green-tea/core' },
      ],
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
      sidebar: [
        {
          label: 'Start here',
          items: [
            { label: 'Introduction', link: '/' },
            { label: 'Getting started', slug: 'getting-started' },
            // No version badge here on purpose: these docs describe one version, the banner already
            // names it, and a second copy of the number in the sidebar can only drift out of step —
            // which it did, sitting at beta.1 through the beta.2 deploy.
            { label: "What's new", slug: 'whats-new' },
            { label: 'API stability', slug: 'stability' },
            { label: 'Roadmap', slug: 'roadmap' },
          ],
        },
        {
          label: 'Concepts',
          items: [
            { label: 'The dependency graph', slug: 'concepts/the-graph' },
            { label: 'The typed flow core', slug: 'concepts/flow' },
          ],
        },
        {
          label: 'Guides',
          items: [
            { label: 'The matcha CLI', slug: 'guides/cli' },
            { label: 'Routing', slug: 'guides/routing' },
            { label: 'Dependency injection', slug: 'guides/dependency-injection' },
            { label: 'Argument decorators', slug: 'guides/arguments' },
            { label: 'Validation', slug: 'guides/validation' },
            { label: 'Error handling', slug: 'guides/errors' },
            { label: 'Streaming & real-time', slug: 'guides/streaming' },
            { label: 'File uploads', slug: 'guides/uploads' },
            { label: 'HTML & views', slug: 'guides/html' },
            { label: 'Caching & compression', slug: 'guides/caching-and-compression' },
            { label: 'Transport security', slug: 'guides/security' },
            { label: 'Plugins', slug: 'guides/plugins' },
            { label: 'Official packages', slug: 'guides/official-packages' },
            { label: 'Circuit breakers', slug: 'guides/circuit-breaker' },
            { label: 'Observability', slug: 'guides/observability' },
            { label: 'Graph introspection', slug: 'guides/introspection' },
            { label: 'OpenAPI', slug: 'guides/openapi' },
            { label: 'Runtimes', slug: 'guides/runtimes' },
            { label: 'Testing', slug: 'guides/testing' },
            { label: 'AI coding agents', slug: 'guides/ai-agents' },
            { label: 'Mesh (alpha)', slug: 'guides/mesh', badge: { text: 'alpha', variant: 'caution' } },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'Decorators', slug: 'reference/decorators' },
            { label: 'createApp options', slug: 'reference/createapp' },
          ],
        },
        {
          label: 'Project',
          items: [{ label: 'Contributors', slug: 'contributors' }],
        },
      ],
    }),
  ],
});
