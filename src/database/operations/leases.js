const statementsByDatabase = new WeakMap();

function statements(db) {
    let cached = statementsByDatabase.get(db);
    if (cached) return cached;
    cached = {
        acquire: db.prepare(`
            INSERT INTO database_leases (lease_key, owner_token, expires_at)
            VALUES (?, ?, ?)
            ON CONFLICT(lease_key) DO UPDATE SET
                owner_token = excluded.owner_token,
                expires_at = excluded.expires_at
            WHERE database_leases.expires_at <= ? OR database_leases.owner_token = ?
        `),
        renew: db.prepare(`
            UPDATE database_leases SET expires_at = ?
            WHERE lease_key = ? AND owner_token = ? AND expires_at > ?
        `),
        release: db.prepare(`
            DELETE FROM database_leases
            WHERE lease_key = ? AND owner_token = ?
        `)
    };
    statementsByDatabase.set(db, cached);
    return cached;
}

function acquireLease({ db, payload }) {
    const key = payload?.leaseKey;
    const token = payload?.ownerToken;
    const now = Number(payload?.now);
    const expiresAt = Number(payload?.expiresAt);
    if (typeof key !== "string" || !key ||
        typeof token !== "string" || !token ||
        !Number.isFinite(now) || !Number.isFinite(expiresAt) || expiresAt <= now) {
        throw new Error("Invalid database lease request.");
    }
    return Number(statements(db).acquire.run(
        key, token, Math.trunc(expiresAt), Math.trunc(now), token
    ).changes) > 0;
}

function renewLease({ db, payload }) {
    const key = payload?.leaseKey;
    const token = payload?.ownerToken;
    const now = Number(payload?.now);
    const expiresAt = Number(payload?.expiresAt);
    if (typeof key !== "string" || !key ||
        typeof token !== "string" || !token ||
        !Number.isFinite(now) || !Number.isFinite(expiresAt) || expiresAt <= now) {
        throw new Error("Invalid database lease renewal.");
    }
    return Number(statements(db).renew.run(
        Math.trunc(expiresAt), key, token, Math.trunc(now)
    ).changes) > 0;
}

function releaseLease({ db, payload }) {
    const key = payload?.leaseKey;
    const token = payload?.ownerToken;
    if (typeof key !== "string" || !key ||
        typeof token !== "string" || !token) {
        throw new Error("Invalid database lease release.");
    }
    return Number(statements(db).release.run(key, token).changes) > 0;
}

export function createLeaseOperations() {
    return new Map([
        ["lease.acquire", acquireLease],
        ["lease.renew", renewLease],
        ["lease.release", releaseLease]
    ]);
}
