#let data = json(sys.inputs.data)

#set page(
  paper: "a4",
  margin: (top: 16mm, bottom: 16mm, left: 14mm, right: 14mm),
)

#set text(
  font: ("Noto Sans Khmer", "Battambang"),
  size: 9.5pt,
  lang: "km",
)

#let money-usd(v) = "$" + str(calc.round(float(v), digits: 2))
#let money-khr(v) = str(calc.round(float(v), digits: 0)) + " ៛"

// Header
#grid(
  columns: (1fr, auto),
  gutter: 12pt,
  [
    #text(size: 13pt, weight: "bold")[#data.companyNameKh] \
    #text(size: 10.5pt, weight: "bold", fill: rgb("#1f2937"))[#data.companyNameEn] \
    #text(size: 8.5pt, fill: rgb("#4b5563"))[ប័ណ្ណបើកប្រាក់បៀវត្ស / Employee Payslip]
  ],
  align(right)[
    #text(size: 9pt, weight: "bold")[Period: #data.payPeriod] \
    #text(size: 8.5pt, fill: rgb("#374151"))[Payslip \##data.payslipSeq] \
    #text(size: 8pt, fill: rgb("#4b5563"))[NBC FX Rate: 1 USD = #data.nbcFxRate ៛]
  ],
)

#line(length: 100%, stroke: 0.8pt + rgb("#0f172a"))
#v(6pt)

// Employee Metadata
#table(
  columns: (1.2fr, 1.8fr, 1.2fr, 1.8fr),
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 5pt,
  fill: (col, _row) => if col == 0 or col == 2 { rgb("#f8fafc") } else { none },
  [ឈ្មោះបុគ្គលិក / Name], [#data.employeeNameKh \ #text(size: 8.5pt, fill: rgb("#475569"))[#data.employeeNameEn]],
  [អត្តលេខ / Emp Code], [#data.employeeCode],
  [ផ្នែក / Department], [#data.department],
  [តួនាទី / Position], [#data.position],
  [កាលបរិច្ឆេទបើក / Pay Date], [#data.payDate],
  [កិច្ចសន្យា / Contract], [#data.contractType],
)

#v(8pt)

// Earnings & Overtime (with 22:00-05:00 night split)
#text(size: 10pt, weight: "bold")[១. ប្រាក់ចំណូល និងថែមម៉ោង / Earnings & Overtime]
#v(3pt)
#table(
  columns: (2.8fr, 1fr, 1.2fr, 1.2fr),
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 5pt,
  align: (left, right, right, right),
  fill: (_col, row) => if row == 0 { rgb("#e2e8f0") } else { none },
  [*បរិយាយ / Description*], [*Hours/Qty*], [*USD*], [*KHR*],
  [ប្រាក់បៀវត្សមូលដ្ឋាន / Base Salary], [—], [#money-usd(data.baseSalaryUsd)], [#money-khr(float(data.baseSalaryUsd) * float(data.nbcFxRate))],
  [ថែមម៉ោងថ្ងៃ / Day OT (05:00–22:00)], [#data.dayOtHours h], [#money-usd(data.dayOtPayUsd)], [#money-khr(float(data.dayOtPayUsd) * float(data.nbcFxRate))],
  [ថែមម៉ោងយប់ / Night OT (22:00–05:00)], [#data.nightOtHours h], [#money-usd(data.nightOtPayUsd)], [#money-khr(float(data.nightOtPayUsd) * float(data.nbcFxRate))],
  [ប្រាក់ឧបត្ថម្ភផ្សេងៗ / Allowances], [—], [#money-usd(data.allowancesUsd)], [#money-khr(float(data.allowancesUsd) * float(data.nbcFxRate))],
  [*សរុបចំណូល / Gross Pay*], [—], [*#money-usd(data.grossPayUsd)*], [*#money-khr(data.grossPayKhr)*],
)

#v(8pt)

// Statutory Deductions (NSSF 3 schemes, GDT ToS, Prakas 443 / FDC)
#text(size: 10pt, weight: "bold")[២. ការកាត់កងតាមច្បាប់ / Statutory Deductions & Provisions]
#v(3pt)
#table(
  columns: (2.8fr, 1fr, 1.2fr, 1.2fr),
  stroke: 0.4pt + rgb("#cbd5e1"),
  inset: 5pt,
  align: (left, right, right, right),
  fill: (_col, row) => if row == 0 { rgb("#e2e8f0") } else { none },
  [*បរិយាយ / Description*], [*Rate/Note*], [*USD*], [*KHR*],
  [ប.ស.ស. ថែទាំសុខភាព / NSSF Health Care], [Employer 2.6%], [#money-usd(data.nssfHealthCareUsd)], [#money-khr(float(data.nssfHealthCareUsd) * float(data.nbcFxRate))],
  [ប.ស.ស. ហានិភ័យការងារ / NSSF Employment Injury], [Employer 0.8%], [#money-usd(data.nssfEmploymentInjuryUsd)], [#money-khr(float(data.nssfEmploymentInjuryUsd) * float(data.nbcFxRate))],
  [ប.ស.ស. សោធននិវត្តន៍ / NSSF Pension (Employee)], [Employee 2.0%], [#money-usd(data.nssfPensionEmployeeUsd)], [#money-khr(float(data.nssfPensionEmployeeUsd) * float(data.nbcFxRate))],
  [ពន្ធលើប្រាក់បៀវត្ស / GDT Tax on Salary (ToS)], [Progressive], [#money-usd(data.gdtTosUsd)], [#money-khr(data.gdtTosKhr)],
  [ប្រាក់បំណាច់ / Prakas 443 & FDC Provision], [Statutory], [#money-usd(data.prakas443FdcUsd)], [#money-khr(float(data.prakas443FdcUsd) * float(data.nbcFxRate))],
  [*សរុបការកាត់កងបុគ្គលិក / Total Employee Deductions*], [—], [*#money-usd(data.totalDeductionsUsd)*], [*#money-khr(data.totalDeductionsKhr)*],
)

#v(10pt)

// Net Pay Highlight Box
#rect(
  width: 100%,
  fill: rgb("#0f172a"),
  inset: 10pt,
  radius: 4pt,
)[
  #grid(
    columns: (1fr, auto),
    align: (left + horizon, right + horizon),
    text(fill: white, size: 11pt, weight: "bold")[ប្រាក់បៀវត្សសុទ្ធត្រូវបើក / NET PAY],
    text(fill: white, size: 12pt, weight: "bold")[#money-usd(data.netPayUsd)  |  #money-khr(data.netPayKhr)],
  )
]

#v(16pt)
#grid(
  columns: (1fr, 1fr),
  gutter: 24pt,
  align(center)[
    #line(length: 70%, stroke: 0.5pt + rgb("#64748b"))
    #v(2pt)
    #text(size: 8.5pt)[ហត្ថលេខាអ្នកគ្រប់គ្រង / Employer Signature]
  ],
  align(center)[
    #line(length: 70%, stroke: 0.5pt + rgb("#64748b"))
    #v(2pt)
    #text(size: 8.5pt)[ហត្ថលេខាបុគ្គលិក / Employee Signature]
  ],
)
