#import "_letterhead.typ": render-letterhead, render-body-blocks, render-signatures-and-footer

#let data = json(sys.inputs.data)
#let cfg = data.at("config", default: (:))
#let preset = data.at("layoutPreset", default: "CAMBODIA_OFFICIAL")
#let paperSize = if preset == "COMPACT_A5" { "a5" } else { lower(cfg.at("paperSize", default: "a4")) }
#let tokens = data.at("tokens", default: (:))
#let warn = data.at("warningData", default: (:))

#set page(
  paper: paperSize,
  margin: if paperSize == "a5" { (top: 10mm, bottom: 10mm, left: 10mm, right: 10mm) } else { (top: 16mm, bottom: 16mm, left: 16mm, right: 16mm) },
)
#set text(font: ("Noto Sans Khmer", "Battambang"), size: if paperSize == "a5" { 8.5pt } else { 9.5pt }, lang: "km")
#set par(leading: 1.65em)

#render-letterhead(data)

#table(
  columns: (1.3fr, 1.7fr, 1.3fr, 1.7fr),
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 5pt,
  fill: (col, _row) => if col == 0 or col == 2 { rgb("#fef2f2") } else { none },
  [ឈ្មោះបុគ្គលិក / Employee], [#tokens.at("employee.fullNameKh", default: "") (#tokens.at("employee.fullNameEn", default: ""))],
  [អត្តលេខ / Code], [#tokens.at("employee.code", default: "")],
  [ផ្នែក / Department], [#tokens.at("employee.department", default: "")],
  [កម្រិតព្រមាន / Severity], [#warn.at("severity", default: "WRITTEN_WARNING")],
)

#v(8pt)
#render-body-blocks(data)
#render-signatures-and-footer(data)
