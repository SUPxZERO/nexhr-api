#let data = json(sys.inputs.data)
#let cfg = data.at("config", default: (:))
#let hdr = data.at("header", default: (:))
#let preset = data.at("layoutPreset", default: "CAMBODIA_OFFICIAL")
#let paperSize = if preset == "COMPACT_A5" { "a5" } else { lower(cfg.at("paperSize", default: "a4")) }
#let accent = rgb(data.at("accentHex", default: "#0f172a"))
#let mode = cfg.at("languageMode", default: "BILINGUAL")
#let showDual = cfg.at("showDualCurrency", default: true)
#let showEmployerNssf = cfg.at("showEmployerNssf", default: true)
#let showMaskedBank = cfg.at("showMaskedBank", default: true)
#let showYtdLeave = cfg.at("showYtdLeave", default: false)
#let showQr = cfg.at("showVerificationQr", default: false)
#let logoFile = hdr.at("logoFile", default: none)
#let stampFile = hdr.at("stampFile", default: none)

#set page(
  paper: paperSize,
  margin: if paperSize == "a5" { (top: 9mm, bottom: 9mm, left: 10mm, right: 10mm) } else { (top: 14mm, bottom: 14mm, left: 14mm, right: 14mm) },
)

#set text(
  font: ("Noto Sans Khmer", "Battambang"),
  size: if paperSize == "a5" { 7.8pt } else { 9pt },
  lang: "km",
)

#set par(leading: 1.65em)

#let money-usd(v) = "$" + str(calc.round(float(v), digits: 2))
#let money-khr(v) = str(int(calc.round(float(v), digits: 0))) + " ៛"

#let companyKh = data.at("companyNameKh", default: hdr.at("companyNameKh", default: ""))
#let companyEn = data.at("companyNameEn", default: hdr.at("companyNameEn", default: ""))
#let branchSuffix = hdr.at("branchSuffix", default: none)
#let employeeKh = data.at("employeeNameKh", default: data.at("tokens", default: (:)).at("employee.fullNameKh", default: ""))
#let employeeEn = data.at("employeeNameEn", default: data.at("tokens", default: (:)).at("employee.fullNameEn", default: ""))
#let empCode = data.at("employeeCode", default: data.at("tokens", default: (:)).at("employee.code", default: ""))
#let dept = data.at("department", default: data.at("tokens", default: (:)).at("employee.department", default: ""))
#let pos = data.at("position", default: data.at("tokens", default: (:)).at("employee.position", default: ""))
#let contractType = data.at("contractType", default: data.at("tokens", default: (:)).at("contract.type", default: "UDC"))
#let payPeriod = data.at("payPeriod", default: "2026-12")
#let payDate = data.at("payDate", default: hdr.at("issueDate", default: ""))
#let payslipSeq = data.at("payslipSeq", default: 1)
#let nbcFxRate = data.at("nbcFxRate", default: 4050)

// Header
#grid(
  columns: if logoFile != none and logoFile != "" { (auto, 1fr, auto) } else { (1fr, auto) },
  gutter: 10pt,
  ..if logoFile != none and logoFile != "" { (image(logoFile, height: if paperSize == "a5" { 24pt } else { 34pt }),) } else { () },
  [
    #if mode != "EN_ONLY" [#text(size: if paperSize == "a5" { 11pt } else { 13pt }, weight: "bold", fill: accent)[#companyKh] #linebreak()]
    #if mode != "KM_ONLY" [#text(size: if paperSize == "a5" { 9pt } else { 10.5pt }, weight: "bold", fill: rgb("#1f2937"))[#companyEn] #linebreak()]
    #if branchSuffix != none and branchSuffix != "" [#text(size: 8pt, fill: rgb("#374151"))[#branchSuffix] #linebreak()]
    #text(size: 8.5pt, fill: rgb("#4b5563"))[ប័ណ្ណបើកប្រាក់បៀវត្ស / Employee Payslip]
  ],
  align(right)[
    #text(size: 9pt, weight: "bold")[Period: #payPeriod] \
    #text(size: 8.5pt, fill: rgb("#374151"))[Payslip \##payslipSeq] \
    #if showDual [#text(size: 8pt, fill: rgb("#4b5563"))[NBC FX Rate: 1 USD = #nbcFxRate ៛]]
  ],
)

#line(length: 100%, stroke: (if preset == "MODERN_EDITORIAL" { 1.4pt } else { 0.8pt }) + accent)
#v(5pt)

