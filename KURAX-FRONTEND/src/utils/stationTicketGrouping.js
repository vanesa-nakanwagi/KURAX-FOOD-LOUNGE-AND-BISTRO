const OPEN_STATION_STATUSES = new Set(["pending", "preparing"]);

function tableNameOf(ticket) {
  return String(ticket?.table_name ?? ticket?.tableName ?? "").trim();
}

function canGroup(ticket, statusField) {
  const status = String(ticket?.[statusField] || "Pending").trim().toLowerCase();
  const tableName = tableNameOf(ticket);
  return OPEN_STATION_STATUSES.has(status)
    && tableName !== ""
    && tableName.toLowerCase() !== "walk-in";
}

export function groupIncompleteStationTickets(
  tickets,
  { statusField = "status", orderIdField = "order_id", ticketIdField = "id" } = {},
) {
  const groups = new Map();

  tickets.forEach((ticket) => {
    if (!canGroup(ticket, statusField)) {
      return;
    }

    const tableName = tableNameOf(ticket);
    const key = tableName.toLocaleLowerCase();
    const group = groups.get(key) || [];
    group.push(ticket);
    groups.set(key, group);
  });

  const groupedByTable = new Map();
  for (const [tableKey, members] of groups) {
    if (members.length === 1) {
      groupedByTable.set(tableKey, members[0]);
      continue;
    }

    const first = members[0];
    const items = members.flatMap((member) => (
      (Array.isArray(member.items) ? member.items : []).map((item) => ({
        ...item,
        _sourceOrderId: member[orderIdField],
        _sourceTicketId: member[ticketIdField],
        _sourceSenderName: member.sender_name || member.staff_name || null,
      }))
    ));
    const orderIds = members.map((member) => member[orderIdField]);

    groupedByTable.set(tableKey, {
      ...first,
      groupKey: `table:${tableKey}`,
      groupTickets: members,
      orderIds,
      items,
      total: members.reduce((sum, member) => sum + Number(member.total || 0), 0),
      status: members.some((member) => (
        String(member[statusField] || "Pending").trim().toLowerCase() === "pending"
      )) ? "Pending" : "Preparing",
    });
  }

  const output = [];
  const emittedGroups = new Set();
  for (const ticket of tickets) {
    if (!canGroup(ticket, statusField)) {
      output.push(ticket);
      continue;
    }
    const key = tableNameOf(ticket).toLocaleLowerCase();
    if (emittedGroups.has(key)) continue;
    emittedGroups.add(key);
    output.push(groupedByTable.get(key));
  }
  return output;
}
