const statementsByDatabase = new WeakMap();

function statements(db) {
    let cached = statementsByDatabase.get(db);
    if (cached) return cached;

    cached = {
        group: db.prepare(`
            SELECT total_messages, first_message_at, last_message_at
            FROM group_rankings WHERE group_jid = ?
        `),
        upsertGroup: db.prepare(`
            INSERT INTO group_rankings (
                group_jid, total_messages, first_message_at, last_message_at
            ) VALUES (?, 1, ?, ?)
            ON CONFLICT(group_jid) DO UPDATE SET
                total_messages = group_rankings.total_messages + 1,
                last_message_at = excluded.last_message_at
        `),
        membersCount: db.prepare(`
            SELECT COUNT(*) AS count FROM group_ranking_members WHERE group_jid = ?
        `),
        members: db.prepare(`
            SELECT participant_jid, display_name, messages, commands,
                   first_message_at, last_message_at, is_bot
            FROM group_ranking_members
            WHERE group_jid = ?
            ORDER BY messages DESC, participant_jid ASC
            LIMIT ?
        `),
        upsertMember: db.prepare(`
            INSERT INTO group_ranking_members (
                group_jid, participant_jid, display_name, messages, commands,
                first_message_at, last_message_at, is_bot
            ) VALUES (?, ?, ?, 1, ?, ?, ?, ?)
            ON CONFLICT(group_jid, participant_jid) DO UPDATE SET
                display_name = CASE
                    WHEN excluded.display_name <> '' THEN excluded.display_name
                    ELSE group_ranking_members.display_name
                END,
                messages = group_ranking_members.messages + 1,
                commands = group_ranking_members.commands + excluded.commands,
                first_message_at = COALESCE(
                    group_ranking_members.first_message_at,
                    excluded.first_message_at
                ),
                last_message_at = excluded.last_message_at,
                is_bot = MAX(group_ranking_members.is_bot, excluded.is_bot)
        `),
        groupTypes: db.prepare(`
            SELECT message_type, count FROM group_ranking_types WHERE group_jid = ?
        `),
        upsertGroupType: db.prepare(`
            INSERT INTO group_ranking_types (group_jid, message_type, count)
            VALUES (?, ?, 1)
            ON CONFLICT(group_jid, message_type) DO UPDATE SET
                count = group_ranking_types.count + 1
        `),
        memberTypes: db.prepare(`
            SELECT message_type, count FROM group_ranking_member_types
            WHERE group_jid = ? AND participant_jid = ?
        `),
        upsertMemberType: db.prepare(`
            INSERT INTO group_ranking_member_types (
                group_jid, participant_jid, message_type, count
            ) VALUES (?, ?, ?, 1)
            ON CONFLICT(group_jid, participant_jid, message_type) DO UPDATE SET
                count = group_ranking_member_types.count + 1
        `)
    };

    statementsByDatabase.set(db, cached);
    return cached;
}

function transaction(db, operation) {
    db.exec("BEGIN IMMEDIATE;");
    try {
        const result = operation();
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

function record({ db, payload }) {
    const groupJid = payload?.groupJid;
    const participantJid = payload?.participantJid;
    const messageType = payload?.messageType;
    const timestamp = payload?.timestamp;
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us") ||
        typeof participantJid !== "string" || !participantJid.includes("@") ||
        typeof messageType !== "string" || !messageType ||
        typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) {
        return false;
    }

    const isBot = payload?.isBot === true;
    const displayName = typeof payload?.displayName === "string"
        ? payload.displayName.slice(0, 80)
        : "";
    const isCommand = payload?.isCommand === true;

    return transaction(db, () => {
        const s = statements(db);
        s.upsertGroup.run(groupJid, timestamp, timestamp);
        s.upsertMember.run(
            groupJid,
            participantJid,
            isBot ? "Chiru-san Bot" : displayName,
            isCommand ? 1 : 0,
            timestamp,
            timestamp,
            isBot ? 1 : 0
        );
        s.upsertGroupType.run(groupJid, messageType);
        s.upsertMemberType.run(groupJid, participantJid, messageType);
        return true;
    });
}

function getRanking({ db, payload }) {
    const groupJid = payload?.groupJid;
    const requestedLimit = Number(payload?.limit);
    const limit = Number.isFinite(requestedLimit)
        ? Math.min(30, Math.max(1, Math.floor(requestedLimit)))
        : 10;
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) {
        return {
            groupId: groupJid,
            totalMessages: 0,
            membersTracked: 0,
            firstMessageAt: null,
            lastMessageAt: null,
            messageTypes: {},
            members: []
        };
    }

    const s = statements(db);
    const group = s.group.get(groupJid);
    if (!group) {
        return {
            groupId: groupJid,
            totalMessages: 0,
            membersTracked: 0,
            firstMessageAt: null,
            lastMessageAt: null,
            messageTypes: {},
            members: []
        };
    }

    const messageTypes = Object.fromEntries(
        s.groupTypes.all(groupJid).map(row => [row.message_type, Number(row.count) || 0])
    );
    const members = s.members.all(groupJid, limit).map(row => ({
        id: row.participant_jid,
        name: row.is_bot ? "Chiru-san Bot" : row.display_name,
        isBot: Boolean(row.is_bot),
        messages: Number(row.messages) || 0,
        commands: Number(row.commands) || 0,
        firstMessageAt: row.first_message_at,
        lastMessageAt: row.last_message_at,
        messageTypes: Object.fromEntries(
            s.memberTypes.all(groupJid, row.participant_jid)
                .map(typeRow => [typeRow.message_type, Number(typeRow.count) || 0])
        )
    }));

    return {
        groupId: groupJid,
        totalMessages: Number(group.total_messages) || 0,
        membersTracked: Number(s.membersCount.get(groupJid).count) || 0,
        firstMessageAt: group.first_message_at,
        lastMessageAt: group.last_message_at,
        messageTypes,
        members
    };
}

export function createGroupRankingOperations() {
    return new Map([
        ["ranking.record", record],
        ["ranking.get", getRanking],
        ["ranking.flush", () => true]
    ]);
}
