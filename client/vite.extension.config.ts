import fs from "fs";
import path from "path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const EXTENSION_OUT_DIR = path.resolve(__dirname, "../extension/sidepanel");

function renameExtensionHtml(): Plugin {
  return {
    name: "tutin-rename-extension-html",
    closeBundle() {
      const src = path.join(EXTENSION_OUT_DIR, "extension-sidepanel.html");
      const dst = path.join(EXTENSION_OUT_DIR, "index.html");
      if (fs.existsSync(src)) {
        if (fs.existsSync(dst)) {
          fs.unlinkSync(dst);
        }
        fs.renameSync(src, dst);
      }
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss(), renameExtensionHtml()],
  resolve: {
    tsconfigPaths: true,
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  define: {
    "import.meta.env.VITE_API_BASE_URL": JSON.stringify("http://127.0.0.1:9474"),
  },
  css: {
    postcss: {
      plugins: [],
    },
  },
  build: {
    outDir: EXTENSION_OUT_DIR,
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(__dirname, "extension-sidepanel.html"),
    },
  },
});
