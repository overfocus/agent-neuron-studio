import { defineConfig, type Plugin } from "vite";
import path from "node:path";
import { createStudio } from "./bridge/studio-api.ts";

// The agent-neuron checkout (the engine's working directory, and the source of
// the schemas) and the engine binary: siblings by default, set
// AGENT_NEURON_ROOT / NEURON_ENGINE. STUDIO_ROOTS lists the trees the studio
// may read and write: "id=path,id=path".
const root = path.resolve(process.env.AGENT_NEURON_ROOT ?? "../agent-neuron");
const engine = process.env.NEURON_ENGINE ?? path.join(root, "rust-engine/target/debug/neuron-engine");

function studioBridge(): Plugin {
  const studio = createStudio({ engineRoot: root, engine });
  return {
    name: "agent-neuron-studio-bridge",
    configureServer(server) {
      server.middlewares.use(studio.middleware);
      server.httpServer?.on("close", () => void studio.close());
    },
    configurePreviewServer(server) {
      server.middlewares.use(studio.middleware);
    },
  };
}

export default defineConfig({
  plugins: [studioBridge()],
  build: { chunkSizeWarningLimit: 900 },
  server: { port: Number(process.env.PORT ?? 5190), strictPort: false },
});
