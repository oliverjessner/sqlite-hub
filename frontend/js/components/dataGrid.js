export function renderDataGridRow({ columns, getRowClass, getRowAttrs }, row, index) {
  return `
    <tr class="${getRowClass?.(row, index) ?? ""}" ${getRowAttrs?.(row, index) ?? ""}>
      ${columns.map(column => `
        <td class="${column.cellClassName ?? ""}" ${column.getCellAttrs?.(row, index) ?? ""}>
          ${column.render ? column.render(row, index) : row[column.key]}
        </td>
      `).join("")}
    </tr>
  `;
}

export function renderDataGrid({
  columns,
  rows,
  tableClass = "",
  tableStyle = "",
  rowCount = null,
  rowOffset = 0,
  theadClass = "",
  headerRowClass = "",
  tbodyClass = "",
  getRowClass = () => "",
  getRowAttrs = () => "",
}) {
  const grid = { columns, getRowClass, getRowAttrs };
  return `
    <table class="${tableClass}" ${tableStyle ? `style="${tableStyle}"` : ""}${rowCount == null ? "" : ` aria-rowcount="${rowCount}"`}>
      ${columns.some((column) => column.colStyle || column.colAttrs) ? `
      <colgroup>
        ${columns.map((column) => `<col ${column.colAttrs ?? ""} ${column.colStyle ? `style="${column.colStyle}"` : ""}>`).join("")}
      </colgroup>` : ""}
      <thead class="${theadClass}">
        <tr class="${headerRowClass}">
          ${columns
            .map(
            (column) => `
                <th class="${column.headerClassName ?? ""}" ${column.headerAttrs ?? ""}>
                  ${column.renderHeader ? column.renderHeader() : column.label}
                </th>
              `
            )
            .join("")}
        </tr>
      </thead>
      <tbody class="${tbodyClass}">
        ${rows.map((row, index) => renderDataGridRow(grid, row, rowOffset + index)).join("")}
      </tbody>
    </table>
  `;
}
