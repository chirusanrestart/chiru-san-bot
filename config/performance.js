// Controle automático de picos de CPU do processo Node.js.
// O bot mede o próprio consumo e ajusta quantas tarefas inicia em paralelo.
// 100% representa aproximadamente um núcleo inteiro, não a CPU total da máquina.
export const CPU_CONTROL = Object.freeze({
    enabled: true,
    minConcurrency: 1,
    maxConcurrency: 32,
    initialConcurrency: 2,
    targetCpuPercent: 70,
    sampleIntervalMs: 1000
});
