import { defineConfig } from "vitest/config";
import codspeedPlugin from "@codspeed/vitest-plugin";

export default defineConfig({
    plugins: [codspeedPlugin()],
    test: {
        // The unit tests use node:test (npm run test:*); vitest only runs benchmarks.
        include: [],
        setupFiles: ["./bench/setup.js"],
        benchmark: {
            include: ["bench/**/*.bench.js"]
        }
    }
});
