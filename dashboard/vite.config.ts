import tailwindcss from "@tailwindcss/vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

// stickerapp: EXO_API points the dev server at a cluster node, e.g. http://192.168.135.208:52415
const api = process.env.EXO_API ?? api;

export default defineConfig({
  plugins: [tailwindcss(), sveltekit()],
  server: {
    proxy: {
      "/v1": api,
      "/state": api,
      "/models": api,
      "/instance": api,
      "/node_id": api,
    },
  },
});
