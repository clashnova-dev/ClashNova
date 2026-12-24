import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  plugins: [vue()],
  clearScreen: false,
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 1420,
    strictPort: true,
    // The NSH shell and the shared crates are not part of this build, and their Cargo output is huge.
    watch: { ignored: ["**/app/.nsh/**", "**/app/target/**", "**/app/ext/**", "**/crates/**"] },
  },
  build: {
    rollupOptions: {
      input: {
        // The main app plus the floating taskbar speed widget (its own tiny window).
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        speed: fileURLToPath(new URL("./speed.html", import.meta.url)),
      },
    },
  },
});
