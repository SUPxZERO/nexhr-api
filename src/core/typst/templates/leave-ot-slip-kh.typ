#import "_letterhead.typ": render-letterhead, render-body-blocks, render-signatures-and-footer

#let data = json(sys.inputs.data)
#let cfg = data.at("config", default: (:))
#let preset = data.at("layoutPreset", default: "COMPACT_A5")
#let paperSize = if preset == "COMPACT_A5" { "a5" } else { lower(cfg.at("paperSize", default: "a5")) }
#let tokens = data.at("tokens", default: (:))
#let slip = data.at("leaveOtData", default: (:))

#set page(
  paper: paperSize,
  margin: if paperSize == "a5" { (top: 9mm, bottom: 9mm, left: 10mm, right: 10mm) } else { (top: 14mm, bottom: 14mm, left: 14mm, right: 14mm) },
)
#set text(font: ("Noto Sans Khmer", "Battambang"), size: if paperSize == "a5" { 8.2pt } else { 9.5pt }, lang: "km")
#set par(leading: 1.65em)

#render-letterhead(data)

#table(
  columns: (1.2fr, 1.8fr, 1.2fr, 1.8fr),
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 4.5pt,
  fill: (col, _row) => if col == 0 or col == 2 { rgb("#f8fafc") } else { none },
  [ឈ្មោះបុគ្គលិក / Employee], [#tokens.at("employee.fullNameKh", default: "") (#tokens.at("employee.fullNameEn", default: ""))],
  [អត្តលេខ / Code], [#tokens.at("employee.code", default: "")],
  [ប្រភេទសំណើ / Request], [#slip.at("requestType", default: "Annual Leave")],
  [រយៈពេល / Duration], [#slip.at("durationLabel", default: "2 day(s)")],
  [ស្ថានភាព / Status], [#slip.at("status", default: "APPROVED")],
  [អ្នកអនុម័ត / Approver], [#slip.at("approverName", default: "HR Manager")],
)

#v(6pt)
#render-body-blocks(data)
#render-signatures-and-footer(data)
