import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The preview hostname comes from the environment. It is not stored in the repo.
const allowedHosts = (process.env.VITE_ALLOWED_HOSTS ?? "")
  .split(",")
  .map((host) => host.trim())
  .filter(Boolean);

export default defineConfig({
  plugins: [react()],
  server: { host: "0.0.0.0", port: 3000, allowedHosts },
});
