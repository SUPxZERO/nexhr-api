#import "_letterhead.typ": render-letterhead, render-body-blocks, render-signatures-and-footer

#let data = json(sys.inputs.data)
#let cfg = data.at("config", default: (:))
#let preset = data.at("layoutPreset", default: "CAMBODIA_OFFICIAL")
#let paperSize = if preset == "COMPACT_A5" { "a5" } else { lower(cfg.at("paperSize", default: "a4")) }
#let tokens = data.at("tokens", default: (:))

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
  fill: (col, _row) => if col == 0 or col == 2 { rgb("#f8fafc") } else { none },
  [បេក្ខជន / Candidate], [#tokens.at("employee.fullNameKh", default: "") (#tokens.at("employee.fullNameEn", default: ""))],
  [តួនាទីផ្តល់ជូន / Position], [#tokens.at("employee.position", default: "")],
  [សាខា / Worksite], [#tokens.at("employee.branch", default: "")],
  [ប្រាក់បៀវត្សផ្តល់ជូន / Offer], [#tokens.at("contract.baseSalaryUsd", default: "")],
  [កិច្ចសន្យា / Contract], [#tokens.at("contract.type", default: "")],
  [ថ្ងៃចាប់ផ្តើម / Start Date], [#tokens.at("contract.validFrom", default: "")],
)

#v(8pt)
#render-body-blocks(data)
#render-signatures-and-footer(data)
