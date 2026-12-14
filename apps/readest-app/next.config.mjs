import withSerwistInit from '@serwist/next';
import withBundleAnalyzer from '@next/bundle-analyzer';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openReadSourceUrl } from '../../cloudflare/openread-source.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const isDev = process.env['NODE_ENV'] === 'development';
const appPlatform = process.env['NEXT_PUBLIC_APP_PLATFORM'];
const openReadWorkers = process.env['OPENREAD_WORKERS_BUILD'] === '1';
const openReadSource = openReadWorkers ? openReadSourceUrl(__dirname) : undefined;
if (openReadWorkers) console.info('[OpenRead] Source for this build:', openReadSource);

if (isDev) {
  const { initOpenNextCloudflareForDev } = await import('@opennextjs/cloudflare');
  initOpenNextCloudflareForDev();
}

// [CF-FORK] Reuse the existing tsx-only export (excludes server routes).
const exportOutput = !isDev && (openReadWorkers || appPlatform !== 'web');

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Ensure Next.js uses SSG instead of SSR
  // https://nextjs.org/docs/pages/building-your-application/deploying/static-exports
  output: exportOutput ? 'export' : undefined,
  // Emit browser source maps for the Tauri export build so Sentry can
  // symbolicate crashes. `scripts/upload-sourcemaps.mjs` uploads them after the
  // build and strips the .map files, so they never ship inside the app bundle.
  // [CF-FORK] Static Assets directory indexes and public build defaults.
  productionBrowserSourceMaps: exportOutput && !openReadWorkers,
  ...(openReadWorkers
    ? {
        trailingSlash: true,
        env: {
          NEXT_PUBLIC_OPENREAD_WORKERS: '1',
          NEXT_PUBLIC_OPENREAD_SOURCE_URL: openReadSource,
          // Reuse upstream's self-hosted entitlement, not a hosted account plan.
          NEXT_PUBLIC_SELF_HOSTED: 'true',
          NEXT_PUBLIC_SUPABASE_URL: 'https://disabled.invalid',
          NEXT_PUBLIC_SUPABASE_ANON_KEY: 'offline',
        },
      }
    : {}),
  pageExtensions: exportOutput ? ['jsx', 'tsx'] : ['js', 'jsx', 'ts', 'tsx'],
  // Note: This feature is required to use the Next.js Image component in SSG mode.
  // See https://nextjs.org/docs/messages/export-image-api for different workarounds.
  images: {
    unoptimized: true,
  },
  devIndicators: false,
  experimental: {
    // [CF-FORK] Release each compiler before type checking on 8 GB Workers Builds.
    ...(openReadWorkers
      ? { cpus: 2, webpackBuildWorker: true, webpackMemoryOptimizations: true }
      : {}),
    // Dev caching is on by default since Next 16.1. We deliberately turn OFF
    // Turbopack's build cache, which Next 16.4 enables by default: a build
    // interrupted mid-compile leaves a partial cache that the next build
    // mishandles, fanning out workers until it exhausts RAM, and a warm cache
    // can abort with a turbo-tasks panic (`get_disjoint_mut` was called with
    // equal keys) when the import graph changes.
    turbopackFileSystemCacheForDev: true,
    turbopackFileSystemCacheForBuild: false,
    // `middleware.ts` matches /api/*, so Next buffers a clone of every request
    // body to let both the middleware and the route handler read it. Past this
    // limit the clone is truncated and the handler sees a short body ending
    // cleanly — an upload that "succeeds" while storing a corrupt file, with no
    // error to the client (#6091).
    //
    // Bound the clone buffer in the upstream web server. The OpenRead Worker
    // handles R2 file uploads directly rather than through this proxy.
    proxyClientMaxBodySize: 32 * 1024 * 1024,
  },
  // Configure assetPrefix or else the server won't properly resolve your assets.
  assetPrefix: '',
  reactStrictMode: true,
  serverExternalPackages: ['isows'],
  allowedDevOrigins: ['192.168.2.120'],
  webpack: (config, { isServer, webpack }) => {
    // Bound work in flight during cold Workers builds; leave upstream builds unchanged.
    if (openReadWorkers) {
      config.parallelism = 2;
      // Replace before Next's TypeScript paths resolver sees the hosted account module.
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(
          /^@\/context\/AuthContext$/,
          path.resolve(__dirname, 'src/context/OpenReadAuthContext.tsx'),
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^@\/services\/sync\/file\/fileSyncLegacyProviders$/,
          path.resolve(__dirname, 'src/services/sync/file/fileSyncLegacyProviders.openread.ts'),
        ),
      );
    }
    config.resolve.alias = {
      ...config.resolve.alias,
      nunjucks: 'nunjucks/browser/nunjucks.js',
      // `js-mdict` is consumed as TS source via tsconfig paths from
      // `packages/js-mdict/src/`; its sources `import 'fflate'` directly.
      // Without an alias, webpack walks up from that source location and
      // can't find fflate (only installed in this app's node_modules).
      fflate: path.resolve(__dirname, 'node_modules/fflate'),
      ...(appPlatform !== 'web' ? { '@readest/turso-database-wasm/webpack': false } : {}),
      // music-metadata only parses user-picked files in the browser, so keep
      // it out of the server bundle. Its 12.x file-type dependency left an
      // `import('strtok3')` there that the OpenNext esbuild pass couldn't
      // resolve (#6699). The Notebook editor (overtype) only loads in the
      // browser too, and would add ~44 KB gzipped to the worker.
      ...(isServer && appPlatform === 'web'
        ? {
            '@readest/turso-database-wasm/webpack': false,
            'jieba-wasm': false,
            'music-metadata': false,
            overtype: false,
          }
        : {}),
    };
    return config;
  },
  turbopack: {
    resolveAlias: {
      nunjucks: 'nunjucks/browser/nunjucks.js',
      // Turbopack rejects absolute paths in resolveAlias ("server relative
      // imports not implemented") — use a project-relative path.
      fflate: './node_modules/fflate',
      // Only the web build stores its database in turso's WASM build; Tauri
      // embeds every file in `out/`, so emitting the unused WASM there would
      // ship it inside the app.
      ...(appPlatform !== 'web'
        ? { '@readest/turso-database-wasm/webpack': './src/utils/stub.ts' }
        : {}),
    },
  },
  transpilePackages: [
    'ai',
    'ai-sdk-ollama',
    '@ai-sdk/react',
    '@assistant-ui/react',
    '@assistant-ui/react-ai-sdk',
    '@assistant-ui/react-markdown',
    'streamdown',
    ...(isDev
      ? []
      : [
          'i18next-browser-languagedetector',
          'react-i18next',
          'i18next',
          '@tauri-apps',
          'highlight.js',
          'foliate-js',
          'marked',
        ]),
  ],
  async rewrites() {
    return [
      {
        source: '/reader/:ids',
        destination: '/reader?ids=:ids',
      },
      {
        source: '/o/book/:hash/annotation/:id',
        destination: '/o?book=:hash&note=:id',
      },
      {
        source: '/s/:token',
        destination: '/s?token=:token',
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/.well-known/apple-app-site-association',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/json',
          },
        ],
      },
      {
        source: '/_next/static/:path*',
        headers: [
          {
            key: 'Cross-Origin-Embedder-Policy',
            value: 'require-corp',
          },
          {
            key: 'Cache-Control',
            value: isDev
              ? 'public, max-age=0, must-revalidate'
              : 'public, max-age=31536000, immutable',
          },
        ],
      },
    ];
  },
};

