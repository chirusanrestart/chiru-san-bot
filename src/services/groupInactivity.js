const DEFAULT_INACTIVITY_MS = 20 * 60 * 1000;

export class GroupInactivityManager {
    constructor(sock, { timeoutMs = DEFAULT_INACTIVITY_MS } = {}) {
        this.sock = sock;
        this.timeoutMs = Math.max(1, Number(timeoutMs) || DEFAULT_INACTIVITY_MS);
        this.groups = new Map();
    }

    registerCommand(groupJid) {
        if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) {
            return false;
        }

        const previous = this.groups.get(groupJid);
        if (previous?.timer) clearTimeout(previous.timer);

        const state = {
            inactive: false,
            timer: null
        };

        state.timer = setTimeout(() => {
            if (this.groups.get(groupJid) !== state) return;

            state.timer = null;
            state.inactive = true;

            this.sock.sendMessage(groupJid, {
                text:
                    "🌙 *Modo de inatividade ativado!*\n\n" +
                    "Fiquei 20 minutos sem receber comandos neste grupo.\n" +
                    "Para me reativar, basta enviar qualquer comando. 💗"
            }).catch(error => {
                console.error("❌ Falha enviando aviso de inatividade:", error);
            });
        }, this.timeoutMs);

        state.timer.unref?.();
        this.groups.set(groupJid, state);
        return true;
    }

    isInactive(groupJid) {
        return this.groups.get(groupJid)?.inactive === true;
    }

    clear() {
        for (const state of this.groups.values()) {
            if (state.timer) clearTimeout(state.timer);
        }

        this.groups.clear();
    }
}
