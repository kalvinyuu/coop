import { defineConfig } from "vite"
import preact from "@preact/preset-vite"
import tailwindcss from "@tailwindcss/vite"
import { fileURLToPath } from "node:url"

export default defineConfig(({ command }) => ({
  plugins: [tailwindcss(), preact({ prefreshEnabled: true })],
  // Relative asset URLs so one build works both at the origin root and under a
  // path mount (shopg41.com/coop/), where the server injects <base href>.
  base: command === "build" ? "./" : "/",
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    port: 5174,
    proxy: {
      "/api": {
        target: "http://localhost:3004",
        changeOrigin: true,
      },
    },
  },
  define: {
    "import.meta.env.VITE_API_URL": JSON.stringify("http://localhost:3004"),
  },
}))