// Employee Metadata
#table(
  columns: (1.2fr, 1.8fr, 1.2fr, 1.8fr),
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 4.5pt,
  fill: (col, _row) => if col == 0 or col == 2 { rgb("#f8fafc") } else { none },
  [ឈ្មោះបុគ្គលិក / Name], [#employeeKh \ #text(size: 8pt, fill: rgb("#475569"))[#employeeEn]],
  [អត្តលេខ / Emp Code], [#empCode],
  [ផ្នែក / Department], [#dept],
  [តួនាទី / Position], [#pos],
  [កាលបរិច្ឆេទបើក / Pay Date], [#payDate],
  [កិច្ចសន្យា / Contract], [#contractType],
  ..if showMaskedBank and data.at("maskedBankAccount", default: none) != none {
    ([គណនីធនាគារ / Bank], [#data.maskedBankAccount], [សមតុល្យច្បាប់ / YTD Leave], [#if showYtdLeave and data.at("ytdLeaveBalanceDays", default: none) != none { str(data.ytdLeaveBalanceDays) + "d" } else { "—" }])
  } else { () },
)

#v(6pt)

// 1. Earnings & Statutory Additions (Exact Integer KHR — Zero Back-Multiplication)
#text(size: 9.5pt, weight: "bold", fill: accent)[១. ប្រាក់ចំណូល និងប្រាក់បំណាច់ / Earnings & Statutory Additions]
#v(2.5pt)
#table(
  columns: if showDual { (2.8fr, 1fr, 1.2fr, 1.2fr) } else { (3.2fr, 1fr, 1.4fr) },
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 4.5pt,
  align: if showDual { (left, right, right, right) } else { (left, right, right) },
  fill: (_col, row) => if row == 0 { rgb("#e2e8f0") } else { none },
  [*បរិយាយ / Description*], [*Hours/Qty*], [*USD*], ..if showDual { ([*KHR*],) } else { () },
  [ប្រាក់បៀវត្សមូលដ្ឋាន / Base Salary], [—], [#money-usd(data.at("baseSalaryUsd", default: 0))], ..if showDual { ([#money-khr(data.at("baseSalaryKhr", default: 0))],) } else { () },
  [ថែមម៉ោងថ្ងៃ / Day OT (05:00–22:00)], [#data.at("dayOtHours", default: 0) h], [#money-usd(data.at("dayOtPayUsd", default: 0))], ..if showDual { ([#money-khr(data.at("dayOtPayKhr", default: 0))],) } else { () },
  [ថែមម៉ោងយប់ / Night OT (22:00–05:00)], [#data.at("nightOtHours", default: 0) h], [#money-usd(data.at("nightOtPayUsd", default: 0))], ..if showDual { ([#money-khr(data.at("nightOtPayKhr", default: 0))],) } else { () },
  [ប្រាក់ឧបត្ថម្ភផ្សេងៗ / Allowances], [—], [#money-usd(data.at("allowancesUsd", default: 0))], ..if showDual { ([#money-khr(data.at("allowancesKhr", default: 0))],) } else { () },
  [ប្រាក់រង្វាន់ / Bonus], [—], [#money-usd(data.at("bonusUsd", default: 0))], ..if showDual { ([#money-khr(data.at("bonusKhr", default: 0))],) } else { () },
  [ប្រាក់បំណាច់អតីតភាព / Prakas 443 Seniority], [UDC], [#money-usd(data.at("prakas443SeniorityUsd", default: 0))], ..if showDual { ([#money-khr(data.at("prakas443SeniorityKhr", default: 0))],) } else { () },
  [ប្រាក់បំណាច់បញ្ចប់កិច្ចសន្យា / FDC 5% Severance], [Art. 73], [#money-usd(data.at("fdcSeveranceUsd", default: 0))], ..if showDual { ([#money-khr(data.at("fdcSeveranceKhr", default: 0))],) } else { () },
  [*សរុបចំណូលជាប់ពន្ធ / Gross Salary*], [—], [*#money-usd(data.at("grossPayUsd", default: 0))*], ..if showDual { ([*#money-khr(data.at("grossPayKhr", default: 0))*],) } else { () },
  [*សរុបចំណូល និងប្រាក់បំណាច់ / Total Additions*], [—], [*#money-usd(data.at("totalEarningsUsd", default: 0))*], ..if showDual { ([*#money-khr(data.at("totalEarningsKhr", default: 0))*],) } else { () },
)

#v(6pt)

// 2. Employee Deductions (Exact Integer KHR)
#text(size: 9.5pt, weight: "bold", fill: accent)[២. ការកាត់កងបុគ្គលិក / Employee Deductions]
#v(2.5pt)
#table(
  columns: if showDual { (2.8fr, 1fr, 1.2fr, 1.2fr) } else { (3.2fr, 1fr, 1.4fr) },
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 4.5pt,
  align: if showDual { (left, right, right, right) } else { (left, right, right) },
  fill: (_col, row) => if row == 0 { rgb("#e2e8f0") } else { none },
  [*បរិយាយ / Description*], [*Rate/Note*], [*USD*], ..if showDual { ([*KHR*],) } else { () },
  [ប.ស.ស. សោធននិវត្តន៍ / NSSF Pension (Employee)], [EE 2.0%], [#money-usd(data.at("nssfPensionEmployeeUsd", default: 0))], ..if showDual { ([#money-khr(data.at("nssfPensionEmployeeKhr", default: 0))],) } else { () },
  [ពន្ធលើប្រាក់បៀវត្ស / GDT Tax on Salary (ToS)], [Progressive], [#money-usd(data.at("gdtTosUsd", default: 0))], ..if showDual { ([#money-khr(data.at("gdtTosKhr", default: 0))],) } else { () },
  [កាត់កងកម្ចី / Loan & Arrears Deduction], [Deduction], [#money-usd(data.at("loanDeductionUsd", default: 0))], ..if showDual { ([#money-khr(data.at("loanDeductionKhr", default: 0))],) } else { () },
  [កាត់កងប្រាក់បុរេប្រទាន / Staff Advance Deduction], [FIFO], [#money-usd(data.at("advanceDeductionUsd", default: 0))], ..if showDual { ([#money-khr(data.at("advanceDeductionKhr", default: 0))],) } else { () },
  [*សរុបការកាត់កងបុគ្គលិក / Total Employee Deductions*], [—], [*#money-usd(data.at("totalDeductionsUsd", default: 0))*], ..if showDual { ([*#money-khr(data.at("totalDeductionsKhr", default: 0))*],) } else { () },
)

#if showEmployerNssf [
  #v(6pt)
  #text(size: 9.5pt, weight: "bold", fill: accent)[៣. ភាគទាននិយោជក / Employer Statutory Contributions]
  #v(2.5pt)
  #table(
    columns: if showDual { (2.8fr, 1fr, 1.2fr, 1.2fr) } else { (3.2fr, 1fr, 1.4fr) },
    stroke: 0.4pt + rgb("#cbd5e1"),
    inset: 4.5pt,
    align: if showDual { (left, right, right, right) } else { (left, right, right) },
    fill: (_col, row) => if row == 0 { rgb("#e2e8f0") } else { none },
    [*បរិយាយ / Description*], [*Rate/Note*], [*USD*], ..if showDual { ([*KHR*],) } else { () },
    [ប.ស.ស. ហានិភ័យការងារ / NSSF Employment Injury], [ER 0.8%], [#money-usd(data.at("nssfEmploymentInjuryUsd", default: 0))], ..if showDual { ([#money-khr(data.at("nssfEmploymentInjuryKhr", default: 0))],) } else { () },
    [ប.ស.ស. ថែទាំសុខភាព / NSSF Health Care], [ER 2.6%], [#money-usd(data.at("nssfHealthCareUsd", default: 0))], ..if showDual { ([#money-khr(data.at("nssfHealthCareKhr", default: 0))],) } else { () },
    [ប.ស.ស. សោធននិវត្តន៍ / NSSF Pension (Employer)], [ER 2.0%], [#money-usd(data.at("nssfPensionEmployerUsd", default: 0))], ..if showDual { ([#money-khr(data.at("nssfPensionEmployerKhr", default: 0))],) } else { () },
    [ពន្ធលើអត្ថប្រយោជន៍បន្ថែម / GDT Fringe Benefit Tax], [ER 20.0%], [#money-usd(data.at("fbtEmployerUsd", default: 0))], ..if showDual { ([#money-khr(data.at("fbtEmployerKhr", default: 0))],) } else { () },
    [*សរុបភាគទាននិយោជក / Total Employer Contributions*], [—], [*#money-usd(data.at("totalEmployerContribUsd", default: 0))*], ..if showDual { ([*#money-khr(data.at("totalEmployerContribKhr", default: 0))*],) } else { () },
  )
]

#v(8pt)

// Net Pay Highlight Box
#rect(
  width: 100%,
  fill: accent,
  inset: 9pt,
  radius: 4pt,
)[
  #grid(
    columns: (1fr, auto),
    align: (left + horizon, right + horizon),
    text(fill: white, size: 10.5pt, weight: "bold")[ប្រាក់បៀវត្សសុទ្ធត្រូវបើក / NET PAY],
    text(fill: white, size: 11.5pt, weight: "bold")[
      #money-usd(data.at("netPayUsd", default: 0))
      #if showDual [  |  #money-khr(data.at("netPayKhr", default: 0))]
    ],
  )
]

#v(12pt)
#let sigs = data.at("signatures", default: ((roleKh: "ហត្ថលេខាអ្នកគ្រប់គ្រង", roleEn: "Employer Signature"), (roleKh: "ហត្ថលេខាបុគ្គលិក", roleEn: "Employee Signature")))
#grid(
  columns: if sigs.len() == 3 { (1fr, 1fr, 1fr) } else { (1fr, 1fr) },
  gutter: 20pt,
  ..sigs.enumerate().map(((idx, sig)) => align(center)[
    #if idx == 0 and stampFile != none and stampFile != "" [#image(stampFile, height: 28pt)] else [#v(12pt)]
    #line(length: 70%, stroke: 0.5pt + rgb("#64748b"))
    #v(2pt)
    #text(size: 8pt)[#sig.at("roleKh", default: "") / #sig.at("roleEn", default: "")]
  ]),
)

#if showQr and data.at("verificationQrPayload", default: none) != none [
  #v(6pt)
  #align(right)[#text(size: 7pt, fill: rgb("#475569"))[Verify: #data.verificationQrPayload]]
]
