import path from "node:path";
import {
    DEFAULT_CPU_BURST_CONFIG,
    readCpuBurstConfig,
    writeCpuBurstConfig
} from "./src/services/cpuBurstController.js";

function usage() {
    console.log(`
🌸 Chiru-san Bot • CPU Speed Controller

Uso:
  node cpu-burst.js status
  node cpu-burst.js on
  node cpu-burst.js off
  node cpu-burst.js set cpu <1-100>
  node cpu-burst.js set pause <0-60000>
  node cpu-burst.js reset

O controlador mede o CPU do próprio Node e regula o intervalo entre envios de mídia.
Nenhuma tarefa em andamento é cancelada ou interrompida.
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
        console.log("⚙️ CPU Speed Controller");
        console.log("Estado: " + (current.enabled ? "ATIVO" : "DESATIVADO"));
        console.log("Alvo médio: " + current.cpuLimitPercent + "% de um núcleo");
        console.log("Intervalo mínimo entre envios: " + current.minPauseMs + " ms");
        console.log("Arquivo: " + path.resolve(process.env.CPU_BURST_CONFIG || "data/cpu-burst.json"));
        console.log("Escopo: envios de mídia pelo socket Baileys");
        return;
    }

    if (action === "on" || action === "off") {
        const saved = await writeCpuBurstConfig({
            ...current,
            enabled: action === "on"
        });
        console.log("🟢 Controlador " + (saved.enabled ? "ativado" : "desativado") + ".");
        console.log("A alteração será aplicada aos próximos envios de mídia.");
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
        if (!Number.isFinite(value) || !Number.isInteger(value)) {
            throw new Error("Informe um número inteiro válido.");
        }

        if (setting === "cpu") {
            if (value < 1 || value > 100) {
                throw new Error("O alvo de CPU precisa ficar entre 1 e 100.");
            }
            current.cpuLimitPercent = value;
        } else if (setting === "pause") {
            if (value < 0 || value > 60_000) {
                throw new Error("O intervalo mínimo precisa ficar entre 0 e 60000 ms.");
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
    console.error("❌ CPU Speed Controller:", error?.message || error);
    process.exitCode = 1;
});