// [CF-FORK] Static hosting has no Next routing server.
if (openReadWorkers) {
  delete nextConfig.rewrites;
  delete nextConfig.headers;
}

const pwaDisabled = isDev || appPlatform !== 'web';

const withPWA = pwaDisabled
  ? (config) => config
  : withSerwistInit({
      swSrc: 'src/sw.ts',
      swDest: 'public/sw.js',
      // Serwist scans public/ separately from webpack's manifest transforms.
      // Other languages stay available and are cached on demand by sw.ts.
      ...(openReadWorkers
        ? { globPublicPatterns: ['*', '!(locales)/**/*', 'locales/{en,zh-CN,zh-TW}/**/*'] }
        : {}),
      // The offline fallback in sw.ts is served from the precache only, and
      // nothing else puts the page there. Append it to the manifest:
      // additionalPrecacheEntries would replace the public/ files Serwist
      // precaches by default. A new revision makes every build fetch it again.
      manifestTransforms: [
        async (manifest) => ({
          manifest: [...manifest, { url: '/offline', revision: randomUUID(), size: 0 }],
          warnings: [],
        }),
      ],
      cacheOnNavigation: !openReadWorkers, // [CF-FORK] Only cache explicit app routes.
      reloadOnOnline: true,
      disable: false,
      register: true,
      scope: '/',
    });

const withAnalyzer = withBundleAnalyzer({
  enabled: process.env.ANALYZE === 'true',
  ...(openReadWorkers ? { openAnalyzer: false, analyzerMode: 'json' } : {}),
});

export default withPWA(withAnalyzer(nextConfig));
