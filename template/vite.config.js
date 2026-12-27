import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv } from 'vite'
import { checkInRoute } from './server/check-in.js'
import { collectionRoute } from './server/route.js'

export default defineConfig(({ mode }) => {
  // Read on the server only. Vite puts nothing in the page unless its name starts with VITE_.
  const env = loadEnv(mode, process.cwd(), '')
  const mountRoutes = (server) => {
    server.middlewares.use('/api/collection', collectionRoute(env))
    server.middlewares.use('/api/check-in', checkInRoute(env))
  }
  return {
    plugins: [vue(), { name: 'api-routes', configureServer: mountRoutes, configurePreviewServer: mountRoutes }],
    test: {
      include: ['test/**/*.test.js'],
      server: { deps: { inline: [/@pincast\/placecard-kit/] } },
    },
  }
})
