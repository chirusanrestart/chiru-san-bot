import path from "node:path";
import {
    DEFAULT_CPU_BURST_CONFIG,
    readCpuBurstConfig,
    writeCpuBurstConfig
} from "./src/services/cpuBurstController.js";
import { readSystemCpuLimits } from "./src/services/systemCpuLimits.js";

function usage() {
    console.log(`
🌸 Chiru-san Bot • CPU Burst Controller

Uso:
  node cpu-burst.js status
  node cpu-burst.js on
  node cpu-burst.js off
  node cpu-burst.js set mode <auto|manual>\n  node cpu-burst.js set cpu <1-100>
  node cpu-burst.js set pause <0-60000>
  node cpu-burst.js reset

O limite é uma meta média aproximada entre envios de mídia, não um teto rígido do sistema operacional.
`.trim());
}

async function main() {
    const [action, setting, rawValue] = process.argv.slice(2);
    const current = await readCpuBurstConfig();

    if (!action || action === "help" || action === "--help") {
        usage();
        return;
    }

    if (action === "status") {
        console.log("⚙️ CPU Burst");
        console.log("Estado: " + (current.enabled ? "ATIVO" : "DESATIVADO"));
        console.log("Alvo médio aproximado: " + current.cpuLimitPercent + "%");
        console.log("Pausa mínima entre envios de mídia: " + current.minPauseMs + " ms");
        console.log("Arquivo: " + path.resolve(process.env.CPU_BURST_CONFIG || "data/cpu-burst.json"));
        console.log("Modo: " + current.mode.toUpperCase());
        if (current.mode === "auto") {
            const system = await readSystemCpuLimits();
            console.log("Detecção: " + system.source);
            console.log("Quota efetiva: " + (system.quotaCores === null ? "não detectada/sem limite" : system.quotaCores.toFixed(3) + " CPU"));
            console.log("Períodos throttled: " + (system.throttledPeriods ?? "indisponível"));
        }
        console.log("Concorrência de envios de mídia: 1");
        return;
    }

    if (action === "on" || action === "off") {
        const saved = await writeCpuBurstConfig({
            ...current,
            enabled: action === "on"
        });
        console.log("🟢 CPU Burst " + (saved.enabled ? "ativado" : "desativado") + ".");
        console.log("A alteração é lida pelo bot nos próximos envios de mídia.");
        return;
    }

    if (action === "reset") {
        const saved = await writeCpuBurstConfig(DEFAULT_CPU_BURST_CONFIG);
        console.log("↩️ Configuração restaurada:");
        console.log(JSON.stringify(saved, null, 2));
        return;
    }

    if (action === "set") {
        const value = Number(rawValue);
        if (setting !== "mode" && (!Number.isFinite(value) || !Number.isInteger(value))) {
            throw new Error("Informe um número inteiro válido.");
        }

        if (setting === "mode") {
            if (rawValue !== "auto" && rawValue !== "manual") {
                throw new Error("O modo precisa ser auto ou manual.");
            }
            current.mode = rawValue;
        } else if (setting === "cpu") {
            if (value < 1 || value > 100) {
                throw new Error("O alvo de CPU precisa ficar entre 1 e 100.");
            }
            current.cpuLimitPercent = value;
        } else if (setting === "pause") {
            if (value < 0 || value > 60_000) {
                throw new Error("A pausa precisa ficar entre 0 e 60000 ms.");
            }
            current.minPauseMs = value;
        } else {
            throw new Error("Configuração desconhecida. Use cpu ou pause.");
        }

        const saved = await writeCpuBurstConfig(current);
        console.log("💾 Configuração salva:");
        console.log(JSON.stringify(saved, null, 2));
        return;
    }

    usage();
    throw new Error("Comando desconhecido.");
}

main().catch(error => {
    console.error("❌ CPU Burst:", error?.message || error);
    process.exitCode = 1;
});
