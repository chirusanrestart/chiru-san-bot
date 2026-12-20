const statementsByDatabase = new WeakMap();

function statements(db) {
    let cached = statementsByDatabase.get(db);
    if (cached) return cached;
    cached = {
        get: db.prepare(`
            SELECT relationship_type, partner_jid
            FROM group_relationships
            WHERE group_jid = ? AND user_jid = ?
        `),
        getOne: db.prepare(`
            SELECT partner_jid, created_at FROM group_relationships
            WHERE group_jid = ? AND user_jid = ? AND relationship_type = ?
        `),
        insert: db.prepare(`
            INSERT INTO group_relationships (
                group_jid, user_jid, relationship_type, partner_jid, created_at
            ) VALUES (?, ?, ?, ?, ?)
        `),
        deleteOne: db.prepare(`
            DELETE FROM group_relationships
            WHERE group_jid = ? AND user_jid = ? AND relationship_type = ?
        `)
    };
    statementsByDatabase.set(db, cached);
    return cached;
}

function normalizeJid(value) {
    if (typeof value !== "string") return null;
    const separator = value.lastIndexOf("@");
    if (separator <= 0 || separator === value.length - 1) return null;
    const user = value.slice(0, separator).split(":")[0];
    const server = value.slice(separator + 1);
    return user && server ? `${user}@${server}` : null;
}

function validGroup(value) {
    return typeof value === "string" && value.endsWith("@g.us") ? value : "";
}

function rollbackResult(result) {
    return { __rollback: true, result };
}

function transaction(db, operation) {
    db.exec("BEGIN IMMEDIATE;");
    try {
        const result = operation();
        if (result?.__rollback === true) {
            db.exec("ROLLBACK;");
            return result.result;
        }
        db.exec("COMMIT;");
        return result;
    } catch (error) {
        try {
            db.exec("ROLLBACK;");
        } catch (rollbackError) {
            error.rollbackError = rollbackError;
        }
        throw error;
    }
}

function getRelationship({ db, payload }) {
    const group = validGroup(payload?.groupJid);
    const user = normalizeJid(payload?.userJid);
    if (!user) return { spouse: null, lover: null };
    const rows = statements(db).get.all(group, user);
    const relationships = Object.fromEntries(rows.map(row => [
        row.relationship_type,
        normalizeJid(row.partner_jid)
    ]));
    return {
        spouse: relationships.marriage ?? null,
        lover: relationships.lover ?? null
    };
}

function createMarriage({ db, payload }) {
    const group = validGroup(payload?.groupJid);
    const first = normalizeJid(payload?.firstJid);
    const second = normalizeJid(payload?.secondJid);
    if (!group || !first || !second || first === second) {
        return { changed: false, ok: false, reason: "invalid" };
    }

    return transaction(db, () => {
        const s = statements(db);
        if (s.getOne.get(group, first, "marriage") ||
            s.getOne.get(group, second, "marriage")) {
            return rollbackResult({
                changed: false,
                ok: false,
                reason: "already-married"
            });
        }

        const createdAt = Number(payload?.createdAt) || Date.now();
        s.insert.run(group, first, "marriage", second, createdAt);
        s.insert.run(group, second, "marriage", first, createdAt);
        return { changed: true, ok: true };
    });
}

function setLover({ db, payload }) {
    const group = validGroup(payload?.groupJid);
    const user = normalizeJid(payload?.userJid);
    const lover = normalizeJid(payload?.loverJid);
    if (!group || !user || !lover || user === lover) {
        return { changed: false, ok: false, reason: "invalid" };
    }

    return transaction(db, () => {
        const s = statements(db);
        const marriage = s.getOne.get(group, user, "marriage");
        if (!marriage) {
            return rollbackResult({ changed: false, ok: false, reason: "not-married" });
        }
        if (marriage.partner_jid === lover) {
            return rollbackResult({ changed: false, ok: false, reason: "spouse" });
        }
        if (s.getOne.get(group, user, "lover")) {
            return rollbackResult({ changed: false, ok: false, reason: "already-has-lover" });
        }

        s.insert.run(group, user, "lover", lover, Number(payload?.createdAt) || Date.now());
        return { changed: true, ok: true };
    });
}

function divorce({ db, payload }) {
    const group = validGroup(payload?.groupJid);
    const user = normalizeJid(payload?.userJid);
    if (!group || !user) return { changed: false, ok: false, reason: "invalid" };

    return transaction(db, () => {
        const s = statements(db);
        const marriage = s.getOne.get(group, user, "marriage");
        if (!marriage) {
            return rollbackResult({ changed: false, ok: false, reason: "not-married" });
        }

        const spouse = normalizeJid(marriage.partner_jid);
        s.deleteOne.run(group, user, "marriage");
        s.deleteOne.run(group, user, "lover");
        if (spouse) {
            s.deleteOne.run(group, spouse, "marriage");
            s.deleteOne.run(group, spouse, "lover");
        }
        return { changed: true, ok: true, spouse };
    });
}

export function createRelationshipOperations() {
    return new Map([
        ["relationship.get", getRelationship],
        ["relationship.marriage.create", createMarriage],
        ["relationship.lover.set", setLover],
        ["relationship.divorce", divorce]
    ]);
}
