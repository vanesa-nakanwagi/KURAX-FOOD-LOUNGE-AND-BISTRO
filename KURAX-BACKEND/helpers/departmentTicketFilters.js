export function departmentTicketDateFilterSql(ticketAlias = 't') {
  return `(
    ${ticketAlias}.ticket_date = $1::date
    OR (
      ${ticketAlias}.status IN ('Pending', 'Preparing', 'Ready')
      AND COALESCE(${ticketAlias}.cleared_by_kitchen, false) = false
      AND ${ticketAlias}.cleared_at IS NULL
    )
  )`;
}
